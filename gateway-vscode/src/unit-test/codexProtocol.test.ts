/* eslint-disable max-lines -- Protocol integration tests intentionally share one fake-child harness. */
import * as assert from 'assert';
import { EventEmitter } from 'events';
import { PassThrough, Writable, type Writable as NodeWritable } from 'stream';
import type { ChildProcessWithoutNullStreams } from 'child_process';

import { JsonlLineParser, CodexProtocolClient, type CodexApprovalCallback } from '../tools/codex-subagent/protocol';
import { CodexContextFolder, DEFAULT_FINAL_ANSWER_MAX_CHARS } from '../tools/codex-subagent/context-folder';
import { CodexSubagentError, type NormalizedCodexRequest } from '../tools/codex-subagent/types';

// ---------------------------------------------------------------------------
// Fake child process: EventEmitter + PassThrough(stdout/stderr) + Writable(stdin).
// No real Codex process is ever spawned.
// ---------------------------------------------------------------------------

interface FakeChild {
    child: ChildProcessWithoutNullStreams;
    stdout: PassThrough;
    stderr: PassThrough;
    /** Every JSON object written to stdin, parsed back. */
    written: Record<string, unknown>[];
    /** Raw text written to stdin (kept so partial framing is observable). */
    raw: string[];
    /** Emit stdout data. */
    out(chunk: string): void;
    /** Emit stderr data. */
    err(chunk: string): void;
    /** Signal stdout EOF (end of stream). */
    endStdout(): void;
    /** Simulate the process exiting. */
    exit(code: number | null, signal?: NodeJS.Signals | null): void;
    /** Simulate a spawn-level process error. */
    emitError(error: Error): void;
}

