import { BRANDING, isBootstrapOnlyToolName, PROTOCOL } from "@webcode/shared";
import type { SiteSelectors } from "../modules/config";
import * as UI from "../modules/ui";
import { i18n, t } from "../modules/i18n";
import { Logger } from "../modules/logger";
import type { ToolExecutionPayload } from "../types";
import { buildWebcodeInitPrompt } from "./init_context";
import {
  buildStoredApprovalEntries,
  getApprovalLabel,
  isPayloadApproved,
  persistApprovalRule,
  type ApprovalState,
} from "./approval_policy";
import { grantCommandApproval, preflightCommand } from "./command_preflight";
import type { ToolActivityStatus } from "./tool_activity";
import {
  ExecutionLane,
  formatSuccessfulResult,
  getErrorMessage,
  normalizeToolResponse,
  toError,
} from "./tool_executor_support";
import { type ToolRequestIdentity, type ToolRequestRegistry } from "./tool_request_registry";

const CODEX_SUBAGENT_TOOL_NAMES = new Set(["codex_subagent", "codex_subagent_batch"]);
const READ_ONLY_FAST_TOOL_NAMES = new Set([
  "read_file",
  "search_code",
  "search_files",
  "get_project_context",
  "get_project_rules",
  "list_tools",
  "list_skills",
  "read_skill",
]);

interface ToolExecutorOptions {
  getSelectors: () => SiteSelectors | null;
  getSiteId: () => string | null;
  getWorkspaceId: () => string;
  getApprovalState: () => ApprovalState;
  getAutoApproveTools: () => boolean;
  onActivityStatusChange: (
    identity: ToolRequestIdentity,
    status: ToolActivityStatus,
    message?: string
  ) => void;
  onRequestSettled?: (requestKey: string) => void;
  requestRegistry: ToolRequestRegistry;
  scheduleMainLoop: (delayMs: number) => void;
}

interface QueuedApprovalRequest {
  request: ToolExecutionRequest;
  reject: (error: Error) => void;
  resolve: (approved: boolean) => void;
}

interface ToolExecutionRequest {
  identity: ToolRequestIdentity;
  payload: ToolExecutionPayload;
}

export class ToolExecutor {
  private readonly approvalQueue: QueuedApprovalRequest[] = [];
  private readonly pendingApprovals = new Map<string, Promise<boolean>>();
  private readonly serialLane: ExecutionLane<ToolExecutionRequest>;
  private readonly readOnlyLane: ExecutionLane<ToolExecutionRequest>;
  private readonly codexLane: ExecutionLane<ToolExecutionRequest>;
  private isApprovalQueueRunning = false;
  /** 正在执行（含排队/审批/执行中）的 Codex 子代理工具调用的 requestKey。 */
  private readonly activeCodexRequestKeys = new Set<string>();

  public constructor(private readonly options: ToolExecutorOptions) {
    const runRequest = (request: ToolExecutionRequest): Promise<void> => this.executeQueuedRequest(request);
    this.serialLane = new ExecutionLane(runRequest);
    this.readOnlyLane = new ExecutionLane(runRequest);
    this.codexLane = new ExecutionLane(runRequest);
  }

  public execute(payload: ToolExecutionPayload, identity: ToolRequestIdentity): void {
    const request: ToolExecutionRequest = {
      identity,
      payload,
    };

    // Normal capture flow assigns a stable identity in ToolCallTracker before execution.
    if (CODEX_SUBAGENT_TOOL_NAMES.has(payload.name)) {
      this.activeCodexRequestKeys.add(identity.requestKey);
      this.options.onActivityStatusChange(identity, "queued");
      this.codexLane.enqueue(request);
      return;
    }
    this.options.onActivityStatusChange(identity, "queued");
    if (READ_ONLY_FAST_TOOL_NAMES.has(payload.name)) {
      this.readOnlyLane.enqueue(request);
      return;
    }
    this.serialLane.enqueue(request);
  }

  /** 是否有正在执行（含排队/审批/执行中）的 Codex 子代理工具调用。 */
  public hasActiveCodexRequests(): boolean {
    return this.activeCodexRequestKeys.size > 0;
  }

  /** 返回当前标签页活跃的 Codex 子代理 requestKey 集合，用于多标签页审批隔离。 */
  public getActiveCodexRequestKeys(): ReadonlySet<string> {
    return this.activeCodexRequestKeys;
  }

  private queueApprovalIfNeeded(request: ToolExecutionRequest): Promise<boolean> | null {
    if (!this.needsApproval(request.payload)) {return null;}

    const requestKey = request.identity.requestKey;
    const existingApproval = this.pendingApprovals.get(requestKey);
    if (existingApproval) {return existingApproval;}

    const approval = new Promise<boolean>((resolve, reject) => {
      this.approvalQueue.push({
        request,
        reject: (error) => reject(error),
        resolve,
      });
    });
    this.pendingApprovals.set(requestKey, approval);
    void this.processApprovalQueue();

    return approval;
  }

