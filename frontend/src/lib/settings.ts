import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "./api";

export type PanelHeadingMode = "none" | "text" | "image";
export type ThemeMode = "light" | "dark" | "system";

export interface PanelSettings {
  headingMode: PanelHeadingMode;
  headingText: string;
  headingImage: string;
  theme: ThemeMode;
}

export interface EditorSettings {
  lineWrap: boolean;
  lineNumber: boolean;
  fontSize: number;
}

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

function normalizePanelSettings(s: Partial<PanelSettings> | null | undefined): PanelSettings {
  const mode: PanelHeadingMode =
    s?.headingMode === "none" || s?.headingMode === "text" || s?.headingMode === "image"
      ? s.headingMode
      : DEFAULT_PANEL_SETTINGS.headingMode;
  const theme: ThemeMode =
    s?.theme === "light" || s?.theme === "dark" || s?.theme === "system"
      ? s.theme
      : DEFAULT_PANEL_SETTINGS.theme;
  return {
    headingMode: mode,
    headingText:
      typeof s?.headingText === "string" ? s.headingText : DEFAULT_PANEL_SETTINGS.headingText,
    headingImage: typeof s?.headingImage === "string" ? s.headingImage : "",
    theme,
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
  const [settings, setSettings] = useState<PanelSettings>(() => ({ ...DEFAULT_PANEL_SETTINGS }));
  const [isDark, setIsDark] = useState<boolean>(() => resolveIsDark(DEFAULT_PANEL_SETTINGS.theme));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const revisionRef = useRef(0);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSaveRef = useRef<{ rev: number; next: PanelSettings } | null>(null);

  // Load authoritative settings from the server on mount.
  useEffect(() => {
    let cancelled = false;
    api
      .settings()
      .then((remote) => {
        if (cancelled || revisionRef.current > 0) return;
        const normalized = normalizePanelSettings(remote);
        settingsRef.current = normalized;
        setSettings(normalized);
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
        const normalized = normalizePanelSettings(saved);
        settingsRef.current = normalized;
        setSettings(normalized);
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
      settingsRef.current = next;
      setSettings(next);

      const rev = ++revisionRef.current;
      pendingSaveRef.current = { rev, next };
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
