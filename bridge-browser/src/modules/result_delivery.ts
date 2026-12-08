import { BRANDING } from "@webcode/shared";
import { type SiteSelectors } from "./config";
import { i18n, t } from "./i18n";
import { Logger } from "./logger";
import { delay } from "./dom_helpers";
import { type EditorElement, readEditorText, writeEditorText } from "./editor_driver";
import { focusWithoutScroll, preserveActiveElement, preserveReadingScrollPosition } from "./focus_preservation";
import { getInputAreaBySelector, getInputAreaElement, getPrimaryScrollElement } from "./page_selectors";
import { showUserAttentionNotification } from "./user_attention";
import {
  buildAttachmentFailureReason,
  createTextAttachmentFile,
  isPasteEventAcknowledged,
  prepareAttachmentGroups,
  toAttachmentFailure,
} from "./attachment_delivery";
import {
  applyAttachmentDeliveryFailures,
  type ToolResultAttachmentFailure,
  type ToolResultAttachmentGroup,
  type ToolResultDeliveryBatch,
} from "./tool_result";

export interface DeliverResultStatus {
  /** Historical flag: true means at least one file paste event was dispatched. */
  uploaded: boolean;
  delivered: boolean;
  attemptedWrite: boolean;
  attemptedUpload: boolean;
}

interface InputWriteResult { delivered: boolean; attemptedWrite: boolean; }

export interface AttachmentPasteDispatchResult {
  acknowledged: boolean;
  dispatched: boolean;
  reason?: string;
}

const INPUT_WRITE_VERIFY_DELAYS_MS = [120, 250, 500];
const TOOL_ATTACHMENT_SETTLE_MS = 2000;
const LEGACY_ATTACHMENT_SETTLE_MS = 800;

export function writeToInputBox(text: string, inputSelector: string): void {
  const inputEl = getInputAreaBySelector(inputSelector);
  if (!inputEl) {
    Logger.log(t("input_not_found"), "error");
    return;
  }
  writeEditorText(inputEl, buildFinalInputText(inputEl, text));
  Logger.log(t("result_written"), "action");
}

export function replaceInputBoxText(text: string, inputSelector: string): boolean {
  const inputEl = getInputAreaBySelector(inputSelector);
  if (!inputEl) {
    Logger.log(t("input_not_found"), "error");
    return false;
  }
  writeEditorText(inputEl, text);
  return true;
}

export async function deliverResult(
  resultBatch: ToolResultDeliveryBatch,
  domSelectors: SiteSelectors
): Promise<DeliverResultStatus> {
  preserveReadingScrollPosition(getPrimaryScrollElement(domSelectors), 1000);
  if (resultBatch.attachmentGroups.length > 0) {
    return deliverResultWithAttachments(resultBatch, domSelectors);
  }
  return deliverTextResult(resultBatch.output, domSelectors);
}

async function deliverTextResult(text: string, domSelectors: SiteSelectors): Promise<DeliverResultStatus> {
  const maxInlineChars = typeof domSelectors.maxInlineChars === "number" ? domSelectors.maxInlineChars : 0;
  const inputEl = getInputAreaElement(domSelectors);
  const finalInlineLength = (inputEl ? buildFinalInputText(inputEl, text) : text).length;

  if (!maxInlineChars || finalInlineLength <= maxInlineChars) {
    const writeResult = await writeToInputBoxWithVerification(text, domSelectors.inputArea);
    if (!writeResult.delivered) {notifyResultDeliveryFailure(false);}
    return toDeliveryStatus(false, writeResult, false);
  }

  const pasteDispatched = await pasteTextAsAttachment(text, domSelectors);
  if (!pasteDispatched) {
    Logger.log("Attachment paste dispatch failed. Falling back to inline result.", "warn");
    const writeResult = await writeToInputBoxWithVerification(text, domSelectors.inputArea);
    if (!writeResult.delivered) {notifyResultDeliveryFailure(false);}
    return toDeliveryStatus(false, writeResult, false);
  }

  Logger.log(`Dispatched oversized result TXT paste (${finalInlineLength} chars inline)`, "action");
  const oversizePrompt = i18n.resources.oversize ??
    "The result exceeds the character limit. It has been attached as a text file. Please read the attached file for the full details.";
  const writeResult = await writeToInputBoxWithVerification(oversizePrompt, domSelectors.inputArea);
  if (!writeResult.delivered) {notifyResultDeliveryFailure(true);}
  return toDeliveryStatus(true, writeResult, true);
}

