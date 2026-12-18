import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Editor, loader, type OnMount } from "@monaco-editor/react";
import type { editor as MonacoEditor } from "monaco-editor";
import { Check, Minus, Plus, TriangleAlert, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, type FileContent } from "@/lib/api";
import { baseName, editorTypeLabel, languageFor, parentOf, triggerBlobDownload } from "@/lib/files";
import { formatBytes } from "@/lib/format";
import { monaco } from "@/lib/monaco";
import { loadEditorSettings, saveEditorSettings, type EditorSettings } from "@/lib/settings";
import { cn } from "@/lib/utils";

// Use the locally bundled Monaco (see lib/monaco.ts), not the CDN.
loader.config({ monaco });

type MenuKey = "file" | "edit" | "text";
type OpenMenu = MenuKey | null;

const MENU_ORDER: MenuKey[] = ["file", "edit", "text"];
const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 32;

function MenuItem({
  label,
  shortcut,
  checked,
  disabled,
  onClick,
}: {
  label: string;
  shortcut?: string;
  checked?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex w-full items-center justify-between gap-6 rounded px-2.5 py-1.5 text-left text-[13px] text-popover-foreground transition-colors",
        "hover:bg-accent focus-visible:bg-accent focus-visible:outline-none disabled:pointer-events-none disabled:opacity-45",
      )}
    >
      <span>{label}</span>
      {shortcut ? (
        <span className="font-mono text-[11px] text-muted-foreground">{shortcut}</span>
      ) : checked !== undefined ? (
        <span className="inline-flex size-4 items-center justify-center text-foreground">
          {checked && <Check className="size-3.5" />}
        </span>
      ) : null}
    </button>
  );
}

