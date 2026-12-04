import { i18n } from "./i18n";
import { getThemeMode, subscribeThemeMode } from "./theme";

export function showAutoInitConfirm(): Promise<boolean> {
  return new Promise((resolve) => {
    const isZh = i18n.lang === "zh";
    const host = document.createElement("div");
    Object.assign(host.style, {
      position: "fixed",
      zIndex: 999999,
      top: 0,
      left: 0,
      width: "0",
      height: "0",
    });
    host.setAttribute("data-theme", getThemeMode());
    const unsubscribeTheme = subscribeThemeMode((theme) => host.setAttribute("data-theme", theme));
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
      :host {
        all: initial; color-scheme: light;
        --bg: #ffffff; --border: #e2e8f0; --text: #0f172a; --muted: #475569;
        --btn-bg: #f8fafc; --btn-hover: #f1f5f9; --btn-border: #cbd5e1; --btn-text: #334155;
        --accent: #2563eb; --accent-hover: #1d4ed8;
        --shadow: 0 16px 40px rgba(15, 23, 42, 0.16);
      }
      :host([data-theme="dark"]) {
        color-scheme: dark;
        --bg: #181a1f; --border: rgba(255, 255, 255, 0.11); --text: #e5e7eb; --muted: #9ca3af;
        --btn-bg: rgba(255, 255, 255, 0.06); --btn-hover: rgba(255, 255, 255, 0.13); --btn-border: rgba(255, 255, 255, 0.14); --btn-text: #e5e7eb;
        --accent: #3b82f6; --accent-hover: #2563eb;
        --shadow: 0 18px 44px rgba(0, 0, 0, 0.5);
      }
      *, *::before, *::after { box-sizing: border-box; }
      .overlay { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.45); display: flex; justify-content: center; align-items: center; padding: 20px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
      .card { width: min(420px, calc(100vw - 40px)); background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 12px; box-shadow: var(--shadow); padding: 20px; }
      h2 { margin: 0 0 10px 0; font-size: 16px; font-weight: 650; line-height: 1.35; color: var(--text); }
      p { margin: 0; color: var(--muted); font-size: 13.5px; line-height: 1.5; }
      .buttons { display: flex; justify-content: flex-end; gap: 8px; margin-top: 18px; }
      button { font: inherit; font-size: 13px; font-weight: 600; border-radius: 8px; padding: 7px 14px; cursor: pointer; border: 1px solid var(--btn-border); background: var(--btn-bg); color: var(--btn-text); }
      button:hover { background: var(--btn-hover); }
      .primary { border-color: var(--accent); background: var(--accent); color: #fff; }
      .primary:hover { background: var(--accent-hover); }
    `;

    const overlay = document.createElement("div");
    overlay.className = "overlay";
    overlay.innerHTML = `
      <div class="card" role="dialog" aria-modal="true">
        <h2>${isZh ? "添加 webcode 初始化上下文？" : "Add webcode initialization context?"}</h2>
        <p>${isZh ? "点击添加或按 Enter，将完整初始化上下文添加到当前输入框。不会自动发送。" : "Click Add or press Enter to add the full initialization context to the current input. This will not send automatically."}</p>
        <div class="buttons">
          <button class="cancel" type="button">${isZh ? "取消" : "Cancel"}</button>
          <button class="primary" type="button">${isZh ? "添加" : "Add"}</button>
        </div>
      </div>
    `;

    shadow.appendChild(style);
    shadow.appendChild(overlay);

    const cleanup = (result: boolean) => {
      unsubscribeTheme();
      document.removeEventListener("keydown", onKeyDown, true);
      host.remove();
      resolve(result);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopImmediatePropagation();
        cleanup(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        cleanup(false);
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    shadow.querySelector(".primary")?.addEventListener("click", () => cleanup(true));
    shadow.querySelector(".cancel")?.addEventListener("click", () => cleanup(false));
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) {
        cleanup(false);
      }
    });
    shadow.querySelector<HTMLButtonElement>(".primary")?.focus();
  });
}
