import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

import { createUnifiedDiff } from '../tools/filesystemUtils';
import { editFileTool } from '../tools/editFileTool';
import type { ToolExecutionContext, ToolResult } from '../tools/types';

suite('Edit File Tool', () => {
    test('preserves dollar replacement tokens as literal text', async () => {
        await withTempWorkspace(async workspaceRoot => {
            const relativePath = 'sample.txt';
            const targetPath = path.join(workspaceRoot, relativePath);
            await fs.writeFile(targetPath, 'old\n', 'utf8');

            await editFileTool.execute(
                {
                    path: relativePath,
                    edits: [{ oldText: 'old\n', newText: 'literal $& and $$\n' }]
                },
                { workspaceRoot } as ToolExecutionContext
            );

            assert.strictEqual(await fs.readFile(targetPath, 'utf8'), 'literal $& and $$\n');
        });
    });

    test('explains how to recover from a patch without hunks', async () => {
        await withTempWorkspace(async workspaceRoot => {
            const relativePath = 'sample.txt';
            await fs.writeFile(path.join(workspaceRoot, relativePath), 'old\n', 'utf8');

            await assert.rejects(
                editFileTool.execute(
                    {
                        path: relativePath,
                        patch: '--- sample.txt\n+++ sample.txt\n-old\n+new\n'
                    },
                    { workspaceRoot } as ToolExecutionContext
                ),
                /Use edits for exact text replacements/
            );
        });
    });

    test('recounts inaccurate hunk header line counts when context matches uniquely', async () => {
        await withTempWorkspace(async workspaceRoot => {
            const relativePath = 'sample.txt';
            const targetPath = path.join(workspaceRoot, relativePath);
            await fs.writeFile(targetPath, 'alpha\nbeta\ngamma\ndelta\n', 'utf8');

            await editFileTool.execute(
                {
                    path: relativePath,
                    patch: '@@ -2,99 +2,99 @@\n beta\n-gamma\n+gamma-updated\n+gamma-extra\n delta\n'
                },
                { workspaceRoot } as ToolExecutionContext
            );

            assert.strictEqual(await fs.readFile(targetPath, 'utf8'), 'alpha\nbeta\ngamma-updated\ngamma-extra\ndelta\n');
        });
    });

    test('accepts bare empty context lines and trailing newline in unified patch', async () => {
        await withTempWorkspace(async workspaceRoot => {
            const relativePath = 'sample.txt';
            const targetPath = path.join(workspaceRoot, relativePath);
            await fs.writeFile(targetPath, 'first\n\nsecond\n', 'utf8');

            await editFileTool.execute(
                {
                    path: relativePath,
                    patch: '@@ -1,3 +1,3 @@\n first\n\n-second\n+second-updated\n'
                },
                { workspaceRoot } as ToolExecutionContext
            );

            assert.strictEqual(await fs.readFile(targetPath, 'utf8'), 'first\n\nsecond-updated\n');
        });
    });

    test('still rejects ambiguous hunks when context matches multiple locations', async () => {
        await withTempWorkspace(async workspaceRoot => {
            const relativePath = 'sample.txt';
            const targetPath = path.join(workspaceRoot, relativePath);
            const original = 'header\ntarget\nfooter\nmiddle\ntarget\nfooter\n';
            await fs.writeFile(targetPath, original, 'utf8');

            await assert.rejects(
                editFileTool.execute(
                    {
                        path: relativePath,
                        patch: '@@ -99,99 +99,99 @@\n-target\n+changed\n footer\n'
                    },
                    { workspaceRoot } as ToolExecutionContext
                ),
                /ambiguous/
            );

            assert.strictEqual(await fs.readFile(targetPath, 'utf8'), original);
        });
    });

    test('truncates very large generated diffs', () => {
        const originalContent = 'start\n' + 'a'.repeat(30000) + '\nend\n';
        const newContent = 'start\n' + 'b'.repeat(30000) + '\nend\n';
        const diff = createUnifiedDiff(originalContent, newContent, 'sample.txt', 1000);

        assert.ok(diff.includes('diff output truncated'));
        assert.ok(diff.length <= 1000);
        assert.ok(diff.endsWith('\n```'));
    });

    test('returns truncated dry-run diffs without writing the file', async () => {
        await withTempWorkspace(async workspaceRoot => {
            const relativePath = 'sample.txt';
            const targetPath = path.join(workspaceRoot, relativePath);
            const originalContent = 'start\n' + 'a'.repeat(30000) + '\nend\n';
            await fs.writeFile(targetPath, originalContent, 'utf8');

            const result = await editFileTool.execute(
                {
                    path: relativePath,
                    edits: [{ oldText: 'a'.repeat(30000), newText: 'b'.repeat(30000) }],
                    dryRun: true
                },
                { workspaceRoot } as ToolExecutionContext
            );

            assert.ok(getResultText(result).includes('diff output truncated'));
            assert.strictEqual(await fs.readFile(targetPath, 'utf8'), originalContent);
        });
    });
});

async function withTempWorkspace<T>(callback: (workspaceRoot: string) => Promise<T>): Promise<T> {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'edit-file-tool-workspace-'));
    try {
        return await callback(tempDir);
    } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
    }
}

function getResultText(result: ToolResult): string {
    return result.content
        .map(item => typeof item.text === 'string' ? item.text : '')
        .join('\n');
}
