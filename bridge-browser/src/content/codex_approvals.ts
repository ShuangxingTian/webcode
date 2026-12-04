import * as UI from "../modules/ui";
import { Logger } from "../modules/logger";
import type { ToolExecutionPayload } from "../types";

export interface CodexApprovalItem {
  id: string;
  runId: string;
  parentCallId?: string;
  method: string;
  detail: string;
}

export interface ListCodexApprovalsResponse {
  success: boolean;
  approvals?: CodexApprovalItem[];
  error?: string;
}

interface ResolveCodexApprovalResponse {
  success: boolean;
  error?: string;
}

interface CodexApprovalsControllerOptions {
  /** 当前是否处于已连接状态；未连接时不轮询。 */
  isConnected: () => boolean;
  /** 是否存在活跃的 Codex 子代理工具调用；无活跃调用时不访问网关。 */
  hasActiveCodexRequests: () => boolean;
  /** 可选：当前标签页活跃的 Codex 调用 key 集合，用于按 parentCallId 过滤跨标签页审批。 */
  getActiveCodexRequestKeys?: () => ReadonlySet<string>;
  /** 拉取待审批列表。 */
  listApprovals: () => Promise<ListCodexApprovalsResponse>;
  /** 提交审批决定。 */
  resolveApproval: (id: string, approved: boolean) => Promise<ResolveCodexApprovalResponse>;
  /** 串行展示人工确认弹窗，返回用户是否批准。 */
  showApproval: (payload: ToolExecutionPayload) => Promise<boolean>;
  /** 轮询间隔，默认 800ms。 */
  pollIntervalMs?: number;
  /** 定时器注入点，便于测试。 */
  setTimer?: (callback: () => void, delayMs: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

const DEFAULT_POLL_INTERVAL_MS = 800;

/**
 * 浏览器侧 Codex 人工审批轮询控制器。
 *
 * 仅在已连接时按固定间隔拉取 pending 审批；一次轮询完成前不会发起下一次请求（不重叠）。
 * 新出现的审批项串行复用统一确认弹窗，由真实用户确认/拒绝，确认后 POST decision，
 * 失败时记录并可重试。网页模型无法自行审批。
 */
export class CodexApprovalsController {
  private readonly pollIntervalMs: number;
  private readonly setTimer: (callback: () => void, delayMs: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  private running = false;
  private timer: unknown = null;
  private pollInFlight = false;
  /** 已经在弹窗中处理或已决定、尚未从服务端列表移除的审批，避免重复弹窗。 */
  private readonly handledIds = new Set<string>();
  /** 串行处理弹窗与 POST 的尾部 Promise。 */
  private serialTail: Promise<void> = Promise.resolve();

  public constructor(private readonly options: CodexApprovalsControllerOptions) {
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.setTimer = options.setTimer ?? ((cb, delay) => setTimeout(cb, delay));
    this.clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  public start(): void {
    if (this.running) {return;}
    this.running = true;
    this.scheduleNextPoll();
  }

  public stop(): void {
    this.running = false;
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
  }

  /** 连接状态变化时统一入口：已连接启动，断开停止。 */
  public updateConnection(isConnected: boolean): void {
    if (isConnected) {
      this.start();
    } else {
      this.stop();
    }
  }

  public isRunning(): boolean {
    return this.running;
  }

  private scheduleNextPoll(): void {
    if (!this.running) {return;}
    this.timer = this.setTimer(() => {
      this.timer = null;
      void this.pollOnce().finally(() => {
        if (this.running) {this.scheduleNextPoll();}
      });
    }, this.pollIntervalMs);
  }

  /** 执行一次轮询；若上一次还没结束则直接跳过，保证请求不重叠。 */
  public async pollOnce(): Promise<void> {
    if (this.pollInFlight) {return;}
    if (!this.options.isConnected()) {return;}
    if (!this.options.hasActiveCodexRequests()) {return;}
    this.pollInFlight = true;
    try {
      const response = await this.options.listApprovals();
      if (!response.success || !response.approvals) {
        if (response.error) {
          Logger.log(`[Codex] list approvals failed: ${response.error}`, "warn");
        }
        return;
      }
      this.enqueueApprovals(response.approvals);
    } catch (error) {
      Logger.log(`[Codex] list approvals error: ${getErrorMessage(error)}`, "warn");
    } finally {
      this.pollInFlight = false;
    }
  }

  private enqueueApprovals(approvals: CodexApprovalItem[]): void {
    const activeKeys = this.options.getActiveCodexRequestKeys?.();
    for (const approval of approvals) {
      if (activeKeys && approval.parentCallId && !activeKeys.has(approval.parentCallId)) {continue;}
      if (this.handledIds.has(approval.id)) {continue;}
      this.handledIds.add(approval.id);
      const item = approval;
      this.serialTail = this.serialTail
        .then(() => this.processApproval(item))
        .catch((error) => {
          Logger.log(`[Codex] approval processing error: ${getErrorMessage(error)}`, "error");
        });
    }
  }

  private async processApproval(approval: CodexApprovalItem): Promise<void> {
    if (!this.options.isConnected()) {return;}
    const approved = await this.options.showApproval(buildApprovalPayload(approval));
    await this.submitDecision(approval, approved);
  }

  /** 提交决定，失败时重试有限次；最终仍失败则记录错误。 */
  private async submitDecision(approval: CodexApprovalItem, approved: boolean): Promise<void> {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const response = await this.options.resolveApproval(approval.id, approved);
        if (response.success) {
          Logger.log(
            `[Codex] approval ${approved ? "approved" : "rejected"}: ${approval.id}`,
            "info"
          );
          return;
        }
        Logger.log(
          `[Codex] resolve approval failed (attempt ${attempt}/${maxAttempts}): ${response.error ?? "unknown"}`,
          "warn"
        );
      } catch (error) {
        Logger.log(
          `[Codex] resolve approval error (attempt ${attempt}/${maxAttempts}): ${getErrorMessage(error)}`,
          "warn"
        );
      }
    }
    this.handledIds.delete(approval.id);
    Logger.log(`[Codex] giving up resolving approval ${approval.id} after retries`, "error");
  }
}

/**
 * 将 Codex 审批项映射为确认弹窗通用 payload。
 * 名称固定为 codex_subagent，arguments 携带 method/runId/detail 供弹窗展示。
 */
export function buildApprovalPayload(approval: CodexApprovalItem): ToolExecutionPayload {
  return {
    name: "codex_subagent",
    arguments: {
      method: approval.method,
      runId: approval.runId,
      detail: approval.detail,
      ...(approval.parentCallId ? { parentCallId: approval.parentCallId } : {}),
    },
    purpose: approval.detail,
  };
}

/**
 * 用统一确认弹窗展示 Codex 审批，返回用户是否批准。
 * mandatory: true 确保用户只能逐次确认/拒绝，无法保存「始终允许」。
 */
function showCodexApprovalModal(payload: ToolExecutionPayload): Promise<boolean> {
  return new Promise((resolve) => {
    UI.showConfirmationModal(
      payload,
      () => resolve(true),
      () => resolve(false),
      { mandatory: true }
    );
  });
}

/**
 * 用扩展后台消息构建并返回 Codex 审批轮询控制器。
 * 把 chrome.runtime 通信集中在此，避免 content/main.ts 膨胀。
 */
export function createCodexApprovalsController(
  isConnected: () => boolean,
  hasActiveCodexRequests: () => boolean,
  getActiveCodexRequestKeys?: () => ReadonlySet<string>
): CodexApprovalsController {
  return new CodexApprovalsController({
    isConnected,
    hasActiveCodexRequests,
    getActiveCodexRequestKeys,
    listApprovals: () => sendRuntimeMessage<ListCodexApprovalsResponse>({ type: "LIST_CODEX_APPROVALS" }),
    resolveApproval: (id, approved) =>
      sendRuntimeMessage<ResolveCodexApprovalResponse>({ type: "RESOLVE_CODEX_APPROVAL", id, approved }),
    showApproval: (payload) => showCodexApprovalModal(payload),
  });
}

function sendRuntimeMessage<T>(message: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response: T) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message ?? "Runtime message failed."));
        return;
      }
      resolve(response);
    });
  });
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
