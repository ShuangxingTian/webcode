import type { SiteSelectors } from "../modules/config";
import * as UI from "../modules/ui";
import { INLINE_CARD_ATTR } from "../modules/visual_status_styles";
import type { ToolExecutionPayload } from "../types";

export interface RecordedToolResult {
  text: string;
  isError: boolean;
  durationMs?: number;
}

export interface ToolCardSyncOptions {
  getSelectors: () => SiteSelectors | null;
  getRecordedResult: (requestKey: string) => RecordedToolResult | undefined;
  isRequestRunning: (requestKey: string) => boolean;
}

interface BoundToolCard {
  el: HTMLElement;
  payload?: ToolExecutionPayload;
}

function looksLikeStreamingToolCall(text: string): boolean {
  if (!text.startsWith("{")) {return false;}
  return text.includes("\"mcp_action\"") && (text.includes("\"call\"") || text.length < 48);
}

function looksLikeCompletedToolCall(text: string): boolean {
  if (!text.startsWith("{") || !text.endsWith("}")) {return false;}
  return text.includes("\"mcp_action\"") && text.includes("\"call\"");
}

function extractToolMeta(text: string): Partial<ToolExecutionPayload> {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    return {
      name: typeof parsed.name === "string" ? parsed.name : undefined,
      purpose: typeof parsed.purpose === "string" ? parsed.purpose : undefined,
      arguments: parsed.arguments && typeof parsed.arguments === "object"
        ? parsed.arguments as Record<string, unknown>
        : undefined,
    };
  } catch {
    return {};
  }
}

/**
 * 统一负责页面上所有工具调用卡片与用户侧 context/result 卡片的同步与折叠。
 *
 * 职责：
 * 1. 维护 requestKey -> 代码块 DOM 元素的绑定表，工具完成时通过 syncRequest 主动推送最终结果。
 * 2. 通过单一微任务合并的 MutationObserver 实时折叠流式工具调用、历史会话卡片及用户侧 tool_result。
 * 3. 严格以 requestRegistry 的 isRunning / getRecordedResult 为准，避免运行中卡片被误标为完成。
 */
export class ToolCardSync {
  private readonly boundElements = new Map<string, BoundToolCard>();
  private observerStarted = false;

  public constructor(private readonly options: ToolCardSyncOptions) {}

  public start(): void {
    if (this.observerStarted || typeof MutationObserver === "undefined" || !document.body) {
      return;
    }
    this.observerStarted = true;
    let queued = false;
    const schedule = (): void => {
      if (queued) {return;}
      queued = true;
      queueMicrotask(() => {
        queued = false;
        this.runVisualPass();
      });
    };
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        const target = mutation.target instanceof HTMLElement
          ? mutation.target
          : mutation.target.parentElement;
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

  public bindRequest(requestKey: string, el: HTMLElement, payload?: ToolExecutionPayload): void {
    this.boundElements.set(requestKey, { el, payload });
    el.dataset.mcpRequestKey ??= requestKey;
    this.syncRequest(requestKey);
  }

  public syncRequest(requestKey: string): void {
    const bound = this.boundElements.get(requestKey);
    if (!bound) {return;}
    if (bound.el.isConnected === false) {
      this.boundElements.delete(requestKey);
      return;
    }
    this.syncElement(bound.el, requestKey, bound.payload);
  }

  public syncElement(
    el: HTMLElement,
    requestKey?: string,
    payload?: ToolExecutionPayload
  ): void {
    const key = requestKey ?? el.dataset.mcpRequestKey;
    const recorded = key ? this.options.getRecordedResult(key) : undefined;
    const baseMeta = payload ?? extractToolMeta((el.textContent ?? "").trim());

    if (recorded) {
      const meta = { ...baseMeta, result: recorded };
      if (recorded.isError) {
        UI.markVisualError(el, meta);
      } else {
        UI.markVisualSuccess(el, meta);
      }
      return;
    }

    if ((key && this.options.isRequestRunning(key)) || payload) {
      UI.markVisualProcessing(el, baseMeta);
    }
  }

  public runVisualPass(): void {
    const selectors = this.options.getSelectors();
    UI.collapseWebcodeContextBlocks(selectors);
    if (!selectors) {return;}

    const messages = Array.from(document.querySelectorAll(selectors.messageBlocks));
    for (let i = 0; i < messages.length; i += 1) {
      this.foldMessageToolCalls(messages[i], selectors, i === messages.length - 1);
    }
  }

  private foldMessageToolCalls(message: Element, selectors: SiteSelectors, isLatest: boolean): void {
    const codeElements = Array.from(message.querySelectorAll<HTMLElement>(selectors.codeBlocks));
    for (const el of codeElements) {
      this.foldCodeElement(el, isLatest);
    }
  }

  private foldCodeElement(el: HTMLElement, isLatest: boolean): void {
    if (this.shouldSkipFold(el)) {return;}

    const key = el.dataset.mcpRequestKey;
    const recorded = key ? this.options.getRecordedResult(key) : undefined;
    if (recorded) {
      this.syncElement(el, key, this.boundElements.get(key ?? "")?.payload);
      return;
    }
    if (this.isFoldRunning(el, key)) {return;}
    this.foldPendingCodeElement(el, isLatest);
  }

  private shouldSkipFold(el: HTMLElement): boolean {
    if (el.closest?.(`[${INLINE_CARD_ATTR}="true"]`)) {return true;}
    return el.dataset.mcpState === "success" || el.dataset.mcpState === "error";
  }

  private isFoldRunning(el: HTMLElement, key?: string): boolean {
    return el.dataset.mcpState === "processing" || Boolean(key && this.options.isRequestRunning(key));
  }

  private foldPendingCodeElement(el: HTMLElement, isLatest: boolean): void {
    const text = (el.textContent ?? "").trim();
    if (isLatest) {
      if (looksLikeStreamingToolCall(text)) {
        UI.markVisualProcessing(el);
      }
      return;
    }
    if (looksLikeCompletedToolCall(text)) {
      UI.markVisualSuccess(el);
    }
  }
}
