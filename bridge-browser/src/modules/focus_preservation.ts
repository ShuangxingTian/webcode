const READING_HISTORY_THRESHOLD_PX = 120;
const DEFAULT_SCROLL_HOLD_MS = 1200;

/** Focuses an element without scrolling the viewport when supported by the browser. */
export function focusWithoutScroll(element: HTMLElement): void {
  try {
    element.focus({ preventScroll: true });
  } catch {
    element.focus();
  }
}

/**
 * If the user is currently scrolled up reading history, holds the scroll container's
 * scrollTop across programmatic input writes / auto-send so the page does not yank
 * the viewport back to the bottom. Releases immediately on any manual user interaction.
 */
export function preserveReadingScrollPosition(
  container: HTMLElement | null,
  holdMs = DEFAULT_SCROLL_HOLD_MS
): () => void {
  if (!container || typeof window === "undefined" || typeof container.addEventListener !== "function") {
    return () => undefined;
  }
  const distanceToBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
  if (distanceToBottom <= READING_HISTORY_THRESHOLD_PX) {
    return () => undefined;
  }

  const lockedScrollTop = container.scrollTop;
  let released = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const restore = () => {
    if (released) {return;}
    if (Math.abs(container.scrollTop - lockedScrollTop) > 2) {
      container.scrollTop = lockedScrollTop;
    }
  };

  const release = () => {
    if (released) {return;}
    released = true;
    if (timer !== null) {clearTimeout(timer); timer = null;}
    container.removeEventListener("scroll", restore);
    window.removeEventListener("wheel", release, true);
    window.removeEventListener("touchstart", release, true);
    window.removeEventListener("pointerdown", release, true);
    window.removeEventListener("keydown", release, true);
  };

  container.addEventListener("scroll", restore, { passive: true });
  window.addEventListener("wheel", release, { capture: true, passive: true });
  window.addEventListener("touchstart", release, { capture: true, passive: true });
  window.addEventListener("pointerdown", release, { capture: true, passive: true });
  window.addEventListener("keydown", release, { capture: true, passive: true });
  timer = setTimeout(release, holdMs);
  return release;
}

/** Runs a synchronous page interaction without permanently stealing the user's current focus. */
export function preserveActiveElement<T>(action: () => T): T {
  const previous = getDeepActiveElement();
  try {
    return action();
  } finally {
    restoreActiveElement(previous);
  }
}

function getDeepActiveElement(): HTMLElement | null {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return isFocusableElement(active) ? active : null;
}

function restoreActiveElement(element: HTMLElement | null): void {
  if (!element || element.isConnected === false || getDeepActiveElement() === element) {return;}
  focusWithoutScroll(element);
}

function isFocusableElement(element: Element | null): element is HTMLElement {
  return element !== null && "focus" in element && typeof element.focus === "function";
}
