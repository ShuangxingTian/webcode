import { t } from "./i18n";
import {
  createWrenchSvg,
  detectPageTheme,
  ensureVisualStatusStyle,
  formatCharCount,
  formatDurationMs,
  INLINE_CARD_ATTR,
} from "./visual_status_styles";

type VisualState = "processing" | "success" | "error";

export interface VisualToolResult {
  text: string;
  isError?: boolean;
  durationMs?: number;
}

export interface VisualToolMeta {
  name?: string;
  purpose?: string;
  arguments?: Record<string, unknown>;
  result?: VisualToolResult;
}

interface ResolvedVisualMeta {
  toolName: string;
  purpose: string;
  args: Record<string, unknown>;
  argsSignature: string;
  resultText: string;
  resultError: boolean;
  resultDuration: string;
}

interface CardUiState { expanded: boolean; rawVisible: boolean; resultExpanded: boolean }

const CARD_MAP = new WeakMap<HTMLElement, HTMLElement>();
const RESULT_TEXT_MAP = new WeakMap<HTMLElement, string>();
const CARD_UI_STATE = new Map<string, CardUiState>();

function makeEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) {node.textContent = text;}
  return node;
}

function findCodeBlockContainer(element: HTMLElement): HTMLElement {
  const pre = element.tagName.toLowerCase() === "pre" ? element : element.closest("pre");
  let container: HTMLElement = pre instanceof HTMLElement ? pre : element;
  for (let depth = 0; depth < 3; depth += 1) {
    const parent = container.parentElement;
    if (!(parent instanceof HTMLElement) || parent === document.body || parent === document.documentElement) {break;}
    if (parent.tagName.toLowerCase() === "code-block") {container = parent; break;}
    if (isSingleCodeBlockWrapper(parent)) {container = parent; continue;}
    break;
  }
  return container;
}

function isSingleCodeBlockWrapper(el: HTMLElement): boolean {
  if (el.querySelectorAll("pre").length !== 1) {return false;}
  if (el.querySelector("p, ul, ol, h1, h2, h3, h4, h5, h6, blockquote, table")) {return false;}
  const cls = typeof el.className === "string" ? el.className.toLowerCase() : "";
  const tag = el.tagName.toLowerCase();
  if (tag.includes("code") || cls.includes("code-block") || cls.includes("codeblock") || cls.includes("md-code") || cls.includes("contain-inline-size")) {
    return true;
  }
  return el.children.length <= 2;
}