async function deliverResultWithAttachments(
  resultBatch: ToolResultDeliveryBatch,
  domSelectors: SiteSelectors
): Promise<DeliverResultStatus> {
  const prepared = prepareAttachmentGroups(resultBatch.attachmentGroups);
  const failures: ToolResultAttachmentFailure[] = prepared.failures;
  failures.forEach((failure) => Logger.log(failure.reason, "error"));

  let pasteDispatched = false;
  for (const preparedGroup of prepared.preparedGroups) {
    const pasteResult = await dispatchToolAttachments(preparedGroup.files, domSelectors);
    pasteDispatched = pasteDispatched || pasteResult.dispatched;
    appendPasteFailure(preparedGroup.group, pasteResult, failures);
    if (pasteResult.acknowledged) {
      Logger.log(`Attachment paste acknowledged (${preparedGroup.files.length} file(s))`, "success");
    }
  }

  const outputText = applyAttachmentDeliveryFailures(resultBatch.outputParts, failures).join("\n\n");
  const shouldAttachText = shouldAttachResultText(outputText, domSelectors);
  let resultTextAcknowledged = false;
  let resultTextFailure: string | undefined;
  if (shouldAttachText) {
    const textFile = createTextAttachmentFile(outputText, BRANDING.resultFilePrefix);
    const pasteResult = await dispatchToolAttachments([textFile], domSelectors);
    pasteDispatched = pasteDispatched || pasteResult.dispatched;
    resultTextAcknowledged = pasteResult.acknowledged;
    if (pasteResult.acknowledged) {
      Logger.log("Oversized result text paste acknowledged", "success");
    } else {
      resultTextFailure = `Could not deliver the oversized result text attachment: ${getPasteFailureDetail(pasteResult)}`;
      Logger.log(resultTextFailure, "error");
    }
  }

  if (failures.length > 0) {notifyAttachmentDeliveryFailure(failures[0]?.reason);}
  else if (resultTextFailure) {notifyAttachmentDeliveryFailure(resultTextFailure);}

  const inlineText = getAttachmentInlineText(outputText, shouldAttachText, resultTextAcknowledged);
  const writeResult = await writeToInputBoxWithVerification(inlineText, domSelectors.inputArea);
  if (!writeResult.delivered) {notifyResultDeliveryFailure(true);}
  return toDeliveryStatus(pasteDispatched, writeResult, true);
}

function shouldAttachResultText(text: string, domSelectors: SiteSelectors): boolean {
  const maxInlineChars = domSelectors.maxInlineChars ?? 0;
  if (!maxInlineChars) {return false;}
  const inputEl = getInputAreaElement(domSelectors);
  return (inputEl ? buildFinalInputText(inputEl, text) : text).length > maxInlineChars;
}

async function dispatchToolAttachments(
  files: readonly File[],
  domSelectors: SiteSelectors
): Promise<AttachmentPasteDispatchResult> {
  if (files.length === 0) {
    return { acknowledged: false, dispatched: false, reason: "No attachment file was available for browser delivery." };
  }
  const pasteResult = pasteFilesAsAttachments(files, domSelectors);
  if (pasteResult.dispatched) {await delay(TOOL_ATTACHMENT_SETTLE_MS);}
  return pasteResult;
}

function appendPasteFailure(
  group: ToolResultAttachmentGroup,
  pasteResult: AttachmentPasteDispatchResult,
  failures: ToolResultAttachmentFailure[]
): void {
  if (pasteResult.acknowledged) {return;}
  const reason = buildAttachmentFailureReason(group, getPasteFailureDetail(pasteResult));
  failures.push(toAttachmentFailure(group, reason));
  Logger.log(reason, "error");
}

function getPasteFailureDetail(pasteResult: AttachmentPasteDispatchResult): string {
  return pasteResult.dispatched
    ? "the target page did not acknowledge the simulated paste event. The site may not support file uploads, paste uploads, or this file format."
    : pasteResult.reason ?? "the simulated paste event could not be dispatched.";
}

function getAttachmentInlineText(outputText: string, shouldAttachText: boolean, attachmentAcknowledged: boolean): string {
  if (!shouldAttachText || !attachmentAcknowledged) {return outputText;}
  return i18n.resources.oversize ??
    "The result exceeds the character limit. It has been attached as a text file. Please read the attached file for the full details.";
}

