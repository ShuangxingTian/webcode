import { randomUUID } from 'crypto';

/** Maximum characters retained in a pending approval's human-readable detail. */
export const APPROVAL_DETAIL_MAX_CHARS = 2000;

/** A pending, waitable approval request awaiting a human decision. */
export interface CodexApprovalPending {
    /** Stable identifier used to approve/deny this request. */
    id: string;
    /** The Codex run that raised the request. */
    runId: string;
    /** The parent tool call that owns the run, when known. */
    parentCallId?: string;
    /** The Codex server-request method (e.g. execCommandApproval/requestApproval). */
    method: string;
    /** Bounded, human-readable summary of the method and params. */
    detail: string;
}

/** Arguments accepted by {@link CodexApprovalManager.request}. */
interface CodexApprovalRequest {
    runId: string;
    parentCallId?: string;
    method: string;
    params?: unknown;
}

interface PendingEntry {
    pending: CodexApprovalPending;
    resolve: (approved: boolean) => void;
}

/** A recorded approval decision, used for tests and diagnostics. */
interface CodexApprovalDecision {
    id: string;
    runId: string;
    approved: boolean;
}

/**
 * A cancellable, waitable queue of Codex reverse-approval requests.
 *
 * Each request either bypasses the queue (allow-all) or parks as a pending
 * entry whose promise settles on {@link resolve}, {@link cancelRun} or
 * {@link cancelAll}. Cancellation always settles waiting requests as
 * not-approved so no run is left hanging.
 */
export class CodexApprovalManager {
    private readonly entries = new Map<string, PendingEntry>();
    private readonly decisions: CodexApprovalDecision[] = [];

    /**
     * Request approval for a Codex server-initiated operation.
     *
     * When `allowAll` is true the request resolves to true immediately and is
     * never enqueued. Otherwise a pending entry is created and the returned
     * promise resolves once {@link resolve} (or a cancel) settles the id.
     */
    request(request: CodexApprovalRequest, allowAll: boolean): Promise<boolean> {
        if (allowAll) {
            return Promise.resolve(true);
        }
        const id = randomUUID();
        const pending: CodexApprovalPending = {
            id,
            runId: request.runId,
            parentCallId: request.parentCallId,
            method: request.method,
            detail: buildApprovalDetail(request.method, request.params)
        };
        return new Promise<boolean>(resolve => {
            this.entries.set(id, { pending, resolve });
        });
    }

    /** Snapshot of every pending approval, in insertion order. */
    list(): CodexApprovalPending[] {
        return [...this.entries.values()].map(entry => ({ ...entry.pending }));
    }

    /** True when at least one approval is still waiting. */
    get pendingCount(): number {
        return this.entries.size;
    }

    /** Every approval decision recorded so far, in settlement order. */
    getDecisions(): CodexApprovalDecision[] {
        return this.decisions.map(decision => ({ ...decision }));
    }

    /**
     * Settle one pending request. Returns false when the id is unknown (for
     * example it was already resolved or cancelled), true when settled.
     */
    resolve(id: string, approved: boolean): boolean {
        const entry = this.entries.get(id);
        if (!entry) {
            return false;
        }
        this.entries.delete(id);
        this.decisions.push({ id, runId: entry.pending.runId, approved });
        entry.resolve(approved);
        return true;
    }

    /** Cancel every pending approval belonging to a run (settles all as false). */
    cancelRun(runId: string): number {
        let cancelled = 0;
        for (const [id, entry] of [...this.entries]) {
            if (entry.pending.runId === runId) {
                this.entries.delete(id);
                this.decisions.push({ id, runId, approved: false });
                entry.resolve(false);
                cancelled++;
            }
        }
        return cancelled;
    }

    /** Cancel every pending approval (settles all as false). Returns the count. */
    cancelAll(): number {
        let cancelled = 0;
        for (const [id, entry] of [...this.entries]) {
            this.entries.delete(id);
            this.decisions.push({ id, runId: entry.pending.runId, approved: false });
            entry.resolve(false);
            cancelled++;
        }
        return cancelled;
    }
}

/**
 * Build a bounded, human-readable detail string for an approval request.
 * Serialization is defensive: circular payloads fall back to a placeholder and
 * the result is always truncated to {@link APPROVAL_DETAIL_MAX_CHARS}.
 */
export function buildApprovalDetail(method: string, params: unknown): string {
    const serialized = safeStringify(params);
    const detail = serialized === undefined ? method : method + ' ' + serialized;
    return truncate(detail, APPROVAL_DETAIL_MAX_CHARS);
}

function safeStringify(value: unknown): string | undefined {
    if (value === undefined) {
        return undefined;
    }
    try {
        return JSON.stringify(value);
    } catch {
        return '<unserializable>';
    }
}

function truncate(value: string, maxChars: number): string {
    if (value.length <= maxChars) {
        return value;
    }
    return value.slice(0, maxChars) + '...';
}
