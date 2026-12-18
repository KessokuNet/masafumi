import { useEffect, useRef, useState } from "react";
import { TextCursorInput } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { baseName, parentOf } from "@/lib/files";

export function RenameFileDialog({
  path,
  renaming,
  error,
  onCancel,
  onConfirm,
}: {
  path: string | null;
  renaming: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (path: string, newName: string) => void;
}) {
  const [name, setName] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const open = path !== null;
  const originalName = path ? baseName(path) : "";

  useEffect(() => {
    if (!path) return;
    const current = baseName(path);
    setName(current);
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      const dot = current.lastIndexOf(".");
      if (dot > 0) {
        input.setSelectionRange(0, dot);
      } else {
        input.select();
      }
    });
  }, [path]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !renaming) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, renaming, onCancel]);

  if (!open || !path) return null;

  const trimmed = name.trim();
  const invalidReason = !trimmed
    ? "Name cannot be empty."
    : trimmed === "." || trimmed === ".."
      ? "Name cannot be `.` or `..`."
      : trimmed.includes("/") || trimmed.includes("\\")
        ? "Name cannot contain `/` or `\\`."
        : null;
  const unchanged = trimmed === originalName;
  const canSubmit = !renaming && !invalidReason && !unchanged;
  const parentDir = parentOf(path);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !renaming) onCancel();
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="rename-file-title"
        aria-describedby="rename-file-desc"
        onSubmit={(e) => {
          e.preventDefault();
          if (!canSubmit) return;
          onConfirm(path, trimmed);
        }}
        className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-lg"
      >
        <div className="flex items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
            <TextCursorInput className="size-5" />
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <h2 id="rename-file-title" className="text-base font-semibold text-foreground">
              Rename file
            </h2>
            <p id="rename-file-desc" className="text-sm text-muted-foreground">
              Enter a new name for{" "}
              <span className="break-all font-mono font-medium text-foreground">
                {originalName}
              </span>
              .
            </p>
            <p className="break-all rounded-md border border-border bg-muted/50 px-2.5 py-1.5 font-mono text-xs text-muted-foreground">
              {parentDir === "/" ? `/${trimmed || originalName}` : `${parentDir}/${trimmed || originalName}`}
            </p>
            <div className="pt-1">
              <label htmlFor="rename-file-input" className="sr-only">
                New file name
              </label>
              <Input
                id="rename-file-input"
                ref={inputRef}
                value={name}
                disabled={renaming}
                onChange={(e) => setName(e.target.value)}
                placeholder="New file name"
                className="font-mono text-sm"
                autoComplete="off"
                spellCheck={false}
              />
              {invalidReason && name !== originalName && (
                <p className="mt-1.5 text-xs text-destructive">{invalidReason}</p>
              )}
            </div>
          </div>
        </div>

        {error && (
          <p
            role="alert"
            className="mt-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {error}
          </p>
        )}

        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={renaming}
            onClick={onCancel}
            className="h-9"
          >
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={!canSubmit} className="h-9">
            {renaming ? "Renaming…" : "Rename"}
          </Button>
        </div>
      </form>
    </div>
  );
}
