import * as fs from 'fs/promises';
import * as path from 'path';
import { execFile, type ExecFileOptions } from 'child_process';

import type { CodexSandbox, CodexWorkspaceResult } from './types';

interface CodexWorktreePrepareOptions {
    workspaceRoot: string;
    runId: string;
    sandbox: CodexSandbox;
    isolate: boolean;
    subdir?: string;
    writeScopes?: string[];
    worktreeBaseDir: string;
    autoCleanupCleanWorktree: boolean;
}

export interface CodexWorkspaceLease {
    cwd: string;
    workspace: CodexWorkspaceResult;
    finish(): Promise<CodexWorkspaceResult>;
}

const BRANCH_PREFIX = 'codex-subagent/';
const WORKTREE_DIR_PREFIX = 'wt-';
const GIT_TIMEOUT_MS = 60_000;
const GIT_MAX_BUFFER = 8 * 1024 * 1024;

interface GitRunResult {
    stdout: string;
    stderr: string;
}

/**
 * Path-scoped write lock for non-Git workspaces without worktree isolation.
 * Tasks with disjoint write scopes (or disjoint subdirs) run in parallel; only tasks
 * whose paths are equal or have an ancestor/descendant relationship serialize.
 */
function normalizeScopePath(targetPath: string): string {
    const resolved = path.resolve(targetPath);
    const root = path.parse(resolved).root;
    const trimmed = resolved.length > root.length ? resolved.replace(/[\\/]+$/, '') : resolved;
    return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed;
}

function pathsOverlap(left: string, right: string): boolean {
    if (left === right) { return true; }
    const leftPrefix = left.endsWith(path.sep) ? left : `${left}${path.sep}`;
    const rightPrefix = right.endsWith(path.sep) ? right : `${right}${path.sep}`;
    return right.startsWith(leftPrefix) || left.startsWith(rightPrefix);
}

function scopesOverlap(left: readonly string[], right: readonly string[]): boolean {
    return left.some(a => right.some(b => pathsOverlap(a, b)));
}

interface ScopeWaiter {
    scopes: string[];
    grant: (release: () => void) => void;
}

class PathScopeMutex {
    private readonly active = new Set<string[]>();
    private readonly waiters: ScopeWaiter[] = [];

    acquire(rawScopes: readonly string[]): Promise<() => void> {
        const scopes = Array.from(new Set(rawScopes.map(normalizeScopePath)));
        if (!this.hasConflict(scopes)) {
            return Promise.resolve(this.registerActive(scopes));
        }
        return new Promise<() => void>(grant => {
            this.waiters.push({ scopes, grant });
        });
    }

    private hasConflict(scopes: readonly string[]): boolean {
        for (const held of this.active) {
            if (scopesOverlap(held, scopes)) { return true; }
        }
        return false;
    }

    private registerActive(scopes: string[]): () => void {
        this.active.add(scopes);
        let released = false;
        return () => {
            if (released) { return; }
            released = true;
            this.active.delete(scopes);
            this.drainWaiters();
        };
    }

    private drainWaiters(): void {
        for (let i = 0; i < this.waiters.length; ) {
            const waiter = this.waiters[i];
            if (this.hasConflict(waiter.scopes)) {
                i += 1;
                continue;
            }
            this.waiters.splice(i, 1);
            waiter.grant(this.registerActive(waiter.scopes));
        }
    }
}

const writeMutex = new PathScopeMutex();

async function pathExists(target: string): Promise<boolean> {
    try {
        await fs.stat(target);
        return true;
    } catch {
        return false;
    }
}

async function runGit(cwd: string, args: string[]): Promise<GitRunResult> {
    const options: ExecFileOptions = {
        cwd,
        encoding: 'utf8',
        maxBuffer: GIT_MAX_BUFFER,
        timeout: GIT_TIMEOUT_MS,
        windowsHide: true
    };
    return new Promise<GitRunResult>((resolve, reject) => {
        execFile('git', args, options, (error, stdout, stderr) => {
            if (error) {
                const detail = String(stderr || '').trim();
                const message = detail ? `git ${args.join(' ')} failed: ${detail}` : `git ${args.join(' ')} failed: ${error.message}`;
                reject(new Error(message));
                return;
            }
            resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
        });
    });
}

