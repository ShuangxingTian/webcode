import { TOOL_ACTIVITY_OVERLAY_Z_INDEX } from "../modules/overlay_layers";

export const TOOL_ACTIVITY_STYLE_TEXT = `
  :host { position: fixed; right: 20px; bottom: 20px; z-index: ${TOOL_ACTIVITY_OVERLAY_Z_INDEX}; width: fit-content;
    max-width: calc(100vw - 16px); max-height: calc(100vh - 32px); color-scheme: dark;
    --history-min-height: min(150px, 25vh); --work-panel-max-height: min(760px, calc(100vh - 32px));
    --panel-bg: rgba(20, 22, 26, .96); --panel-border: #343a45; --panel-radius: 14px;
    --card-bg: rgba(255, 255, 255, .032); --card-border: rgba(255, 255, 255, .08); --card-radius: 10px;
    --mono: "SFMono-Regular", "JetBrains Mono", Consolas, "Liberation Mono", monospace; }
  :host(.work-panel-expanded) { width: min(452px, calc(100vw - 32px)); }
  :host([data-history-visible="true"]) {
    --work-panel-max-height: min(760px, calc(100vh - 42px - var(--history-min-height))); }
  * { box-sizing: border-box; }
  button, textarea { font: inherit; }
  .overlay-stack { display: none; max-height: inherit; flex-direction: column; gap: 10px; }
  :host(.work-panel-expanded) .overlay-stack { display: flex; }
  :host(.work-panel-expanded) .launcher { display: none; }
  .launcher { min-height: 42px; max-width: min(340px, calc(100vw - 16px)); display: block; overflow: hidden;
    padding: 0; color: #f3f4f6; background: var(--panel-bg); border: 1px solid #3b404a;
    border-radius: 13px; box-shadow: 0 10px 30px rgba(0, 0, 0, .42), 0 1px 0 rgba(255, 255, 255, .04) inset;
    cursor: grab; backdrop-filter: blur(12px); transition: width 200ms ease-in-out, border-color 150ms ease,
    background 150ms ease, box-shadow 150ms ease; }
  .launcher-content { min-height: 40px; width: max-content; max-width: min(338px, calc(100vw - 18px));
    display: flex; align-items: center; gap: 8px; padding: 7px 12px 7px 8px; }
  .launcher:hover { background: rgba(31, 35, 42, .98); border-color: #596171;
    box-shadow: 0 14px 34px rgba(0, 0, 0, .48), 0 1px 0 rgba(255, 255, 255, .05) inset; }
  .launcher:active { cursor: grabbing; }
  .launcher:focus-visible { outline: 2px solid #3b82f6; outline-offset: 2px; }
  .launcher-mark { width: 26px; height: 26px; display: inline-flex; align-items: center; justify-content: center;
    flex: 0 0 auto; color: #fff; background: #2563eb; border-radius: 8px; font-size: 13px; font-weight: 700; line-height: 1;
    box-shadow: 0 1px 2px rgba(0, 0, 0, .35); }
  .launcher-mark.idle { color: #dbeafe; font-size: 19px; }
  .launcher-mark.active { animation: pulse 1.4s ease-in-out infinite; }
  .launcher-mark.success { background: #15803d; }
  .launcher-mark.warn { background: #b45309; }
  .launcher-mark.error { background: #b91c1c; }
  .launcher-copy { min-width: 0; text-align: left; }
  .launcher-title { display: none; overflow: hidden; margin-bottom: 3px; color: #929baa;
    font: 500 10px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    text-overflow: ellipsis; white-space: nowrap; }
  .launcher.has-activity .launcher-title { display: block; }
  .launcher-label { min-width: 0; display: block; overflow: hidden;
    font: 600 12px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-variant-numeric: tabular-nums;
    text-overflow: ellipsis; white-space: nowrap; }
  .launcher-count { min-width: 18px; height: 18px; align-items: center; justify-content: center; flex: 0 0 auto;
    padding: 0 5px; color: #bfdbfe; background: rgba(37, 99, 235, .2); border: 1px solid rgba(96, 165, 250, .28);
    border-radius: 999px; font: 600 10px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; white-space: nowrap; }
  .panel, .history-panel { width: 100%; display: flex; overflow: hidden; flex-direction: column; color: #f3f4f6;
    background: var(--panel-bg); border: 1px solid var(--panel-border); border-radius: var(--panel-radius);
    box-shadow: 0 18px 48px rgba(0, 0, 0, .5), 0 2px 8px rgba(0, 0, 0, .3), 0 1px 0 rgba(255, 255, 255, .04) inset;
    font: 12px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; backdrop-filter: blur(14px); }
  .panel { min-height: 0; max-height: var(--work-panel-max-height); flex: 0 0 auto; align-self: flex-end; }
  .history-panel { height: min(300px, 32vh); min-height: var(--history-min-height); flex: 0 1 auto; }
  .header-mount { flex: 0 0 auto; }
  .activity-mount { min-height: 0; display: flex; flex: 1 1 auto; flex-direction: column; }
  .activity-empty { min-height: 48px; height: min(240px, 30vh); flex: 0 1 auto; display: grid; place-items: center;
    padding: 18px 8px; border-top: 1px solid #2b303a; color: #858d9a; text-align: center; }
  .header, .history-header { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 10px;
    user-select: none; }
  .header { min-height: 56px; padding: 10px 10px 10px 13px; }
  .history-header { min-height: 42px; padding: 8px 8px 8px 12px; border-bottom: 1px solid #2b303a; }
  .history-actions { flex: 0 0 auto; display: flex; align-items: center; gap: 3px; }
  .drag-header { cursor: move; }
  .identity { min-width: 0; flex: 1; display: flex; align-items: center; gap: 10px; }
  .heading { min-width: 0; }
  .mark { width: 24px; height: 24px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 50%; color: #fff;
    background: #2563eb; font-weight: 700; box-shadow: 0 1px 2px rgba(0, 0, 0, .35); }
  .mark.idle { border-radius: 7px; color: #dbeafe; font-size: 18px; font-weight: 500; }
  .mark.active { animation: pulse 1.4s ease-in-out infinite; }
  .mark.success { background: #15803d; }
  .mark.warn { background: #b45309; }
  .mark.error { background: #b91c1c; }
  .title, .history-title { overflow: hidden; color: #f9fafb; font-weight: 650; text-overflow: ellipsis; white-space: nowrap; }
  .summary { overflow: hidden; margin-top: 1px; color: #aeb5c2; font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
  .summary:empty { display: none; }
  .actions { width: 124px; flex: 0 0 auto; display: flex; gap: 3px; }
  .quick-bar { display: flex; align-items: center; gap: 6px; padding: 0 12px 10px; }
  .quick-btn { flex: 1 1 0; height: 28px; display: inline-flex; align-items: center; justify-content: center; gap: 5px;
    padding: 0 10px; border: 1px solid rgba(255, 255, 255, .12); border-radius: 8px;
    background: rgba(255, 255, 255, .045); color: #d1d5db; font-size: 11.5px; font-weight: 600;
    cursor: pointer; white-space: nowrap; transition: background 140ms ease, border-color 140ms ease, color 140ms ease; }
  .quick-btn:hover { background: rgba(255, 255, 255, .1); color: #f9fafb; border-color: rgba(255, 255, 255, .2); }
  .quick-btn:disabled { opacity: .55; cursor: default; }
  .quick-btn.active { color: #fde68a; background: rgba(245, 158, 11, .16); border-color: rgba(245, 158, 11, .42); }
  .quick-btn.active:hover { background: rgba(245, 158, 11, .24); }
  .icon-button, .history-button, .history-clear-button { height: 25px; padding: 0; border: 0; border-radius: 7px; color: #c8ced8;
    background: transparent; cursor: pointer; transition: background 140ms ease, color 140ms ease; }
  .icon-button { width: 25px; }
  .history-button { width: 68px; padding: 0 7px; font-size: 10px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .history-clear-button { padding: 0 7px; font-size: 10px; white-space: nowrap; }
  .history-button.active { color: #dbeafe; background: rgba(37, 99, 235, .22); }
  .icon-button:not(:disabled):hover, .history-button:hover, .history-clear-button:not(:disabled):hover {
    color: #fff; background: rgba(255, 255, 255, .1); }
  .icon-button.close:not(:disabled):hover { background: #8f1d1d; }
  .icon-button:disabled, .history-clear-button:disabled { opacity: .35; cursor: default; }
  .list { min-height: 0; max-height: min(440px, 52vh); flex: 1 1 auto; display: flex; flex-direction: column;
    gap: 8px; overflow-y: auto; padding: 10px; border-top: 1px solid #2b303a; }
  .row { flex: 0 0 auto; display: flex; gap: 10px; padding: 10px 12px; background: var(--card-bg);
    border: 1px solid var(--card-border); border-radius: var(--card-radius);
    transition: border-color 160ms ease, background 160ms ease; }
  .row:hover { background: rgba(255, 255, 255, .05); border-color: rgba(255, 255, 255, .13); }
  .status-dot { width: 8px; height: 8px; flex: 0 0 auto; margin-top: 5px; border-radius: 50%; background: #718096;
    transition: box-shadow 160ms ease; }
  .row.awaiting_approval { border-color: rgba(245, 158, 11, .38); background: rgba(245, 158, 11, .05); }
  .row.awaiting_approval .status-dot { background: #f59e0b; }
  .row.executing { border-color: rgba(59, 130, 246, .4); background: rgba(59, 130, 246, .05); }
  .row.executing .status-dot { background: #3b82f6; box-shadow: 0 0 0 4px rgba(59, 130, 246, .13);
    animation: pulse 1.2s ease-in-out infinite; }
  .row.succeeded { border-color: rgba(34, 197, 94, .26); }
  .row.succeeded .status-dot { background: #22c55e; }
  .row.failed { border-color: rgba(239, 68, 68, .34); background: rgba(239, 68, 68, .05); }
  .row.failed .status-dot, .row.rejected .status-dot { background: #ef4444; }
  .row.rejected { border-color: rgba(239, 68, 68, .34); background: rgba(239, 68, 68, .05); }
  .row-content { min-width: 0; flex: 1; }
  .row-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .tool-identity { min-width: 0; display: flex; align-items: center; gap: 6px; }
  .tool-name { min-width: 0; overflow: hidden; color: #f3f4f6; font: 600 12px/1.4 var(--mono); letter-spacing: .01em;
    text-overflow: ellipsis; white-space: nowrap; }
  .source-badge { flex: 0 0 auto; padding: 0 5px; border: 1px solid #555d69; border-radius: 999px;
    color: #d1d5db; background: rgba(107, 114, 128, .16); font-size: 9px; font-weight: 650; line-height: 16px; }
  .source-badge.network { border-color: #315d9e; color: #93c5fd; background: rgba(37, 99, 235, .18); }
  .status { flex: 0 0 auto; display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 999px;
    color: #aeb5c2; background: rgba(255, 255, 255, .06); border: 1px solid rgba(255, 255, 255, .08);
    font: 600 10px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; letter-spacing: .01em; white-space: nowrap; }
  .row.awaiting_approval .status { color: #fcd34d; background: rgba(245, 158, 11, .14); border-color: rgba(245, 158, 11, .32); }
  .row.executing .status { color: #93c5fd; background: rgba(59, 130, 246, .14); border-color: rgba(59, 130, 246, .32); }
  .row.succeeded .status { color: #86efac; background: rgba(34, 197, 94, .13); border-color: rgba(34, 197, 94, .28); }
  .row.failed .status, .row.rejected .status { color: #fca5a5; background: rgba(239, 68, 68, .14); border-color: rgba(239, 68, 68, .3); }
  .purpose { margin-top: 4px; color: #c4c9d2; white-space: normal; overflow-wrap: anywhere; }
  .detail, .message { overflow: auto; max-height: 120px; margin-top: 6px; padding: 6px 8px; border-radius: 8px;
    white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word;
    font: 11px/1.5 var(--mono); }
  .detail { color: #9ec1ff; background: rgba(59, 130, 246, .08); border: 1px solid rgba(59, 130, 246, .2); }
  .message { color: #fca5a5; background: rgba(239, 68, 68, .09); border: 1px solid rgba(239, 68, 68, .24); }
  .footer { flex: 0 0 auto; padding: 9px 13px; color: #9fbfff; background: rgba(37, 99, 235, .1); font-size: 11px; }
  .footer.success { color: #86efac; background: rgba(21, 128, 61, .13); }
  .footer.warn { color: #fcd34d; background: rgba(180, 83, 9, .13); }
  .footer.error { color: #fca5a5; background: rgba(185, 28, 28, .13); }
  .work-status { min-height: 54px; border-top: 1px solid #2b303a; }
  .work-status-label { font-weight: 650; font-variant-numeric: tabular-nums; }
  .work-status-hint { min-height: 16px; margin-top: 3px; color: #aeb5c2; font-size: 11px; }
  .history-list { min-height: 0; flex: 1 1 auto; display: flex; flex-direction: column; gap: 8px; overflow-y: auto; padding: 10px; }
  .history-empty { padding: 18px 8px; color: #858d9a; text-align: center; }
  .history-turn { flex: 0 0 auto; overflow: hidden; border: 1px solid #2f353f; border-radius: 10px; background: rgba(255, 255, 255, .025); }
  .history-turn + .history-turn { margin-top: 0; }
  .history-turn-header { min-height: 42px; display: flex; align-items: center; gap: 9px; padding: 7px 10px;
    background: rgba(255, 255, 255, .03); }
  .history-turn-header .mark { width: 20px; height: 20px; font-size: 10px; }
  .turn-heading { min-width: 0; flex: 1; }
  .turn-name { color: #e5e7eb; font-size: 11px; font-weight: 650; }
  .turn-meta { overflow: hidden; margin-top: 1px; color: #9ca3af; font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }
  .history-tool-list { display: flex; flex-direction: column; gap: 6px; padding: 8px; }
  .history-tool-list .row { padding: 8px 10px; }
  .history-turn .footer { padding: 6px 10px; }
  @media (max-height: 600px) { :host { --history-min-height: 80px; } }
  @media (prefers-reduced-motion: reduce) {
    .launcher, .row, .status-dot { transition: none; }
    .launcher-mark.active, .mark.active, .row.executing .status-dot { animation: none; }
  }
  :host([data-theme="light"]) { color-scheme: light;
    --panel-bg: rgba(255, 255, 255, .96); --panel-border: #e2e8f0;
    --card-bg: #f8fafc; --card-border: #e2e8f0; }
  :host([data-theme="light"]) .launcher { color: #0f172a; border-color: #cbd5e1;
    box-shadow: 0 10px 28px rgba(15, 23, 42, .12), 0 1px 3px rgba(15, 23, 42, .06); }
  :host([data-theme="light"]) .launcher:hover { background: #ffffff; border-color: #94a3b8; }
  :host([data-theme="light"]) .launcher-title { color: #64748b; }
  :host([data-theme="light"]) .launcher-count { color: #1d4ed8; background: #dbeafe; border-color: #bfdbfe; }
  :host([data-theme="light"]) .panel, :host([data-theme="light"]) .history-panel { color: #0f172a;
    box-shadow: 0 16px 40px rgba(15, 23, 42, .14), 0 2px 8px rgba(15, 23, 42, .07); }
  :host([data-theme="light"]) .activity-empty, :host([data-theme="light"]) .history-header,
  :host([data-theme="light"]) .list, :host([data-theme="light"]) .work-status { border-color: #e2e8f0; }
  :host([data-theme="light"]) .activity-empty, :host([data-theme="light"]) .history-empty { color: #64748b; }
  :host([data-theme="light"]) .title, :host([data-theme="light"]) .history-title,
  :host([data-theme="light"]) .tool-name, :host([data-theme="light"]) .turn-name { color: #0f172a; }
  :host([data-theme="light"]) .summary, :host([data-theme="light"]) .purpose,
  :host([data-theme="light"]) .work-status-hint, :host([data-theme="light"]) .turn-meta { color: #475569; }
  :host([data-theme="light"]) .quick-btn { border-color: #cbd5e1; background: #f8fafc; color: #334155; }
  :host([data-theme="light"]) .quick-btn:hover { background: #f1f5f9; color: #0f172a; border-color: #94a3b8; }
  :host([data-theme="light"]) .quick-btn.active { color: #92400e; background: #fef3c7; border-color: #f59e0b; }
  :host([data-theme="light"]) .quick-btn.active:hover { background: #fde68a; }
  :host([data-theme="light"]) .icon-button, :host([data-theme="light"]) .history-button,
  :host([data-theme="light"]) .history-clear-button { color: #475569; }
  :host([data-theme="light"]) .icon-button:not(:disabled):hover, :host([data-theme="light"]) .history-button:hover,
  :host([data-theme="light"]) .history-clear-button:not(:disabled):hover { color: #0f172a; background: #f1f5f9; }
  :host([data-theme="light"]) .icon-button.close:not(:disabled):hover { color: #fff; background: #dc2626; }
  :host([data-theme="light"]) .history-button.active { color: #1d4ed8; background: #dbeafe; }
  :host([data-theme="light"]) .row:hover { background: #f1f5f9; border-color: #cbd5e1; }
  :host([data-theme="light"]) .source-badge { border-color: #cbd5e1; color: #475569; background: #f1f5f9; }
  :host([data-theme="light"]) .source-badge.network { border-color: #93c5fd; color: #1d4ed8; background: #dbeafe; }
  :host([data-theme="light"]) .status { color: #475569; background: #f1f5f9; border-color: #e2e8f0; }
  :host([data-theme="light"]) .row.awaiting_approval .status { color: #b45309; background: #fef3c7; border-color: #fcd34d; }
  :host([data-theme="light"]) .row.executing .status { color: #1d4ed8; background: #dbeafe; border-color: #93c5fd; }
  :host([data-theme="light"]) .row.succeeded .status { color: #047857; background: #dcfce7; border-color: #86efac; }
  :host([data-theme="light"]) .row.failed .status, :host([data-theme="light"]) .row.rejected .status { color: #b91c1c; background: #fee2e2; border-color: #fca5a5; }
  :host([data-theme="light"]) .detail { color: #1e40af; background: #eff6ff; border-color: #bfdbfe; }
  :host([data-theme="light"]) .message { color: #991b1b; background: #fef2f2; border-color: #fecaca; }
  :host([data-theme="light"]) .footer { color: #1d4ed8; background: #eff6ff; }
  :host([data-theme="light"]) .footer.success { color: #047857; background: #ecfdf5; }
  :host([data-theme="light"]) .footer.warn { color: #b45309; background: #fffbeb; }
  :host([data-theme="light"]) .footer.error { color: #b91c1c; background: #fef2f2; }
  :host([data-theme="light"]) .history-turn { border-color: #e2e8f0; background: #f8fafc; }
  :host([data-theme="light"]) .history-turn-header { background: #f1f5f9; }
  @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: .55; } }
`;