function createFakeChild(closeStdin = false): FakeChild {
    const emitter = new EventEmitter();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const written: Record<string, unknown>[] = [];
    const raw: string[] = [];

    const stdin = new Writable({
        write(chunk: Buffer | string, _encoding, callback) {
            const text = typeof chunk === 'string' ? chunk : chunk.toString();
            raw.push(text);
            for (const line of text.split('\n')) {
                if (!line.trim()) {
                    continue;
                }
                written.push(JSON.parse(line) as Record<string, unknown>);
            }
            callback();
        },
    });

    if (closeStdin) {
        stdin.end();
    }

    // Minimal surface used by CodexProtocolClient: on/once/emit plus the three
    // stdio streams. EventEmitter supplies on/once/emit/removeListener.
    const child = emitter as unknown as ChildProcessWithoutNullStreams;
    (child as unknown as { stdout: PassThrough }).stdout = stdout;
    (child as unknown as { stderr: PassThrough }).stderr = stderr;
    (child as unknown as { stdin: NodeWritable }).stdin = stdin;

    return {
        child,
        stdout,
        stderr,
        written,
        raw,
        out(chunk: string): void {
            stdout.write(chunk);
        },
        err(chunk: string): void {
            stderr.write(chunk);
        },
        endStdout(): void {
            stdout.end();
        },
        exit(code: number | null, signal: NodeJS.Signals | null = null): void {
            emitter.emit('exit', code, signal);
        },
        emitError(error: Error): void {
            emitter.emit('error', error);
        },
    };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface Sink {
    appendLine(value: string): void;
    lines: string[];
}

function createSink(): Sink {
    const lines: string[] = [];
    return {
        lines,
        appendLine(value: string): void {
            lines.push(value);
        },
    };
}

function makeClient(
    fake: FakeChild,
    sink: Sink = createSink(),
    approvalCallback?: CodexApprovalCallback,
): { client: CodexProtocolClient; folder: CodexContextFolder; sink: Sink } {
    const folder = new CodexContextFolder(sink);
    const client = new CodexProtocolClient(fake.child, folder, approvalCallback);
    return { client, folder, sink };
}

/** A NormalizedCodexRequest with sane defaults. */
function makeRequest(overrides: Partial<NormalizedCodexRequest> = {}): NormalizedCodexRequest {
    return {
        runId: 'run-1',
        prompt: 'hello codex',
        model: 'codex-test-model',
        sandbox: 'workspace-write',
        cwd: 'C:/work',
        timeoutMs: 30_000,
        ...overrides,
    };
}

function line(value: unknown): string {
    return JSON.stringify(value) + '\n';
}

/** Wait for a macrotask so stream writes propagate through 'data' handlers. */
function tick(): Promise<void> {
    return new Promise(resolve => setImmediate(resolve));
}

/**
 * Drive the client through the happy-path handshake up to (but not including)
 * turn/completed. Returns once turn/start has been answered so the client is
 * waiting on the completion promise.
 */
async function driveHandshake(fake: FakeChild, result: { promise: Promise<unknown> }): Promise<void> {
    // initialize request -> respond
    await tick();
    const initReq = fake.written.find(m => m.method === 'initialize');
    assert.ok(initReq, 'client should send initialize');
    fake.out(line({ jsonrpc: '2.0', id: initReq.id, result: { userAgent: 'codex-test' } }));

    await tick();
    const threadReq = fake.written.find(m => m.method === 'thread/start');
    assert.ok(threadReq, 'client should send thread/start after initialize');
    fake.out(line({ jsonrpc: '2.0', id: threadReq.id, result: { thread: { id: 'thread-1', model: 'codex-thread-model' } } }));

    await tick();
    const turnReq = fake.written.find(m => m.method === 'turn/start');
    assert.ok(turnReq, 'client should send turn/start after thread/start');
    fake.out(line({ jsonrpc: '2.0', id: turnReq.id, result: { turn: { id: 'turn-1' } } }));

    // Leave the turn outstanding; caller completes it.
    void result;
}

// ---------------------------------------------------------------------------
// JsonlLineParser: arbitrary fragmentation, CRLF, EOF, malformed JSON.
// ---------------------------------------------------------------------------

suite('JsonlLineParser', () => {
    test('reassembles a value split across arbitrary chunks', () => {
        const parser = new JsonlLineParser();
        const payload = JSON.stringify({ method: 'item/completed', params: { n: 1 } }) + '\n';
        const collected: unknown[] = [];
        // Feed one character at a time to prove arbitrary fragmentation.
        for (const ch of payload) {
            collected.push(...parser.push(ch));
        }
        assert.strictEqual(collected.length, 1);
        assert.deepStrictEqual(collected[0], { method: 'item/completed', params: { n: 1 } });
        assert.deepStrictEqual(parser.end(), []);
    });

    test('parses multiple newline-delimited values delivered in one chunk', () => {
        const parser = new JsonlLineParser();
        const chunk = line({ a: 1 }) + line({ b: 2 }) + line({ c: 3 });
        assert.deepStrictEqual(parser.push(chunk), [{ a: 1 }, { b: 2 }, { c: 3 }]);
    });

    test('tolerates CRLF line endings and blank lines', () => {
        const parser = new JsonlLineParser();
        const chunk = '{"a":1}\r\n\n{"b":2}\r\n';
        assert.deepStrictEqual(parser.push(chunk), [{ a: 1 }, { b: 2 }]);
    });

    test('flushes a trailing value without a newline on end()', () => {
        const parser = new JsonlLineParser();
        assert.deepStrictEqual(parser.push('{"tail":true}'), []);
        assert.deepStrictEqual(parser.end(), [{ tail: true }]);
    });

    test('end() returns nothing for an empty buffer', () => {
        const parser = new JsonlLineParser();
        assert.deepStrictEqual(parser.push(''), []);
        assert.deepStrictEqual(parser.end(), []);
        assert.deepStrictEqual(parser.end(), []);
    });

    test('throws a protocol error on malformed JSON', () => {
        const parser = new JsonlLineParser();
        assert.throws(
            () => parser.push('{not json}\n'),
            (error: unknown) =>
                error instanceof CodexSubagentError &&
                error.diagnostic.category === 'protocol_error'
        );
    });

    test('throws when a single buffered line exceeds the 4 MiB cap', () => {
        const parser = new JsonlLineParser();
        // 4 MiB + 1 without any newline triggers the size guard.
        const huge = 'x'.repeat(4 * 1024 * 1024 + 1);
        assert.throws(
            () => parser.push(huge),
            (error: unknown) =>
                error instanceof CodexSubagentError &&
                error.diagnostic.message.includes('4 MiB')
        );
    });
});

// ---------------------------------------------------------------------------
// CodexProtocolClient: happy path, final answer, exit, fail-loud, approval.
// ---------------------------------------------------------------------------

suite('CodexProtocolClient', () => {
    test('runs initialize -> thread/start -> turn/start -> turn/completed and returns the final answer', async () => {
        const fake = createFakeChild();
        const { client, sink } = makeClient(fake);

        const promise = client.run(makeRequest());
        await driveHandshake(fake, { promise });

        // Client should have sent the initialized notification after initialize ack.
        assert.ok(fake.written.some(m => m.method === 'initialized'), 'client should send initialized notification');

        // Stream an agent message, then complete the turn.
        fake.out(line({ method: 'item/completed', params: { item: { type: 'agentMessage', text: 'the answer', phase: 'final' } } }));
        fake.out(line({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed', model: 'codex-final-model' } } }));

        const result = await promise;
        assert.strictEqual(result.finalAnswer, 'the answer');
        assert.strictEqual(result.model, 'codex-final-model');
        assert.ok(sink.lines.some(l => l.includes('[event]')), 'folder should record raw events');
    });

    test('sends thread/start with the request cwd/model/sandbox', async () => {
        const fake = createFakeChild();
        const { client } = makeClient(fake);
        const promise = client.run(makeRequest({ cwd: 'D:/project', model: 'm-1', sandbox: 'read-only' }));
        await driveHandshake(fake, { promise });

        const threadReq = fake.written.find(m => m.method === 'thread/start')!;
        const params = threadReq.params as Record<string, unknown>;
        assert.strictEqual(params.cwd, 'D:/project');
        assert.strictEqual(params.model, 'm-1');
        assert.strictEqual(params.sandbox, 'read-only');
        assert.strictEqual(params.approvalPolicy, 'on-request');
        assert.strictEqual(params.ephemeral, true);

        // Settle the outstanding turn so the run() promise resolves.
        fake.out(line({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } }));
        await promise;
    });

    test('passes danger-full-access with approvalPolicy never when full access is enabled', async () => {
        const fake = createFakeChild();
        const { client } = makeClient(fake);
        const promise = client.run(makeRequest({ sandbox: 'danger-full-access', allowAllPermissions: true }));
        await driveHandshake(fake, { promise });
        const threadReq = fake.written.find(m => m.method === 'thread/start');
        assert.ok(threadReq);
        const params = threadReq.params as Record<string, unknown>;
        assert.strictEqual(params.sandbox, 'danger-full-access');
        assert.strictEqual(params.approvalPolicy, 'never');
        fake.out(line({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } }));
        await promise;
    });

    test('rejects with a turn_failed error when turn/completed reports a non-completed status', async () => {
        const fake = createFakeChild();
        const { client } = makeClient(fake);
        const promise = client.run(makeRequest());
        await driveHandshake(fake, { promise });

        fake.out(line({ method: 'turn/completed', params: { turn: { status: 'failed', error: { message: 'kaboom' } } } }));

        await assert.rejects(promise, (error: unknown) => {
            assert.ok(error instanceof CodexSubagentError);
            assert.strictEqual(error.diagnostic.category, 'turn_failed');
            assert.ok(error.diagnostic.message.includes('failed'));
            assert.ok(error.diagnostic.message.includes('kaboom'));
            return true;
        });
    });

    test('rejects with process_exit when the child exits before turn/completed', async () => {
        const fake = createFakeChild();
        const { client } = makeClient(fake);
        const promise = client.run(makeRequest());
        await driveHandshake(fake, { promise });

        fake.exit(2, null);

        await assert.rejects(promise, (error: unknown) => {
            assert.ok(error instanceof CodexSubagentError);
            assert.strictEqual(error.diagnostic.category, 'process_exit');
            assert.ok(error.diagnostic.message.includes('code=2'));
            return true;
        });
    });

    test('rejects with spawn_failed when the child emits an error event', async () => {
        const fake = createFakeChild();
        const { client } = makeClient(fake);
        const promise = client.run(makeRequest());
        await driveHandshake(fake, { promise });

        fake.emitError(new Error('ENOENT codex'));

        await assert.rejects(promise, (error: unknown) => {
            assert.ok(error instanceof CodexSubagentError);
            assert.strictEqual(error.diagnostic.category, 'spawn_failed');
            assert.ok(error.diagnostic.message.includes('ENOENT codex'));
            return true;
        });
    });

    test('flushes a final unterminated turn/completed line on stdout end (EOF)', async () => {
        const fake = createFakeChild();
        const { client } = makeClient(fake);
        const promise = client.run(makeRequest());
        await driveHandshake(fake, { promise });

        // No trailing newline: only flushed via parser.end() on stdout 'end'.
        fake.out('{"method":"turn/completed","params":{"turn":{"status":"completed"}}}');
        fake.endStdout();

        const result = await promise;
        assert.strictEqual(result.finalAnswer, '');
    });

    test('fails the run when malformed JSON arrives on stdout', async () => {
        const fake = createFakeChild();
        const { client } = makeClient(fake);
        const promise = client.run(makeRequest());
        await driveHandshake(fake, { promise });

        fake.out('{ this is not json }\n');

        await assert.rejects(promise, (error: unknown) => {
            assert.ok(error instanceof CodexSubagentError);
            assert.strictEqual(error.diagnostic.category, 'protocol_error');
            return true;
        });
    });

    test('declines an approval request without a callback and keeps the turn running', async () => {
        const fake = createFakeChild();
        const { client, sink } = makeClient(fake);
        const promise = client.run(makeRequest());
        await driveHandshake(fake, { promise });

        // Server-initiated approval request (has a string/number id + method).
        fake.out(line({ jsonrpc: '2.0', id: 'srv-1', method: 'execCommandApproval/requestApproval', params: {} }));
        await tick();

        const reply = fake.written.find(m => m.id === 'srv-1');
        assert.ok(reply, 'client must answer the approval request');
        assert.strictEqual(reply.jsonrpc, '2.0');
        assert.deepStrictEqual(reply.result, { decision: 'decline' });
        assert.ok(sink.lines.some(l => l.includes('declinedApproval')), 'responses should be recorded');

        // Still running: a later turn/completed resolves the promise.
        fake.out(line({ method: 'turn/completed', params: { turn: { status: 'completed' } } }));
        const result = await promise;
        assert.strictEqual(result.finalAnswer, '');
    });

    test('accepts an approval request when the human callback approves', async () => {
        const fake = createFakeChild();
        const seen: string[] = [];
        const callback: CodexApprovalCallback = request => {
            seen.push(request.method);
            return Promise.resolve(true);
        };
        const { client, sink } = makeClient(fake, createSink(), callback);
        const promise = client.run(makeRequest());
        await driveHandshake(fake, { promise });

        fake.out(line({ jsonrpc: '2.0', id: 'srv-ok', method: 'execCommandApproval/requestApproval', params: { cmd: 'ls' } }));
        await tick();

        const reply = fake.written.find(m => m.id === 'srv-ok');
        assert.ok(reply, 'client must answer the approval request');
        assert.deepStrictEqual(reply.result, { decision: 'accept' });
        assert.deepStrictEqual(seen, ['execCommandApproval/requestApproval']);
        assert.ok(sink.lines.some(l => l.includes('approvedApproval')), 'approval should be recorded');

        fake.out(line({ method: 'turn/completed', params: { turn: { status: 'completed' } } }));
        const result = await promise;
        assert.strictEqual(result.finalAnswer, '');
    });

    test('declines an approval request when the human callback denies', async () => {
        const fake = createFakeChild();
        const callback: CodexApprovalCallback = () => Promise.resolve(false);
        const { client, sink } = makeClient(fake, createSink(), callback);
        const promise = client.run(makeRequest());
        await driveHandshake(fake, { promise });

        fake.out(line({ jsonrpc: '2.0', id: 'srv-deny', method: 'execCommandApproval/requestApproval', params: {} }));
        await tick();

        const reply = fake.written.find(m => m.id === 'srv-deny');
        assert.ok(reply, 'client must answer the approval request');
        assert.deepStrictEqual(reply.result, { decision: 'decline' });
        assert.ok(sink.lines.some(l => l.includes('declinedApproval')), 'denial should be recorded');

        fake.out(line({ method: 'turn/completed', params: { turn: { status: 'completed' } } }));
        await promise;
    });

    test('declines an approval request when the callback throws', async () => {
        const fake = createFakeChild();
        const callback: CodexApprovalCallback = () => Promise.reject(new Error('boom'));
        const { client } = makeClient(fake, createSink(), callback);
        const promise = client.run(makeRequest());
        await driveHandshake(fake, { promise });

        fake.out(line({ jsonrpc: '2.0', id: 'srv-throw', method: 'execCommandApproval/requestApproval', params: {} }));
        await tick();

        const reply = fake.written.find(m => m.id === 'srv-throw');
        assert.ok(reply);
        assert.deepStrictEqual(reply.result, { decision: 'decline' });

        fake.out(line({ method: 'turn/completed', params: { turn: { status: 'completed' } } }));
        await promise;
    });

    test('fails loud on an unknown server request (sends an error and rejects)', async () => {
        const fake = createFakeChild();
        const { client } = makeClient(fake);
        const promise = client.run(makeRequest());
        await driveHandshake(fake, { promise });

        fake.out(line({ jsonrpc: '2.0', id: 'srv-unknown', method: 'some/unknownMethod', params: {} }));
        await tick();

        const reply = fake.written.find(m => m.id === 'srv-unknown');
        assert.ok(reply, 'client must still answer the unknown request');
        assert.deepStrictEqual(reply.error, { code: -32601, message: 'Unsupported unattended Codex server request.' });

        await assert.rejects(promise, (error: unknown) => {
            assert.ok(error instanceof CodexSubagentError);
            assert.strictEqual(error.diagnostic.category, 'server_request');
            assert.ok(error.diagnostic.message.includes('some/unknownMethod'));
            return true;
        });
    });

    test('answers item/tool/requestUserInput with an error and stays running', async () => {
        const fake = createFakeChild();
        const { client, sink } = makeClient(fake);
        const promise = client.run(makeRequest());
        await driveHandshake(fake, { promise });

        fake.out(line({ jsonrpc: '2.0', id: 77, method: 'item/tool/requestUserInput', params: {} }));
        await tick();

        const reply = fake.written.find(m => m.id === 77);
        assert.ok(reply);
        const err = reply.error as { code: number; message: string };
        assert.strictEqual(err.code, -32000);
        assert.ok(sink.lines.some(l => l.includes('declinedUserInput')));

        fake.out(line({ method: 'turn/completed', params: { turn: { status: 'completed' } } }));
        await promise;
    });

    test('rejects a thread/start response without thread.id', async () => {
        const fake = createFakeChild();
        const { client } = makeClient(fake);
        const promise = client.run(makeRequest());
        await tick();

        const initReq = fake.written.find(m => m.method === 'initialize')!;
        fake.out(line({ jsonrpc: '2.0', id: initReq.id, result: {} }));
        await tick();
        const threadReq = fake.written.find(m => m.method === 'thread/start')!;
        fake.out(line({ jsonrpc: '2.0', id: threadReq.id, result: { thread: {} } }));

        await assert.rejects(promise, (error: unknown) => {
            assert.ok(error instanceof CodexSubagentError);
            assert.strictEqual(error.diagnostic.stage, 'thread_start');
            assert.strictEqual(error.diagnostic.category, 'protocol_error');
            return true;
        });
    });

    test('rejects a JSON-RPC error response for a pending request', async () => {
        const fake = createFakeChild();
        const { client } = makeClient(fake);
        const promise = client.run(makeRequest());
        await tick();

        const initReq = fake.written.find(m => m.method === 'initialize')!;
        fake.out(line({ jsonrpc: '2.0', id: initReq.id, error: { code: -32000, message: 'nope' } }));

        await assert.rejects(promise, (error: unknown) => {
            assert.ok(error instanceof CodexSubagentError);
            assert.strictEqual(error.diagnostic.category, 'protocol_error');
            assert.ok(error.diagnostic.message.includes('nope'));
            return true;
        });
    });

    test('rejects when run() is called twice on the same client', async () => {
        const fake = createFakeChild();
        const { client } = makeClient(fake);
        const first = client.run(makeRequest());
        await driveHandshake(fake, { promise: first });
        fake.out(line({ method: 'turn/completed', params: { turn: { status: 'completed' } } }));
        await first;

        await assert.rejects(client.run(makeRequest()), /only run one turn/);
    });

    test('fails the run when stdin is already closed', async () => {
        const fake = createFakeChild(true);
        const { client } = makeClient(fake);
        await assert.rejects(client.run(makeRequest()), (error: unknown) => {
            assert.ok(error instanceof CodexSubagentError);
            assert.strictEqual(error.diagnostic.category, 'protocol_error');
            assert.ok(error.diagnostic.message.includes('stdin is closed'));
            return true;
        });
    });

    test('fails the run on a non-object JSON-RPC message (JSON primitive)', async () => {
        const fake = createFakeChild();
        const { client } = makeClient(fake);
        const promise = client.run(makeRequest());
        await driveHandshake(fake, { promise });

        // A bare JSON string is valid JSON but not a JSON-RPC object; the
        // protocol requires object envelopes, so this must fail loud.
        fake.out('"just-a-string"\n');

        await assert.rejects(promise, (error: unknown) => {
            assert.ok(error instanceof CodexSubagentError);
            assert.strictEqual(error.diagnostic.category, 'protocol_error');
            assert.ok(error.diagnostic.message.includes('non-object'));
            return true;
        });
    });
});

// ---------------------------------------------------------------------------
// Context folder integration: final-answer selection reached through the client.
// ---------------------------------------------------------------------------

suite('CodexContextFolder via protocol stream', () => {
    test('prefers a completed final-phase message over a started partial one', async () => {
        const fake = createFakeChild();
        const { client } = makeClient(fake);
        const promise = client.run(makeRequest());
        await driveHandshake(fake, { promise });

        fake.out(line({ method: 'item/started', params: { item: { type: 'agentMessage', text: 'draft', phase: 'partial' } } }));
        fake.out(line({ method: 'item/completed', params: { item: { type: 'agentMessage', text: 'final answer', phase: 'final' } } }));
        fake.out(line({ method: 'turn/completed', params: { turn: { status: 'completed' } } }));

        const result = await promise;
        assert.strictEqual(result.finalAnswer, 'final answer');
    });

    test('empty final answer when the stream carried no agentMessage text', async () => {
        const fake = createFakeChild();
        const { client } = makeClient(fake);
        const promise = client.run(makeRequest());
        await driveHandshake(fake, { promise });

        fake.out(line({ method: 'item/completed', params: { item: { type: 'commandExecution', text: 'ignored' } } }));
        fake.out(line({ method: 'turn/completed', params: { turn: { status: 'completed' } } }));

        const result = await promise;
        assert.strictEqual(result.finalAnswer, '');
    });

    test('DEFAULT_FINAL_ANSWER_MAX_CHARS is a positive finite cap', () => {
        assert.ok(Number.isFinite(DEFAULT_FINAL_ANSWER_MAX_CHARS));
        assert.ok(DEFAULT_FINAL_ANSWER_MAX_CHARS > 0);
    });
});