async function isGitRepository(workspaceRoot: string): Promise<boolean> {
    try {
        const result = await runGit(workspaceRoot, ['rev-parse', '--is-inside-work-tree']);
        return result.stdout.trim() === 'true';
    } catch {
        return false;
    }
}

async function removeDirectoryIfPresent(target: string): Promise<void> {
    await fs.rm(target, { recursive: true, force: true });
}

/**
 * Confines a requested subdir inside the lease root. Returns the absolute resolved
 * subdir path, or throws when the value escapes the root (including via .. or a drive
 * change). An empty/omitted subdir resolves to the root itself.
 */
function resolveSubdir(root: string, subdir?: string): string {
    const resolvedRoot = path.resolve(root);
    if (subdir === undefined || subdir.trim() === '') {
        return resolvedRoot;
    }
    if (path.isAbsolute(subdir) || /^[a-zA-Z]:/.test(subdir)) {
        throw new Error(`subdir must be relative to the lease root: ${subdir}`);
    }
    const resolved = path.resolve(resolvedRoot, subdir);
    const relative = path.relative(resolvedRoot, resolved);
    if (relative === '') {
        return resolvedRoot;
    }
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new Error(`subdir escapes the lease root: ${subdir}`);
    }
    return resolved;
}

function resolveLockScopes(workspaceRoot: string, subdirPath: string, writeScopes?: string[]): string[] {
    if (writeScopes && writeScopes.length > 0) {
        return writeScopes.map(scope => resolveSubdir(workspaceRoot, scope));
    }
    if (subdirPath !== workspaceRoot) {
        return [subdirPath];
    }
    return [workspaceRoot];
}

function parseChangedFiles(statusOutput: string): string[] {
    const files: string[] = [];
    for (const rawLine of statusOutput.split(/\r?\n/)) {
        const line = rawLine.trimEnd();
        if (!line.trim()) { continue; }
        // porcelain v1: XY<space>path  (paths with spaces are preserved because we
        // only strip the fixed 2 status columns + 1 separator).
        const entry = line.length > 3 ? line.slice(3) : '';
        if (!entry) { continue; }
        // Renames present "old -> new"; record the destination path.
        const arrow = entry.lastIndexOf(' -> ');
        files.push(arrow >= 0 ? entry.slice(arrow + 4) : entry);
    }
    return files;
}

interface WorktreeLeaseState {
    workspaceRoot: string;
    worktreePath: string;
    branch: string;
    subdirPath: string;
    autoCleanup: boolean;
    baseSha: string;
    releaseLock?: () => void;
}

function buildWorkspaceResult(state: WorktreeLeaseState, changedFiles: string[], diffStat: string): CodexWorkspaceResult {
    return {
        mode: 'worktree',
        branch: state.branch,
        worktreePath: state.worktreePath,
        changedFiles,
        diffStat
    };
}

