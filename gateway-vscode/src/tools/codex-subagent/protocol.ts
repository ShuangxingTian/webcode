import type { ChildProcessWithoutNullStreams } from 'child_process';

import type { CodexContextFolder } from './context-folder';
import {
    CodexSubagentError,
    type CodexDiagnosticStage,
    type CodexProtocolResult,
    type JsonRpcResponse,
    type NormalizedCodexRequest
} from './types';

type PendingRequest = { stage: CodexDiagnosticStage; resolve: (value: unknown) => void; reject: (error: CodexSubagentError) => void };

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (error: CodexSubagentError) => void };

/** Human approval callback for Codex reverse requests; also cancels a run's parked approvals. */
export type CodexApprovalCallback = ((request: { method: string; params: unknown }) => Promise<boolean>) & {
    cancelRun?(runId: string): void;
};

export class JsonlLineParser {
    private buffer = '';

    push(chunk: string): unknown[] {
        this.buffer += chunk;
        const lines: unknown[] = [];
        let newline = this.buffer.indexOf('\n');
        while (newline >= 0) {
            const line = this.buffer.slice(0, newline).replace(/\r$/, '');
            this.buffer = this.buffer.slice(newline + 1);
            if (line.trim()) {
                lines.push(this.parse(line));
            }
            newline = this.buffer.indexOf('\n');
        }
        if (this.buffer.length > 4 * 1024 * 1024) {
            throw protocolError('A Codex JSONL event exceeded the 4 MiB limit.');
        }
        return lines;
    }

    end(): unknown[] {
        if (!this.buffer.trim()) {
            this.buffer = '';
            return [];
        }
        const line = this.buffer;
        this.buffer = '';
        return [this.parse(line)];
    }

    private parse(line: string): unknown {
        try {
            return JSON.parse(line) as unknown;
        } catch {
            throw protocolError('Codex emitted malformed JSONL.');
        }
    }
}

export class CodexProtocolClient {
    private readonly parser = new JsonlLineParser();
    private readonly pending = new Map<number, PendingRequest>();
    private readonly completion: Deferred<CodexProtocolResult>;
    private nextId = 1;
    private threadId = '';
    private turnId = '';
    private model = 'codex-cli-default';
    private settled = false;
    private started = false;

    constructor(
        private readonly child: ChildProcessWithoutNullStreams,
        private readonly folder: CodexContextFolder,
        private readonly approvalCallback?: CodexApprovalCallback
    ) {
        this.completion = deferred<CodexProtocolResult>();
        // The rejection is observed by run(); this prevents an early process exit
        // from becoming an unhandled rejection before initialization finishes.
        void this.completion.promise.catch(() => undefined);
    }

    async run(request: NormalizedCodexRequest): Promise<CodexProtocolResult> {
        if (this.started) {
            throw new Error('A Codex protocol client can only run one turn.');
        }
        this.started = true;
        this.attach();
        try {
            await this.request('initialize', {
                clientInfo: {
                    name: 'webcode-codex-subagent',
                    title: 'webcode Codex Subagent',
                    version: '1.0.0'
                },
                capabilities: { experimentalApi: true }
            }, 'initialize');
            this.notify('initialized', {});

            const thread = await this.request('thread/start', {
                cwd: request.cwd,
                model: request.model,
                approvalPolicy: request.allowAllPermissions ? 'never' : 'on-request',
                sandbox: request.sandbox,
                ephemeral: true
            }, 'thread_start');
            this.threadId = readThreadId(thread);
            this.model = readModel(thread) ?? request.model ?? this.model;

            const turn = await this.request('turn/start', {
                threadId: this.threadId,
                input: [{ type: 'text', text: request.prompt }]
            }, 'turn_start');
            this.turnId = readTurnId(turn);
            return await this.completion.promise;
        } catch (error) {
            this.settled = true;
            this.rejectPending(asCodexError(error, 'turn_execution'));
            throw error;
        }
    }

    interrupt(): void {
        if (!this.threadId || !this.turnId || this.settled) {
            return;
        }
        void this.request('turn/interrupt', {
            threadId: this.threadId,
            turnId: this.turnId
        }, 'turn_execution').catch(() => undefined);
    }

