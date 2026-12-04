import type { SiteSelectors } from "../modules/config";
import { getThemeMode, toggleThemeMode } from "../modules/theme";
import * as UI from "../modules/ui";
import { INLINE_CARD_ATTR } from "../modules/visual_status_styles";
import type { ToolExecutionPayload } from "../types";
import type { AutoInitPromptController } from "./auto_init_prompt";

export interface WorkPanelQuickActions {
  onInsertInitPrompt: () => Promise<boolean>;
  onToggleAutoApprove: (nextValue: boolean) => Promise<boolean>;
}

interface QuickActionWiringOptions {
  autoInitPrompt: AutoInitPromptController;
  getSelectors?: () => SiteSelectors | null;
  onAutoApproveSynced: (enabled: boolean) => void;
}

let fastObserverStarted = false;

function looksLikeStreamingToolCall(text: string): boolean {
  if (!text.startsWith("{")) {return false;}
  return text.includes("\"mcp_action\"") && (text.includes("\"call\"") || text.length < 48);
}

function runFastVisualPass(selectors: SiteSelectors | null): void {
  UI.collapseWebcodeContextBlocks(selectors);
  if (!selectors) {return;}
  const latest = UI.getLatestResponseCodeBlocks(selectors);
  if (!latest) {return;}
  for (const el of latest.codeElements) {
    if (!(el instanceof HTMLElement)) {continue;}
    if (el.dataset.mcpState === "success" || el.dataset.mcpState === "error") {continue;}
    const text = (el.textContent ?? "").trim();
    if (looksLikeStreamingToolCall(text)) {
      UI.markVisualProcessing(el);
    }
  }
}

function startFastVisualObserver(getSelectors: () => SiteSelectors | null): void {
  if (fastObserverStarted || typeof MutationObserver === "undefined" || !document.body) {return;}
  fastObserverStarted = true;
  let queued = false;
  const schedule = () => {
    if (queued) {return;}
    queued = true;
    queueMicrotask(() => {
      queued = false;
      runFastVisualPass(getSelectors());
    });
  };
  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      const target = m.target instanceof HTMLElement ? m.target : m.target.parentElement;
      if (target?.closest(`[${INLINE_CARD_ATTR}="true"]`)) {
        continue;
      }
      schedule();
      break;
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  schedule();
}

export function applyToolCallVisual(
  codeElement: HTMLElement,
  payload: ToolExecutionPayload,
  isProcessing: boolean,
  result?: { text: string; isError: boolean; durationMs?: number }
): void {
  const meta = { ...payload, result };
  if (isProcessing) {
    UI.markVisualProcessing(codeElement, meta);
  } else if (result?.isError) {
    UI.markVisualError(codeElement, meta);
  } else {
    UI.markVisualSuccess(codeElement, meta);
  }
}

export function createWorkPanelQuickActions(options: QuickActionWiringOptions): WorkPanelQuickActions {
  if (options.getSelectors) {
    startFastVisualObserver(options.getSelectors);
  }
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
            const ok = Boolean(response && typeof response === "object" && (response as { success?: unknown }).success === true);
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
