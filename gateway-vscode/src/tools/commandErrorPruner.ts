import { randomBytes } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';

const PRUNE_THRESHOLD_CHARS = 6000;
const MAX_LOG_FILES = 20;
const MAX_LOG_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_LOG_FILE_CHARS = 2 * 1024 * 1024;
const HEAD_LINES = 15;
const TAIL_LINES = 40;
const MAX_ERROR_LINES = 24;
const ERROR_LINE_PATTERN = /(?:\berror\b|Error:|FAIL\b|Exception|AssertionError|SyntaxError|TypeError|ReferenceError|✖|ERR_)/i;

export interface PrunedCommandError {
    pruned: boolean;
    stdout: string;
    stderr: string;
    fullLogPath?: string;
}

export async function pruneLongCommandError(
    workspaceRoot: string,
    stdout: string,
    stderr: string
): Promise<PrunedCommandError> {
    const totalLength = stdout.length + stderr.length;
    if (totalLength <= PRUNE_THRESHOLD_CHARS) {
        return { pruned: false, stdout, stderr };
    }

    const combined = [stdout, stderr].filter(Boolean).join('\n--- stderr ---\n');
    const fullLogPath = await writeAndPruneLog(workspaceRoot, combined);
    const summary = buildThreePartSummary(combined, totalLength, fullLogPath);
    return {
        pruned: true,
        stdout: summary,
        stderr: stderr ? stderr.slice(-800) : '',
        fullLogPath
    };
}

async function writeAndPruneLog(workspaceRoot: string, content: string): Promise<string | undefined> {
    try {
        const logDir = path.join(workspaceRoot, '.webcode', 'logs');
        await fs.mkdir(logDir, { recursive: true });
        const id = `${Date.now()}-${randomBytes(3).toString('hex')}`;
        const fileName = `cmd-${id}.log`;
        const absolutePath = path.join(logDir, fileName);
        const bounded = content.length > MAX_LOG_FILE_CHARS
            ? `${content.slice(0, MAX_LOG_FILE_CHARS)}\n[truncated at 2MB]`
            : content;
        await fs.writeFile(absolutePath, bounded, 'utf8');
        await cleanupOldLogs(logDir);
        return `.webcode/logs/${fileName}`;
    } catch {
        return undefined;
    }
}

async function cleanupOldLogs(logDir: string): Promise<void> {
    try {
        const entries = await fs.readdir(logDir);
        const logs: { fullPath: string; mtimeMs: number }[] = [];
        const cutoff = Date.now() - MAX_LOG_AGE_MS;
        for (const name of entries) {
            if (!name.endsWith('.log')) { continue; }
            const fullPath = path.join(logDir, name);
            try {
                const stat = await fs.stat(fullPath);
                logs.push({ fullPath, mtimeMs: stat.mtimeMs });
            } catch {
                // Ignore vanished files.
            }
        }
        logs.sort((a, b) => b.mtimeMs - a.mtimeMs);
        for (let i = 0; i < logs.length; i += 1) {
            if (i >= MAX_LOG_FILES || logs[i].mtimeMs < cutoff) {
                await fs.unlink(logs[i].fullPath).catch(() => undefined);
            }
        }
    } catch {
        // Best-effort cleanup.
    }
}

function buildThreePartSummary(combined: string, totalLength: number, fullLogPath?: string): string {
    const lines = combined.split(/\r?\n/);
    const errorLines = extractKeyErrorLines(lines);
    const head = lines.slice(0, HEAD_LINES).join('\n');
    const tail = lines.slice(Math.max(HEAD_LINES, lines.length - TAIL_LINES)).join('\n');

    const sections: string[] = [
        `[Pruned long failure output: ${totalLength} chars, ${lines.length} lines.`
        + (fullLogPath ? ` Full log saved to ${fullLogPath} (use read_file with start_line/end_line if needed).]` : ']')
    ];
    if (errorLines.length > 0) {
        sections.push('=== Key Error Lines ===\n' + errorLines.join('\n'));
    }
    if (head.trim()) {
        sections.push('=== Head ===\n' + head);
    }
    if (tail.trim()) {
        sections.push('=== Tail ===\n' + tail);
    }
    return sections.join('\n\n');
}

function extractKeyErrorLines(lines: string[]): string[] {
    const picked: string[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < lines.length && picked.length < MAX_ERROR_LINES; i += 1) {
        const trimmed = lines[i].trim();
        if (!trimmed || !ERROR_LINE_PATTERN.test(trimmed)) { continue; }
        const normalized = trimmed.slice(0, 220);
        if (seen.has(normalized)) { continue; }
        seen.add(normalized);
        picked.push(`L${i + 1}: ${normalized}`);
    }
    return picked;
}
