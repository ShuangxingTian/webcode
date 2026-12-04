import { t } from "./i18n";

export type ApprovalModalContent = {
  alwaysDescription: string;
  alwaysOptionsHtml: string;
  alwaysTitle: string;
  safeAlwaysTarget: string;
  safeArgs: string;
  safeName: string;
  safePurpose: string;
  safeRiskReasons: string[];
};

export type CommandApprovalOptions = {
  exactKey: string;
  executableKey: string;
  isBroadExecutable: boolean;
  prefixKey: string;
};

export const APPROVAL_MODAL_STYLE = `
          :host {
            all: initial; color-scheme: light;
            --bg: #ffffff; --surface: #f8fafc; --code-bg: #f1f5f9; --border: #e2e8f0; --input-border: #cbd5e1;
            --text: #0f172a; --muted: #475569; --accent: #2563eb; --danger: #dc2626;
            --warn-bg: #fffbeb; --warn-border: #f59e0b; --warn-text: #92400e;
            --err-bg: #fef2f2; --err-border: #fca5a5;
            --shadow: 0 16px 40px rgba(15, 23, 42, 0.22);
          }
          :host([data-theme="dark"]) {
            color-scheme: dark;
            --bg: #181a1f; --surface: #121418; --code-bg: #111317; --border: rgba(255, 255, 255, 0.11); --input-border: rgba(255, 255, 255, 0.18);
            --text: #e5e7eb; --muted: #9ca3af; --accent: #60a5fa; --danger: #f87171;
            --warn-bg: rgba(245, 158, 11, 0.14); --warn-border: rgba(245, 158, 11, 0.45); --warn-text: #fcd34d;
            --err-bg: rgba(239, 68, 68, 0.14); --err-border: rgba(239, 68, 68, 0.45);
            --shadow: 0 18px 44px rgba(0, 0, 0, 0.55);
          }
          *, *::before, *::after { box-sizing: border-box; }
          .overlay { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.52); display: flex; justify-content: center; align-items: center; padding: 24px; overflow-y: auto; box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
          .card { background: var(--bg); padding: 22px; border-radius: 12px; width: 450px; max-width: min(90vw, 450px); max-height: calc(100vh - 48px); overflow-y: auto; box-shadow: var(--shadow); border: 1px solid var(--border); color: var(--text); animation: fadeIn 0.2s ease-out; box-sizing: border-box; }
          @keyframes fadeIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
          h2 { margin: 0 0 16px 0; color: var(--danger); display: flex; align-items: center; gap: 8px; font-size: 18px; font-weight: 650; }
          .warn-icon { font-size: 20px; }
          .field { margin-bottom: 14px; }
          .label { font-weight: 600; font-size: 11.5px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.4px; margin-bottom: 6px; display: block; }
          .value { background: var(--code-bg); padding: 10px; border-radius: 8px; font-family: "Menlo", "Consolas", monospace; font-size: 12.5px; white-space: pre-wrap; word-break: break-all; max-height: 250px; overflow-y: auto; border: 1px solid var(--border); color: var(--text); }
          .buttons { display: flex; gap: 10px; margin-top: 20px; justify-content: flex-end; align-items: center; }
          button, input { font: inherit; }
          button { padding: 8px 16px; border-radius: 8px; border: none; cursor: pointer; font-weight: 600; font-size: 13px; transition: background-color 0.15s ease, opacity 0.15s ease; }
          button:hover { opacity: 0.92; }
          .btn-reject { background: transparent; color: var(--danger); border: 1px solid var(--danger); }
          .btn-reject:hover { background: #dc2626; color: #fff; }
          .btn-confirm { background: #16a34a; color: #fff; }
          .btn-confirm:hover { background: #15803d; }
          .btn-always { background: #d97706; color: #fff; margin-right: auto; }
          .btn-always:hover { background: #b45309; }
          .btn-back { background: #64748b; color: #fff; display: none; margin-right: auto; }
          .btn-back:hover { background: #475569; }
          .approval-options { display: grid; gap: 10px; margin-top: 14px; text-align: left; }
          .approval-option { border: 1px solid var(--border); border-radius: 8px; padding: 12px; background: var(--surface); }
          .approval-option.warning { border-color: var(--warn-border); background: var(--warn-bg); }
          .approval-option.disabled { border-color: var(--err-border); background: var(--err-bg); }
          .approval-option strong { display: block; color: var(--text); margin-bottom: 4px; }
          .approval-option code { display: block; margin-top: 6px; padding: 8px; border-radius: 6px; background: var(--code-bg); color: var(--accent); word-break: break-all; }
          .approval-option button { margin-top: 10px; width: 100%; }
          .scope-warning { color: var(--warn-text); font-size: 12px; font-weight: 600; margin-top: 8px; }
          .risk-reasons { border: 1px solid var(--warn-border); background: var(--warn-bg); color: var(--warn-text); }
          .risk-reasons ul { margin: 0; padding-left: 20px; }
          .risk-reasons li + li { margin-top: 6px; }
          button:disabled { cursor: not-allowed; opacity: 0.55; }
          input.reason { width: 100%; box-sizing: border-box; padding: 10px; margin-top: 10px; border: 1px solid var(--input-border); border-radius: 8px; background: var(--bg); color: var(--text); font-size: 13.5px; display: none; }
          input.reason:focus { outline: none; border-color: var(--danger); }
      `;

