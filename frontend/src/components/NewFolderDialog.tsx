import { useEffect, useRef, useState } from "react";
import { FolderPlus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function NewFolderDialog({
  parentDir,
  creating,
  error,
  onCancel,
  onConfirm,
}: {
  parentDir: string | null;
  creating: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (parentDir: string, name: string) => void;
}) {
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const open = parentDir !== null;

  useEffect(() => {
    if (!parentDir) return;
    setName("");
    setTouched(false);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  }, [parentDir]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !creating) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, creating, onCancel]);

  if (!open || !parentDir) return null;

  const trimmed = name.trim();
  const invalidReason = !trimmed
    ? "Folder name cannot be empty."
    : trimmed === "." || trimmed === ".."
      ? "Folder name cannot be `.` or `..`."
      : trimmed.includes("/") || trimmed.includes("\\")
        ? "Folder name cannot contain `/` or `\\`."
        : null;
  const canSubmit = !creating && !invalidReason;
  const cleanParent = parentDir.replace(/\/+$/, "") || "/data";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !creating) onCancel();
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-folder-title"
        aria-describedby="new-folder-desc"
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (!canSubmit) return;
          onConfirm(parentDir, trimmed);
        }}
        className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-lg"
      >
        <div className="flex items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
            <FolderPlus className="size-5" />
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <h2 id="new-folder-title" className="text-base font-semibold text-foreground">
              New folder
            </h2>
            <p id="new-folder-desc" className="text-sm text-muted-foreground">
              Create a new folder inside{" "}
              <span className="break-all font-mono font-medium text-foreground">
                {cleanParent}
              </span>
              .
            </p>
            <p className="break-all rounded-md border border-border bg-muted/50 px-2.5 py-1.5 font-mono text-xs text-muted-foreground">
              {`${cleanParent}/${trimmed || "new-folder"}`}
            </p>
            <div className="pt-1">
              <label htmlFor="new-folder-input" className="sr-only">
                Folder name
              </label>
              <Input
                id="new-folder-input"
                ref={inputRef}
                value={name}
                disabled={creating}
                onChange={(e) => {
                  setName(e.target.value);
                  setTouched(true);
                }}
                placeholder="Folder name"
                className="font-mono text-sm"
                autoComplete="off"
                spellCheck={false}
              />
              {touched && invalidReason && (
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
            disabled={creating}
            onClick={onCancel}
            className="h-9"
          >
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={!canSubmit} className="h-9">
            {creating ? "Creating…" : "Create"}
          </Button>
        </div>
      </form>
    </div>
  );
}
