import { randomUUID } from 'crypto';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import { jsonResult } from '../result';
import type { LocalTool, ToolExecutionContext } from '../types';
import { foldFinalAnswer } from './context-folder';
import { CodexApprovalManager, type CodexApprovalPending } from './approval-manager';
import { CodexProcessManager } from './process-manager';
import {
    CodexSubagentError, type CodexBatchResult, type CodexSubagentDiagnostic as CodexDiagnostic,
    type CodexSandbox, type CodexSubagentBatchRequest, type CodexSubagentConfig,
    type CodexSubagentRequest, type CodexSubagentResult, type CodexSubagentStatus,
    type CodexSubagentTask, type CodexWorkspaceResult
} from './types';
import { CodexWorktreeManager, type CodexWorkspaceLease } from './worktree-manager';

const MAX_BATCH_TASKS = 4;
const MAX_TIMEOUT_MS = 3_600_000;

type Runtime = {
    output: vscode.OutputChannel;
    processes: CodexProcessManager;
    worktrees: CodexWorktreeManager;
    approvals: CodexApprovalManager;
};

let runtime: Runtime | undefined;

const sandboxSchema = { type: 'string', enum: ['read-only', 'workspace-write'] };
const taskProperties = {
    prompt: { type: 'string', description: 'Complete self-contained task and acceptance criteria.' },
    model: { type: 'string', description: 'Optional Magpie/Codex model ID override.' },
    sandbox: sandboxSchema,
    subdir: { type: 'string', description: 'Workspace-relative subdirectory using / separators.' },
    writeScopes: { type: 'array', items: { type: 'string' }, description: 'Optional workspace-relative write scopes for parallel runs.' },
    timeoutMs: { type: 'number', minimum: 1000, maximum: MAX_TIMEOUT_MS },
    isolateWorktree: { type: 'boolean', description: 'Force an isolated Git worktree for workspace-write.' }
};

export const codexSubagentTool: LocalTool = {
    definition: {
        name: 'codex_subagent',
        description: 'Synchronously delegate one self-contained task to a host Codex CLI subagent and return only its terminal result.',
        inputSchema: {
            type: 'object',
            properties: taskProperties,
            required: ['prompt'],
            additionalProperties: false
        },
        annotations: { readOnlyHint: false }
    },
    serverId: 'internal',
    async execute(args, context) {
        const result = await executeSingle(args as Partial<CodexSubagentRequest>, context);
        return jsonResult(result, result.status !== 'completed');
    }
};

export const codexSubagentBatchTool: LocalTool = {
    definition: {
        name: 'codex_subagent_batch',
        description: 'Run up to four Codex subagents with bounded concurrency and return one aggregate result after all tasks settle.',
        inputSchema: {
            type: 'object',
            properties: {
                tasks: {
                    type: 'array',
                    minItems: 1,
                    maxItems: MAX_BATCH_TASKS,
                    items: {
                        type: 'object',
                        properties: { id: { type: 'string' }, ...taskProperties },
                        required: ['id', 'prompt'],
                        additionalProperties: false
                    }
                },
                maxConcurrency: { type: 'number', minimum: 1, maximum: MAX_BATCH_TASKS },
                timeoutMs: { type: 'number', minimum: 1000, maximum: MAX_TIMEOUT_MS }
            },
            required: ['tasks'],
            additionalProperties: false
        },
        annotations: { readOnlyHint: false }
    },
    serverId: 'internal',
    async execute(args, context) {
        try {
            const request = validateBatch(args);
            const config = readConfig();
            ensureEnabled(config, context);
            config.maxConcurrency = request.maxConcurrency ?? config.maxConcurrency;
            const settled = await Promise.allSettled(request.tasks.map(task => executeTask(task, {
                context, config, batch: request.tasks.length > 1, batchTimeoutMs: request.timeoutMs, id: task.id, runId: randomUUID()
            })));
            const results = settled.map((entry, index) => entry.status === 'fulfilled'
                ? entry.value
                : failureResult(request.tasks[index].id, errorDiagnostic(entry.reason), { mode: 'shared' }));
            const status = aggregateStatus(results);
            const batch: CodexBatchResult = { status, results };
            return jsonResult(batch, status !== 'completed');
        } catch (error) {
            return jsonResult({ status: 'failed', results: [], diagnostics: errorDiagnostic(error) }, true);
        }
    }
};

