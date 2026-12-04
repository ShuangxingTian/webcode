import { createHash } from 'crypto';
import { mkdir, writeFile } from 'fs/promises';
import * as path from 'path';

/**
 * Minimal sink used by {@link CodexContextFolder} for verbose protocol logging.
 */
interface CodexContextFolderLogger {
    appendLine(value: string): void;
}

/**
 * A collected agentMessage candidate extracted from an `item/*` notification.
 */
interface AgentMessageCandidate {
    /** Text of the message (already trimmed). */
    text: string;
    /** Terminal state: `completed` notifications outrank `started` ones. */
    state: 'started' | 'completed';
    /** Phase priority, higher is better. */
    phaseRank: number;
    /** Monotonic order of arrival, used as a stable tie-breaker. */
    order: number;
}

/** Default cap applied when `getFinalAnswer` is called without an explicit limit. */
export const DEFAULT_FINAL_ANSWER_MAX_CHARS = 24000;

export async function foldFinalAnswer(
    text: string,
    workspaceRoot: string,
    runId: string
): Promise<{ text: string; reportPath?: string }> {
    if (text.length <= DEFAULT_FINAL_ANSWER_MAX_CHARS) {
        return { text };
    }
    const directory = path.join(workspaceRoot, '.webcode', 'codex-subagent', 'reports');
    const absolutePath = path.join(directory, `${runId}.md`);
    await mkdir(directory, { recursive: true });
    await writeFile(absolutePath, text, 'utf8');
    const reportPath = path.relative(workspaceRoot, absolutePath).replaceAll('\\', '/');
    return {
        text: `${text.slice(0, DEFAULT_FINAL_ANSWER_MAX_CHARS)}\n\n[Truncated. Full report: ${reportPath}]`,
        reportPath
    };
}

/**
 * Folds a Codex JSON-RPC notification/event stream into a single final answer
 * while recording every raw event and stderr chunk to an in-memory log.
 *
 * The folder never throws on malformed input: unknown or partial messages are
 * recorded and ignored so a noisy protocol cannot break the caller.
 */
export class CodexContextFolder {
    private readonly logger: CodexContextFolderLogger;
    private readonly candidates: AgentMessageCandidate[] = [];
    private orderCounter = 0;

    constructor(logger: CodexContextFolderLogger) {
        this.logger = logger;
    }

    /**
     * Record a raw protocol message. Both `item/started` and `item/completed`
     * notifications carrying an `agentMessage` item contribute text; other
     * messages are only logged.
     */
    record(message: unknown): void {
        this.logger.appendLine(`[event] ${this.safeStringify(message)}`);

        const envelope = this.extractEnvelope(message);
        if (!envelope) {
            return;
        }

        if (envelope.method !== 'item/started' && envelope.method !== 'item/completed') {
            return;
        }

        const state = envelope.method === 'item/completed' ? 'completed' : 'started';
        const params = envelope.params as Record<string, unknown> | undefined;
        const item = this.asRecord(params?.item);
        if (!item) {
            return;
        }

        const type = typeof item.type === 'string' ? item.type : undefined;
        if (type !== 'agentMessage') {
            return;
        }

        const text = this.extractText(item.text);
        if (text.length === 0) {
            return;
        }

        this.candidates.push({
            text,
            state,
            phaseRank: this.phaseRank(item.phase),
            order: this.orderCounter++,
        });
    }

    /** Record a stderr chunk emitted by the Codex process. */
    stderr(chunk: string): void {
        this.logger.appendLine(`[stderr] ${chunk}`);
    }

    /**
     * Resolve the best available final answer.
     *
     * Selection order:
     * 1. `completed` candidates outrank `started` ones (avoids started/completed duplication).
     * 2. Within the same terminal state, higher phase priority wins
     *    (final/final_answer > partial/commentary > unphased).
     * 3. Latest arrival wins remaining ties.
     *
     * The selected text is capped at `maxChars` (default 24000); a truncated
     * result reports `truncated: true`.
     */
    getFinalAnswer(maxChars: number = DEFAULT_FINAL_ANSWER_MAX_CHARS): { text: string; truncated: boolean } {
        const limit = this.normalizeLimit(maxChars);
        const best = this.pickBestCandidate();
        if (!best) {
            return { text: '', truncated: false };
        }

        return this.clip(best.text, limit);
    }

    private pickBestCandidate(): AgentMessageCandidate | undefined {
        let best: AgentMessageCandidate | undefined;
        for (const candidate of this.candidates) {
            if (!best) {
                best = candidate;
                continue;
            }
            if (this.isBetter(candidate, best)) {
                best = candidate;
            }
        }
        return best;
    }

    private isBetter(next: AgentMessageCandidate, current: AgentMessageCandidate): boolean {
        const nextCompleted = next.state === 'completed' ? 1 : 0;
        const currentCompleted = current.state === 'completed' ? 1 : 0;
        if (nextCompleted !== currentCompleted) {
            return nextCompleted > currentCompleted;
        }
        if (next.phaseRank !== current.phaseRank) {
            return next.phaseRank > current.phaseRank;
        }
        return next.order > current.order;
    }

    private phaseRank(phase: unknown): number {
        if (typeof phase !== 'string') {
            return 0;
        }
        const normalized = phase.trim().toLowerCase();
        if (normalized === 'final' || normalized === 'final_answer') {
            return 2;
        }
        if (normalized === 'partial' || normalized === 'commentary') {
            return 1;
        }
        return 0;
    }

    private extractEnvelope(message: unknown): { method: string; params?: unknown } | undefined {
        const root = this.asRecord(message);
        if (!root) {
            return undefined;
        }
        // Support both a bare `{method, params}` notification and a wrapped
        // `{msg: {method, params}}` shape.
        const holder = typeof root.method === 'string' ? root : this.asRecord(root.msg) ?? this.asRecord(root.message);
        if (!holder || typeof holder.method !== 'string') {
            return undefined;
        }
        return { method: holder.method, params: holder.params };
    }

    private extractText(value: unknown): string {
        if (typeof value === 'string') {
            return value.trim();
        }
        if (Array.isArray(value)) {
            const parts: string[] = [];
            for (const part of value) {
                if (typeof part === 'string') {
                    parts.push(part);
                } else {
                    const record = this.asRecord(part);
                    if (record && typeof record.text === 'string') {
                        parts.push(record.text);
                    }
                }
            }
            return parts.join('').trim();
        }
        return '';
    }

    private clip(text: string, limit: number): { text: string; truncated: boolean } {
        if (text.length <= limit) {
            return { text, truncated: false };
        }
        return { text: text.slice(0, limit), truncated: true };
    }

    private normalizeLimit(maxChars: number): number {
        if (typeof maxChars !== 'number' || !Number.isFinite(maxChars) || maxChars < 0) {
            return DEFAULT_FINAL_ANSWER_MAX_CHARS;
        }
        return Math.floor(maxChars);
    }

    private asRecord(value: unknown): Record<string, unknown> | undefined {
        if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
            return value as Record<string, unknown>;
        }
        return undefined;
    }

    private safeStringify(value: unknown): string {
        try {
            const serialized = JSON.stringify(value);
            return serialized ?? String(value);
        } catch {
            // Circular or otherwise unserializable payloads: fall back to a
            // hash so the log stays bounded and the folder never throws.
            return `<unserializable:${createHash('sha1').update(String(value)).digest('hex')}>`;
        }
    }
}
