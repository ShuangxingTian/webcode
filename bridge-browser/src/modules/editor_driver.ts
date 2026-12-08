import { type SiteSelectors } from "./config";
import { type AutoSendAction } from "./auto_send_policy";
import { isElementVisible } from "./dom_helpers";
import { focusWithoutScroll, preserveActiveElement } from "./focus_preservation";
import { t } from "./i18n";
import { Logger } from "./logger";
import {
  getInputAreaElement,
  getSendButton,
  isSendButtonActuallyStopButton,
} from "./page_selectors";

export type EditorElement = HTMLElement | HTMLInputElement | HTMLTextAreaElement;

const FAST_CONTENTEDITABLE_WRITE_THRESHOLD = 1000;

export function isTextControl(inputEl: HTMLElement): inputEl is HTMLInputElement | HTMLTextAreaElement {
  return inputEl instanceof HTMLInputElement || inputEl instanceof HTMLTextAreaElement;
}

export function readEditorText(inputEl: EditorElement): string {
  if (isTextControl(inputEl)) {
    return inputEl.value;
  }
  return inputEl.innerText ?? inputEl.textContent ?? "";
}

export function isEditorCleared(domSelectors: SiteSelectors): boolean {
  const latestInput = getInputAreaElement(domSelectors);
  return Boolean(latestInput && readEditorText(latestInput).trim().length === 0);
}

/**
 * Writes `text` into the target chat composer without stealing scroll position.
 * Uses O(1) structured `<p>` replacement for long contenteditable writes (e.g. Gemini Quill,
 * ChatGPT ProseMirror) to avoid synchronous line-by-line reflow freezes.
 */
export function writeEditorText(
  inputEl: EditorElement,
  text: string,
  forceDirect = false
): void {
  preserveActiveElement(() => {
    focusWithoutScroll(inputEl);
    let wroteViaExecCommand = false;
    const isContentEditable = !isTextControl(inputEl);
    const preferDirectWrite = forceDirect || (isContentEditable && text.length >= FAST_CONTENTEDITABLE_WRITE_THRESHOLD);

    if (!preferDirectWrite) {
      try {
        const selected = document.execCommand("selectAll", false);
        wroteViaExecCommand = selected && document.execCommand("insertText", false, text);
      } catch {
        // Fall through to direct write.
      }
    }

    if (!wroteViaExecCommand) {
      if (isTextControl(inputEl)) {
        setTextControlValue(inputEl, text);
      } else {
        setContentEditableValue(inputEl, text);
      }
    }

    dispatchEditorInputEvents(inputEl, text);
  });
}

export function submitEditor(
  inputEl: HTMLElement | null,
  domSelectors: SiteSelectors,
  action: AutoSendAction,
  attemptIndex: number
): void {
  if (inputEl) {
    inputEl.dispatchEvent(new Event("input", { bubbles: true }));
    inputEl.dispatchEvent(new Event("change", { bubbles: true }));
  }

  if (action === "ctrl-enter" || action === "enter") {
    if (!inputEl) {
      Logger.log(t("input_not_found"), "error");
      return;
    }
    const withCtrl = action === "ctrl-enter";
    dispatchEnterKey(inputEl, withCtrl);
    Logger.log(`Auto-send fallback: ${withCtrl ? "Ctrl+Enter" : "Enter"} (${attemptIndex + 1})`, "action");
    return;
  }

  const btnNow = getSendButton(domSelectors);
  if (isSendButtonReady(btnNow)) {
    if (!isSendButtonActuallyStopButton(domSelectors, btnNow)) {
      clickSendButton(btnNow);
      Logger.log(`${t("auto_send_attempt")} (${attemptIndex + 1})`, "action");
    }
  } else if (!btnNow) {
    Logger.log(t("send_btn_missing"), "warn");
  } else {
    Logger.log(t("send_btn_disabled"), "warn");
  }
}

function setTextControlValue(inputEl: HTMLInputElement | HTMLTextAreaElement, text: string): void {
  const prototype = inputEl instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype;
  const valueDescriptor = Object.getOwnPropertyDescriptor(prototype, "value");
  valueDescriptor?.set?.call(inputEl, text);
  if (inputEl.value !== text) {
    inputEl.value = text;
  }
}

function setContentEditableValue(inputEl: HTMLElement, text: string): void {
  if (isStructuredContentEditable(inputEl) && canReplaceChildren(inputEl)) {
    const paragraph = document.createElement("p");
    paragraph.textContent = text;
    inputEl.replaceChildren(paragraph);
    inputEl.classList?.remove("ql-blank");
    placeCaretAtEnd(paragraph);
    return;
  }
  if (typeof HTMLElement !== "undefined" && inputEl instanceof HTMLElement) {
    inputEl.textContent = text;
    return;
  }
  inputEl.innerText = text;
}

function isStructuredContentEditable(inputEl: HTMLElement): boolean {
  return Boolean(
    inputEl.classList?.contains("ql-editor") ||
    inputEl.classList?.contains("ProseMirror") ||
    inputEl.querySelector?.(":scope > p")
  );
}

function canReplaceChildren(inputEl: HTMLElement): boolean {
  return typeof document !== "undefined" &&
    typeof document.createElement === "function" &&
    typeof inputEl.replaceChildren === "function";
}

function placeCaretAtEnd(target: HTMLElement): void {
  if (typeof document === "undefined" || typeof window === "undefined") {return;}
  if (typeof document.createRange !== "function" || typeof window.getSelection !== "function") {return;}
  try {
    const range = document.createRange();
    range.selectNodeContents(target);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  } catch {
    // Ignore selection errors in detached or synthetic editors.
  }
}

function dispatchEditorInputEvents(inputEl: HTMLElement, text: string): void {
  if (typeof InputEvent === "function") {
    try {
      inputEl.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    } catch {
      inputEl.dispatchEvent(new Event("input", { bubbles: true }));
    }
  } else {
    inputEl.dispatchEvent(new Event("input", { bubbles: true }));
  }
  inputEl.dispatchEvent(new Event("change", { bubbles: true }));
  if (typeof KeyboardEvent === "function") {
    try {
      inputEl.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true }));
      inputEl.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
    } catch {
      // Ignore synthetic KeyboardEvent restrictions in test environments.
    }
  }
}

function isSendButtonReady(btn: HTMLButtonElement | null): btn is HTMLButtonElement {
  if (!btn || btn.disabled || btn.getAttribute("aria-disabled") === "true") {return false;}
  return isElementVisible(btn);
}

function clickSendButton(btn: HTMLElement): void {
  focusWithoutScroll(btn);
  const mouseEventTypes: Array<"pointerdown" | "mousedown" | "pointerup" | "mouseup"> = [
    "pointerdown",
    "mousedown",
    "pointerup",
    "mouseup",
  ];
  for (const type of mouseEventTypes) {
    btn.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
  }
  btn.click();
}

function dispatchEnterKey(inputEl: HTMLElement, withCtrl: boolean): void {
  focusWithoutScroll(inputEl);
  const init: KeyboardEventInit = {
    key: "Enter",
    code: "Enter",
    bubbles: true,
    cancelable: true,
    ctrlKey: withCtrl,
    shiftKey: false,
  };
  inputEl.dispatchEvent(new KeyboardEvent("keydown", init));
  inputEl.dispatchEvent(new KeyboardEvent("keypress", init));
  inputEl.dispatchEvent(new KeyboardEvent("keyup", init));
}
