import * as vscode from 'vscode';

import {
    cleanupCodexWorktrees,
    terminateAllCodexSubagents
} from '../tools/codex-subagent';
import { t } from '../i18n';

const CLEAN_CODEX_WORKTREES_COMMAND = 'webcode-gateway.cleanupCodexWorktrees';
const TERMINATE_CODEX_SUBAGENTS_COMMAND = 'webcode-gateway.terminateAllCodexSubagents';

export function registerCodexSubagentCommands(context: vscode.ExtensionContext): void {
    context.subscriptions.push(
        vscode.commands.registerCommand(TERMINATE_CODEX_SUBAGENTS_COMMAND, async () => {
            await terminateAllCodexSubagents();
            void vscode.window.showInformationMessage(t('codex_subagents_terminated'));
        }),
        vscode.commands.registerCommand(CLEAN_CODEX_WORKTREES_COMMAND, async () => {
            const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            if (!root) {
                void vscode.window.showErrorMessage(t('codex_cleanup_requires_workspace'));
                return;
            }
            try {
                const removed = await cleanupCodexWorktrees(root);
                void vscode.window.showInformationMessage(
                    t('codex_cleanup_done', { count: removed.length })
                );
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                void vscode.window.showErrorMessage(t('codex_cleanup_failed', { message }));
            }
        })
    );
}