function extractPartialField(raw: string, field: string): string | undefined {
  const match = new RegExp(`"${field}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(raw);
  return match ? match[1].replace(/\\"/g, '"').replace(/\\n/g, " ") : undefined;
}

function extractFallbackMeta(element: HTMLElement): VisualToolMeta {
  const raw = (element.textContent ?? "").trim();
  if (!raw.startsWith("{")) {return {};}
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const args = parsed.arguments && typeof parsed.arguments === "object" && !Array.isArray(parsed.arguments)
      ? parsed.arguments as Record<string, unknown>
      : undefined;
    return {
      name: typeof parsed.name === "string" ? parsed.name : undefined,
      purpose: typeof parsed.purpose === "string" ? parsed.purpose : undefined,
      arguments: args,
    };
  } catch {
    return { name: extractPartialField(raw, "name"), purpose: extractPartialField(raw, "purpose") };
  }
}

function safeStringifyArgs(args: Record<string, unknown>): string {
  try { return JSON.stringify(args); } catch { return "{}"; }
}

function normalizeResultMeta(res?: VisualToolResult): { resultText: string; resultError: boolean; resultDuration: string } {
  if (!res) {return { resultText: "", resultError: false, resultDuration: "" };}
  return { resultText: res.text, resultError: res.isError === true, resultDuration: formatDurationMs(res.durationMs) };
}

function resolveVisualMeta(element: HTMLElement, meta?: VisualToolMeta): ResolvedVisualMeta {
  const input = meta ?? {};
  const fallback = input.name && input.arguments ? {} : extractFallbackMeta(element);
  const toolName = (input.name ?? fallback.name ?? "tool_call").trim() || "tool_call";
  const purpose = (input.purpose ?? fallback.purpose ?? "").trim().replace(/\s+/g, " ");
  const args = input.arguments ?? fallback.arguments ?? {};
  return { toolName, purpose, args, argsSignature: safeStringifyArgs(args), ...normalizeResultMeta(input.result) };
}

function isCardUpToDate(
  element: HTMLElement,
  card: HTMLElement | undefined,
  next: { state: VisualState; label: string; theme: string; resolved: ResolvedVisualMeta }
): boolean {
  const { state, label, theme, resolved } = next;
  return Boolean(
    card?.isConnected &&
    element.dataset.mcpState === state &&
    card.dataset.mcpState === state &&
    card.dataset.mcpStatusLabel === label &&
    card.dataset.webcodeTheme === theme &&
    card.dataset.mcpToolName === resolved.toolName &&
    card.dataset.mcpPurpose === resolved.purpose &&
    card.dataset.mcpArgsSig === resolved.argsSignature &&
    card.dataset.mcpResultLen === String(resolved.resultText.length) &&
    card.dataset.mcpResultDur === resolved.resultDuration
  );
}

function formatParamValue(value: unknown): string {
  if (typeof value === "string") {return value;}
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}

function renderArguments(listEl: HTMLElement, args: Record<string, unknown>): void {
  listEl.textContent = "";
  const entries = Object.entries(args);
  listEl.style.display = entries.length > 0 ? "" : "none";
  for (const [key, value] of entries) {
    const item = makeEl("div", "wc-param-item");
    const keyEl = makeEl("div", "wc-param-key");
    keyEl.append(makeEl("span", "wc-param-dot"), makeEl("span", "", key));
    item.append(keyEl, makeEl("pre", "wc-param-val", formatParamValue(value)));
    listEl.appendChild(item);
  }
}

function saveCardUiState(card: HTMLElement): void {
  const key = card.dataset.wcCardKey;
  if (!key) {return;}
  CARD_UI_STATE.set(key, {
    expanded: card.dataset.expanded === "true",
    rawVisible: card.dataset.rawVisible === "true",
    resultExpanded: card.dataset.resultExpanded === "true",
  });
}

function buildCardHeader(card: HTMLElement): HTMLElement {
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
    saveCardUiState(card);
  };
  header.addEventListener("click", (event) => { event.stopPropagation(); toggle(); });
  header.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); toggle(); }
  });
  return header;
}

function buildCardBody(card: HTMLElement, container: HTMLElement): HTMLElement {
  const body = makeEl("div", "wc-card-body");
  const actions = makeEl("div", "wc-body-actions");
  const rawBtn = makeEl("button", "wc-btn wc-raw-btn", "<> 查看原文");
  rawBtn.type = "button";
  rawBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    const showRaw = card.dataset.rawVisible !== "true";
    card.dataset.rawVisible = String(showRaw);
    rawBtn.textContent = showRaw ? "<> 隐藏原文" : "<> 查看原文";
    saveCardUiState(card);
    if (showRaw) {delete container.dataset.mcpCollapsed;} else {container.dataset.mcpCollapsed = "true";}
  });
  actions.appendChild(rawBtn);
  body.append(makeEl("div", "wc-card-purpose-full"), makeEl("div", "wc-param-list"), actions);
  return body;
}

function buildResultSection(card: HTMLElement): HTMLElement {
  const sec = makeEl("div", "wc-result-sec");
  const bar = makeEl("div", "wc-result-bar");
  const meta = makeEl("div", "wc-result-meta");
  meta.append(makeEl("span", "wc-result-dot"), makeEl("span", "wc-result-title", "结果"), makeEl("span", "wc-result-stats"));
  const copyBtn = makeEl("button", "wc-btn wc-copy-btn", "复制");
  copyBtn.type = "button";
  copyBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    const text = RESULT_TEXT_MAP.get(card) ?? "";
    if (text && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(() => {
        copyBtn.textContent = "已复制";
        window.setTimeout(() => { copyBtn.textContent = "复制"; }, 1400);
      });
    }
  });
  const chevron = makeEl("span", "wc-card-chevron wc-result-chevron", "▾");
  const right = makeEl("div", "wc-result-right");
  right.append(copyBtn, chevron);
  bar.append(meta, right);
  const resultBody = makeEl("div", "wc-result-body");
  resultBody.appendChild(makeEl("pre", "wc-result-pre"));
  bar.addEventListener("click", (event) => {
    event.stopPropagation();
    const nextOpen = card.dataset.resultExpanded !== "true";
    card.dataset.resultExpanded = String(nextOpen);
    chevron.textContent = nextOpen ? "▴" : "▾";
    saveCardUiState(card);
  });
  sec.append(bar, resultBody);
  return sec;
}

function applySavedUiState(card: HTMLElement, container: HTMLElement, state?: CardUiState): void {
  const expanded = state?.expanded === true;
  const rawVisible = state?.rawVisible === true;
  const resultExpanded = state?.resultExpanded === true;
  card.dataset.expanded = String(expanded);
  card.dataset.rawVisible = String(rawVisible);
  card.dataset.resultExpanded = String(resultExpanded);
  card.querySelector(".wc-card-header")?.setAttribute("aria-expanded", String(expanded));
  const chevron = card.querySelector(".wc-card-header .wc-card-chevron");
  if (chevron) {chevron.textContent = expanded ? "▴" : "▾";}
  const rawBtn = card.querySelector(".wc-raw-btn");
  if (rawBtn) {rawBtn.textContent = rawVisible ? "<> 隐藏原文" : "<> 查看原文";}
  const resChevron = card.querySelector(".wc-result-chevron");
  if (resChevron) {resChevron.textContent = resultExpanded ? "▴" : "▾";}
  if (rawVisible) {delete container.dataset.mcpCollapsed;} else {container.dataset.mcpCollapsed = "true";}
}

function ensureInlineCard(element: HTMLElement, container: HTMLElement, stateKey: string): HTMLElement {
  const existing = CARD_MAP.get(element);
  if (existing?.isConnected) {return existing;}
  const prev = container.previousElementSibling;
  if (prev instanceof HTMLElement && prev.getAttribute(INLINE_CARD_ATTR) === "true") {
    CARD_MAP.set(element, prev);
    return prev;
  }
  const card = document.createElement("div");
  card.setAttribute(INLINE_CARD_ATTR, "true");
  card.dataset.wcCardKey = stateKey;
  card.append(buildCardHeader(card), buildCardBody(card, container), buildResultSection(card));
  applySavedUiState(card, container, CARD_UI_STATE.get(stateKey));
  if (container.parentElement) {container.parentElement.insertBefore(card, container);}
  CARD_MAP.set(element, card);
  return card;
}

function setOptionalText(el: HTMLElement | null, text: string): void {
  if (!el) {return;}
  el.textContent = text;
  el.style.display = text ? "" : "none";
}

function syncCardResult(card: HTMLElement, resolved: ResolvedVisualMeta): void {
  const hasResult = resolved.resultText.length > 0;
  card.dataset.hasResult = String(hasResult);
  card.dataset.resultError = String(resolved.resultError);
  if (!hasResult) {return;}
  RESULT_TEXT_MAP.set(card, resolved.resultText);
  const stats = card.querySelector(".wc-result-stats");
  if (stats) {
    const suffix = resolved.resultDuration ? ` · ${resolved.resultDuration}` : "";
    stats.textContent = `${formatCharCount(resolved.resultText.length)}${suffix}`;
  }
  const pre = card.querySelector(".wc-result-pre");
  if (pre) {pre.textContent = resolved.resultText;}
}

function syncCardContent(card: HTMLElement, label: string, resolved: ResolvedVisualMeta): void {
  const nameEl = card.querySelector(".wc-card-name");
  if (nameEl) {nameEl.textContent = resolved.toolName;}
  setOptionalText(card.querySelector<HTMLElement>(".wc-card-purpose"), resolved.purpose);
  setOptionalText(card.querySelector<HTMLElement>(".wc-card-purpose-full"), resolved.purpose);
  const badgeText = card.querySelector(".wc-card-badge-text");
  if (badgeText) {badgeText.textContent = resolved.resultDuration ? `${label} · ${resolved.resultDuration}` : label;}
  const paramList = card.querySelector<HTMLElement>(".wc-param-list");
  if (paramList && card.dataset.mcpArgsSig !== resolved.argsSignature) {renderArguments(paramList, resolved.args);}
  syncCardResult(card, resolved);
}

function markVisualState(element: HTMLElement, state: VisualState, labelKey: string, meta?: VisualToolMeta): void {
  const label = t(labelKey);
  const theme = detectPageTheme();
  const resolved = resolveVisualMeta(element, meta);
  const container = findCodeBlockContainer(element);
  if (isCardUpToDate(element, CARD_MAP.get(element), { state, label, theme, resolved })) {return;}
  const stateKey = `${resolved.toolName}:${resolved.argsSignature}`;
  ensureVisualStatusStyle();
  const card = ensureInlineCard(element, container, stateKey);
  syncCardContent(card, label, resolved);
  element.dataset.mcpState = state;
  element.dataset.mcpStatusLabel = label;
  card.dataset.wcCardKey = stateKey;
  card.dataset.mcpState = state;
  card.dataset.mcpStatusLabel = label;
  card.dataset.webcodeTheme = theme;
  card.dataset.mcpToolName = resolved.toolName;
  card.dataset.mcpPurpose = resolved.purpose;
  card.dataset.mcpArgsSig = resolved.argsSignature;
  card.dataset.mcpResultLen = String(resolved.resultText.length);
  card.dataset.mcpResultDur = resolved.resultDuration;
  if (card.dataset.rawVisible !== "true") {container.dataset.mcpCollapsed = "true";}
}

export function clearVisualState(element: HTMLElement): void {
  delete element.dataset.mcpState;
  delete element.dataset.mcpStatusLabel;
  delete element.dataset.mcpVisual;
  const container = findCodeBlockContainer(element);
  delete container.dataset.mcpCollapsed;
  delete container.dataset.mcpState;
  delete container.dataset.mcpVisual;
  delete container.dataset.mcpStatusLabel;
  const card = CARD_MAP.get(element);
  if (card) { card.remove(); CARD_MAP.delete(element); }
}

export function markVisualProcessing(element: HTMLElement, meta?: VisualToolMeta): void {
  markVisualState(element, "processing", "visual_processing", meta);
}

export function markVisualSuccess(element: HTMLElement, meta?: VisualToolMeta): void {
  markVisualState(element, "success", "visual_success", meta);
}

export function markVisualError(element: HTMLElement, meta?: VisualToolMeta): void {
  markVisualState(element, "error", "visual_error", meta);
}