async function collectWorktreeChanges(state: WorktreeLeaseState): Promise<{ changedFiles: string[]; diffStat: string; changed: boolean }> {
    const status = await runGit(state.worktreePath, ['status', '--porcelain']);
    const workingChangedFiles = parseChangedFiles(status.stdout);
    const hasWorkingChanges = status.stdout.trim() !== '';

    // Whether HEAD advanced past the recorded base. This must count commit objects,
    // not diffed files: an empty commit changes no files yet still must be preserved.
    const commitCountOutput = (await runGit(state.worktreePath, ['rev-list', '--count', `${state.baseSha}..HEAD`])).stdout.trim();
    const commitCount = Number.parseInt(commitCountOutput, 10) || 0;
    const hasCommits = commitCount > 0;

    // Files touched by commits made since the worktree was created (used only to
    // populate changedFiles; emptiness does not indicate absence of commits).
    const committedDiff = await runGit(state.worktreePath, ['diff', '--name-only', state.baseSha, 'HEAD']);
    const committedFiles = committedDiff.stdout
        .split(/\r?\n/)
        .map(entry => entry.trim())
        .filter(Boolean);

    // changedFiles merges working-tree changes and post-base commits, de-duplicated.
    const changedFiles: string[] = [];
    const seen = new Set<string>();
    for (const entry of [...committedFiles, ...workingChangedFiles]) {
        if (!seen.has(entry)) {
            seen.add(entry);
            changedFiles.push(entry);
        }
    }

    let diffStat = '';
    if (hasCommits || hasWorkingChanges) {
        // Single diff against baseSha covers committed, staged, and unstaged changes.
        const combinedStat = await runGit(state.worktreePath, ['diff', '--stat', state.baseSha]);
        diffStat = combinedStat.stdout.trim();
    }
    if (hasWorkingChanges) {
        const untracked = workingChangedFiles.filter(entry => {
            return status.stdout.split(/\r?\n/).some(line => line.startsWith('??') && (line.length > 3 ? line.slice(3) : '') === entry);
        });
        if (untracked.length > 0) {
            const untrackedLine = `${untracked.length} untracked file(s): ${untracked.join(', ')}`;
            diffStat = diffStat ? `${diffStat}\n${untrackedLine}` : untrackedLine;
        }
    }

    return { changedFiles, diffStat, changed: hasWorkingChanges || hasCommits };
}

async function isWorktreeClean(worktreePath: string): Promise<boolean> {
    const status = await runGit(worktreePath, ['status', '--porcelain']);
    return status.stdout.trim() === '';
}

async function removeWorktree(workspaceRoot: string, worktreePath: string): Promise<void> {
    try {
        await runGit(workspaceRoot, ['worktree', 'remove', '--force', worktreePath]);
    } catch {
        // Fall back to deleting the directory then pruning metadata; a best-effort
        // cleanup must never throw from the cleanup path.
        await removeDirectoryIfPresent(worktreePath);
    }
    try {
        await runGit(workspaceRoot, ['worktree', 'prune']);
    } catch {
        // ignore
    }
}

async function deleteBranchIfPresent(workspaceRoot: string, branch: string): Promise<void> {
    try {
        await runGit(workspaceRoot, ['branch', '-D', branch]);
    } catch {
        // branch may not exist; ignore
    }
}

export class CodexWorktreeManager {
    /**
     * Prepares a workspace lease for a Codex subagent run.
     * - Git + isolate + workspace-write: creates a codex-subagent/<runId> branch checked
     *   out in wt-<runId> under worktreeBaseDir.
     * - Non-Git + workspace-write (or isolate requested but not a repo): takes an exclusive
     *   write lock held until finish().
     * - read-only: shares the workspace with no lock.
     */
    async prepare(options: CodexWorktreePrepareOptions): Promise<CodexWorkspaceLease> {
        const workspaceRoot = path.resolve(options.workspaceRoot);
        const writes = options.sandbox === 'workspace-write';
        const wantsWorktree = options.isolate && writes;

        if (wantsWorktree && await isGitRepository(workspaceRoot)) {
            return this.prepareWorktree(options, workspaceRoot);
        }

        return this.prepareShared(options, workspaceRoot, writes);
    }

