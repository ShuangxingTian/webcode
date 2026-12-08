import * as assert from 'assert';
import { spawnSync, type SpawnSyncReturns } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

import { CodexWorktreeManager, type CodexWorkspaceLease } from '../tools/codex-subagent/worktree-manager';

function runGit(cwd: string, args: string[]): SpawnSyncReturns<string> {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    if (result.status !== 0) {
        throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
    }
    return result;
}

async function makeTempDir(prefix: string): Promise<string> {
    return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function makeGitRepo(): Promise<string> {
    const root = await makeTempDir('codex-wt-repo-');
    runGit(root, ['init']);
    runGit(root, ['config', 'user.email', 'test@example.com']);
    runGit(root, ['config', 'user.name', 'Codex Test']);
    await fs.writeFile(path.join(root, 'README.md'), '# base\n', 'utf8');
    runGit(root, ['add', '.']);
    runGit(root, ['commit', '-m', 'base commit']);
    return root;
}

async function makePlainDir(): Promise<string> {
    const root = await makeTempDir('codex-wt-plain-');
    await fs.writeFile(path.join(root, 'file.txt'), 'hello\n', 'utf8');
    return root;
}

async function cleanupDir(target: string): Promise<void> {
    await fs.rm(target, { recursive: true, force: true });
}

function prepareOptions(workspaceRoot: string, worktreeBaseDir: string, overrides: Partial<{
    runId: string;
    isolate: boolean;
    subdir: string | undefined;
    autoCleanup: boolean;
    sandbox: 'read-only' | 'workspace-write';
}> = {}) {
    return {
        workspaceRoot,
        runId: overrides.runId ?? 'run-1',
        sandbox: overrides.sandbox ?? ('workspace-write' as const),
        isolate: overrides.isolate ?? true,
        subdir: overrides.subdir,
        worktreeBaseDir,
        autoCleanupCleanWorktree: overrides.autoCleanup ?? true
    };
}

suite('CodexWorktreeManager', function () {
    this.timeout(10000);
    let manager: CodexWorktreeManager;

    setup(() => {
        manager = new CodexWorktreeManager();
    });

    test('creates an isolated worktree on a codex-subagent branch', async () => {
        const repo = await makeGitRepo();
        const base = await makeTempDir('codex-wt-base-');
        try {
            const lease = await manager.prepare(prepareOptions(repo, base, { runId: 'abc' }));
            try {
                assert.strictEqual(lease.workspace.mode, 'worktree');
                assert.strictEqual(lease.workspace.branch, 'codex-subagent/abc');
                assert.ok(lease.workspace.worktreePath);
                assert.strictEqual(lease.cwd, path.resolve(lease.workspace.worktreePath));
                const stat = await fs.stat(lease.cwd);
                assert.strictEqual(stat.isDirectory(), true);

                const listed = runGit(repo, ['worktree', 'list']).stdout;
                assert.ok(listed.includes(path.basename(lease.workspace.worktreePath)));
                const branches = runGit(repo, ['branch', '--list', 'codex-subagent/abc']).stdout;
                assert.ok(branches.includes('codex-subagent/abc'));
            } finally {
                await lease.finish();
            }
        } finally {
            await cleanupDir(repo);
            await cleanupDir(base);
        }
    });

    test('finish reports changed files and retains a dirty worktree', async () => {
        const repo = await makeGitRepo();
        const base = await makeTempDir('codex-wt-base-');
        try {
            const lease = await manager.prepare(prepareOptions(repo, base, { runId: 'dirty', autoCleanup: true }));
            await fs.writeFile(path.join(lease.cwd, 'new-file.txt'), 'change\n', 'utf8');
            const result = await lease.finish();

            assert.deepStrictEqual(result.changedFiles, ['new-file.txt']);
            assert.ok((result.diffStat ?? '').length > 0);
            assert.strictEqual(await fs.stat(lease.cwd).then(() => true, () => false), true, 'dirty worktree must be retained');
        } finally {
            await cleanupDir(repo);
            await cleanupDir(base);
        }
    });

    test('finish removes a clean worktree when auto cleanup is enabled', async () => {
        const repo = await makeGitRepo();
        const base = await makeTempDir('codex-wt-base-');
        try {
            const lease = await manager.prepare(prepareOptions(repo, base, { runId: 'clean', autoCleanup: true }));
            const worktreePath = lease.workspace.worktreePath as string;
            const result = await lease.finish();

            assert.deepStrictEqual(result.changedFiles, []);
            assert.strictEqual(await fs.stat(worktreePath).then(() => true, () => false), false, 'clean worktree must be removed');
            const branches = runGit(repo, ['branch', '--list', 'codex-subagent/clean']).stdout;
            assert.strictEqual(branches.trim(), '');
        } finally {
            await cleanupDir(repo);
            await cleanupDir(base);
        }
    });

    test('finish keeps a clean worktree when auto cleanup is disabled', async () => {
        const repo = await makeGitRepo();
        const base = await makeTempDir('codex-wt-base-');
        try {
            const lease = await manager.prepare(prepareOptions(repo, base, { runId: 'keep', autoCleanup: false }));
            const worktreePath = lease.workspace.worktreePath as string;
            await lease.finish();
            assert.strictEqual(await fs.stat(worktreePath).then(() => true, () => false), true);
        } finally {
            await cleanupDir(repo);
            await cleanupDir(base);
        }
    });

    test('confines a valid subdir inside the lease root', async () => {
        const repo = await makeGitRepo();
        const base = await makeTempDir('codex-wt-base-');
        try {
            const lease = await manager.prepare(prepareOptions(repo, base, { runId: 'sub', subdir: 'nested/dir' }));
            try {
                assert.strictEqual(lease.cwd, path.resolve(lease.workspace.worktreePath as string, 'nested', 'dir'));
            } finally {
                await lease.finish();
            }
        } finally {
            await cleanupDir(repo);
            await cleanupDir(base);
        }
    });

    test('rejects a subdir that escapes the lease root', async () => {
        const repo = await makeGitRepo();
        const base = await makeTempDir('codex-wt-base-');
        try {
            await assert.rejects(
                () => manager.prepare(prepareOptions(repo, base, { runId: 'escape', subdir: '../outside' })),
                /escapes the lease root/
            );
            await assert.rejects(
                () => manager.prepare(prepareOptions(repo, base, { runId: 'escape-abs', subdir: path.resolve(base, 'abs') })),
                /subdir must be relative/
            );
        } finally {
            await cleanupDir(repo);
            await cleanupDir(base);
        }
    });

    test('read-only leases share the workspace without isolation', async () => {
        const repo = await makeGitRepo();
        const base = await makeTempDir('codex-wt-base-');
        try {
            const lease = await manager.prepare(prepareOptions(repo, base, { runId: 'ro', sandbox: 'read-only', isolate: true }));
            try {
                assert.strictEqual(lease.workspace.mode, 'shared');
                assert.strictEqual(lease.cwd, path.resolve(repo));
                assert.strictEqual(lease.workspace.branch, undefined);
            } finally {
                await lease.finish();
            }
        } finally {
            await cleanupDir(repo);
            await cleanupDir(base);
        }
    });

    test('non-git workspace-write acquires an exclusive lock across prepare/finish', async () => {
        const plain = await makePlainDir();
        const base = await makeTempDir('codex-wt-base-');
        try {
            const first: CodexWorkspaceLease = await manager.prepare(prepareOptions(plain, base, { runId: 'ng1' }));
            assert.strictEqual(first.workspace.mode, 'shared');

            let secondResolved = false;
            const secondPromise = manager
                .prepare(prepareOptions(plain, base, { runId: 'ng2' }))
                .then(lease => {
                    secondResolved = true;
                    return lease;
                });

            await new Promise(resolve => setTimeout(resolve, 50));
            assert.strictEqual(secondResolved, false, 'second writer must wait for the first lease');

            await first.finish();
            const second = await secondPromise;
            assert.strictEqual(secondResolved, true);
            assert.strictEqual(second.cwd, path.resolve(plain));
            await second.finish();
        } finally {
            await cleanupDir(plain);
            await cleanupDir(base);
        }
    });

    test('non-git workspace-write runs disjoint subdirs and writeScopes in parallel', async () => {
        const plain = await makePlainDir();
        const base = await makeTempDir('codex-wt-base-');
        try {
            await fs.mkdir(path.join(plain, 'mod-a'), { recursive: true });
            await fs.mkdir(path.join(plain, 'mod-b'), { recursive: true });
            const leaseA = await manager.prepare(prepareOptions(plain, base, { runId: 'par-a', subdir: 'mod-a' }));
            const leaseB = await manager.prepare(prepareOptions(plain, base, { runId: 'par-b', subdir: 'mod-b' }));
            assert.strictEqual(leaseA.cwd, path.resolve(plain, 'mod-a'));
            assert.strictEqual(leaseB.cwd, path.resolve(plain, 'mod-b'));
            await Promise.all([leaseA.finish(), leaseB.finish()]);
            const scopeA = await manager.prepare({ ...prepareOptions(plain, base, { runId: 'sc-a' }), writeScopes: ['src/a.ts'] });
            const scopeB = await manager.prepare({ ...prepareOptions(plain, base, { runId: 'sc-b' }), writeScopes: ['src/b.ts'] });
            await Promise.all([scopeA.finish(), scopeB.finish()]);
        } finally {
            await cleanupDir(plain);
            await cleanupDir(base);
        }
    });

    test('non-git workspace-write serializes overlapping parent/child writeScopes', async () => {
        const plain = await makePlainDir();
        const base = await makeTempDir('codex-wt-base-');
        try {
            const parentLease = await manager.prepare({ ...prepareOptions(plain, base, { runId: 'ov-p' }), writeScopes: ['src'] });
            let childResolved = false;
            const childPromise = manager
                .prepare({ ...prepareOptions(plain, base, { runId: 'ov-c' }), writeScopes: ['src/nested/file.ts'] })
                .then(lease => { childResolved = true; return lease; });
            await new Promise(resolve => setTimeout(resolve, 40));
            assert.strictEqual(childResolved, false, 'overlapping child scope must wait for parent lease');
            await parentLease.finish();
            const childLease = await childPromise;
            assert.strictEqual(childResolved, true);
            await childLease.finish();
        } finally {
            await cleanupDir(plain);
            await cleanupDir(base);
        }
    });

    test('cleanup only removes clean codex-subagent worktrees', async () => {
        const repo = await makeGitRepo();
        const base = await makeTempDir('codex-wt-base-');
        try {
            const cleanLease = await manager.prepare(prepareOptions(repo, base, { runId: 'c-clean', autoCleanup: false }));
            const dirtyLease = await manager.prepare(prepareOptions(repo, base, { runId: 'c-dirty', autoCleanup: false }));
            const cleanPath = cleanLease.workspace.worktreePath as string;
            const dirtyPath = dirtyLease.workspace.worktreePath as string;
            await fs.writeFile(path.join(dirtyPath, 'changed.txt'), 'dirty\n', 'utf8');

            // Finish without cleanup so the worktrees persist for the cleanup() scan.
            await cleanLease.finish();
            await dirtyLease.finish();

            const removed = await manager.cleanup(repo);
            const normalizedRemoved = removed.map(entry => path.resolve(entry));
            assert.ok(normalizedRemoved.includes(path.resolve(cleanPath)), 'clean worktree should be removed');
            assert.strictEqual(normalizedRemoved.includes(path.resolve(dirtyPath)), false, 'dirty worktree must be retained');
            assert.strictEqual(await fs.stat(cleanPath).then(() => true, () => false), false);
            assert.strictEqual(await fs.stat(dirtyPath).then(() => true, () => false), true);
        } finally {
            await cleanupDir(repo);
            await cleanupDir(base);
        }
    });

    test('finish retains a worktree whose changes were committed after the base', async () => {
        const repo = await makeGitRepo();
        const base = await makeTempDir('codex-wt-base-');
        try {
            const lease = await manager.prepare(prepareOptions(repo, base, { runId: 'committed', autoCleanup: true }));
            const worktreePath = lease.workspace.worktreePath as string;
            // Simulate the subagent committing its work inside the worktree; the tree is
            // now clean (no working-tree diff) but HEAD is ahead of the recorded base.
            await fs.writeFile(path.join(lease.cwd, 'committed-file.txt'), 'committed change\n', 'utf8');
            runGit(lease.cwd, ['add', '.']);
            runGit(lease.cwd, ['commit', '-m', 'subagent commit']);

            const result = await lease.finish();

            // A commit must prevent auto cleanup even though the tree is clean.
            assert.strictEqual(await fs.stat(worktreePath).then(() => true, () => false), true, 'worktree with commits must be retained');
            const branches = runGit(repo, ['branch', '--list', 'codex-subagent/committed']).stdout;
            assert.ok(branches.includes('codex-subagent/committed'), 'branch with commits must be retained');
            // changedFiles must include the committed file.
            assert.ok(result.changedFiles?.includes('committed-file.txt'), JSON.stringify(result.changedFiles));
            // diffStat must reflect the change relative to the base commit.
            assert.ok((result.diffStat ?? '').includes('committed-file.txt'), result.diffStat);
        } finally {
            await cleanupDir(repo);
            await cleanupDir(base);
        }
    });

    test('finish retains a worktree that only has an empty commit', async () => {
        const repo = await makeGitRepo();
        const base = await makeTempDir('codex-wt-base-');
        try {
            const lease = await manager.prepare(prepareOptions(repo, base, { runId: 'empty-commit', autoCleanup: true }));
            const worktreePath = lease.workspace.worktreePath as string;
            // An empty commit changes no files but advances HEAD past the base; the
            // worktree must still be preserved because a commit exists.
            runGit(lease.cwd, ['commit', '--allow-empty', '-m', 'empty subagent commit']);

            const result = await lease.finish();

            assert.strictEqual(await fs.stat(worktreePath).then(() => true, () => false), true, 'worktree with an empty commit must be retained');
            const branches = runGit(repo, ['branch', '--list', 'codex-subagent/empty-commit']).stdout;
            assert.ok(branches.includes('codex-subagent/empty-commit'), 'branch with an empty commit must be retained');
            // No files changed, so changedFiles stays empty.
            assert.deepStrictEqual(result.changedFiles, []);
        } finally {
            await cleanupDir(repo);
            await cleanupDir(base);
        }
    });

    test('finish merges committed and uncommitted changed files without duplicates', async () => {
        const repo = await makeGitRepo();
        const base = await makeTempDir('codex-wt-base-');
        try {
            const lease = await manager.prepare(prepareOptions(repo, base, { runId: 'mixed', autoCleanup: true }));
            const worktreePath = lease.workspace.worktreePath as string;
            await fs.writeFile(path.join(lease.cwd, 'tracked.txt'), 'committed\n', 'utf8');
            runGit(lease.cwd, ['add', 'tracked.txt']);
            runGit(lease.cwd, ['commit', '-m', 'commit tracked']);
            await fs.writeFile(path.join(lease.cwd, 'untracked.txt'), 'dirty\n', 'utf8');

            const result = await lease.finish();

            const files = result.changedFiles ?? [];
            assert.ok(files.includes('tracked.txt'), JSON.stringify(files));
            assert.ok(files.includes('untracked.txt'), JSON.stringify(files));
            assert.strictEqual(new Set(files).size, files.length, 'changedFiles must not contain duplicates');
            assert.strictEqual(await fs.stat(worktreePath).then(() => true, () => false), true, 'worktree must be retained');
        } finally {
            await cleanupDir(repo);
            await cleanupDir(base);
        }
    });

    test('cleanup returns an empty list for a non-git directory', async () => {
        const plain = await makePlainDir();
        try {
            const removed = await manager.cleanup(plain);
            assert.deepStrictEqual(removed, []);
        } finally {
            await cleanupDir(plain);
        }
    });
});
