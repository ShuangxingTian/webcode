import * as assert from 'assert';

import {
    APPROVAL_DETAIL_MAX_CHARS,
    buildApprovalDetail,
    CodexApprovalManager,
} from '../tools/codex-subagent/approval-manager';

suite('Codex Approval Manager', () => {
    test('allowAll short-circuits to true and never enqueues', async () => {
        const manager = new CodexApprovalManager();
        const approved = await manager.request({ runId: 'run-1', method: 'x/requestApproval' }, true);
        assert.strictEqual(approved, true);
        assert.strictEqual(manager.pendingCount, 0);
        assert.deepStrictEqual(manager.list(), []);
    });

    test('without allowAll the request parks as a pending entry', () => {
        const manager = new CodexApprovalManager();
        const pending = manager.request({ runId: 'run-1', method: 'execCommandApproval/requestApproval', params: { cmd: 'ls' } }, false);
        // Not awaited: it stays pending.
        void pending;
        const list = manager.list();
        assert.strictEqual(list.length, 1);
        assert.strictEqual(list[0].runId, 'run-1');
        assert.strictEqual(list[0].method, 'execCommandApproval/requestApproval');
        assert.ok(list[0].id.length > 0);
        assert.ok(list[0].detail.includes('execCommandApproval/requestApproval'));
        assert.ok(list[0].detail.includes('ls'));
    });

    test('exposes the public pending shape including parentCallId', () => {
        const manager = new CodexApprovalManager();
        void manager.request({ runId: 'r', parentCallId: 'call-9', method: 'm/requestApproval' }, false);
        const [item] = manager.list();
        assert.deepStrictEqual(Object.keys(item).sort(), ['detail', 'id', 'method', 'parentCallId', 'runId']);
        assert.strictEqual(item.parentCallId, 'call-9');
    });

    test('resolve(true) approves a waiting request and removes it from pending', async () => {
        const manager = new CodexApprovalManager();
        const promise = manager.request({ runId: 'run-1', method: 'm/requestApproval' }, false);
        const [item] = manager.list();
        assert.strictEqual(manager.resolve(item.id, true), true);
        assert.strictEqual(await promise, true);
        assert.strictEqual(manager.pendingCount, 0);
        assert.deepStrictEqual(manager.getDecisions(), [{ id: item.id, runId: 'run-1', approved: true }]);
    });

    test('resolve(false) denies a waiting request', async () => {
        const manager = new CodexApprovalManager();
        const promise = manager.request({ runId: 'run-1', method: 'm/requestApproval' }, false);
        const [item] = manager.list();
        assert.strictEqual(manager.resolve(item.id, false), true);
        assert.strictEqual(await promise, false);
    });

    test('resolve on an unknown id returns false', () => {
        const manager = new CodexApprovalManager();
        assert.strictEqual(manager.resolve('nope', true), false);
    });

    test('resolve is idempotent: the second call reports false and keeps the first decision', async () => {
        const manager = new CodexApprovalManager();
        const promise = manager.request({ runId: 'run-1', method: 'm/requestApproval' }, false);
        const [item] = manager.list();
        assert.strictEqual(manager.resolve(item.id, true), true);
        assert.strictEqual(manager.resolve(item.id, false), false);
        assert.strictEqual(await promise, true);
        assert.deepStrictEqual(manager.getDecisions(), [{ id: item.id, runId: 'run-1', approved: true }]);
    });

    test('cancelRun settles only the matching run as not-approved', async () => {
        const manager = new CodexApprovalManager();
        const a = manager.request({ runId: 'run-a', method: 'm/requestApproval' }, false);
        const b = manager.request({ runId: 'run-a', method: 'm/requestApproval' }, false);
        const c = manager.request({ runId: 'run-b', method: 'm/requestApproval' }, false);
        const cancelled = manager.cancelRun('run-a');
        assert.strictEqual(cancelled, 2);
        assert.strictEqual(await a, false);
        assert.strictEqual(await b, false);
        // run-b stays pending.
        assert.strictEqual(manager.pendingCount, 1);
        const remaining = manager.list()[0];
        assert.strictEqual(remaining.runId, 'run-b');
        assert.strictEqual(manager.resolve(remaining.id, true), true);
        assert.strictEqual(await c, true);
    });

    test('cancelAll settles every waiting request as not-approved', async () => {
        const manager = new CodexApprovalManager();
        const a = manager.request({ runId: 'run-a', method: 'm/requestApproval' }, false);
        const b = manager.request({ runId: 'run-b', method: 'm/requestApproval' }, false);
        const cancelled = manager.cancelAll();
        assert.strictEqual(cancelled, 2);
        assert.strictEqual(await a, false);
        assert.strictEqual(await b, false);
        assert.strictEqual(manager.pendingCount, 0);
    });

    test('cancelRun with no matching entries is a no-op', () => {
        const manager = new CodexApprovalManager();
        void manager.request({ runId: 'run-a', method: 'm/requestApproval' }, false);
        assert.strictEqual(manager.cancelRun('run-b'), 0);
        assert.strictEqual(manager.pendingCount, 1);
    });

    test('buildApprovalDetail truncates long payloads to the cap', () => {
        const params = { blob: 'x'.repeat(APPROVAL_DETAIL_MAX_CHARS * 2) };
        const detail = buildApprovalDetail('m/requestApproval', params);
        assert.ok(detail.length <= APPROVAL_DETAIL_MAX_CHARS + 3);
        assert.ok(detail.startsWith('m/requestApproval'));
        assert.ok(detail.endsWith('...'));
    });

    test('buildApprovalDetail survives unserializable params', () => {
        const circular: Record<string, unknown> = {};
        circular.self = circular;
        const detail = buildApprovalDetail('m/requestApproval', circular);
        assert.ok(detail.includes('m/requestApproval'));
        assert.ok(detail.length <= APPROVAL_DETAIL_MAX_CHARS + 3);
    });

    test('pending detail is bounded even for a huge payload', () => {
        const manager = new CodexApprovalManager();
        void manager.request({ runId: 'r', method: 'm/requestApproval', params: 'y'.repeat(APPROVAL_DETAIL_MAX_CHARS * 3) }, false);
        const [item] = manager.list();
        assert.ok(item.detail.length <= APPROVAL_DETAIL_MAX_CHARS + 3);
    });
});
