export const LOGGER_DEFAULT_WIDTH = 480;
export const LOGGER_DEFAULT_HEIGHT = 236;
export const LOGGER_MIN_WIDTH = 480;
export const LOGGER_MIN_HEIGHT = 180;

export const LOGGER_STYLE_TEXT = `
    :host {
      all: initial;
      color-scheme: light;
      --log-bg: rgba(255, 255, 255, 0.98); --log-fg: #0f172a; --log-muted: #64748b; --log-border: #e2e8f0;
      --log-hdr: #f8fafc; --log-hdr-fg: #0f172a; --log-bar: #f8fafc;
      --log-chip-bg: #ffffff; --log-chip-fg: #475569; --log-chip-border: #cbd5e1;
      --log-active-bg: #dbeafe; --log-active-border: #93c5fd; --log-active-fg: #1d4ed8;
      --log-hover-bg: #e2e8f0;
      --log-shadow: 0 12px 32px rgba(15, 23, 42, 0.14);
    }
    :host([data-theme="dark"]) {
      color-scheme: dark;
      --log-bg: rgba(24, 26, 31, 0.98); --log-fg: #e5e7eb; --log-muted: #9ca3af; --log-border: rgba(255, 255, 255, 0.11);
      --log-hdr: #121418; --log-hdr-fg: #f3f4f6; --log-bar: #121418;
      --log-chip-bg: #1f2229; --log-chip-fg: #9ca3af; --log-chip-border: rgba(255, 255, 255, 0.14);
      --log-active-bg: rgba(37, 99, 235, 0.24); --log-active-border: #3b82f6; --log-active-fg: #93c5fd;
      --log-hover-bg: rgba(255, 255, 255, 0.12);
      --log-shadow: 0 14px 36px rgba(0, 0, 0, 0.45);
    }

    * { box-sizing: border-box; }
    button { font: inherit; }

    .logger {
      position: relative;
      width: ${LOGGER_DEFAULT_WIDTH}px;
      height: ${LOGGER_DEFAULT_HEIGHT}px;
      min-width: ${LOGGER_MIN_WIDTH}px;
      min-height: ${LOGGER_MIN_HEIGHT}px;
      background: var(--log-bg);
      color: var(--log-fg);
      font-family: Consolas, "SFMono-Regular", Menlo, monospace;
      font-size: 12px;
      border-radius: 12px;
      display: flex;
      flex-direction: column;
      border: 1px solid var(--log-border);
      backdrop-filter: blur(12px);
      box-shadow: var(--log-shadow);
      overflow: hidden;
    }

    .logger.minimized {
      width: auto !important;
      height: 32px !important;
      min-width: 78px !important;
      min-height: 32px !important;
    }

    .header {
      min-height: 32px;
      padding: 5px 8px;
      background: var(--log-hdr);
      color: var(--log-hdr-fg);
      border-bottom: 1px solid var(--log-border);
      cursor: move;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      user-select: none;
    }

    .title {
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .drag-handle {
      display: none;
      align-self: stretch;
      width: 18px;
      cursor: move;
    }

    .actions {
      display: flex;
      align-items: center;
      gap: 4px;
      flex: 0 0 auto;
    }

    .icon-btn {
      width: 22px;
      height: 22px;
      border: 0;
      border-radius: 4px;
      background: transparent;
      color: var(--log-muted);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      line-height: 1;
      padding: 0;
    }

    .icon-btn:hover {
      background: var(--log-hover-bg);
      color: var(--log-fg);
    }

    .icon-btn.close:hover {
      background: #dc2626;
      color: #fff;
    }

    .filters {
      display: flex;
      gap: 4px;
      flex-wrap: nowrap;
      padding: 6px;
      background: var(--log-bar);
      border-bottom: 1px solid var(--log-border);
    }

    .filter {
      border: 1px solid var(--log-chip-border);
      border-radius: 6px;
      background: var(--log-chip-bg);
      color: var(--log-chip-fg);
      cursor: pointer;
      padding: 2px 7px;
      line-height: 16px;
      white-space: nowrap;
    }

    .filter:hover {
      background: var(--log-hover-bg);
      color: var(--log-fg);
    }

    .filter.active {
      background: var(--log-active-bg);
      border-color: var(--log-active-border);
      color: var(--log-active-fg);
    }

    .filter-separator {
      color: var(--log-muted);
      line-height: 22px;
      padding: 0 2px;
      user-select: none;
    }

    .content {
      flex: 1;
      overflow-y: auto;
      padding: 8px;
    }

    .line {
      margin-bottom: 4px;
      line-height: 1.4;
      word-break: break-word;
    }

    .time {
      color: var(--log-muted);
      font-size: 10px;
    }

    .resize-handle {
      position: absolute;
      right: 0;
      bottom: 0;
      width: 14px;
      height: 14px;
      cursor: nwse-resize;
      background: linear-gradient(
        135deg,
        transparent 0 44%,
        var(--log-chip-border) 45% 54%,
        transparent 55% 64%,
        var(--log-muted) 65% 74%,
        transparent 75%
      );
    }

    .logger.minimized .title,
    .logger.minimized .clear,
    .logger.minimized .minimize,
    .logger.minimized .filters,
    .logger.minimized .content,
    .logger.minimized .resize-handle {
      display: none;
    }

    .logger:not(.minimized) .restore { display: none; }
    .logger.minimized .drag-handle { display: block; }
    .logger.minimized .header {
      padding: 4px;
      justify-content: flex-end;
      gap: 4px;
      border-bottom: none;
      background: var(--log-hdr);
    }
  `;