    private async prepareWorktree(options: CodexWorktreePrepareOptions, workspaceRoot: string): Promise<CodexWorkspaceLease> {
        const branch = `${BRANCH_PREFIX}${options.runId}`;
        const worktreePath = path.resolve(options.worktreeBaseDir, `${WORKTREE_DIR_PREFIX}${options.runId}`);
        const subdirPath = resolveSubdir(worktreePath, options.subdir);
        const autoCleanup = options.autoCleanupCleanWorktree;

        await fs.mkdir(options.worktreeBaseDir, { recursive: true });

        // A stale directory from a crashed run would make `worktree add` fail; clear it
        // first and drop any dangling registration for the same path.
        if (await pathExists(worktreePath)) {
            await removeWorktree(workspaceRoot, worktreePath);
            await removeDirectoryIfPresent(worktreePath);
        }
        await deleteBranchIfPresent(workspaceRoot, branch);

        await runGit(workspaceRoot, ['worktree', 'add', '-b', branch, worktreePath]);

        // Record the commit the worktree branched from so finish() can detect commits
        // the subagent made (which do not show up in a plain working-tree diff).
        const baseSha = (await runGit(worktreePath, ['rev-parse', 'HEAD'])).stdout.trim();

        const state: WorktreeLeaseState = {
            workspaceRoot,
            worktreePath,
            branch,
            subdirPath,
            autoCleanup,
            baseSha
        };

        const initialWorkspace = buildWorkspaceResult(state, [], '');
        let finished = false;
        return {
            cwd: subdirPath,
            workspace: initialWorkspace,
            finish: async (): Promise<CodexWorkspaceResult> => {
                if (finished) {
                    return buildWorkspaceResult(state, initialWorkspace.changedFiles ?? [], initialWorkspace.diffStat ?? '');
                }
                finished = true;
                const { changedFiles, diffStat, changed } = await collectWorktreeChanges(state);
                const result = buildWorkspaceResult(state, changedFiles, diffStat);
                // Only a worktree with neither working-tree changes nor new commits may be
                // auto-removed; any commit means the branch/worktree must be preserved.
                if (!changed && autoCleanup) {
                    await removeWorktree(workspaceRoot, worktreePath);
                    await deleteBranchIfPresent(workspaceRoot, branch);
                }
                return result;
            }
        };
    }

    private async prepareShared(
        options: CodexWorktreePrepareOptions,
        workspaceRoot: string,
        writes: boolean
    ): Promise<CodexWorkspaceLease> {
        const subdirPath = resolveSubdir(workspaceRoot, options.subdir);
        const lockScopes = writes ? resolveLockScopes(workspaceRoot, subdirPath, options.writeScopes) : [];
        const releaseLock = writes ? await writeMutex.acquire(lockScopes) : undefined;

        const workspace: CodexWorkspaceResult = { mode: 'shared' };
        let finished = false;
        return {
            cwd: subdirPath,
            workspace,
            finish: async (): Promise<CodexWorkspaceResult> => {
                if (finished) {
                    return workspace;
                }
                finished = true;
                if (releaseLock) {
                    releaseLock();
                }
                await Promise.resolve();
                return workspace;
            }
        };
    }

    /**
     * Removes codex-subagent/<runId> worktrees that have no changes. Worktrees with a
     * dirty status are retained, as is every non-codex-subagent worktree. Returns the
     * list of worktree paths that were removed.
     */
    async cleanup(workspaceRoot: string): Promise<string[]> {
        const root = path.resolve(workspaceRoot);
        if (!await isGitRepository(root)) {
            return [];
        }
        let listing: string;
        try {
            listing = (await runGit(root, ['worktree', 'list', '--porcelain'])).stdout;
        } catch {
            return [];
        }

        const removed: string[] = [];
        const blocks = listing.split(/\r?\n\r?\n/);
        for (const block of blocks) {
            const candidate = await this.tryCleanupBlock(root, block);
            if (candidate) {
                removed.push(candidate);
            }
        }
        return removed;
    }

    /**
     * Removes one codex-subagent worktree block when it is clean. Returns the removed
     * path, or undefined when the block must be skipped.
     */
    private async tryCleanupBlock(root: string, block: string): Promise<string | undefined> {
        const worktreePath: string | undefined = block
            .split(/\r?\n/)
            .find(line => line.startsWith('worktree '))
            ?.slice('worktree '.length)
            .trim();
        const branchRef: string | undefined = block
            .split(/\r?\n/)
            .find(line => line.startsWith('branch '))
            ?.slice('branch '.length)
            .trim();
        if (!worktreePath || !branchRef) { return undefined; }
        // branch refs look like refs/heads/codex-subagent/<runId>
        const branchName = branchRef.replace(/^refs\/heads\//, '');
        if (!branchName.startsWith(BRANCH_PREFIX)) { return undefined; }
        if (path.resolve(worktreePath) === root) { return undefined; }
        if (!await pathExists(worktreePath)) { return undefined; }
        if (!await isWorktreeClean(worktreePath)) { return undefined; }
        await removeWorktree(root, worktreePath);
        await deleteBranchIfPresent(root, branchName);
        return worktreePath;
    }
}