export function renderApprovalModalHtml(content: ApprovalModalContent): string {
  const riskHtml = content.safeRiskReasons.length > 0
    ? `
              <div class="field">
                  <span class="label">${t("label_risk")}</span>
                  <div class="value risk-reasons"><ul>${content.safeRiskReasons.map(reason => `<li>${reason}</li>`).join("")}</ul></div>
              </div>`
    : "";
  return `
          <h2><span class="warn-icon">✋</span> ${t("hitl_title")}</h2>

          <div id="view-main">
              <div class="field">
                  <span class="label">${t("label_tool")}</span>
                  <div class="value" style="font-weight:650; color:var(--danger)">${content.safeName}</div>
              </div>
              <div class="field">
                  <span class="label">${t("label_purpose")}</span>
                  <div class="value" style="color:var(--accent); font-weight:500">${content.safePurpose}</div>
              </div>
              <div class="field">
                  <span class="label">${t("label_args")}</span>
                  <div class="value">${content.safeArgs}</div>
              </div>
              ${riskHtml}
          </div>

          <div id="view-always-confirm" style="display:none; padding: 15px 0; text-align: center;">
               <div style="font-size: 40px; margin-bottom: 10px;">🔓</div>
               <p style="color:var(--danger); font-weight:650; font-size: 16px; margin: 0 0 10px 0;">${content.alwaysTitle}</p>
               <p style="color:var(--muted); font-size: 13px; line-height: 1.5; margin: 0;">
                  ${t("always_desc_1")} <b>${content.safeAlwaysTarget}</b>.<br>
                  ${content.alwaysDescription}
               </p>
               ${content.alwaysOptionsHtml}
          </div>

          <input type="text" class="reason" placeholder="${t("placeholder_reason")}">

          <div class="buttons">
              <button class="btn-always">${t("btn_always")}</button>
              <button class="btn-back">${t("btn_back")}</button>
              <button class="btn-reject">${t("btn_reject")}</button>
              <button class="btn-confirm">${t("btn_approve")}</button>
              <button class="btn-confirm-always" style="display:none; background:#ff9800; color:white;">${t("btn_allow_confirm")}</button>
          </div>
      `;
}

export function renderCommandApprovalOptions(options: CommandApprovalOptions): string {
  const executableOptionHtml = options.executableKey
    ? renderExecutableApprovalOption(options.executableKey, options.isBroadExecutable)
    : "";
  const prefixOptionHtml = options.prefixKey
    ? renderPrefixApprovalOption(options.prefixKey, options.isBroadExecutable)
    : "";

  return `
          <div class="approval-options">
              <div class="approval-option">
                  <strong>${t("cmd_scope_exact_title")}</strong>
                  <div>${t("cmd_scope_exact_desc")}</div>
                  <div class="label">${t("label_rule_key")}</div>
                  <code>${options.exactKey}</code>
                  <button class="btn-allow-exact btn-scope-approve">${t("btn_allow_exact")}</button>
              </div>
              ${prefixOptionHtml}
              ${executableOptionHtml}
          </div>
      `;
}

export function escapeHtml(unsafe: string): string {
  return (unsafe || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function renderExecutableApprovalOption(executableKey: string, isBroadExecutable: boolean): string {
  if (isBroadExecutable) {
    return `
              <div class="approval-option disabled">
                  <strong>${t("cmd_scope_executable_title")}</strong>
                  <div>${t("cmd_scope_executable_desc")}</div>
                  <div class="scope-warning">${t("cmd_scope_executable_blocked")}</div>
                  <button class="btn-allow-executable btn-scope-approve" disabled>${t("btn_allow_executable")}</button>
              </div>
          `;
  }

  return `
              <div class="approval-option">
                  <strong>${t("cmd_scope_executable_title")}</strong>
                  <div>${t("cmd_scope_executable_desc")}</div>
                  <div class="label">${t("label_rule_key")}</div>
                  <code>${executableKey}</code>
                  <button class="btn-allow-executable btn-scope-approve">${t("btn_allow_executable")}</button>
              </div>
          `;
}

function renderPrefixApprovalOption(prefixKey: string, isBroadExecutable: boolean): string {
  const warning = isBroadExecutable
    ? `<div class="scope-warning">${t("cmd_scope_prefix_warning")}</div>`
    : "";

  return `
              <div class="approval-option${isBroadExecutable ? " warning" : ""}">
                  <strong>${t("cmd_scope_prefix_title")}</strong>
                  <div>${t("cmd_scope_prefix_desc")}</div>
                  ${warning}
                  <div class="label">${t("label_rule_key")}</div>
                  <code>${prefixKey}</code>
                  <button class="btn-allow-prefix btn-scope-approve">${t("btn_allow_prefix")}</button>
              </div>
          `;
}