  private async processApprovalQueue(): Promise<void> {
    if (this.isApprovalQueueRunning) {return;}

    this.isApprovalQueueRunning = true;
    try {
      while (this.approvalQueue.length > 0) {
        const approvalRequest = this.approvalQueue.shift();
        if (!approvalRequest) {continue;}

        try {
          if (!this.needsApproval(approvalRequest.request.payload)) {
            this.pendingApprovals.delete(approvalRequest.request.identity.requestKey);
            this.options.onActivityStatusChange(approvalRequest.request.identity, "queued");
            approvalRequest.resolve(true);
            continue;
          }

          this.options.onActivityStatusChange(approvalRequest.request.identity, "awaiting_approval");
          Logger.log(`${t("hitl_intercept")}: ${approvalRequest.request.payload.name}`, "warn");
          const approved = await this.requestToolApproval(approvalRequest.request);
          approvalRequest.resolve(approved);
        } catch (error) {
          this.pendingApprovals.delete(approvalRequest.request.identity.requestKey);
          approvalRequest.reject(toError(error));
        }
      }
    } finally {
      this.isApprovalQueueRunning = false;
      if (this.approvalQueue.length > 0) {
        void this.processApprovalQueue();
      }
    }
  }

  private async executeQueuedRequest(request: ToolExecutionRequest): Promise<void> {
    try {
      await this.runQueuedTool(request);
    } catch (error) {
      this.failQueuedTool(request, error);
    } finally {
      this.activeCodexRequestKeys.delete(request.identity.requestKey);
    }
  }

  private async runQueuedTool(request: ToolExecutionRequest): Promise<void> {
    if (request.payload.name === PROTOCOL.initToolName) {
      this.options.onActivityStatusChange(request.identity, "executing");
      await this.initializeWebcode(request);
      return;
    }

    if (isBootstrapOnlyToolName(request.payload.name)) {
      this.rejectBootstrapOnlyTool(request);
      return;
    }

    const preflight = await preflightCommand(request.payload);
    const resolution = await this.resolveRiskApproval(request, preflight);
    if (!resolution.approved) {return;}

    this.options.onActivityStatusChange(request.identity, "executing");
    await this.performExecution(request, resolution.approvalToken);
  }

  /**
   * 根据命令预检结果决定是否放行，并返回可选的审批 token。
   * blocked 直接抛错拒绝；requires_confirmation 在完全权限模式下直接放行，
   * 否则弹窗申请 token；其余高风险走通用审批队列。
   */
  private async resolveRiskApproval(
    request: ToolExecutionRequest,
    preflight: Awaited<ReturnType<typeof preflightCommand>>
  ): Promise<{ approved: boolean; approvalToken?: string }> {
    if (preflight?.risk?.level === "blocked") {
      throw new Error(`Command blocked by security policy: ${preflight.risk.reasons.join(" ")}`);
    }
    if (preflight?.risk?.level !== "requires_confirmation") {
      return { approved: await this.waitForApproval(request) };
    }
    // 完全权限模式下，高风险命令不再弹窗、不再申请 approval token，直接执行。
    if (this.options.getAutoApproveTools()) {
      Logger.log(`⚡ Auto-approved high-risk command: ${request.payload.name}`, "warn");
      return { approved: true };
    }
    this.options.onActivityStatusChange(request.identity, "awaiting_approval");
    const approved = await this.requestToolApproval(request, {
      mandatory: true,
      riskReasons: preflight.risk.reasons,
    });
    if (!approved) {return { approved: false };}
    if (!preflight.challengeId) {
      throw new Error("Gateway did not return a command approval challenge.");
    }
    return { approved: true, approvalToken: await grantCommandApproval(preflight.challengeId) };
  }

  private async waitForApproval(request: ToolExecutionRequest): Promise<boolean> {
    const requestKey = request.identity.requestKey;
    if (!this.needsApproval(request.payload)) {
      this.pendingApprovals.delete(requestKey);
      return true;
    }

    const approval = this.pendingApprovals.get(requestKey) ?? this.queueApprovalIfNeeded(request);
    if (!approval) {return true;}

    try {
      return await approval;
    } finally {
      this.pendingApprovals.delete(requestKey);
    }
  }

  private needsApproval(payload: ToolExecutionPayload): boolean {
    if (payload.name === PROTOCOL.initToolName || isBootstrapOnlyToolName(payload.name)) {return false;}
    if (this.options.getAutoApproveTools()) {return false;}
    return !isPayloadApproved(payload, this.options.getApprovalState());
  }

  private notifySettled(requestKey: string): void {
    this.options.onRequestSettled?.(requestKey);
    this.options.scheduleMainLoop(50);
  }

  private failQueuedTool(request: ToolExecutionRequest, error: unknown): void {
    const message = getErrorMessage(error) || "Tool execution failed.";
    this.options.requestRegistry.markSettled(request.identity.requestKey);
    this.options.onActivityStatusChange(request.identity, "failed", message);
    Logger.log(`${t("exec_fail")}: ${message}`, "error");
    this.options.requestRegistry.saveToolResult(
      request.identity.requestKey,
      message,
      { isError: true, toolName: request.payload.name }
    );
    this.notifySettled(request.identity.requestKey);
  }

