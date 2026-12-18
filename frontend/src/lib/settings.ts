import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "./api";

export type PanelHeadingMode = "none" | "text" | "image";
export type ThemeMode = "light" | "dark" | "system";

export interface ServerPanelSettings {
  headingMode: PanelHeadingMode;
  headingText: string;
  headingImage: string;
}

export interface PanelSettings extends ServerPanelSettings {
  theme: ThemeMode;
}

export interface EditorSettings {
  lineWrap: boolean;
  lineNumber: boolean;
  fontSize: number;
}

const THEME_KEY = "masafumi.theme.v1";
const EDITOR_SETTINGS_KEY = "masafumi.editor.v1";

export const DEFAULT_PANEL_SETTINGS: PanelSettings = {
  headingMode: "text",
  headingText: "Masafumi MC",
  headingImage: "",
  theme: "light",
};

export const DEFAULT_EDITOR_SETTINGS: EditorSettings = {
  lineWrap: true,
  lineNumber: true,
  fontSize: 16,
};

function readJson<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<T>;
    return { ...fallback, ...parsed };
  } catch {
    return fallback;
  }
}

function normalizeServerSettings(
  s: Partial<ServerPanelSettings> | null | undefined,
): ServerPanelSettings {
  const mode: PanelHeadingMode =
    s?.headingMode === "none" || s?.headingMode === "text" || s?.headingMode === "image"
      ? s.headingMode
      : DEFAULT_PANEL_SETTINGS.headingMode;
  return {
    headingMode: mode,
    headingText:
      typeof s?.headingText === "string" ? s.headingText : DEFAULT_PANEL_SETTINGS.headingText,
    headingImage: typeof s?.headingImage === "string" ? s.headingImage : "",
  };
}

function normalizeTheme(value: unknown): ThemeMode {
  return value === "light" || value === "dark" || value === "system"
    ? value
    : DEFAULT_PANEL_SETTINGS.theme;
}

export function loadClientTheme(): ThemeMode {
  if (typeof window === "undefined") return DEFAULT_PANEL_SETTINGS.theme;
  try {
    return normalizeTheme(window.localStorage.getItem(THEME_KEY));
  } catch {
    return DEFAULT_PANEL_SETTINGS.theme;
  }
}

export function saveClientTheme(theme: ThemeMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Ignore storage failures.
  }
}

function normalizePanelSettings(s: Partial<PanelSettings> | null | undefined): PanelSettings {
  return {
    ...normalizeServerSettings(s),
    theme: normalizeTheme(s?.theme),
  };
}


export function resolveIsDark(theme: ThemeMode): boolean {
  if (theme === "dark") return true;
  if (theme === "light") return false;
  if (typeof window === "undefined") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function applyTheme(theme: ThemeMode): boolean {
  const isDark = resolveIsDark(theme);
  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("dark", isDark);
    document.documentElement.style.colorScheme = isDark ? "dark" : "light";
  }
  return isDark;
}

export interface PanelSettingsStatus {
  saving: boolean;
  saveError: string | null;
}

const SAVE_DEBOUNCE_MS = 250;

export function usePanelSettings() {
  const [settings, setSettings] = useState<PanelSettings>(() => ({
    ...DEFAULT_PANEL_SETTINGS,
    theme: loadClientTheme(),
  }));
  const [isDark, setIsDark] = useState<boolean>(() => resolveIsDark(settings.theme));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const revisionRef = useRef(0);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSaveRef = useRef<{ rev: number; next: ServerPanelSettings } | null>(null);

  // Load authoritative branding settings from the server on mount.
  // Theme is stored per-client in localStorage and is never overwritten by the server.
  useEffect(() => {
    let cancelled = false;
    api
      .settings()
      .then((remote) => {
        if (cancelled || revisionRef.current > 0) return;
        const branding = normalizeServerSettings(remote);
        const merged: PanelSettings = {
          ...branding,
          theme: settingsRef.current.theme,
        };
        settingsRef.current = merged;
        setSettings(merged);
      })
      .catch(() => {
        // Keep defaults if the server is temporarily unreachable.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const flushPendingSave = useCallback((keepalive = false) => {
    const pending = pendingSaveRef.current;
    if (!pending) return;
    pendingSaveRef.current = null;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const { rev, next } = pending;
    api
      .updateSettings(next, { keepalive })
      .then((saved) => {
        if (revisionRef.current !== rev) return;
        const branding = normalizeServerSettings(saved);
        const merged: PanelSettings = {
          ...branding,
          theme: settingsRef.current.theme,
        };
        settingsRef.current = merged;
        setSettings(merged);
        setSaving(false);
        setSaveError(null);
      })
      .catch((err: unknown) => {
        if (revisionRef.current !== rev) return;
        setSaving(false);
        setSaveError(err instanceof Error ? err.message : "Failed to save settings");
      });
  }, []);

  // Flush a debounced save when the page is hidden/closed so the last edit isn't lost.
  useEffect(() => {
    const onPageHide = () => flushPendingSave(true);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      flushPendingSave(true);
    };
  }, [flushPendingSave]);

  const updateSettings = useCallback(
    (patch: Partial<PanelSettings> | ((prev: PanelSettings) => PanelSettings)) => {
      const prev = settingsRef.current;
      const next = normalizePanelSettings(
        typeof patch === "function" ? patch(prev) : { ...prev, ...patch },
      );
      const themeChanged = next.theme !== prev.theme;
      const brandingChanged =
        next.headingMode !== prev.headingMode ||
        next.headingText !== prev.headingText ||
        next.headingImage !== prev.headingImage;

      settingsRef.current = next;
      setSettings(next);

      if (themeChanged) {
        saveClientTheme(next.theme);
      }
      if (!brandingChanged) return;

      const branding: ServerPanelSettings = {
        headingMode: next.headingMode,
        headingText: next.headingText,
        headingImage: next.headingImage,
      };
      const rev = ++revisionRef.current;
      pendingSaveRef.current = { rev, next: branding };
      setSaving(true);
      setSaveError(null);

      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => flushPendingSave(false), SAVE_DEBOUNCE_MS);
    },
    [flushPendingSave],
  );

  useEffect(() => {
    setIsDark(applyTheme(settings.theme));
    if (settings.theme !== "system" || typeof window === "undefined") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setIsDark(applyTheme("system"));
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [settings.theme]);

  // Keep client-side theme synced across tabs in the same browser.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_KEY) {
        const nextTheme = loadClientTheme();
        const merged: PanelSettings = { ...settingsRef.current, theme: nextTheme };
        settingsRef.current = merged;
        setSettings(merged);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  return [settings, updateSettings, isDark, { saving, saveError }] as const;
}

export function loadEditorSettings(): EditorSettings {
  const s = readJson(EDITOR_SETTINGS_KEY, DEFAULT_EDITOR_SETTINGS);
  const size = typeof s.fontSize === "number" && Number.isFinite(s.fontSize) ? s.fontSize : 16;
  return {
    lineWrap: typeof s.lineWrap === "boolean" ? s.lineWrap : true,
    lineNumber: typeof s.lineNumber === "boolean" ? s.lineNumber : true,
    fontSize: Math.min(32, Math.max(10, Math.round(size))),
  };
}

export function saveEditorSettings(settings: EditorSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(EDITOR_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage failures.
  }
}
