import type { SiteSelectors } from "./config";
import {
  createWrenchSvg,
  detectPageTheme,
  ensureVisualStatusStyle,
  formatCharCount,
  INLINE_CARD_ATTR,
} from "./visual_status_styles";

type ContextKind = "init" | "result";

interface ParsedResultItem {
  name: string;
  isError: boolean;
  preview: string;
}

interface DetectedContext {
  kind: ContextKind;
  name: string;
  purpose: string;
  badgeText: string;
  state: "success" | "error";
  rawText: string;
  items: ParsedResultItem[];
  stateKey: string;
}

interface ContextUiState { expanded: boolean; rawVisible: boolean }

const USER_MESSAGE_SELECTORS = [
  "user-query-content .query-text",
  "user-query .query-text",
  "[data-message-author-role='user']",
  "[data-testid='user-message']",
  ".ds-message.d29f3d7d",
  ".user-message-content",
].join(", ");

const BUBBLE_WRAPPER_SELECTOR = ".user-query-bubble-with-background, user-query-content";
const CARD_MAP = new WeakMap<HTMLElement, HTMLElement>();
const RAW_TEXT_MAP = new WeakMap<HTMLElement, string>();
const CONTEXT_UI_STATE = new Map<string, ContextUiState>();

function makeEl<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) {node.textContent = text;}
  return node;
}

export function collapseWebcodeContextBlocks(domSelectors?: SiteSelectors | null): void {
  const candidates = collectUserMessageContainers(domSelectors);
  if (candidates.length === 0) {return;}

  const theme = detectPageTheme();
  for (const target of candidates) {
    const text = (target.textContent ?? "").trim();
    const detected = classifyContextMessage(text);
    if (!detected) {continue;}
    ensureVisualStatusStyle();
    upsertContextCard(target, detected, theme);
  }
}

function collectUserMessageContainers(domSelectors?: SiteSelectors | null): HTMLElement[] {
  const nodes = Array.from(document.querySelectorAll<HTMLElement>(USER_MESSAGE_SELECTORS));
  const assistantSelector = domSelectors?.messageBlocks;
  const result: HTMLElement[] = [];
  for (const el of nodes) {
    if (el.closest(`[${INLINE_CARD_ATTR}="true"]`)) {continue;}
    if (el.querySelector("textarea, [contenteditable='true']")) {continue;}
    if (assistantSelector && el.closest(assistantSelector)) {continue;}
    if (nodes.some((other) => other !== el && other.contains(el))) {continue;}
    result.push(el);
  }
  return result;
}

function buildStateKey(kind: ContextKind, text: string): string {
  return `${kind}:${text.replace(/\s+/g, " ").trim().slice(0, 140)}`;
}

function formatResultPayload(parsed: Record<string, unknown>): string {
  const raw = typeof parsed.error === "string" ? parsed.error : typeof parsed.output === "string" ? parsed.output : "";
  if (!raw) {return JSON.stringify(parsed, null, 2).slice(0, 1200);}
  try {
    const inner = JSON.parse(raw) as Record<string, unknown>;
    const parts: string[] = [];
    if (typeof inner.summary === "string" && inner.summary) {parts.push(inner.summary);}
    if (typeof inner.stdout === "string" && inner.stdout.trim()) {parts.push(inner.stdout.trim());}
    if (typeof inner.stderr === "string" && inner.stderr.trim()) {parts.push(`stderr: ${inner.stderr.trim()}`);}
    if (parts.length > 0) {return parts.join("\n").slice(0, 1400);}
  } catch {
    // Plain text output.
  }
  return raw.slice(0, 1400);
}

/**
 * Balanced-brace JSON scanner that extracts top-level `{ "mcp_action": "result", ... }` objects
 * accurately even when tool output contains nested markdown fences or arbitrary braces.
 */
export function parseToolResultItems(text: string): ParsedResultItem[] {
  const items: ParsedResultItem[] = [];
  let index = 0;
  while (index < text.length) {
    const start = text.indexOf("{", index);
    if (start < 0) {break;}
    const end = findBalancedObjectEnd(text, start);
    if (end < 0) {index = start + 1; continue;}
    const candidate = text.slice(start, end + 1);
    if (candidate.includes("\"mcp_action\"") && candidate.includes("\"result\"")) {
      try {
        const parsed = JSON.parse(candidate) as Record<string, unknown>;
        if (parsed.mcp_action === "result") {
          items.push({
            name: typeof parsed.name === "string" ? parsed.name : "tool_result",
            isError: parsed.status === "error",
            preview: formatResultPayload(parsed),
          });
          index = end + 1;
          continue;
        }
      } catch {
        // Ignore malformed fragment and keep scanning.
      }
    }
    index = start + 1;
  }
  return items;
}

function findBalancedObjectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {escaped = false; continue;}
      if (ch === "\\") {escaped = true; continue;}
      if (ch === '"') {inString = false;}
      continue;
    }
    if (ch === '"') {inString = true; continue;}
    if (ch === "{") {depth += 1; continue;}
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) {return i;}
    }
  }
  return -1;
}

function buildResultContext(text: string, chars: string, items: ParsedResultItem[]): DetectedContext {
  const count = items.length;
  const errorCount = items.filter((item) => item.isError).length;
  const singleName = count === 1 && items[0] ? items[0].name : "tool_result";
  const namesSummary = items.map((item) => item.name).join(", ");
  return {
    kind: "result",
    name: singleName,
    purpose: count > 1 ? `回填 ${count} 项结果 · ${namesSummary}` : "工具结果回填",
    badgeText: errorCount > 0 ? `${errorCount} 项失败 · ${chars}` : `已回填 · ${chars}`,
    state: errorCount > 0 ? "error" : "success",
    rawText: text,
    items,
    stateKey: buildStateKey("result", text),
  };
}

function classifyContextMessage(text: string): DetectedContext | null {
  if (text.length < 80) {return null;}
  const chars = formatCharCount(text.length);
  if (text.includes("# webcode Available Tools") || (text.includes("# 角色设定") && text.includes("webcode"))) {
    return {
      kind: "init",
      name: "webcode_context",
      purpose: "初始化工具定义与工作区上下文",
      badgeText: `已注入 · ${chars}`,
      state: "success",
      rawText: text,
      items: [],
      stateKey: buildStateKey("init", text),
    };
  }
  if (!text.includes("\"mcp_action\"") || !text.includes("\"result\"")) {return null;}
  const items = parseToolResultItems(text);
  if (items.length === 0) {return null;}
  return buildResultContext(text, chars, items);
}

function saveContextState(card: HTMLElement): void {
  const key = card.dataset.wcCardKey;
  if (!key) {return;}
  CONTEXT_UI_STATE.set(key, {
    expanded: card.dataset.expanded === "true",
    rawVisible: card.dataset.rawVisible === "true",
  });
}

function buildContextCardHeader(card: HTMLElement): HTMLElement {
  const header = makeEl("div", "wc-card-header");
  header.setAttribute("role", "button");
  header.setAttribute("tabindex", "0");
  const left = makeEl("div", "wc-card-left");
  left.append(createWrenchSvg("wc-card-icon"), makeEl("span", "wc-card-name"), makeEl("span", "wc-card-purpose"));
  const badgeEl = makeEl("span", "wc-card-badge");
  badgeEl.append(makeEl("span", "wc-card-dot"), makeEl("span", "wc-card-badge-text"));
  const chevronEl = makeEl("span", "wc-card-chevron", "▾");
  const right = makeEl("div", "wc-card-right");
  right.append(badgeEl, chevronEl);
  header.append(left, right);
  const toggle = () => {
    const nextExpanded = card.dataset.expanded !== "true";
    card.dataset.expanded = String(nextExpanded);
    header.setAttribute("aria-expanded", String(nextExpanded));
    chevronEl.textContent = nextExpanded ? "▴" : "▾";
    saveContextState(card);
  };
  header.addEventListener("click", (event) => { event.stopPropagation(); toggle(); });
  header.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); toggle(); }
  });
  return header;
}

function buildContextCardBody(card: HTMLElement): HTMLElement {
  const body = makeEl("div", "wc-card-body");
  const actions = makeEl("div", "wc-body-actions");
  const rawBtn = makeEl("button", "wc-btn wc-raw-btn", "<> 查看原文");
  rawBtn.type = "button";
  rawBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    const showRaw = card.dataset.rawVisible !== "true";
    card.dataset.rawVisible = String(showRaw);
    rawBtn.textContent = showRaw ? "<> 隐藏原文" : "<> 查看原文";
    saveContextState(card);
  });
  const copyBtn = makeEl("button", "wc-btn wc-copy-btn", "复制");
  copyBtn.type = "button";
  copyBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    const raw = RAW_TEXT_MAP.get(card) ?? "";
    if (raw && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(raw).then(() => {
        copyBtn.textContent = "已复制";
        window.setTimeout(() => { copyBtn.textContent = "复制"; }, 1400);
      });
    }
  });
  actions.append(rawBtn, copyBtn);
  body.append(makeEl("div", "wc-card-purpose-full"), makeEl("div", "wc-param-list"), actions, makeEl("pre", "wc-result-pre wc-raw-pre"));
  return body;
}