export function FileEditor({
  containerId,
  file,
  isDark = false,
  onExit,
  onSaved,
  onOpenPath,
}: {
  containerId: string;
  file: FileContent;
  isDark?: boolean;
  onExit: () => void;
  onSaved: () => void;
  onOpenPath: (path: string) => void;
}) {
  const queryClient = useQueryClient();
  const [text, setText] = useState(file.content ?? "");
  const [savedText, setSavedText] = useState(file.content ?? "");
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [error, setError] = useState<string | null>(null);
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [saveAsName, setSaveAsName] = useState(baseName(file.path));
  const [confirmExitOpen, setConfirmExitOpen] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [editorPrefs, setEditorPrefs] = useState<EditorSettings>(loadEditorSettings);

  const menuBarRef = useRef<HTMLDivElement>(null);
  const menuTriggerRefs = useRef<Record<MenuKey, HTMLButtonElement | null>>({
    file: null,
    edit: null,
    text: null,
  });
  const menuDropdownRef = useRef<HTMLDivElement | null>(null);
  const monacoEditorRef = useRef<MonacoEditor.IStandaloneCodeEditor | null>(null);
  const saveAsInputRef = useRef<HTMLInputElement>(null);

  const dirty = text !== savedText;

  const updatePrefs = useCallback(
    (patch: Partial<EditorSettings> | ((prev: EditorSettings) => EditorSettings)) => {
      setEditorPrefs((prev) => {
        const next = typeof patch === "function" ? patch(prev) : { ...prev, ...patch };
        const clamped: EditorSettings = {
          ...next,
          fontSize: Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(next.fontSize))),
        };
        saveEditorSettings(clamped);
        return clamped;
      });
    },
    [],
  );

  const focusTopBar = useCallback(() => {
    setOpenMenu(null);
    menuTriggerRefs.current.file?.focus();
  }, []);

  const focusEditor = useCallback(() => {
    setOpenMenu(null);
    monacoEditorRef.current?.focus();
  }, []);

  const writeMutation = useMutation({
    mutationFn: (args: { path: string; content: string }) =>
      api.writeFile(containerId, args.path, args.content),
    onSuccess: (_data, args) => {
      setError(null);
      if (args.path === file.path) {
        setSavedText(args.content);
      }
      onSaved();
      if (args.path !== file.path) {
        onOpenPath(args.path);
      }
    },
    onError: (err) => setError((err as Error).message),
  });

  const save = useCallback(() => {
    if (writeMutation.isPending) return;
    setOpenMenu(null);
    writeMutation.mutate({ path: file.path, content: text });
  }, [file.path, text, writeMutation]);

  const saveAndExit = useCallback(async () => {
    setOpenMenu(null);
    if (!dirty) {
      onExit();
      return;
    }
    if (writeMutation.isPending) return;
    try {
      await writeMutation.mutateAsync({ path: file.path, content: text });
      onExit();
    } catch {
      // Error is already surfaced by writeMutation.onError; stay in editor.
    }
  }, [dirty, file.path, onExit, text, writeMutation]);

  const requestExitWithoutSaving = useCallback(() => {
    setOpenMenu(null);
    if (dirty) {
      setConfirmExitOpen(true);
    } else {
      onExit();
    }
  }, [dirty, onExit]);

  const openSaveAs = useCallback(() => {
    setOpenMenu(null);
    setSaveAsName(baseName(file.path));
    setSaveAsOpen(true);
  }, [file.path]);

  const reloadFromDisk = useCallback(async () => {
    setOpenMenu(null);
    if (reloading) return;
    setReloading(true);
    setError(null);
    try {
      const fresh = await api.readFile(containerId, file.path, true);
      const nextContent = fresh.content ?? "";
      setText(nextContent);
      setSavedText(nextContent);
      queryClient.setQueryData(["file", containerId, file.path], fresh);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setReloading(false);
    }
  }, [containerId, file.path, queryClient, reloading]);

  const confirmSaveAs = () => {
    const name = saveAsName.trim();
    if (!name) return;
    const dest = name.startsWith("/") ? name : `${parentOf(file.path)}/${name}`;
    setSaveAsOpen(false);
    writeMutation.mutate({ path: dest, content: text });
  };

  // Keep refs to latest callbacks for Monaco & window keyboard shortcuts.
  const actionsRef = useRef({
    save,
    openSaveAs,
    reloadFromDisk,
    focusTopBar,
    saveAndExit,
    requestExitWithoutSaving,
  });
  actionsRef.current = {
    save,
    openSaveAs,
    reloadFromDisk,
    focusTopBar,
    saveAndExit,
    requestExitWithoutSaving,
  };

  // Close menus on outside click.
  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuBarRef.current && !menuBarRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [openMenu]);

  // Select filename text when Save As dialog opens.
  useEffect(() => {
    if (!saveAsOpen) return;
    const id = requestAnimationFrame(() => {
      const el = saveAsInputRef.current;
      if (el) {
        el.focus();
        el.select();
      }
    });
    return () => cancelAnimationFrame(id);
  }, [saveAsOpen]);

  // Window-level shortcuts: Ctrl+S, Ctrl+Alt+S, Ctrl+R, Ctrl+Q (Save & Exit), Ctrl+Shift+Q (Exit without Saving), Ctrl+E (focus top bar).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (saveAsOpen || confirmExitOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          setSaveAsOpen(false);
          setConfirmExitOpen(false);
        }
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === "s" && e.altKey) {
        e.preventDefault();
        actionsRef.current.openSaveAs();
      } else if (key === "s" && !e.shiftKey) {
        e.preventDefault();
        actionsRef.current.save();
      } else if (key === "r" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        void actionsRef.current.reloadFromDisk();
      } else if (key === "q" && e.shiftKey && !e.altKey) {
        e.preventDefault();
        actionsRef.current.requestExitWithoutSaving();
      } else if (key === "q" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        void actionsRef.current.saveAndExit();
      } else if (key === "e" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        actionsRef.current.focusTopBar();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmExitOpen, saveAsOpen]);

  // Keyboard navigation across the top menu bar & open dropdown items.
  const handleMenuBarKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const activeEl = document.activeElement as HTMLElement | null;
    const triggerIndex = MENU_ORDER.findIndex((k) => menuTriggerRefs.current[k] === activeEl);

    if (e.key === "Escape") {
      e.preventDefault();
      focusEditor();
      return;
    }

    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      const dir = e.key === "ArrowRight" ? 1 : -1;
      const currentIdx =
        triggerIndex >= 0
          ? triggerIndex
          : openMenu
            ? MENU_ORDER.indexOf(openMenu)
            : 0;
      const nextKey = MENU_ORDER[(currentIdx + dir + MENU_ORDER.length) % MENU_ORDER.length];
      e.preventDefault();
      if (openMenu) {
        setOpenMenu(nextKey);
      }
      menuTriggerRefs.current[nextKey]?.focus();
      return;
    }

    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (triggerIndex >= 0) {
        const key = MENU_ORDER[triggerIndex];
        setOpenMenu(key);
        requestAnimationFrame(() => {
          const items = menuDropdownRef.current?.querySelectorAll<HTMLElement>(
            '[role="menuitem"]:not([disabled])',
          );
          if (items && items.length > 0) {
            items[e.key === "ArrowUp" ? items.length - 1 : 0].focus();
          }
        });
        return;
      }
      const items = menuDropdownRef.current?.querySelectorAll<HTMLElement>(
        '[role="menuitem"]:not([disabled])',
      );
      if (items && items.length > 0) {
        const list = Array.from(items);
        const idx = activeEl ? list.indexOf(activeEl) : -1;
        const delta = e.key === "ArrowDown" ? 1 : -1;
        const next = list[(idx + delta + list.length) % list.length];
        next?.focus();
      }
    }
  };

  const handleMount: OnMount = (editor, monacoInstance) => {
    monacoEditorRef.current = editor;
    editor.addCommand(monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyCode.KeyS, () => {
      actionsRef.current.save();
    });
    editor.addCommand(
      monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyMod.Alt | monacoInstance.KeyCode.KeyS,
      () => {
        actionsRef.current.openSaveAs();
      },
    );
    editor.addCommand(monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyCode.KeyR, () => {
      void actionsRef.current.reloadFromDisk();
    });
    editor.addCommand(monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyCode.KeyQ, () => {
      void actionsRef.current.saveAndExit();
    });
    editor.addCommand(
      monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyMod.Shift | monacoInstance.KeyCode.KeyQ,
      () => {
        actionsRef.current.requestExitWithoutSaving();
      },
    );
    editor.addCommand(monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyCode.KeyE, () => {
      actionsRef.current.focusTopBar();
    });
    editor.onDidChangeCursorPosition((e) => {
      setCursor({ line: e.position.lineNumber, col: e.position.column });
    });
    editor.focus();
  };

  // Edit menu helpers wired directly to the Monaco editor instance.
  const runUndo = () => {
    setOpenMenu(null);
    const ed = monacoEditorRef.current;
    if (!ed) return;
    ed.focus();
    ed.trigger("menu", "undo", null);
  };

  const runRedo = () => {
    setOpenMenu(null);
    const ed = monacoEditorRef.current;
    if (!ed) return;
    ed.focus();
    ed.trigger("menu", "redo", null);
  };

  const runCopy = async () => {
    setOpenMenu(null);
    const ed = monacoEditorRef.current;
    if (!ed) return;
    ed.focus();
    const sel = ed.getSelection();
    const model = ed.getModel();
    if (sel && !sel.isEmpty() && model) {
      const selected = model.getValueInRange(sel);
      try {
        await navigator.clipboard.writeText(selected);
        return;
      } catch {
        // Fallback to Monaco action below.
      }
    }
    ed.trigger("menu", "editor.action.clipboardCopyAction", null);
  };

  const runCut = async () => {
    setOpenMenu(null);
    const ed = monacoEditorRef.current;
    if (!ed) return;
    ed.focus();
    const sel = ed.getSelection();
    const model = ed.getModel();
    if (sel && !sel.isEmpty() && model) {
      const selected = model.getValueInRange(sel);
      try {
        await navigator.clipboard.writeText(selected);
      } catch {
        // Still remove selected text even if clipboard write isn't permitted.
      }
      ed.executeEdits("menu-cut", [{ range: sel, text: "", forceMoveMarkers: true }]);
      ed.pushUndoStop();
    }
  };

  const runPaste = async () => {
    setOpenMenu(null);
    const ed = monacoEditorRef.current;
    if (!ed) return;
    ed.focus();
    try {
      const clipText = await navigator.clipboard.readText();
      if (!clipText) return;
      const sel = ed.getSelection();
      if (!sel) return;
      ed.executeEdits("menu-paste", [{ range: sel, text: clipText, forceMoveMarkers: true }]);
      ed.pushUndoStop();
    } catch {
      setError("Clipboard access was blocked by the browser — use Ctrl+V directly in the editor.");
    }
  };

  const runFindReplace = () => {
    setOpenMenu(null);
    const ed = monacoEditorRef.current;
    if (!ed) return;
    ed.focus();
    const action = ed.getAction("editor.action.startFindReplaceAction");
    if (action) {
      void action.run();
    } else {
      ed.trigger("menu", "actions.find", null);
    }
  };

  const menuTriggerClass = (menu: MenuKey) =>
    cn(
      "rounded px-2.5 py-1 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
      openMenu === menu
        ? "bg-accent text-foreground"
        : "text-muted-foreground hover:bg-accent hover:text-foreground",
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card shadow-xs">
      {/* File path heading + menu bar (per Sketch 4) */}
      <div className="border-b bg-card px-3.5 pt-2.5 pb-1.5">
        <div className="flex items-center gap-2">
          <h1
            className="min-w-0 truncate font-mono text-[15px] font-semibold tracking-tight text-foreground"
            title={file.path}
          >
            {file.path}
          </h1>
          {dirty && (
            <span
              className="size-2 shrink-0 rounded-full bg-amber-500"
              title="Unsaved changes"
              aria-label="Unsaved changes"
            />
          )}
        </div>

        {/* File | Edit | Text menu bar */}
        <div
          ref={menuBarRef}
          role="menubar"
          aria-label="Editor menu bar"
          onKeyDown={handleMenuBarKeyDown}
          className="relative mt-1 flex items-center gap-0.5"
        >
          {/* File menu */}
          <div className="relative">
            <button
              ref={(el) => {
                menuTriggerRefs.current.file = el;
              }}
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={openMenu === "file"}
              onClick={() => setOpenMenu((m) => (m === "file" ? null : "file"))}
              onMouseEnter={() => {
                if (openMenu) setOpenMenu("file");
              }}
              className={menuTriggerClass("file")}
            >
              File
            </button>
            {openMenu === "file" && (
              <div
                ref={menuDropdownRef}
                role="menu"
                className="absolute left-0 top-full z-40 mt-1 min-w-[230px] rounded-md border border-border bg-popover p-1 shadow-lg"
              >
                <MenuItem
                  label={writeMutation.isPending ? "Saving…" : "Save"}
                  shortcut="Ctrl+S"
                  disabled={writeMutation.isPending}
                  onClick={save}
                />
                <MenuItem
                  label="Save As..."
                  shortcut="Ctrl+Alt+S"
                  disabled={writeMutation.isPending}
                  onClick={openSaveAs}
                />
                <MenuItem
                  label={reloading ? "Reloading…" : "Reload from Disk"}
                  shortcut="Ctrl+R"
                  disabled={reloading}
                  onClick={() => void reloadFromDisk()}
                />
                <MenuItem
                  label="Download to Disk"
                  onClick={() => {
                    setOpenMenu(null);
                    triggerBlobDownload(
                      new Blob([text], { type: "text/plain;charset=utf-8" }),
                      baseName(file.path),
                    );
                  }}
                />
                <div className="my-1 h-px bg-border" role="separator" />
                <MenuItem
                  label={writeMutation.isPending ? "Saving…" : "Save & Exit"}
                  shortcut="Ctrl+Q"
                  disabled={writeMutation.isPending}
                  onClick={() => void saveAndExit()}
                />
                <MenuItem
                  label="Exit without Saving"
                  shortcut="Ctrl+Shift+Q"
                  onClick={requestExitWithoutSaving}
                />
              </div>
            )}
          </div>

          {/* Edit menu */}
          <div className="relative">
            <button
              ref={(el) => {
                menuTriggerRefs.current.edit = el;
              }}
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={openMenu === "edit"}
              onClick={() => setOpenMenu((m) => (m === "edit" ? null : "edit"))}
              onMouseEnter={() => {
                if (openMenu) setOpenMenu("edit");
              }}
              className={menuTriggerClass("edit")}
            >
              Edit
            </button>
            {openMenu === "edit" && (
              <div
                ref={menuDropdownRef}
                role="menu"
                className="absolute left-0 top-full z-40 mt-1 min-w-[230px] rounded-md border border-border bg-popover p-1 shadow-lg"
              >
                <MenuItem label="Undo" shortcut="Ctrl+Z" onClick={runUndo} />
                <MenuItem label="Redo" shortcut="Ctrl+Y" onClick={runRedo} />
                <div className="my-1 h-px bg-border" role="separator" />
                <MenuItem label="Cut" shortcut="Ctrl+X" onClick={() => void runCut()} />
                <MenuItem label="Copy" shortcut="Ctrl+C" onClick={() => void runCopy()} />
                <MenuItem label="Paste" shortcut="Ctrl+V" onClick={() => void runPaste()} />
                <div className="my-1 h-px bg-border" role="separator" />
                <MenuItem label="Find & Replace" shortcut="Ctrl+F" onClick={runFindReplace} />
              </div>
            )}
          </div>

          {/* Text menu */}
          <div className="relative">
            <button
              ref={(el) => {
                menuTriggerRefs.current.text = el;
              }}
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={openMenu === "text"}
              onClick={() => setOpenMenu((m) => (m === "text" ? null : "text"))}
              onMouseEnter={() => {
                if (openMenu) setOpenMenu("text");
              }}
              className={menuTriggerClass("text")}
            >
              Text
            </button>
            {openMenu === "text" && (
              <div
                ref={menuDropdownRef}
                role="menu"
                className="absolute left-0 top-full z-40 mt-1 min-w-[220px] rounded-md border border-border bg-popover p-1 shadow-lg"
              >
                <MenuItem
                  label="Line Wrap"
                  checked={editorPrefs.lineWrap}
                  onClick={() => updatePrefs((p) => ({ ...p, lineWrap: !p.lineWrap }))}
                />
                <MenuItem
                  label="Line Number"
                  checked={editorPrefs.lineNumber}
                  onClick={() => updatePrefs((p) => ({ ...p, lineNumber: !p.lineNumber }))}
                />
                <div className="my-1 h-px bg-border" role="separator" />
                <div className="flex items-center justify-between gap-4 px-2.5 py-1.5 text-[13px] text-popover-foreground">
                  <span>Text Size</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      aria-label="Decrease text size"
                      disabled={editorPrefs.fontSize <= MIN_FONT_SIZE}
                      onClick={() => updatePrefs((p) => ({ ...p, fontSize: p.fontSize - 1 }))}
                      className="inline-flex size-6 items-center justify-center rounded border border-border bg-background text-foreground hover:bg-accent disabled:opacity-40"
                    >
                      <Minus className="size-3.5" />
                    </button>
                    <span className="w-6 text-center font-mono text-xs tabular-nums">
                      {editorPrefs.fontSize}
                    </span>
                    <button
                      type="button"
                      aria-label="Increase text size"
                      disabled={editorPrefs.fontSize >= MAX_FONT_SIZE}
                      onClick={() => updatePrefs((p) => ({ ...p, fontSize: p.fontSize + 1 }))}
                      className="inline-flex size-6 items-center justify-center rounded border border-border bg-background text-foreground hover:bg-accent disabled:opacity-40"
                    >
                      <Plus className="size-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 border-b bg-destructive/10 px-4 py-2 text-xs text-destructive"
        >
          <span className="flex items-center gap-2">
            <TriangleAlert className="size-4 shrink-0" />
            {error}
          </span>
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={() => setError(null)}
            className="rounded p-0.5 hover:bg-destructive/15"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {/* Monaco code editor */}
      <div className="min-h-0 flex-1">
        <Editor
          path={file.path}
          language={languageFor(file.path)}
          value={text}
          onChange={(value) => setText(value ?? "")}
          onMount={handleMount}
          theme={isDark ? "vs-dark" : "vs"}
          options={{
            automaticLayout: true,
            minimap: { enabled: false },
            fontSize: editorPrefs.fontSize,
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
            scrollBeyondLastLine: false,
            wordWrap: editorPrefs.lineWrap ? "on" : "off",
            lineNumbers: editorPrefs.lineNumber ? "on" : "off",
            tabSize: 2,
            renderLineHighlight: "line",
          }}
        />
      </div>

      {/* Status bar (per Sketch 4: Line X  Col Y at left, file type at right) */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t bg-muted/50 px-3.5 py-1.5 font-mono text-xs text-foreground/80">
        <div className="flex items-center gap-4 tabular-nums">
          <span>Line {cursor.line}</span>
          <span>Col {cursor.col}</span>
        </div>
        <span
          className={cn(
            "text-[11px]",
            dirty ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400",
          )}
        >
          {writeMutation.isPending
            ? "saving…"
            : reloading
              ? "reloading…"
              : dirty
                ? "● unsaved"
                : "✓ saved"}
        </span>
        <span className="hidden text-[11px] text-muted-foreground sm:inline">
          {formatBytes(new Blob([text]).size)}
        </span>
        <span className="hidden text-[11px] text-muted-foreground md:inline">
          Ctrl+E menu · Ctrl+S save · Ctrl+Q save &amp; exit
        </span>
        <span className="ml-auto text-foreground/80">{editorTypeLabel(file.path)}</span>
      </div>

      {/* Save As... modal dialog */}
      {saveAsOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSaveAsOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="save-as-dialog-title"
            className="w-full max-w-md rounded-xl border bg-card p-5 shadow-xl"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 id="save-as-dialog-title" className="text-base font-semibold text-foreground">
                Save As
              </h2>
              <button
                type="button"
                aria-label="Close dialog"
                onClick={() => setSaveAsOpen(false)}
                className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Enter a file name in <span className="font-mono text-foreground">{parentOf(file.path)}</span>, or an
              absolute <span className="font-mono text-foreground">/data/...</span> path.
            </p>
            <form
              className="mt-4 space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                confirmSaveAs();
              }}
            >
              <Input
                ref={saveAsInputRef}
                value={saveAsName}
                onChange={(e) => setSaveAsName(e.target.value)}
                placeholder="filename.ini"
                aria-label="File name"
                className="font-mono text-sm"
              />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setSaveAsOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={!saveAsName.trim() || writeMutation.isPending}>
                  {writeMutation.isPending ? "Saving…" : "Save"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Confirm Exit without Saving modal dialog */}
      {confirmExitOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setConfirmExitOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-discard-title"
            className="w-full max-w-md rounded-xl border bg-card p-5 shadow-xl"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 id="confirm-discard-title" className="text-base font-semibold text-foreground">
                Exit without saving?
              </h2>
              <button
                type="button"
                aria-label="Close dialog"
                onClick={() => setConfirmExitOpen(false)}
                className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </div>
            <p className="mt-2 text-sm text-muted-foreground">
              You have unsaved changes in{" "}
              <span className="font-mono text-foreground">{baseName(file.path)}</span>. Exiting
              without saving will discard all unsaved edits.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirmExitOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => {
                  setConfirmExitOpen(false);
                  onExit();
                }}
              >
                Exit without Saving
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
