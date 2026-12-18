import { useCallback, useEffect, useState } from "react";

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

const PANEL_SETTINGS_KEY = "masafumi.settings.v1";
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

export function loadPanelSettings(): PanelSettings {
  const s = readJson(PANEL_SETTINGS_KEY, DEFAULT_PANEL_SETTINGS);
  const mode: PanelHeadingMode =
    s.headingMode === "none" || s.headingMode === "text" || s.headingMode === "image"
      ? s.headingMode
      : "text";
  const theme: ThemeMode =
    s.theme === "light" || s.theme === "dark" || s.theme === "system" ? s.theme : "light";
  return {
    headingMode: mode,
    headingText:
      typeof s.headingText === "string" ? s.headingText : DEFAULT_PANEL_SETTINGS.headingText,
    headingImage: typeof s.headingImage === "string" ? s.headingImage : "",
    theme,
  };
}

export function savePanelSettings(settings: PanelSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PANEL_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Storage quota exceeded or unavailable; keep in-memory state.
  }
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

export function usePanelSettings() {
  const [settings, setSettings] = useState<PanelSettings>(loadPanelSettings);
  const [isDark, setIsDark] = useState<boolean>(() => resolveIsDark(settings.theme));

  const updateSettings = useCallback(
    (patch: Partial<PanelSettings> | ((prev: PanelSettings) => PanelSettings)) => {
      setSettings((prev) => {
        const next = typeof patch === "function" ? patch(prev) : { ...prev, ...patch };
        savePanelSettings(next);
        return next;
      });
    },
    [],
  );

  useEffect(() => {
    setIsDark(applyTheme(settings.theme));
    if (settings.theme !== "system" || typeof window === "undefined") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setIsDark(applyTheme("system"));
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [settings.theme]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === PANEL_SETTINGS_KEY) {
        setSettings(loadPanelSettings());
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  return [settings, updateSettings, isDark] as const;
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
