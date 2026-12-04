import * as assert from 'assert';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import * as path from 'path';
import { CodexContextFolder, foldFinalAnswer } from '../tools/codex-subagent/context-folder';

interface LogSink {
    appendLine(value: string): void;
    lines: string[];
}

function createSink(): LogSink {
    const lines: string[] = [];
    return {
        lines,
        appendLine(value: string): void {
            lines.push(value);
        },
    };
}

function agentMessageEvent(
    method: 'item/started' | 'item/completed',
    text: string,
    phase?: string
): { method: string; params: { item: { type: string; text: string; phase?: string } } } {
    const item: { type: string; text: string; phase?: string } = { type: 'agentMessage', text };
    if (phase !== undefined) {
        item.phase = phase;
    }
    return { method, params: { item } };
}

suite('Codex Context Folder', () => {
    test('returns empty text when no agentMessage events were recorded', () => {
        const sink = createSink();
        const folder = new CodexContextFolder(sink);
        const result = folder.getFinalAnswer();
        assert.strictEqual(result.text, '');
        assert.strictEqual(result.truncated, false);
    });

    test('collects agentMessage text from item/completed notifications', () => {
        const sink = createSink();
        const folder = new CodexContextFolder(sink);
        folder.record(agentMessageEvent('item/completed', 'Hello world'));
        assert.strictEqual(folder.getFinalAnswer().text, 'Hello world');
    });

    test('prefers completed over started to avoid duplication', () => {
        const sink = createSink();
        const folder = new CodexContextFolder(sink);
        folder.record(agentMessageEvent('item/started', 'partial text'));
        folder.record(agentMessageEvent('item/completed', 'final text'));
        assert.strictEqual(folder.getFinalAnswer().text, 'final text');
    });

    test('returns started text when nothing completed', () => {
        const sink = createSink();
        const folder = new CodexContextFolder(sink);
        folder.record(agentMessageEvent('item/started', 'only started'));
        assert.strictEqual(folder.getFinalAnswer().text, 'only started');
    });

    test('ranks final phase above partial and unphased within the same state', () => {
        const sink = createSink();
        const folder = new CodexContextFolder(sink);
        folder.record(agentMessageEvent('item/completed', 'unphased'));
        folder.record(agentMessageEvent('item/completed', 'partial', 'partial'));
        folder.record(agentMessageEvent('item/completed', 'final', 'final'));
        assert.strictEqual(folder.getFinalAnswer().text, 'final');
    });

    test('treats final_answer like final and commentary like partial', () => {
        const sink = createSink();
        const folder = new CodexContextFolder(sink);
        folder.record(agentMessageEvent('item/completed', 'commentary', 'commentary'));
        folder.record(agentMessageEvent('item/completed', 'answer', 'final_answer'));
        assert.strictEqual(folder.getFinalAnswer().text, 'answer');
    });

    test('prefers a completed lower phase over a started higher phase', () => {
        const sink = createSink();
        const folder = new CodexContextFolder(sink);
        folder.record(agentMessageEvent('item/started', 'streaming final', 'final'));
        folder.record(agentMessageEvent('item/completed', 'done unphased'));
        assert.strictEqual(folder.getFinalAnswer().text, 'done unphased');
    });

    test('breaks ties by latest arrival', () => {
        const sink = createSink();
        const folder = new CodexContextFolder(sink);
        folder.record(agentMessageEvent('item/completed', 'first'));
        folder.record(agentMessageEvent('item/completed', 'second'));
        assert.strictEqual(folder.getFinalAnswer().text, 'second');
    });

    test('ignores non agentMessage items and unrelated methods', () => {
        const sink = createSink();
        const folder = new CodexContextFolder(sink);
        folder.record({ method: 'turn/started', params: {} });
        folder.record({ method: 'item/completed', params: { item: { type: 'commandExecution', text: 'ls' } } });
        folder.record(agentMessageEvent('item/completed', 'kept'));
        assert.strictEqual(folder.getFinalAnswer().text, 'kept');
    });

    test('records raw events and stderr to the log sink', () => {
        const sink = createSink();
        const folder = new CodexContextFolder(sink);
        folder.record(agentMessageEvent('item/completed', 'hi'));
        folder.stderr('boom');
        assert.ok(sink.lines.some(line => line.includes('[event]')));
        assert.ok(sink.lines.some(line => line.includes('[stderr] boom')));
    });

    test('does not throw on malformed messages', () => {
        const sink = createSink();
        const folder = new CodexContextFolder(sink);
        assert.doesNotThrow(() => folder.record(null));
        assert.doesNotThrow(() => folder.record('not-an-object'));
        assert.doesNotThrow(() => folder.record({ method: 'item/completed' }));
        assert.doesNotThrow(() => folder.record({ method: 'item/completed', params: { item: { type: 'agentMessage' } } }));
        assert.strictEqual(folder.getFinalAnswer().text, '');
    });

    test('supports wrapped message shapes', () => {
        const sink = createSink();
        const folder = new CodexContextFolder(sink);
        folder.record({ msg: agentMessageEvent('item/completed', 'wrapped') });
        assert.strictEqual(folder.getFinalAnswer().text, 'wrapped');
    });

    test('defaults the cap to 24000 characters', () => {
        const sink = createSink();
        const folder = new CodexContextFolder(sink);
        folder.record(agentMessageEvent('item/completed', 'a'.repeat(30000)));
        const result = folder.getFinalAnswer();
        assert.strictEqual(result.text.length, 24000);
        assert.strictEqual(result.truncated, true);
    });

    test('honours a custom maxChars and flags truncation', () => {
        const sink = createSink();
        const folder = new CodexContextFolder(sink);
        folder.record(agentMessageEvent('item/completed', 'abcdefghij'));
        const exact = folder.getFinalAnswer(10);
        assert.strictEqual(exact.text, 'abcdefghij');
        assert.strictEqual(exact.truncated, false);

        const clipped = folder.getFinalAnswer(4);
        assert.strictEqual(clipped.text, 'abcd');
        assert.strictEqual(clipped.truncated, true);
    });

    test('persists full oversized answers and returns a workspace-relative report path', async () => {
        const root = await mkdtemp(path.join(tmpdir(), 'webcode-fold-'));
        try {
            const text = 'x'.repeat(24001);
            const result = await foldFinalAnswer(text, root, 'run-1');
            assert.strictEqual(result.reportPath, '.webcode/codex-subagent/reports/run-1.md');
            assert.ok(result.reportPath);
            assert.ok(result.text.includes('[Truncated. Full report:'));
            assert.strictEqual(await readFile(path.join(root, ...result.reportPath.split('/')), 'utf8'), text);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    test('does not create a report for answers within the limit', async () => {
        const root = await mkdtemp(path.join(tmpdir(), 'webcode-fold-'));
        try {
            const result = await foldFinalAnswer('short', root, 'run-2');
            assert.deepStrictEqual(result, { text: 'short' });
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    test('trims surrounding whitespace from collected text', () => {
        const sink = createSink();
        const folder = new CodexContextFolder(sink);
        folder.record(agentMessageEvent('item/completed', '   spaced   '));
        assert.strictEqual(folder.getFinalAnswer().text, 'spaced');
    });
});