async function writeToInputBoxWithVerification(text: string, inputSelector: string): Promise<InputWriteResult> {
  const inputEl = getInputAreaBySelector(inputSelector);
  if (!inputEl) {
    Logger.log(t("input_not_found"), "error");
    return { delivered: false, attemptedWrite: false };
  }

  const initialText = readEditorText(inputEl);
  const final = buildFinalInputTextFromCurrentText(initialText, text);
  let attemptedWrite = false;

  for (let attempt = 0; attempt < INPUT_WRITE_VERIFY_DELAYS_MS.length; attempt++) {
    const latestInputEl = getInputAreaBySelector(inputSelector);
    if (!latestInputEl) {
      Logger.log(t("input_not_found"), "error");
      return { delivered: false, attemptedWrite };
    }

    attemptedWrite = true;
    try {
      writeEditorText(latestInputEl, final, attempt > 0);
    } catch (error) {
      Logger.log(`Input write attempt failed: ${getErrorMessage(error)}`, "warn");
    }
    await delay(INPUT_WRITE_VERIFY_DELAYS_MS[attempt]);

    const verifiedInputEl = getInputAreaBySelector(inputSelector) ?? latestInputEl;
    if (isInputTextDelivered(verifiedInputEl, final, initialText)) {
      Logger.log(t("result_written"), "action");
      return { delivered: true, attemptedWrite };
    }

    if (attempt < INPUT_WRITE_VERIFY_DELAYS_MS.length - 1) {
      Logger.log(`Input write verification failed. Retrying (${attempt + 1}/${INPUT_WRITE_VERIFY_DELAYS_MS.length})`, "warn");
    }
  }

  Logger.log("Input write failed after verification retries. Auto-send skipped.", "error");
  return { delivered: false, attemptedWrite };
}

function toDeliveryStatus(uploaded: boolean, writeResult: InputWriteResult, attemptedUpload: boolean): DeliverResultStatus {
  return { uploaded, delivered: writeResult.delivered, attemptedWrite: writeResult.attemptedWrite, attemptedUpload };
}

function notifyResultDeliveryFailure(attemptedUpload: boolean): void {
  void showUserAttentionNotification({
    title: "Result Delivery Failed",
    message: attemptedUpload
      ? "Could not verify the file attachment. Check the input box and attachment manually."
      : "Could not write result to input box. Check the page manually.",
  });
}

function notifyAttachmentDeliveryFailure(reason: string | undefined): void {
  void showUserAttentionNotification({
    title: "Attachment Delivery Failed",
    message: reason ?? "The target page did not accept the file attachment.",
  });
}

function buildFinalInputText(inputEl: EditorElement, text: string): string {
  return buildFinalInputTextFromCurrentText(readEditorText(inputEl), text);
}

function buildFinalInputTextFromCurrentText(currentText: string, text: string): string {
  const cur = currentText.replace(/\r\n/g, "\n").replace(/\n+/g, "\n").trim();
  return cur ? `${cur}\n\n${text}` : text;
}

function isInputTextDelivered(inputEl: EditorElement, expectedFinalText: string, initialText: string): boolean {
  const current = normalizeInputTextForComparison(readEditorText(inputEl));
  const expected = normalizeInputTextForComparison(expectedFinalText);
  if (current === expected) {return true;}
  if (!current) {return false;}
  const initial = normalizeInputTextForComparison(initialText);
  if (!initial) {return true;}
  return current.replace(/\s+/g, "") !== initial.replace(/\s+/g, "");
}

function normalizeInputTextForComparison(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

export async function pasteTextAsAttachment(
  text: string,
  domSelectors: SiteSelectors,
  filenamePrefix: string = BRANDING.resultFilePrefix
): Promise<boolean> {
  const pasteResult = pasteFilesAsAttachments([createTextAttachmentFile(text, filenamePrefix)], domSelectors);
  if (!pasteResult.dispatched) {return false;}
  await delay(LEGACY_ATTACHMENT_SETTLE_MS);
  return true;
}

export function pasteFilesAsAttachments(
  files: readonly File[],
  domSelectors: SiteSelectors
): AttachmentPasteDispatchResult {
  const inputEl = getInputAreaElement(domSelectors);
  if (!inputEl) {return { acknowledged: false, dispatched: false, reason: "The target page input area was not found." };}
  if (files.length === 0) {return { acknowledged: false, dispatched: false, reason: "No files were available for the simulated paste." };}

  try {
    const clipboardData = new DataTransfer();
    files.forEach((file) => clipboardData.items.add(file));
    return preserveActiveElement(() => {
      focusWithoutScroll(inputEl);
      const pasteEvent = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData });
      const notCanceled = inputEl.dispatchEvent(pasteEvent);
      return { acknowledged: isPasteEventAcknowledged(notCanceled, pasteEvent.defaultPrevented), dispatched: true };
    });
  } catch (error) {
    const reason = `The simulated paste event failed: ${getErrorMessage(error)}.`;
    Logger.log(`Attachment paste dispatch failed: ${reason}`, "warn");
    return { acknowledged: false, dispatched: false, reason };
  }
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