async function executeSingle(args: Partial<CodexSubagentRequest>, context: ToolExecutionContext): Promise<CodexSubagentResult> {
    try {
        const request = validateSingle(args);
        const config = readConfig();
        ensureEnabled(config, context);
        return await executeTask(request, {
            context, config, batch: false, batchTimeoutMs: undefined, id: randomUUID(), runId: randomUUID()
        });
    } catch (error) {
        return failureResult(undefined, errorDiagnostic(error), { mode: 'shared' });
    }
}

interface TaskExecutionOptions {
    context: ToolExecutionContext;
    config: CodexSubagentConfig;
    batch: boolean;
    batchTimeoutMs: number | undefined;
    id: string;
    runId: string;
}

async function executeTask(request: CodexSubagentRequest, options: TaskExecutionOptions): Promise<CodexSubagentResult> {
    const { context, config, id, runId } = options;
    let lease: CodexWorkspaceLease | undefined;
    let workspace: CodexWorkspaceResult = { mode: 'shared' };
    let failure: unknown;
    const requestedModel = request.model ?? config.defaultModel;
    const settings = resolveTaskSettings(request, options);
    let model = requestedModel ?? 'codex-cli-default';
    let finalAnswer = '';
    let reportPath: string | undefined;
    try {
        const root = requireWorkspace(context);
        const current = getRuntime(context);
        lease = await current.worktrees.prepare({
            workspaceRoot: root, runId, sandbox: settings.workspaceSandbox, isolate: settings.isolate,
            subdir: request.subdir, writeScopes: request.writeScopes,
            worktreeBaseDir: config.worktreeBaseDir, autoCleanupCleanWorktree: config.autoCleanupCleanWorktree
        });
        workspace = lease.workspace;
        const allowAll = settings.protocolSandbox === 'danger-full-access';
        const approvals = current.approvals;
        const approvalCallback = Object.assign(
            (req: { method: string; params: unknown }) => approvals.request({
                runId, parentCallId: context.internalCallId, method: req.method, params: req.params
            }, allowAll),
            { cancelRun: (targetId: string) => approvals.cancelRun(targetId) }
        );
        const result = await current.processes.run({
            runId, allowAllPermissions: allowAll, parentCallId: context.internalCallId,
            prompt: request.prompt, model: requestedModel ?? undefined,
            sandbox: settings.protocolSandbox, cwd: lease.cwd, timeoutMs: settings.timeoutMs
        }, config, current.output, approvalCallback);
        model = result.model;
        const folded = await foldFinalAnswer(result.finalAnswer, root, runId);
        finalAnswer = folded.text;
        reportPath = folded.reportPath;
    } catch (error) {
        failure = error;
    } finally {
        if (lease) {
            try {
                workspace = { ...await lease.finish(), reportPath };
            } catch (error) {
                failure ??= error;
            }
        }
    }
    if (failure) {
        return failureResult(id, errorDiagnostic(failure), workspace, model);
    }
    return { id, status: 'completed', model, finalAnswer, workspace };
}

function resolveTaskSettings(request: CodexSubagentRequest, options: TaskExecutionOptions): {
    workspaceSandbox: CodexSandbox;
    protocolSandbox: CodexSandbox | 'danger-full-access';
    isolate: boolean;
    timeoutMs: number;
} {
    const sandbox = request.sandbox ?? options.config.defaultSandbox;
    const allowAll = options.config.allowAllPermissions || options.context.allowAllPermissions === true;
    const canWrite = sandbox === 'workspace-write';
    return {
        workspaceSandbox: sandbox,
        protocolSandbox: allowAll && canWrite ? 'danger-full-access' : sandbox,
        isolate: canWrite && (request.isolateWorktree ?? options.batch),
        timeoutMs: request.timeoutMs ?? options.batchTimeoutMs ?? options.config.defaultTimeoutMs
    };
}