  private async initializeWebcode(request: ToolExecutionRequest): Promise<void> {
    const finalPrompt = await buildWebcodeInitPrompt({
      siteId: this.options.getSiteId(),
    });

    this.options.requestRegistry.saveRawResult(request.identity.requestKey, finalPrompt);
    this.options.requestRegistry.markSettled(request.identity.requestKey);
    this.options.onActivityStatusChange(request.identity, "succeeded");
    this.notifySettled(request.identity.requestKey);
  }

  private performExecution(
    request: ToolExecutionRequest,
    approvalToken?: string
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(
          {
            type: "EXECUTE_TOOL",
            payload: {
              ...request.payload,
              internal_call_id: request.identity.requestKey,
            },
            approvalToken,
          },
          (response: unknown) => {
            this.options.requestRegistry.markSettled(request.identity.requestKey);

            if (chrome.runtime.lastError) {
              const errorMessage = chrome.runtime.lastError.message ?? "Tool execution failed.";
              this.options.onActivityStatusChange(request.identity, "failed", errorMessage);
              Logger.log(`${t("exec_fail")}: ${errorMessage}`, "error");
              this.options.requestRegistry.saveToolResult(
                request.identity.requestKey,
                errorMessage,
                { isError: true, toolName: request.payload.name }
              );
              this.notifySettled(request.identity.requestKey);
              resolve();
              return;
            }

            const result = normalizeToolResponse(response);
            if (result.success) {
              this.options.onActivityStatusChange(request.identity, "succeeded");
              Logger.log(`${t("exec_success")}: ${request.payload.name}`, "success");
              const output = formatSuccessfulResult(request.payload.name, result.data);
              this.options.requestRegistry.saveToolResult(
                request.identity.requestKey,
                output.text,
                {
                  attachments: output.attachments,
                  toolName: request.payload.name,
                }
              );
            } else {
              this.options.onActivityStatusChange(
                request.identity,
                "failed",
                result.error ?? "Tool execution failed."
              );
              Logger.log(`${t("exec_fail")}: ${result.error}`, "error");
              this.options.requestRegistry.saveToolResult(
                request.identity.requestKey,
                result.error ?? "Tool execution failed.",
                { isError: true, toolName: request.payload.name }
              );
            }

            this.notifySettled(request.identity.requestKey);
            resolve();
          }
        );
      } catch (error) {
        reject(toError(error));
      }
    });
  }

  private rejectBootstrapOnlyTool(request: ToolExecutionRequest): void {
    const message = i18n.lang === "zh"
      ? [
        `工具 ${request.payload.name} 仅供 ${BRANDING.productName} 初始化使用，不能由模型直接调用。`,
        "请根据已初始化的工具和技能列表继续。",
      ].join("")
      : [
        `Tool ${request.payload.name} is reserved for ${BRANDING.productName} initialization and cannot be called directly by the model.`,
        " Continue with the initialized tool and skill lists.",
      ].join("");

    this.options.requestRegistry.markSettled(request.identity.requestKey);
    this.options.onActivityStatusChange(request.identity, "failed", message);
    Logger.log(`${t("exec_fail")}: ${message}`, "error");
    this.options.requestRegistry.saveToolResult(
      request.identity.requestKey,
      message,
      { isError: true, toolName: request.payload.name }
    );
    this.notifySettled(request.identity.requestKey);
  }

  private requestToolApproval(
    request: ToolExecutionRequest,
    modalOptions: UI.ApprovalModalOptions = {}
  ): Promise<boolean> {
    return new Promise((resolve) => {
      UI.showConfirmationModal(
        request.payload,
        (scope) => {
          this.focusInput();

          if (scope && !modalOptions.mandatory) {
            persistApprovalRule(request.payload, scope, this.options.getApprovalState());
            void chrome.storage.local.set({
              [`allowed_tools_${this.options.getWorkspaceId()}`]: buildStoredApprovalEntries(this.options.getApprovalState()),
            });
            Logger.log(`⚡ Approval saved for '${getApprovalLabel(request.payload, scope)}' in this workspace`, "action");
          }

          resolve(true);
        },
        (reason) => {
          this.options.requestRegistry.markSettled(request.identity.requestKey);
          this.options.onActivityStatusChange(
            request.identity,
            "rejected",
            reason || "No reason provided."
          );
          this.focusInput();
          Logger.log(`${t("hitl_rejected")}: ${request.payload.name}`, "error");
          this.options.requestRegistry.saveToolResult(
            request.identity.requestKey,
            `User rejected execution. Reason: ${reason || "No reason provided."}`,
            { isError: true, toolName: request.payload.name }
          );
          this.notifySettled(request.identity.requestKey);
          resolve(false);
        },
        modalOptions
      );
    });
  }

  private focusInput(): void {
    const selectors = this.options.getSelectors();
    if (!selectors) {return;}

    UI.focusInputArea(selectors);
  }
}
