import { useCallback, useEffect, useRef, useState } from "react";
import { Trash2, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { baseName } from "@/lib/files";
import { cn } from "@/lib/utils";

const HOLD_DURATION_MS = 3000;

export function DeleteFileDialog({
  paths,
  deleting,
  error,
  onCancel,
  onConfirm,
}: {
  paths: string[];
  deleting: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (paths: string[]) => void;
}) {
  const [holding, setHolding] = useState(false);
  const [progress, setProgress] = useState(0);

  const rafRef = useRef<number | null>(null);
  const triggeredRef = useRef(false);
  const pathsRef = useRef(paths);
  pathsRef.current = paths;

  const open = paths.length > 0;
  const pathsKey = paths.join("\0");

  const stopRaf = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const cancelHold = useCallback(() => {
    stopRaf();
    setHolding(false);
    if (!triggeredRef.current) {
      setProgress(0);
    }
  }, [stopRaf]);

  // Reset state when target paths change or when a delete attempt errors out.
  useEffect(() => {
    stopRaf();
    triggeredRef.current = false;
    setHolding(false);
    setProgress(0);
  }, [pathsKey, error, stopRaf]);

  useEffect(() => stopRaf, [stopRaf]);

  // Escape closes the dialog unless a delete request is in flight.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !deleting) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, deleting, onCancel]);

  const startHold = useCallback(() => {
    if (pathsRef.current.length === 0 || deleting || triggeredRef.current || rafRef.current !== null) {
      return;
    }
    const targetPaths = [...pathsRef.current];
    const startedAt = performance.now();
    setHolding(true);

    const tick = (now: number) => {
      const elapsed = now - startedAt;
      const nextProgress = Math.min(1, elapsed / HOLD_DURATION_MS);
      setProgress(nextProgress);

      if (elapsed >= HOLD_DURATION_MS) {
        rafRef.current = null;
        triggeredRef.current = true;
        setHolding(false);
        onConfirm(targetPaths);
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
  }, [deleting, onConfirm]);

  if (!open) return null;

  const single = paths.length === 1;
  const singleName = single ? baseName(paths[0]) : "";
  const remainingSec = Math.max(0.1, ((1 - progress) * HOLD_DURATION_MS) / 1000).toFixed(1);
  const label = deleting
    ? "Deleting…"
    : holding
      ? `Hold to delete (${remainingSec}s)`
      : single
        ? "Hold to delete (3s)"
        : `Hold to delete ${paths.length} (3s)`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !deleting) onCancel();
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-file-title"
        aria-describedby="delete-file-desc"
        className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-lg"
      >
        <div className="flex items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-red-100 text-red-600 dark:bg-red-950/70 dark:text-red-400">
            <TriangleAlert className="size-5" />
          </div>
          <div className="min-w-0 flex-1 space-y-1.5">
            <h2 id="delete-file-title" className="text-base font-semibold text-foreground">
              {single ? "Delete item?" : `Delete ${paths.length} items?`}
            </h2>
            <p id="delete-file-desc" className="text-sm text-muted-foreground">
              {single ? (
                <>
                  This will permanently delete{" "}
                  <span className="break-all font-mono font-medium text-foreground">
                    {singleName}
                  </span>
                  . Directories can only be deleted when empty. This action cannot be undone.
                </>
              ) : (
                <>
                  This will permanently delete{" "}
                  <span className="font-medium text-foreground">{paths.length} selected items</span>
                  . Non-empty directories will not be deleted. This action cannot be undone.
                </>
              )}
            </p>
            {single ? (
              <p className="break-all rounded-md border border-border bg-muted/50 px-2.5 py-1.5 font-mono text-xs text-muted-foreground">
                {paths[0]}
              </p>
            ) : (
              <ul className="max-h-36 space-y-1 overflow-y-auto rounded-md border border-border bg-muted/50 px-2.5 py-1.5 font-mono text-xs text-muted-foreground">
                {paths.map((p) => (
                  <li key={p} className="truncate" title={p}>
                    {p}
                  </li>
                ))}
              </ul>
            )}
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
            disabled={deleting}
            onClick={onCancel}
            className="h-9"
          >
            Cancel
          </Button>
          <button
            type="button"
            disabled={deleting}
            onPointerDown={(e) => {
              if (e.pointerType === "mouse" && e.button !== 0) return;
              startHold();
            }}
            onPointerUp={cancelHold}
            onPointerLeave={cancelHold}
            onPointerCancel={cancelHold}
            onBlur={cancelHold}
            onContextMenu={(e) => e.preventDefault()}
            onKeyDown={(e) => {
              if (e.key === " " || e.key === "Enter") {
                e.preventDefault();
                if (!e.repeat) startHold();
              }
            }}
            onKeyUp={(e) => {
              if (e.key === " " || e.key === "Enter") {
                e.preventDefault();
                cancelHold();
              }
            }}
            aria-label={
              single
                ? `Hold for 3 seconds to permanently delete ${singleName}`
                : `Hold for 3 seconds to permanently delete ${paths.length} items`
            }
            className={cn(
              "relative inline-flex h-9 select-none touch-none items-center justify-center overflow-hidden rounded-md border border-red-300 bg-red-50 px-3.5 text-sm font-medium text-red-700 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:pointer-events-none disabled:opacity-60 dark:border-red-900/80 dark:bg-red-950/50 dark:text-red-300",
              !deleting && "hover:bg-red-100/80 dark:hover:bg-red-950/80",
            )}
          >
            {/* Base (unfilled) layer */}
            <span className="inline-flex items-center gap-1.5 tabular-nums">
              <Trash2 className="size-4" />
              {label}
            </span>
            {/* Clipped wipe overlay: red fill + white icon/text split cleanly at the progress edge */}
            <span
              aria-hidden
              className="pointer-events-none absolute inset-0 inline-flex items-center justify-center gap-1.5 bg-red-600 px-3.5 text-white tabular-nums"
              style={{ clipPath: `inset(0 ${(1 - progress) * 100}% 0 0)` }}
            >
              <Trash2 className="size-4" />
              {label}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