export async function terminateAllCodexSubagents(): Promise<void> {
    if (runtime) {
        runtime.approvals.cancelAll();
        await runtime.processes.disposeAll(readConfig().disposeGraceMs);
    }
}

export async function disposeAllCodexSubagents(): Promise<void> {
    const current = runtime;
    runtime = undefined;
    if (current) {
        current.approvals.cancelAll();
        await current.processes.disposeAll(readConfig().disposeGraceMs);
        current.output.dispose();
    }
}

/** Pending reverse-approval requests, for the HTTP route registered by the host. */
export function listCodexApprovals(): CodexApprovalPending[] {
    return runtime ? runtime.approvals.list() : [];
}

/**
 * Approve or deny one pending request. Returns false when no runtime exists or
 * the id is unknown (already settled or cancelled).
 */
export function resolveCodexApproval(id: string, approved: boolean): boolean {
    return runtime ? runtime.approvals.resolve(id, approved) : false;
}

export async function cleanupCodexWorktrees(workspaceRoot: string): Promise<string[]> {
    const worktrees = runtime?.worktrees ?? new CodexWorktreeManager();
    return worktrees.cleanup(workspaceRoot);
}

function getRuntime(context: ToolExecutionContext): Runtime {
    if (!runtime) {
        runtime = {
            output: vscode.window.createOutputChannel('webcode Codex Subagent'),
            processes: new CodexProcessManager(), worktrees: new CodexWorktreeManager(), approvals: new CodexApprovalManager()
        };
        context.outputChannel.appendLine('Codex subagent runtime initialized.');
    }
    return runtime;
}

function readConfig(): CodexSubagentConfig {
    const config = vscode.workspace.getConfiguration('webcodeGateway.codexSubagent');
    return {
        enabled: config.get<boolean>('enabled', true),
        executable: config.get<string>('executable', 'codex'),
        defaultModel: config.get<string>('defaultModel', '').trim(),
        defaultSandbox: config.get<CodexSandbox>('defaultSandbox', 'read-only'),
        allowAllPermissions: config.get<boolean>('allowAllPermissions', false),
        maxConcurrency: boundedInteger(config.get<number>('maxConcurrency', 3), 1, MAX_BATCH_TASKS, 3),
        defaultTimeoutMs: boundedInteger(config.get<number>('defaultTimeoutSeconds', 300), 1, 3600, 300) * 1000,
        disposeGraceMs: boundedInteger(config.get<number>('disposeGraceSeconds', 3), 0, 60, 3) * 1000,
        worktreeBaseDir: config.get<string>('worktreeBaseDir', '').trim(),
        autoCleanupCleanWorktree: config.get<boolean>('autoCleanupCleanWorktree', true),
        extraEnv: config.get<Record<string, string>>('extraEnv', {})
    };
}

function ensureEnabled(config: CodexSubagentConfig, context: ToolExecutionContext): void {
    if (!config.enabled) {
        throw new CodexSubagentError({ stage: 'configuration', category: 'disabled', message: 'Codex subagents are disabled in VS Code settings.' });
    }
    requireWorkspace(context);
    if (!config.worktreeBaseDir) {
        config.worktreeBaseDir = path.join(os.tmpdir(), 'webcode-codex-worktrees');
    }
}

function requireWorkspace(context: ToolExecutionContext): string {
    if (!context.workspaceRoot) {
        throw new CodexSubagentError({ stage: 'configuration', category: 'invalid_input', message: 'Codex subagents require an open VS Code workspace.' });
    }
    return context.workspaceRoot;
}

function validateSingle(args: Partial<CodexSubagentRequest>): CodexSubagentRequest {
    if (!args || typeof args.prompt !== 'string' || !args.prompt.trim()) {
        throw invalidInput('prompt must be a non-empty string.');
    }
    return {
        prompt: args.prompt,
        model: optionalString(args.model),
        sandbox: optionalSandbox(args.sandbox),
        subdir: optionalString(args.subdir),
        writeScopes: optionalStringArray(args.writeScopes),
        timeoutMs: optionalTimeout(args.timeoutMs),
        isolateWorktree: optionalBoolean(args.isolateWorktree)
    };
}

