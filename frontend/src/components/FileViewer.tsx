import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  Hash,
  Minus,
  Pencil,
  Plus,
  Search,
  TextCursorInput,
  Trash2,
  WrapText,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { FileContent } from "@/lib/api";
import { editorTypeLabel } from "@/lib/files";
import { formatBytes } from "@/lib/format";
import { highlightLines, TOKEN_CLASSES, type HighlightToken } from "@/lib/highlight";
import { loadEditorSettings, saveEditorSettings, type EditorSettings } from "@/lib/settings";
import { cn } from "@/lib/utils";

const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 28;

function renderTokenWithSearch(
  token: HighlightToken,
  queryLower: string,
  keyPrefix: string,
) {
  const cls = TOKEN_CLASSES[token.kind];
  if (!queryLower) {
    return (
      <span key={keyPrefix} className={cls}>
        {token.text}
      </span>
    );
  }
  const lower = token.text.toLowerCase();
  if (!lower.includes(queryLower)) {
    return (
      <span key={keyPrefix} className={cls}>
        {token.text}
      </span>
    );
  }
  const parts: React.ReactNode[] = [];
  let pos = 0;
  let idx = lower.indexOf(queryLower, pos);
  let partNum = 0;
  while (idx !== -1) {
    if (idx > pos) {
      parts.push(
        <span key={`${keyPrefix}-${partNum++}`} className={cls}>
          {token.text.slice(pos, idx)}
        </span>,
      );
    }
    parts.push(
      <mark
        key={`${keyPrefix}-${partNum++}`}
        className="rounded-xs bg-amber-300/80 px-0.5 text-zinc-950 dark:bg-amber-500/60 dark:text-zinc-950"
      >
        {token.text.slice(idx, idx + queryLower.length)}
      </mark>,
    );
    pos = idx + queryLower.length;
    idx = lower.indexOf(queryLower, pos);
  }
  if (pos < token.text.length) {
    parts.push(
      <span key={`${keyPrefix}-${partNum++}`} className={cls}>
        {token.text.slice(pos)}
      </span>,
    );
  }
  return <>{parts}</>;
}

