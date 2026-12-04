import { BRANDING } from "@webcode/shared";
import { getThemeMode, subscribeThemeMode, type ThemeMode } from "./theme";

export const INLINE_CARD_ATTR = "data-webcode-inline-card";
const VISUAL_STATUS_STYLE_ID = `${BRANDING.slug}-mcp-visual-status-style`;

export type PageTheme = ThemeMode;

let themeSubscribed = false;

const VISUAL_STATUS_CSS = `
  [data-mcp-collapsed="true"] { display: none !important; }
  [${INLINE_CARD_ATTR}="true"] {
    --wc-bg: #FFFFFF; --wc-bg-hover: #F8FAFC; --wc-surface: #F8FAFC;
    --wc-border: #E2E8F0; --wc-border-hover: #CBD5E1;
    --wc-text: #0F172A; --wc-muted: #475569; --wc-subtle: #64748B;
    --wc-code-bg: #F1F5F9; --wc-dot-param: #3B82F6;
    --wc-proc-bg: #DBEAFE; --wc-proc-fg: #1D4ED8;
    --wc-ok-bg: #DCFCE7; --wc-ok-fg: #047857;
    --wc-err-bg: #FEE2E2; --wc-err-fg: #B91C1C;
    --wc-btn-bg: #FFFFFF; --wc-btn-hover: #F1F5F9;
    display: flex; flex-direction: column; width: 100%; margin: 8px 0; border-radius: 10px;
    border: 1px solid var(--wc-border); background: var(--wc-bg); color: var(--wc-text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 13px; line-height: 1.45; text-align: left; box-sizing: border-box; overflow: hidden;
    transition: border-color 0.16s ease, background-color 0.16s ease;
  }
  [${INLINE_CARD_ATTR}="true"][data-webcode-theme="dark"] {
    --wc-bg: #181A1F; --wc-bg-hover: #1F2229; --wc-surface: #121418;
    --wc-border: rgba(255, 255, 255, 0.11); --wc-border-hover: rgba(255, 255, 255, 0.2);
    --wc-text: #E5E7EB; --wc-muted: #9CA3AF; --wc-subtle: #6B7280;
    --wc-code-bg: #111317; --wc-dot-param: #60A5FA;
    --wc-proc-bg: rgba(37, 99, 235, 0.22); --wc-proc-fg: #93C5FD;
    --wc-ok-bg: rgba(16, 185, 129, 0.2); --wc-ok-fg: #6EE7B7;
    --wc-err-bg: rgba(239, 68, 68, 0.22); --wc-err-fg: #FCA5A5;
    --wc-btn-bg: rgba(255, 255, 255, 0.06); --wc-btn-hover: rgba(255, 255, 255, 0.13);
  }
  [${INLINE_CARD_ATTR}="true"]:hover { border-color: var(--wc-border-hover); }
  [${INLINE_CARD_ATTR}="true"] .wc-card-header {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 9px 13px; cursor: pointer; user-select: none; transition: background-color 0.15s ease;
  }
  [${INLINE_CARD_ATTR}="true"] .wc-card-header:hover { background: var(--wc-bg-hover); }
  [${INLINE_CARD_ATTR}="true"] .wc-card-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 auto; }
  [${INLINE_CARD_ATTR}="true"] .wc-card-icon { width: 14px; height: 14px; flex: 0 0 auto; color: var(--wc-subtle); }
  [${INLINE_CARD_ATTR}="true"] .wc-card-name {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12.5px; font-weight: 600; color: var(--wc-text); flex: 0 0 auto;
    max-width: 46%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  [${INLINE_CARD_ATTR}="true"] .wc-card-purpose {
    font-size: 12.5px; color: var(--wc-muted); overflow: hidden;
    text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1 1 auto;
  }
  [${INLINE_CARD_ATTR}="true"] .wc-card-right { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; }
  [${INLINE_CARD_ATTR}="true"] .wc-card-badge {
    display: inline-flex; align-items: center; gap: 5px; padding: 1px 8px; border-radius: 999px;
    font-size: 11px; font-weight: 600; line-height: 18px; white-space: nowrap;
    background: var(--wc-code-bg); color: var(--wc-muted);
  }
  [${INLINE_CARD_ATTR}="true"][data-mcp-state="processing"] .wc-card-badge { background: var(--wc-proc-bg); color: var(--wc-proc-fg); }
  [${INLINE_CARD_ATTR}="true"][data-mcp-state="success"] .wc-card-badge { background: var(--wc-ok-bg); color: var(--wc-ok-fg); }
  [${INLINE_CARD_ATTR}="true"][data-mcp-state="error"] .wc-card-badge { background: var(--wc-err-bg); color: var(--wc-err-fg); }
  [${INLINE_CARD_ATTR}="true"] .wc-card-dot { width: 6px; height: 6px; border-radius: 999px; background: currentColor; }
  [${INLINE_CARD_ATTR}="true"][data-mcp-state="processing"] .wc-card-dot { animation: ${BRANDING.slug}-mcp-dot-pulse 1.2s ease-in-out infinite; }
  [${INLINE_CARD_ATTR}="true"] .wc-card-chevron { font-size: 12px; color: var(--wc-subtle); line-height: 1; }
  [${INLINE_CARD_ATTR}="true"] .wc-card-body {
    display: none; flex-direction: column; gap: 10px; padding: 10px 13px 12px;
    border-top: 1px solid var(--wc-border); background: var(--wc-bg);
  }
  [${INLINE_CARD_ATTR}="true"][data-expanded="true"] .wc-card-body { display: flex; }
  [${INLINE_CARD_ATTR}="true"] .wc-card-purpose-full { font-size: 12.5px; color: var(--wc-muted); word-break: break-word; }
  [${INLINE_CARD_ATTR}="true"] .wc-param-list { display: flex; flex-direction: column; gap: 8px; }
  [${INLINE_CARD_ATTR}="true"] .wc-param-item { display: flex; flex-direction: column; gap: 4px; }
  [${INLINE_CARD_ATTR}="true"] .wc-param-key {
    display: inline-flex; align-items: center; gap: 6px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; color: var(--wc-muted);
  }
  [${INLINE_CARD_ATTR}="true"] .wc-param-dot { width: 6px; height: 6px; border-radius: 999px; background: var(--wc-dot-param); }
  [${INLINE_CARD_ATTR}="true"] .wc-param-dot[data-status="ok"] { background: #10B981; }
  [${INLINE_CARD_ATTR}="true"] .wc-param-dot[data-status="error"] { background: #EF4444; }
  [${INLINE_CARD_ATTR}="true"] .wc-param-val, [${INLINE_CARD_ATTR}="true"] .wc-result-pre {
    margin: 0; padding: 8px 10px; border-radius: 7px; border: 1px solid var(--wc-border);
    background: var(--wc-code-bg); color: var(--wc-text);
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.5;
    white-space: pre-wrap; word-break: break-word; max-height: 180px; overflow: auto;
  }
  [${INLINE_CARD_ATTR}="true"] .wc-result-pre { max-height: 240px; margin-top: 8px; }
  [${INLINE_CARD_ATTR}="true"] .wc-raw-pre { display: none; max-height: 280px; margin-top: 2px; }
  [${INLINE_CARD_ATTR}="true"][data-raw-visible="true"] .wc-raw-pre { display: block; }
  [${INLINE_CARD_ATTR}="true"] .wc-body-actions { display: flex; align-items: center; gap: 8px; }
  [${INLINE_CARD_ATTR}="true"] .wc-btn {
    display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px; border-radius: 6px;
    border: 1px solid var(--wc-border); background: var(--wc-btn-bg); color: var(--wc-muted);
    font-size: 11.5px; font-weight: 500; cursor: pointer; transition: background-color 0.14s ease, color 0.14s ease;
  }
  [${INLINE_CARD_ATTR}="true"] .wc-btn:hover { background: var(--wc-btn-hover); color: var(--wc-text); }
  [${INLINE_CARD_ATTR}="true"] .wc-result-sec {
    display: none; flex-direction: column; padding: 8px 13px;
    border-top: 1px solid var(--wc-border); background: var(--wc-surface);
  }
  [${INLINE_CARD_ATTR}="true"][data-has-result="true"] .wc-result-sec { display: flex; }
  [${INLINE_CARD_ATTR}="true"] .wc-result-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; cursor: pointer; user-select: none; }
  [${INLINE_CARD_ATTR}="true"] .wc-result-meta { display: inline-flex; align-items: center; gap: 7px; font-size: 12px; color: var(--wc-muted); min-width: 0; }
  [${INLINE_CARD_ATTR}="true"] .wc-result-dot { width: 7px; height: 7px; border-radius: 999px; background: #10B981; flex: 0 0 auto; }
  [${INLINE_CARD_ATTR}="true"][data-result-error="true"] .wc-result-dot { background: #EF4444; }
  [${INLINE_CARD_ATTR}="true"] .wc-result-title { font-weight: 600; color: var(--wc-text); }
  [${INLINE_CARD_ATTR}="true"] .wc-result-right { display: inline-flex; align-items: center; gap: 8px; flex: 0 0 auto; }
  [${INLINE_CARD_ATTR}="true"] .wc-result-body { display: none; }
  [${INLINE_CARD_ATTR}="true"][data-result-expanded="true"] .wc-result-body { display: block; }
  [data-webcode-context-bubble="true"] {
    display: flex !important; flex-direction: column !important; align-items: stretch !important;
    width: 100% !important; max-width: 100% !important; gap: 6px;
    background: transparent !important; border-color: transparent !important;
    box-shadow: none !important; padding: 0 !important; overflow: visible !important;
  }
  [data-webcode-context-bubble="true"],
  [data-webcode-context-bubble="true"] > * {
    mask-image: none !important; -webkit-mask-image: none !important;
  }
  [data-webcode-context-bubble="true"] [${INLINE_CARD_ATTR}="true"] {
    position: relative; z-index: 5;
  }
  [data-webcode-context-bubble="true"]::before,
  [data-webcode-context-bubble="true"]::after,
  [data-webcode-context-bubble="true"] [class*="gradient"],
  [data-webcode-context-bubble="true"] [class*="fade"],
  [data-webcode-context-bubble="true"] button[aria-label*="展开"],
  [data-webcode-context-bubble="true"] button[aria-label*="收起"],
  [data-webcode-context-bubble="true"] button[aria-label*="Expand"],
  [data-webcode-context-bubble="true"] button[aria-label*="Collapse"],
  [data-webcode-context-bubble="true"] .expand-button {
    display: none !important;
  }
  @keyframes ${BRANDING.slug}-mcp-dot-pulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.4; transform: scale(0.82); }
  }
`;

export function ensureVisualStatusStyle(): void {
  if (!themeSubscribed) {
    themeSubscribed = true;
    subscribeThemeMode((theme) => {
      document.querySelectorAll<HTMLElement>(`[${INLINE_CARD_ATTR}="true"]`).forEach((card) => {
        card.dataset.webcodeTheme = theme;
      });
    });
  }
  if (document.getElementById(VISUAL_STATUS_STYLE_ID)) {return;}
  const style = document.createElement("style");
  style.id = VISUAL_STATUS_STYLE_ID;
  style.textContent = VISUAL_STATUS_CSS;
  (document.head || document.documentElement).appendChild(style);
}

export function detectPageTheme(): PageTheme {
  return getThemeMode();
}

export function createWrenchSvg(className: string): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("class", className);
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z");
  svg.appendChild(path);
  return svg;
}

export function formatCharCount(length: number): string {
  if (length >= 1000) {
    return `${(length / 1000).toFixed(1)}k字符`;
  }
  return `${length}字符`;
}

export function formatDurationMs(durationMs: number | undefined): string {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) {
    return "";
  }
  if (durationMs >= 1000) {
    return `${(durationMs / 1000).toFixed(1)}s`;
  }
  return `${Math.round(durationMs)}ms`;
}