function validateBatch(args: Record<string, unknown>): CodexSubagentBatchRequest {
    if (!Array.isArray(args.tasks) || args.tasks.length < 1 || args.tasks.length > MAX_BATCH_TASKS) {
        throw invalidInput(`tasks must contain 1-${MAX_BATCH_TASKS} entries.`);
    }
    const ids = new Set<string>();
    const tasks = args.tasks.map(value => {
        if (!value || typeof value !== 'object') { throw invalidInput('Each task must be an object.'); }
        const task = value as CodexSubagentTask;
        const base = validateSingle(task);
        if (typeof task.id !== 'string' || !task.id.trim() || ids.has(task.id)) {
            throw invalidInput('Task IDs must be non-empty and unique.');
        }
        ids.add(task.id);
        return { ...base, id: task.id };
    });
    return {
        tasks,
        maxConcurrency: args.maxConcurrency === undefined ? undefined : boundedInteger(args.maxConcurrency, 1, MAX_BATCH_TASKS, 3),
        timeoutMs: optionalTimeout(args.timeoutMs)
    };
}

function optionalString(value: unknown): string | undefined {
    if (value === undefined) { return undefined; }
    if (typeof value !== 'string') { throw invalidInput('Expected a string value.'); }
    const normalized = value.trim();
    return normalized ? normalized : undefined;
}

function optionalStringArray(value: unknown): string[] | undefined {
    if (value === undefined) { return undefined; }
    if (!Array.isArray(value)) { throw invalidInput('writeScopes must be an array of strings.'); }
    const items = value.map(entry => {
        if (typeof entry !== 'string' || !entry.trim()) { throw invalidInput('writeScopes entries must be non-empty strings.'); }
        return entry.trim();
    });
    return items.length > 0 ? items : undefined;
}

function optionalSandbox(value: unknown): CodexSandbox | undefined {
    if (value === undefined) { return undefined; }
    if (value !== 'read-only' && value !== 'workspace-write') { throw invalidInput('sandbox must be read-only or workspace-write.'); }
    return value;
}

function optionalTimeout(value: unknown): number | undefined {
    return value === undefined ? undefined : boundedInteger(value, 1000, MAX_TIMEOUT_MS, 300000);
}

function optionalBoolean(value: unknown): boolean | undefined {
    if (value !== undefined && typeof value !== 'boolean') { throw invalidInput('isolateWorktree must be boolean.'); }
    return value;
}

function boundedInteger(value: unknown, min: number, max: number, fallback: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        if (value === undefined) { return fallback; }
        throw invalidInput(`Expected a number between ${min} and ${max}.`);
    }
    return Math.min(max, Math.max(min, Math.floor(value)));
}

function invalidInput(message: string): CodexSubagentError {
    return new CodexSubagentError({ stage: 'configuration', category: 'invalid_input', message });
}

function errorDiagnostic(error: unknown): CodexDiagnostic {
    if (error instanceof CodexSubagentError) { return error.diagnostic; }
    const message = error instanceof Error ? error.message : String(error);
    return {
        stage: message.includes('subdir') ? 'worktree' : 'turn_execution',
        category: message.includes('subdir') ? 'path_outside_workspace' : 'internal',
        message
    };
}

function failureResult(
    id: string | undefined, diagnostic: CodexDiagnostic, workspace: CodexWorkspaceResult, model = 'codex-cli-default'
): CodexSubagentResult {
    const status = diagnostic.category === 'timeout' ? 'timeout' : diagnostic.category === 'cancelled' ? 'cancelled' : 'failed';
    return { id, status, model, finalAnswer: '', workspace, diagnostics: diagnostic };
}

function aggregateStatus(results: CodexSubagentResult[]): CodexSubagentStatus {
    if (results.every(result => result.status === 'completed')) { return 'completed'; }
    if (results.every(result => result.status === 'cancelled')) { return 'cancelled'; }
    if (results.every(result => result.status === 'timeout')) { return 'timeout'; }
    return 'failed';
}
