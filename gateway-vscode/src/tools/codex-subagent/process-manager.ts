import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { access, constants as fsConstants } from 'fs/promises';
import * as path from 'path';

import { CodexContextFolder } from './context-folder';
import { CodexProtocolClient, type CodexApprovalCallback } from './protocol';
import {
    CodexSubagentError,
    type CodexProtocolResult,
    type CodexSubagentConfig,
    type NormalizedCodexRequest
} from './types';

interface OutputSink {
    appendLine(value: string): void;
}

type ManagedRun = {
    id: string;
    child: ChildProcessWithoutNullStreams;
    protocol: CodexProtocolClient;
    exited: boolean;
    disposing: boolean;
    cancel: () => void;
};

type SlotWaiter = {
    limit: number;
    acquire: () => void;
    reject: (error: CodexSubagentError) => void;
};

const ENV_ALLOWLIST = new Set([
    'PATH', 'PATHEXT', 'COMSPEC', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR',
    'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
    'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES',
    'PROGRAMFILES(X86)', 'PROGRAMW6432', 'CODEX_HOME', 'OPENAI_API_KEY', 'OPENAI_BASE_URL',
    'PYTHONIOENCODING', 'LANG', 'LC_ALL', 'TERM', 'SHELL', 'USER',
    'LOGNAME', 'SSH_AUTH_SOCK'
]);

export class CodexProcessManager {
    private readonly runs = new Map<string, ManagedRun>();
    private readonly slotWaiters: SlotWaiter[] = [];
    private active = 0;

    async run(
        request: NormalizedCodexRequest,
        config: CodexSubagentConfig,
        output: OutputSink,
        approvalCallback?: CodexApprovalCallback
    ): Promise<CodexProtocolResult> {
        await this.acquireSlot(config.maxConcurrency);
        let managed: ManagedRun | undefined;
        let timer: NodeJS.Timeout | undefined;
        try {
            const executable = await resolveExecutable(config.executable, request.cwd);
            const command = executableCommand(executable, ['app-server', '--listen', 'stdio://']);
            const folder = new CodexContextFolder(output);
            output.appendLine(`[codex-subagent] run=${request.runId} spawn cwd=${request.cwd} sandbox=${request.sandbox}`);
            const child = spawn(command.file, command.args, {
                cwd: request.cwd,
                env: cleanEnvironment(config.extraEnv),
                shell: false,
                windowsHide: true,
                windowsVerbatimArguments: command.windowsVerbatimArguments,
                stdio: ['pipe', 'pipe', 'pipe']
            });
            const protocol = new CodexProtocolClient(child, folder, approvalCallback);
            let rejectCancellation!: (error: CodexSubagentError) => void;
            const cancelled = new Promise<never>((_, reject) => {
                rejectCancellation = reject;
            });
            void cancelled.catch(() => undefined);
            managed = {
                id: request.runId,
                child,
                protocol,
                exited: false,
                disposing: false,
                cancel: () => rejectCancellation(new CodexSubagentError({
                    stage: 'turn_execution',
                    category: 'cancelled',
                    message: 'Codex subagent was cancelled.'
                }))
            };
            child.once('exit', () => {
                if (managed) {
                    managed.exited = true;
                }
            });
            this.runs.set(request.runId, managed);
            const timedOut = new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                    protocol.interrupt();
                    reject(new CodexSubagentError({
                        stage: 'turn_execution',
                        category: 'timeout',
                        message: `Codex subagent exceeded ${request.timeoutMs} ms.`
                    }));
                }, request.timeoutMs);
            });
            return await Promise.race([protocol.run(request), timedOut, cancelled]);
        } catch (error) {
            if (error instanceof CodexSubagentError) {
                throw error;
            }
            throw new CodexSubagentError({
                stage: 'spawn',
                category: 'spawn_failed',
                message: error instanceof Error ? error.message : String(error)
            }, { cause: error });
        } finally {
            if (timer) {
                clearTimeout(timer);
            }
            // Any approval still parked for this run must be settled as
            // not-approved once the run ends (timeout, cancel or completion).
            approvalCallback?.cancelRun?.(request.runId);
            if (managed) {
                await this.disposeRun(managed, config.disposeGraceMs);
                this.runs.delete(managed.id);
            }
            this.releaseSlot();
        }
    }

    async disposeAll(disposeGraceMs = 3000): Promise<void> {
        const waiters = this.slotWaiters.splice(0);
        for (const waiter of waiters) {
            waiter.reject(new CodexSubagentError({
                stage: 'turn_execution',
                category: 'cancelled',
                message: 'Codex subagent was cancelled while waiting for a concurrency slot.'
            }));
        }
        const runs = [...this.runs.values()];
        for (const run of runs) {
            run.cancel();
        }
        await Promise.allSettled(runs.map(run => this.disposeRun(run, disposeGraceMs)));
        for (const run of runs) {
            this.runs.delete(run.id);
        }
    }

    get activeCount(): number {
        return this.active;
    }

    private async disposeRun(run: ManagedRun, graceMs: number): Promise<void> {
        if (run.disposing) {
            return;
        }
        run.disposing = true;
        run.protocol.interrupt();
        if (run.child.stdin.writable) {
            run.child.stdin.end();
        }
        if (run.exited) {
            return;
        }
        run.child.kill();
        await waitForExitOrDelay(run, graceMs);
        if (!run.exited && process.platform === 'win32' && run.child.pid) {
            await taskkillTree(run.child.pid);
        }
        if (!run.exited && process.platform !== 'win32') {
            run.child.kill('SIGKILL');
        }
    }

    private acquireSlot(limit: number): Promise<void> {
        const normalized = Math.max(1, Math.floor(limit));
        if (this.active < normalized) {
            this.active++;
            return Promise.resolve();
        }
        return new Promise((resolve, reject) => {
            this.slotWaiters.push({
                limit: normalized,
                acquire: () => {
                    this.active++;
                    resolve();
                },
                reject
            });
        });
    }

    private releaseSlot(): void {
        this.active = Math.max(0, this.active - 1);
        const index = this.slotWaiters.findIndex(waiter => waiter.limit > this.active);
        if (index >= 0) {
            const [waiter] = this.slotWaiters.splice(index, 1);
            waiter.acquire();
        }
    }
}