    private attach(): void {
        this.child.stdout.on('data', (chunk: Buffer | string) => {
            try {
                for (const message of this.parser.push(chunk.toString())) {
                    this.folder.record(message);
                    this.handleMessage(message);
                }
            } catch (error) {
                this.fail(asCodexError(error, 'turn_execution'));
            }
        });
        this.child.stdout.on('end', () => {
            try {
                for (const message of this.parser.end()) {
                    this.folder.record(message);
                    this.handleMessage(message);
                }
            } catch (error) {
                this.fail(asCodexError(error, 'turn_execution'));
            }
        });
        this.child.stderr.on('data', (chunk: Buffer | string) => {
            this.folder.stderr(chunk.toString());
        });
        this.child.once('error', error => {
            this.fail(new CodexSubagentError({
                stage: 'spawn',
                category: 'spawn_failed',
                message: `Codex process error: ${error.message}`
            }, { cause: error }));
        });
        this.child.once('exit', (code, signal) => {
            if (!this.settled) {
                this.fail(new CodexSubagentError({
                    stage: 'turn_execution',
                    category: 'process_exit',
                    message: `Codex exited before turn/completed (code=${String(code)}, signal=${String(signal)}).`
                }));
            }
        });
    }

    private handleMessage(message: unknown): void {
        if (!isRecord(message)) {
            this.fail(protocolError('Codex emitted a non-object JSON-RPC message.'));
            return;
        }
        if (typeof message.id === 'number' && typeof message.method !== 'string') {
            this.handleResponse(message as unknown as JsonRpcResponse);
            return;
        }
        if (typeof message.method !== 'string') {
            return;
        }
        if (typeof message.id === 'string' || typeof message.id === 'number') {
            this.handleServerRequest(message.id, message.method, message.params);
            return;
        }
        const params = isRecord(message.params) ? message.params : {};
        if (message.method === 'turn/completed') {
            this.completeTurn(params);
            return;
        }
        if (message.method === 'turn/failed' || message.method === 'error') {
            this.failTurn(params);
        }
    }

    private completeTurn(params: Record<string, unknown>): void {
        const turn = isRecord(params.turn) ? params.turn : params;
        const status = typeof turn.status === 'string' ? turn.status : 'completed';
        if (status !== 'completed') {
            const detail = isRecord(turn.error) && typeof turn.error.message === 'string'
                ? `: ${turn.error.message}`
                : '';
            this.fail(new CodexSubagentError({
                stage: 'turn_execution',
                category: 'turn_failed',
                message: `Codex turn finished with status ${status}${detail}`
            }));
            return;
        }
        this.model = readModel(params) ?? this.model;
        this.settled = true;
        this.completion.resolve({
            model: this.model,
            finalAnswer: this.folder.getFinalAnswer(Number.MAX_SAFE_INTEGER).text
        });
    }

    private failTurn(params: Record<string, unknown>): void {
        const detail = readErrorMessage(params);
        this.fail(new CodexSubagentError({
            stage: 'turn_execution',
            category: 'turn_failed',
            message: detail ? `Codex turn failed: ${detail}` : 'Codex turn failed.'
        }));
    }

    private handleResponse(response: JsonRpcResponse): void {
        if (typeof response.id !== 'number') {
            return;
        }
        const pending = this.pending.get(response.id);
        if (!pending) {
            return;
        }
        this.pending.delete(response.id);
        if (response.error) {
            pending.reject(new CodexSubagentError({
                stage: pending.stage,
                category: 'protocol_error',
                message: `Codex ${pending.stage} failed: ${response.error.message}`
            }));
        } else {
            pending.resolve(response.result);
        }
    }

