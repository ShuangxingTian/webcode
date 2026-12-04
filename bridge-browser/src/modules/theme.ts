export type ThemeMode = "light" | "dark";

export const THEME_STORAGE_KEY = "webcodeThemeMode";

type ThemeListener = (theme: ThemeMode) => void;

let currentTheme: ThemeMode = "light";
let initialized = false;
const listeners = new Set<ThemeListener>();

function normalizeTheme(value: unknown): ThemeMode {
  return value === "dark" ? "dark" : "light";
}

function notifyListeners(next: ThemeMode): void {
  if (next === currentTheme) {return;}
  currentTheme = next;
  for (const listener of listeners) {
    try {
      listener(currentTheme);
    } catch {
      // Ignore individual subscriber failure
    }
  }
}

function hasChromeStorage(): boolean {
  return typeof chrome !== "undefined" && Boolean(chrome.storage?.local);
}

export function initThemeSync(): void {
  if (initialized || !hasChromeStorage()) {return;}
  initialized = true;
  chrome.storage.local.get(THEME_STORAGE_KEY, (items) => {
    if (chrome.runtime?.lastError || !items) {return;}
    if (THEME_STORAGE_KEY in items) {
      notifyListeners(normalizeTheme(items[THEME_STORAGE_KEY]));
    }
  });
  chrome.storage.onChanged?.addListener((changes, areaName) => {
    if (areaName !== "local" || !(THEME_STORAGE_KEY in changes)) {return;}
    notifyListeners(normalizeTheme(changes[THEME_STORAGE_KEY]?.newValue));
  });
}

export function getThemeMode(): ThemeMode {
  initThemeSync();
  return currentTheme;
}

export function setThemeMode(theme: ThemeMode): void {
  initThemeSync();
  const normalized = normalizeTheme(theme);
  notifyListeners(normalized);
  if (hasChromeStorage()) {
    void chrome.storage.local.set({ [THEME_STORAGE_KEY]: normalized });
  }
}

export function toggleThemeMode(): ThemeMode {
  const next: ThemeMode = getThemeMode() === "dark" ? "light" : "dark";
  setThemeMode(next);
  return next;
}

export function subscribeThemeMode(listener: ThemeListener): () => void {
  initThemeSync();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