function renderResultItems(listEl: HTMLElement, items: ParsedResultItem[]): void {
  listEl.textContent = "";
  listEl.style.display = items.length > 0 ? "" : "none";
  for (const item of items) {
    const row = makeEl("div", "wc-param-item");
    const keyEl = makeEl("div", "wc-param-key");
    const dot = makeEl("span", "wc-param-dot");
    dot.dataset.status = item.isError ? "error" : "ok";
    keyEl.append(dot, makeEl("span", "", `${item.name} (${item.isError ? "失败" : "成功"})`));
    row.append(keyEl, makeEl("pre", "wc-param-val", item.preview));
    listEl.appendChild(row);
  }
}

function syncContextCard(card: HTMLElement, detected: DetectedContext, theme: string): void {
  card.dataset.wcCardKey = detected.stateKey;
  card.dataset.webcodeTheme = theme;
  card.dataset.mcpState = detected.state;
  card.dataset.wcLen = String(detected.rawText.length);
  RAW_TEXT_MAP.set(card, detected.rawText);
  const nameEl = card.querySelector(".wc-card-name");
  if (nameEl) {nameEl.textContent = detected.name;}
  const purposeEl = card.querySelector(".wc-card-purpose");
  if (purposeEl) {purposeEl.textContent = detected.purpose;}
  const fullEl = card.querySelector<HTMLElement>(".wc-card-purpose-full");
  if (fullEl) {
    fullEl.textContent = detected.kind === "init"
      ? `webcode 初始化提示词与可用工具定义（${formatCharCount(detected.rawText.length)}）`
      : detected.purpose;
  }
  const badgeEl = card.querySelector(".wc-card-badge-text");
  if (badgeEl) {badgeEl.textContent = detected.badgeText;}
  const listEl = card.querySelector<HTMLElement>(".wc-param-list");
  if (listEl) {renderResultItems(listEl, detected.items);}
  const rawPre = card.querySelector(".wc-raw-pre");
  if (rawPre) {rawPre.textContent = detected.rawText;}
}

function applySavedContextState(card: HTMLElement, state?: ContextUiState): void {
  const expanded = state?.expanded === true;
  const rawVisible = state?.rawVisible === true;
  card.dataset.expanded = String(expanded);
  card.dataset.rawVisible = String(rawVisible);
  card.querySelector(".wc-card-header")?.setAttribute("aria-expanded", String(expanded));
  const chevron = card.querySelector(".wc-card-chevron");
  if (chevron) {chevron.textContent = expanded ? "▴" : "▾";}
  const rawBtn = card.querySelector(".wc-raw-btn");
  if (rawBtn) {rawBtn.textContent = rawVisible ? "<> 隐藏原文" : "<> 查看原文";}
}

function findReusableCard(target: HTMLElement): HTMLElement | undefined {
  const mapped = CARD_MAP.get(target);
  if (mapped?.isConnected) {return mapped;}
  const prev = target.previousElementSibling;
  if (prev instanceof HTMLElement && prev.getAttribute(INLINE_CARD_ATTR) === "true") {
    CARD_MAP.set(target, prev);
    return prev;
  }
  return undefined;
}

function upsertContextCard(target: HTMLElement, detected: DetectedContext, theme: string): void {
  target.dataset.mcpCollapsed = "true";
  const bubble = target.closest<HTMLElement>(BUBBLE_WRAPPER_SELECTOR);
  if (bubble) {bubble.dataset.webcodeContextBubble = "true";}

  const existing = findReusableCard(target);
  if (existing) {
    if (existing.dataset.webcodeTheme !== theme || existing.dataset.wcLen !== String(detected.rawText.length)) {
      syncContextCard(existing, detected, theme);
    }
    return;
  }
  const card = document.createElement("div");
  card.setAttribute(INLINE_CARD_ATTR, "true");
  card.dataset.webcodeCardKind = "context";
  card.append(buildContextCardHeader(card), buildContextCardBody(card));
  syncContextCard(card, detected, theme);
  applySavedContextState(card, CONTEXT_UI_STATE.get(detected.stateKey));
  if (target.parentElement) {target.parentElement.insertBefore(card, target);}
  CARD_MAP.set(target, card);
}