    private handleServerRequest(id: string | number, method: string, params: unknown): void {
        if (method.endsWith('/requestApproval')) {
            void this.handleApprovalRequest(id, method, params);
            return;
        }
        if (method === 'item/tool/requestUserInput') {
            this.send({
                jsonrpc: '2.0',
                id,
                error: { code: -32000, message: 'User input is unavailable in unattended subagents.' }
            });
            this.folder.record({ webcode: 'declinedUserInput', method });
            return;
        }
        this.send({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: 'Unsupported unattended Codex server request.' }
        });
        this.fail(new CodexSubagentError({
            stage: 'turn_execution',
            category: 'server_request',
            message: `Codex requested unsupported unattended operation: ${method}`
        }));
    }

    private async handleApprovalRequest(id: string | number, method: string, params: unknown): Promise<void> {
        // Without a callback (or after the turn settled) the safe default is to
        // decline rather than silently auto-approve.
        if (!this.approvalCallback || this.settled) {
            this.send({ jsonrpc: '2.0', id, result: { decision: 'decline' } });
            this.folder.record({ webcode: 'declinedApproval', method });
            return;
        }
        let approved: boolean;
        try {
            approved = await this.approvalCallback({ method, params });
        } catch {
            approved = false;
        }
        this.folder.record({ webcode: approved ? 'approvedApproval' : 'declinedApproval', method });
        if (this.settled) {
            return;
        }
        this.send({ jsonrpc: '2.0', id, result: { decision: approved ? 'accept' : 'decline' } });
    }

    private request(
        method: string,
        params: unknown,
        stage: CodexDiagnosticStage
    ): Promise<unknown> {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { stage, resolve, reject });
            try {
                this.send({ jsonrpc: '2.0', id, method, params });
            } catch (error) {
                this.pending.delete(id);
                reject(new CodexSubagentError({
                    stage,
                    category: 'protocol_error',
                    message: `Unable to send Codex ${method}: ${errorMessage(error)}`
                }, { cause: error }));
            }
        });
    }

    private notify(method: string, params: unknown): void {
        this.send({ jsonrpc: '2.0', method, params });
    }

    private send(message: Record<string, unknown>): void {
        if (!this.child.stdin.writable) {
            throw new Error('Codex stdin is closed.');
        }
        this.child.stdin.write(JSON.stringify(message) + '\n');
    }

    private fail(error: CodexSubagentError): void {
        if (this.settled) {
            return;
        }
        this.settled = true;
        this.rejectPending(error);
        this.completion.reject(error);
    }

    private rejectPending(error: CodexSubagentError): void {
        for (const pending of this.pending.values()) {
            pending.reject(error);
        }
        this.pending.clear();
    }
}

function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (error: CodexSubagentError) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function readThreadId(result: unknown): string {
    const thread = isRecord(result) && isRecord(result.thread) ? result.thread : undefined;
    if (thread && typeof thread.id === 'string') {
        return thread.id;
    }
    throw new CodexSubagentError({
        stage: 'thread_start',
        category: 'protocol_error',
        message: 'Codex thread/start did not return thread.id.'
    });
}

function readTurnId(result: unknown): string {
    const turn = isRecord(result) && isRecord(result.turn) ? result.turn : undefined;
    if (turn && typeof turn.id === 'string') {
        return turn.id;
    }
    throw new CodexSubagentError({
        stage: 'turn_start',
        category: 'protocol_error',
        message: 'Codex turn/start did not return turn.id.'
    });
}

function readModel(value: unknown): string | undefined {
    if (!isRecord(value)) {
        return undefined;
    }
    if (typeof value.model === 'string' && value.model) {
        return value.model;
    }
    for (const key of ['thread', 'turn']) {
        const nested = value[key];
        if (isRecord(nested) && typeof nested.model === 'string' && nested.model) {
            return nested.model;
        }
    }
    return undefined;
}

function readErrorMessage(value: unknown): string | undefined {
    if (!isRecord(value)) {
        return undefined;
    }
    if (typeof value.message === 'string') {
        return value.message;
    }
    if (isRecord(value.error) && typeof value.error.message === 'string') {
        return value.error.message;
    }
    if (isRecord(value.turn) && isRecord(value.turn.error) && typeof value.turn.error.message === 'string') {
        return value.turn.error.message;
    }
    return undefined;
}

function asCodexError(error: unknown, stage: CodexDiagnosticStage): CodexSubagentError {
    if (error instanceof CodexSubagentError) {
        return error;
    }
    return new CodexSubagentError({
        stage,
        category: 'internal',
        message: errorMessage(error)
    }, { cause: error });
}

function protocolError(message: string): CodexSubagentError {
    return new CodexSubagentError({
        stage: 'turn_execution',
        category: 'protocol_error',
        message
    });
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}
