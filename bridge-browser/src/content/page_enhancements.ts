import { getThemeMode, toggleThemeMode } from "../modules/theme";
import type { AutoInitPromptController } from "./auto_init_prompt";

export interface WorkPanelQuickActions {
  onInsertInitPrompt: () => Promise<boolean>;
  onToggleAutoApprove: (nextValue: boolean) => Promise<boolean>;
}

interface QuickActionWiringOptions {
  autoInitPrompt: AutoInitPromptController;
  onAutoApproveSynced: (enabled: boolean) => void;
}

export function createWorkPanelQuickActions(options: QuickActionWiringOptions): WorkPanelQuickActions {
  return {
    async onInsertInitPrompt(): Promise<boolean> {
      const result = await options.autoInitPrompt.appendManualInitPrompt();
      return result.success;
    },
    onToggleAutoApprove(nextValue: boolean): Promise<boolean> {
      return new Promise((resolve) => {
        chrome.runtime.sendMessage(
          { type: "SET_AUTO_APPROVE_TOOLS", autoApproveTools: nextValue },
          (response: unknown) => {
            if (chrome.runtime.lastError) {
              resolve(false);
              return;
            }
            const ok = Boolean(
              response && typeof response === "object" && (response as { success?: unknown }).success === true
            );
            if (ok) {
              options.onAutoApproveSynced(nextValue);
            }
            resolve(ok);
          }
        );
      });
    },
  };
}

export function createQuickBar(actions: WorkPanelQuickActions, autoApproveTools: boolean): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "quick-bar";

  const initBtn = document.createElement("button");
  initBtn.type = "button";
  initBtn.className = "quick-btn";
  initBtn.textContent = "插入 @webcode";
  initBtn.onclick = () => {
    initBtn.disabled = true;
    void actions.onInsertInitPrompt().then((ok) => {
      initBtn.textContent = ok ? "已插入 @webcode" : "未找到输入框";
      setTimeout(() => {
        initBtn.textContent = "插入 @webcode";
        initBtn.disabled = false;
      }, 1200);
    });
  };

  const permBtn = document.createElement("button");
  permBtn.type = "button";
  permBtn.className = autoApproveTools ? "quick-btn active" : "quick-btn";
  permBtn.setAttribute("aria-pressed", String(autoApproveTools));
  permBtn.textContent = autoApproveTools ? "完全权限：开" : "完全权限：关";
  permBtn.onclick = () => {
    permBtn.disabled = true;
    void actions.onToggleAutoApprove(!autoApproveTools).finally(() => {
      permBtn.disabled = false;
    });
  };

  const isDark = getThemeMode() === "dark";
  const themeBtn = document.createElement("button");
  themeBtn.type = "button";
  themeBtn.className = isDark ? "quick-btn active" : "quick-btn";
  themeBtn.setAttribute("aria-pressed", String(isDark));
  themeBtn.textContent = isDark ? "夜间" : "白天";
  themeBtn.title = "切换白天 / 夜间主题（全局同步）";
  themeBtn.onclick = () => {
    toggleThemeMode();
  };

  bar.append(initBtn, permBtn, themeBtn);
  return bar;
}