export function FileViewer({
  file,
  onBack,
  onEdit,
  onRename,
  onDownload,
  onDelete,
}: {
  file: FileContent;
  onBack: () => void;
  onEdit: () => void;
  onRename?: () => void;
  onDownload?: () => void;
  onDelete?: () => void;
}) {
  const content = file.content ?? "";
  const [prefs, setPrefs] = useState<EditorSettings>(loadEditorSettings);
  const [copied, setCopied] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [matchIdx, setMatchIdx] = useState(0);

  const findInputRef = useRef<HTMLInputElement>(null);
  const lineRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const updatePrefs = (patch: Partial<EditorSettings>) => {
    setPrefs((prev) => {
      const next: EditorSettings = {
        ...prev,
        ...patch,
        fontSize: Math.min(
          MAX_FONT_SIZE,
          Math.max(MIN_FONT_SIZE, Math.round(patch.fontSize ?? prev.fontSize)),
        ),
      };
      saveEditorSettings(next);
      return next;
    });
  };

  const tokenizedLines = useMemo(
    () => highlightLines(file.path, content),
    [file.path, content],
  );

  const queryLower = findQuery.trim().toLowerCase();

  const matchingLineNumbers = useMemo(() => {
    if (!queryLower) return [];
    const lines = content.split(/\r?\n/);
    const hits: number[] = [];
    lines.forEach((line, i) => {
      if (line.toLowerCase().includes(queryLower)) hits.push(i);
    });
    return hits;
  }, [content, queryLower]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(t);
  }, [copied]);

  useEffect(() => {
    if (findOpen) {
      requestAnimationFrame(() => findInputRef.current?.focus());
    }
  }, [findOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setFindOpen(true);
      } else if (e.key === "Escape" && findOpen) {
        setFindOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [findOpen]);

  const jumpToMatch = (nextIdx: number) => {
    if (matchingLineNumbers.length === 0) return;
    const safe =
      ((nextIdx % matchingLineNumbers.length) + matchingLineNumbers.length) %
      matchingLineNumbers.length;
    setMatchIdx(safe);
    const lineNo = matchingLineNumbers[safe];
    lineRefs.current.get(lineNo)?.scrollIntoView({ block: "center", behavior: "smooth" });
  };

  const lineCount = tokenizedLines.length;
  const gutterWidthCh = Math.max(3, String(lineCount).length + 1);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card shadow-xs">
      {/* Header toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b bg-card px-3 py-2">
        <Button type="button" variant="outline" size="sm" onClick={onBack}>
          <ArrowLeft className="size-3.5" /> Back
        </Button>
        <div className="min-w-0 flex-1">
          <h1
            className="truncate font-mono text-sm font-semibold text-foreground"
            title={file.path}
          >
            {file.path}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <Button
            type="button"
            variant={prefs.lineWrap ? "secondary" : "ghost"}
            size="icon"
            className="size-8"
            title={prefs.lineWrap ? "Line wrap on" : "Line wrap off"}
            aria-pressed={prefs.lineWrap}
            onClick={() => updatePrefs({ lineWrap: !prefs.lineWrap })}
          >
            <WrapText className="size-4" />
          </Button>
          <Button
            type="button"
            variant={prefs.lineNumber ? "secondary" : "ghost"}
            size="icon"
            className="size-8"
            title={prefs.lineNumber ? "Line numbers on" : "Line numbers off"}
            aria-pressed={prefs.lineNumber}
            onClick={() => updatePrefs({ lineNumber: !prefs.lineNumber })}
          >
            <Hash className="size-4" />
          </Button>
          <div className="hidden items-center gap-0.5 rounded-md border border-border px-1 sm:flex">
            <button
              type="button"
              aria-label="Decrease font size"
              disabled={prefs.fontSize <= MIN_FONT_SIZE}
              onClick={() => updatePrefs({ fontSize: prefs.fontSize - 1 })}
              className="inline-flex size-6 items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-40"
            >
              <Minus className="size-3" />
            </button>
            <span className="w-6 text-center font-mono text-[11px] tabular-nums text-foreground">
              {prefs.fontSize}
            </span>
            <button
              type="button"
              aria-label="Increase font size"
              disabled={prefs.fontSize >= MAX_FONT_SIZE}
              onClick={() => updatePrefs({ fontSize: prefs.fontSize + 1 })}
              className="inline-flex size-6 items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-40"
            >
              <Plus className="size-3" />
            </button>
          </div>
          <Button
            type="button"
            variant={findOpen ? "secondary" : "ghost"}
            size="icon"
            className="size-8"
            title="Find in file (Ctrl+F)"
            aria-pressed={findOpen}
            onClick={() => setFindOpen((v) => !v)}
          >
            <Search className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8"
            title="Copy file contents"
            onClick={() => {
              void navigator.clipboard?.writeText(content);
              setCopied(true);
            }}
          >
            {copied ? <Check className="size-4 text-emerald-500" /> : <Copy className="size-4" />}
          </Button>
          {onDownload && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8"
              title="Download to disk"
              aria-label="Download to disk"
              onClick={onDownload}
            >
              <Download className="size-4" />
            </Button>
          )}
          <Button type="button" size="sm" onClick={onEdit} className="ml-1">
            <Pencil className="size-3.5" /> Edit
          </Button>
          {onRename && (
            <Button type="button" variant="outline" size="sm" onClick={onRename}>
              <TextCursorInput className="size-3.5" /> Rename
            </Button>
          )}
          {onDelete && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onDelete}
              className="border-red-300 text-red-600 hover:bg-red-50 hover:text-red-700 dark:border-red-900/70 dark:text-red-400 dark:hover:bg-red-950/50 dark:hover:text-red-300"
            >
              <Trash2 className="size-3.5" /> Delete
            </Button>
          )}
        </div>
      </div>

      {/* Find bar */}
      {findOpen && (
        <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-3 py-2">
          <Search className="size-3.5 text-muted-foreground" />
          <Input
            ref={findInputRef}
            value={findQuery}
            onChange={(e) => {
              setFindQuery(e.target.value);
              setMatchIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                jumpToMatch(matchIdx + (e.shiftKey ? -1 : 1));
              } else if (e.key === "Escape") {
                setFindOpen(false);
              }
            }}
            placeholder="Find in file…"
            className="h-7 max-w-xs text-xs"
          />
          <span className="font-mono text-[11px] text-muted-foreground">
            {queryLower
              ? matchingLineNumbers.length > 0
                ? `${(matchIdx % matchingLineNumbers.length) + 1} / ${matchingLineNumbers.length} lines`
                : "0 matches"
              : ""}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2 text-xs"
            disabled={matchingLineNumbers.length === 0}
            onClick={() => jumpToMatch(matchIdx - 1)}
          >
            Prev
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2 text-xs"
            disabled={matchingLineNumbers.length === 0}
            onClick={() => jumpToMatch(matchIdx + 1)}
          >
            Next
          </Button>
          <button
            type="button"
            aria-label="Close find bar"
            onClick={() => setFindOpen(false)}
            className="ml-auto rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {/* Read-only monospace code body */}
      <div
        className="min-h-0 flex-1 overflow-auto bg-background/60 p-3 font-mono leading-relaxed"
        style={{ fontSize: `${prefs.fontSize}px` }}
      >
        <div className={cn(!prefs.lineWrap && "min-w-max")}>
          {tokenizedLines.map((tokens, i) => {
            const isMatchedLine =
              matchingLineNumbers.length > 0 &&
              matchingLineNumbers[matchIdx % matchingLineNumbers.length] === i;
            return (
              <div
                key={i}
                ref={(el) => {
                  if (el) lineRefs.current.set(i, el);
                  else lineRefs.current.delete(i);
                }}
                className={cn(
                  "flex items-start rounded-xs px-1 hover:bg-accent/40",
                  isMatchedLine && "bg-amber-500/15",
                )}
              >
                {prefs.lineNumber && (
                  <span
                    aria-hidden
                    style={{ width: `${gutterWidthCh}ch` }}
                    className="mr-3 shrink-0 select-none text-right text-muted-foreground/60 tabular-nums"
                  >
                    {i + 1}
                  </span>
                )}
                <span
                  className={cn(
                    "min-w-0 flex-1",
                    prefs.lineWrap ? "whitespace-pre-wrap break-words" : "whitespace-pre",
                  )}
                >
                  {tokens.length === 0 || (tokens.length === 1 && tokens[0].text === "")
                    ? "\u00a0"
                    : tokens.map((tok, tIdx) =>
                        renderTokenWithSearch(tok, queryLower, `${i}-${tIdx}`),
                      )}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Status bar */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t bg-muted/50 px-3.5 py-1.5 font-mono text-xs text-muted-foreground">
        <span>Read-only viewer</span>
        <span>{lineCount} lines</span>
        <span>{formatBytes(new Blob([content]).size)}</span>
        <span className="ml-auto text-foreground/80">{editorTypeLabel(file.path)}</span>
      </div>
    </div>
  );
}