export function cleanEnvironment(extraEnv: Record<string, string> = {}): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(process.env)) {
        if (value !== undefined && ENV_ALLOWLIST.has(key.toUpperCase())) {
            env[key] = value;
        }
    }
    env.PYTHONIOENCODING = 'utf-8';
    for (const [key, value] of Object.entries(extraEnv)) {
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
            env[key] = value;
        }
    }
    return env;
}

async function resolveExecutable(executable: string, cwd: string): Promise<string> {
    const value = executable.trim() || 'codex';
    const hasSeparator = value.includes('/') || value.includes('\\');
    const candidates: string[] = [];
    if (hasSeparator || path.isAbsolute(value)) {
        candidates.push(path.isAbsolute(value) ? value : path.resolve(cwd, value));
    } else {
        for (const directory of (process.env.PATH ?? '').split(path.delimiter)) {
            if (directory) {
                candidates.push(path.join(directory, value));
            }
        }
    }
    const expanded = process.platform === 'win32'
        ? candidates.flatMap(candidate => path.extname(candidate)
            ? [candidate]
            : [candidate, ...windowsExtensions().map(extension => candidate + extension)])
        : candidates;
    for (const candidate of expanded) {
        try {
            await access(candidate, fsConstants.X_OK);
            return candidate;
        } catch {
            // Try the next PATH/PATHEXT candidate.
        }
    }
    throw new CodexSubagentError({
        stage: 'spawn',
        category: 'executable_not_found',
        message: `Codex executable not found: ${value}`
    });
}

interface ExecutableCommand {
    file: string;
    args: string[];
    windowsVerbatimArguments?: boolean;
}

/**
 * Builds the exact spawn file/args pair for the resolved Codex executable.
 *
 * appServerArgs is the complete app-server argument list (for example
 * ['app-server', '--listen', 'stdio://']) and is appended exactly once. Callers
 * must spawn with the returned args directly and must not append anything else.
 *
 * On Windows, .cmd/.bat shims cannot be executed with shell:false directly. They
 * must run through the command processor, but a naive cmd line both double-quotes
 * the already-quoted path and can never round-trip through Node's argument quoting
 * (Node quotes each argv entry again, producing the "double quoting" bug). We keep
 * shell:false, drive cmd.exe ourselves with /d /s /c, and build the single command
 * string with each token quoted exactly once. windowsVerbatimArguments:true tells
 * Node not to re-quote the command string, so the path stays single-quoted.
 */
export function executableCommand(executable: string, appServerArgs: string[]): ExecutableCommand {
    if (process.platform === 'win32' && ['.cmd', '.bat'].includes(path.extname(executable).toLowerCase())) {
        const commandLine = [executable, ...appServerArgs].map(quoteCmdArgument).join(' ');
        return {
            file: process.env.ComSpec ?? 'cmd.exe',
            args: ['/d', '/s', '/c', commandLine],
            windowsVerbatimArguments: true
        };
    }
    return { file: executable, args: [...appServerArgs] };
}

/**
 * Quotes a single cmd.exe argument exactly once. Values without spaces, quotes or
 * cmd metacharacters are left bare; otherwise they are wrapped in double quotes.
 * An embedded double quote is doubled so cmd.exe treats it literally.
 */
export function quoteCmdArgument(value: string): string {
    if (value !== '' && !/[\s"&|<>^()]/.test(value)) {
        return value;
    }
    return `"${value.replace(/"/g, '""')}"`;
}

function windowsExtensions(): string[] {
    return (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
        .split(';')
        .filter(Boolean)
        .map(extension => extension.toLowerCase());
}

function waitForExitOrDelay(run: ManagedRun, delayMs: number): Promise<void> {
    if (run.exited) {
        return Promise.resolve();
    }
    return new Promise(resolve => {
        const timer = setTimeout(resolve, Math.max(0, delayMs));
        timer.unref();
        run.child.once('exit', () => {
            clearTimeout(timer);
            resolve();
        });
    });
}

function taskkillTree(pid: number): Promise<void> {
    return new Promise(resolve => {
        const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
            shell: false,
            windowsHide: true,
            stdio: 'ignore'
        });
        killer.once('error', () => resolve());
        killer.once('exit', () => resolve());
    });
}
