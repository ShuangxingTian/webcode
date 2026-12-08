export type CodexSandbox = 'read-only' | 'workspace-write';
type CodexProtocolSandbox = CodexSandbox | 'danger-full-access';

export type CodexSubagentStatus = 'completed' | 'failed' | 'timeout' | 'cancelled';

export type CodexDiagnosticStage =
    | 'configuration'
    | 'worktree'
    | 'spawn'
    | 'initialize'
    | 'thread_start'
    | 'turn_start'
    | 'turn_execution'
    | 'dispose';

type CodexDiagnosticCategory =
    | 'invalid_input'
    | 'disabled'
    | 'not_git'
    | 'path_outside_workspace'
    | 'executable_not_found'
    | 'spawn_failed'
    | 'protocol_error'
    | 'server_request'
    | 'process_exit'
    | 'turn_failed'
    | 'timeout'
    | 'cancelled'
    | 'internal';

export interface CodexSubagentDiagnostic {
    stage: CodexDiagnosticStage;
    category: CodexDiagnosticCategory;
    message: string;
}

export interface CodexSubagentRequest {
    prompt: string;
    model?: string;
    sandbox?: CodexSandbox;
    subdir?: string;
    writeScopes?: string[];
    timeoutMs?: number;
    isolateWorktree?: boolean;
}

export interface CodexSubagentTask extends CodexSubagentRequest {
    id: string;
}

export interface CodexSubagentBatchRequest {
    tasks: CodexSubagentTask[];
    maxConcurrency?: number;
    timeoutMs?: number;
}

export interface CodexSubagentConfig {
    enabled: boolean;
    executable: string;
    defaultModel: string;
    defaultSandbox: CodexSandbox;
    allowAllPermissions: boolean;
    maxConcurrency: number;
    defaultTimeoutMs: number;
    disposeGraceMs: number;
    worktreeBaseDir: string;
    autoCleanupCleanWorktree: boolean;
    extraEnv: Record<string, string>;
}

export interface CodexWorkspaceResult {
    mode: 'shared' | 'worktree';
    branch?: string;
    worktreePath?: string;
    changedFiles?: string[];
    diffStat?: string;
    reportPath?: string;
}

export interface CodexSubagentResult {
    id?: string;
    status: CodexSubagentStatus;
    model: string;
    finalAnswer: string;
    workspace: CodexWorkspaceResult;
    diagnostics?: CodexSubagentDiagnostic;
}

export interface CodexBatchResult {
    status: CodexSubagentStatus;
    results: CodexSubagentResult[];
}

export interface NormalizedCodexRequest {
    runId: string;
    allowAllPermissions?: boolean;
    parentCallId?: string;
    prompt: string;
    model?: string;
    sandbox: CodexProtocolSandbox;
    cwd: string;
    timeoutMs: number;
}

export interface CodexProtocolResult {
    model: string;
    finalAnswer: string;
}

export interface JsonRpcResponse {
    jsonrpc?: '2.0';
    id: number | string;
    result?: unknown;
    error?: {
        code: number;
        message: string;
        data?: unknown;
    };
}

export class CodexSubagentError extends Error {
    constructor(
        public readonly diagnostic: CodexSubagentDiagnostic,
        options?: { cause?: unknown }
    ) {
        super(diagnostic.message, options);
        this.name = 'CodexSubagentError';
    }
}
