import { normalizeAutoSendDelaySeconds } from "@webcode/shared";
import { getAutoSendAction, getAutoSendAttemptLimit } from "./auto_send_policy";
import { setAutoSendState, type AutoSendState } from "./auto_send_state";
import { type SiteSelectors } from "./config";
import { isEditorCleared, submitEditor } from "./editor_driver";
import { preserveActiveElement, preserveReadingScrollPosition } from "./focus_preservation";
import { t } from "./i18n";
import { Logger } from "./logger";
import { getInputAreaElement, getPrimaryScrollElement, isStopButtonVisible } from "./page_selectors";
import { showUserAttentionNotification } from "./user_attention";

export type AutoSendResult = "cancelled" | "disabled" | "failed" | "sent";

interface ActiveAutoSend {
  cancel: (shouldLog: boolean) => void;
  timer: NodeJS.Timeout | null;
}

let activeAutoSend: ActiveAutoSend | null = null;

const AUTO_SEND_INITIAL_DELAY_MS = 350;
const AUTO_SEND_SETTLE_MS = 1200;
const AUTO_SEND_RETRY_MS = 1600;
const MAX_BUSY_GENERATION_WAITS = 30;

export interface AutoSendConfig {
  autoSend: boolean;
  autoSendDelaySeconds: number;
  hasFileUpload: boolean;
  requestKeys?: readonly string[];
}

export function cancelAutoSend(): void {
  if (activeAutoSend) {activeAutoSend.cancel(true);}
  else {setAutoSendState(null);}
}

export function triggerAutoSend(config: AutoSendConfig, domSelectors: SiteSelectors): Promise<AutoSendResult> {
  const reportState = (state: AutoSendState) => setAutoSendState({ ...state, requestKeys: config.requestKeys });
  activeAutoSend?.cancel(false);
  if (!config.autoSend) {
    reportState({ phase: "disabled" });
    return Promise.resolve("disabled");
  }

  let retryCount = 0;
  let busyWaitCount = 0;
  const maxRetries = getAutoSendAttemptLimit(config.hasFileUpload);
  const delayMs = normalizeAutoSendDelaySeconds(config.autoSendDelaySeconds) * 1000;
  const getInputEl = () => getInputAreaElement(domSelectors);

  return new Promise((resolve) => {
    let settled = false;

    const finish = (result: AutoSendResult, shouldLogCancellation = false) => {
      if (settled) {return;}
      settled = true;
      if (activeAutoSend?.timer) {clearTimeout(activeAutoSend.timer);}
      activeAutoSend = null;
      removeInputListener();
      reportState({ phase: result });
      if (shouldLogCancellation && result === "cancelled") {
        Logger.log("🚫 Auto-send cancelled (New activity detected)", "warn");
      }
      resolve(result);
    };

    const failWithNotification = () => notifyAutoSendFailure(finish);

    const schedule = (callback: () => void, waitMs: number) => {
      if (settled) {return;}
      const timer = setTimeout(() => {
        if (activeAutoSend?.timer === timer) {activeAutoSend.timer = null;}
        callback();
      }, waitMs);
      if (activeAutoSend) {activeAutoSend.timer = timer;}
    };

    const scheduleSend = (waitMs: number, isRetry = retryCount > 0) => {
      schedule(trySend, waitMs);
      reportState(waitMs >= 1000
        ? { phase: "waiting", sendAt: Date.now() + waitMs, isRetry }
        : { phase: "sending" });
    };

    const scheduleRetry = () => {
      retryCount++;
      if (retryCount < maxRetries) {
        scheduleSend(Math.max(AUTO_SEND_RETRY_MS, delayMs), true);
      } else {
        failWithNotification();
      }
    };

    const trySend = () => {
      if (isEditorCleared(domSelectors)) {
        Logger.log(t("send_success_cleared"), "success");
        finish("sent");
        return;
      }
      if (isStopButtonVisible(domSelectors)) {
        busyWaitCount++;
        if (busyWaitCount <= MAX_BUSY_GENERATION_WAITS) {
          scheduleSend(Math.max(AUTO_SEND_RETRY_MS, delayMs), retryCount > 0);
        } else {
          failWithNotification();
        }
        return;
      }

      reportState({ phase: "sending" });
      preserveReadingScrollPosition(getPrimaryScrollElement(domSelectors), 1500);
      preserveActiveElement(() => submitEditor(getInputEl(), domSelectors, getAutoSendAction(retryCount), retryCount));
      schedule(() => {
        if (isEditorCleared(domSelectors) || isStopButtonVisible(domSelectors)) {
          Logger.log(t("send_success_cleared"), "success");
          finish("sent");
          return;
        }
        scheduleRetry();
      }, AUTO_SEND_SETTLE_MS);
    };

    activeAutoSend = {
      cancel: (shouldLog) => finish(isEditorCleared(domSelectors) ? "sent" : "cancelled", shouldLog),
      timer: null,
    };
    const removeInputListener = watchUserInput(getInputEl, () => finish("cancelled", true));
    if (delayMs > 0) {
      Logger.log(t("auto_send_waiting").replace("{seconds}", String(delayMs / 1000)), "info");
    }
    scheduleSend(Math.max(AUTO_SEND_INITIAL_DELAY_MS, delayMs), false);
  });
}

function notifyAutoSendFailure(finish: (result: AutoSendResult) => void): void {
  Logger.log(t("auto_send_timeout"), "error");
  void showUserAttentionNotification({ title: "Auto-Send Failed", message: "Could not send message." });
  finish("failed");
}

function watchUserInput(getInputEl: () => HTMLElement | null, onInput: () => void): () => void {
  const listener = (event: Event) => {
    const inputEl = getInputEl();
    if (event.isTrusted && inputEl && event.composedPath().includes(inputEl)) {
      onInput();
    }
  };
  document.addEventListener("input", listener, true);
  return () => document.removeEventListener("input", listener, true);
}
