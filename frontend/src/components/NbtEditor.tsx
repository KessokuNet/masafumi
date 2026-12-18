import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  ChevronRight,
  Clipboard,
  Copy,
  FileCode2,
  HelpCircle,
  List,
  Pencil,
  RotateCcw,
  Save,
  Scissors,
  Search,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, type FileContent } from "@/lib/api";
import { baseName, parentOf, triggerBlobDownload } from "@/lib/files";
import {
  base64ToBytes,
  bytesToBase64,
  createDefaultTag,
  NBT_TAG_META,
  parseNbt,
  serializeNbt,
  type NbtCompoundEntry,
  type NbtDocument,
  type NbtTag,
  type NbtTagType,
} from "@/lib/nbt";
import { cn } from "@/lib/utils";

type MenuKey = "file" | "edit" | "search" | "help";
type OpenMenu = MenuKey | null;
const MENU_ORDER: MenuKey[] = ["file", "edit", "search", "help"];

const ADD_TAG_TYPES: NbtTagType[] = [
  "byte",
  "short",
  "int",
  "long",
  "float",
  "double",
  "byteArray",
  "intArray",
  "longArray",
  "string",
  "list",
  "compound",
];

type PathSegment = string | number;

function pathKey(path: PathSegment[]): string {
  return path.length === 0 ? "$" : "$/" + path.map((s) => encodeURIComponent(String(s))).join("/");
}

function getTagAt(root: NbtTag, path: PathSegment[]): NbtTag | null {
  let cur: NbtTag = root;
  for (const seg of path) {
    if (cur.type === "compound" && typeof seg === "string") {
      const entry = cur.value.find((e) => e.name === seg);
      if (!entry) return null;
      cur = entry.tag;
    } else if (cur.type === "list" && typeof seg === "number") {
      if (seg < 0 || seg >= cur.value.length) return null;
      cur = cur.value[seg];
    } else {
      return null;
    }
  }
  return cur;
}

function cloneDoc(doc: NbtDocument): NbtDocument {
  return structuredClone(doc);
}

function setTagAt(doc: NbtDocument, path: PathSegment[], nextTag: NbtTag): NbtDocument {
  const next = cloneDoc(doc);
  if (path.length === 0) {
    if (nextTag.type === "compound") next.root = nextTag;
    return next;
  }
  const parent = getTagAt(next.root, path.slice(0, -1));
  const last = path[path.length - 1];
  if (parent?.type === "compound" && typeof last === "string") {
    const idx = parent.value.findIndex((e) => e.name === last);
    if (idx >= 0) parent.value[idx] = { name: last, tag: nextTag };
  } else if (parent?.type === "list" && typeof last === "number") {
    if (last >= 0 && last < parent.value.length) parent.value[last] = nextTag;
  }
  return next;
}

function deleteAt(doc: NbtDocument, path: PathSegment[]): NbtDocument {
  if (path.length === 0) return doc;
  const next = cloneDoc(doc);
  const parent = getTagAt(next.root, path.slice(0, -1));
  const last = path[path.length - 1];
  if (parent?.type === "compound" && typeof last === "string") {
    parent.value = parent.value.filter((e) => e.name !== last);
  } else if (parent?.type === "list" && typeof last === "number") {
    parent.value.splice(last, 1);
    if (parent.value.length === 0) parent.elementType = "end";
  }
  return next;
}

function renameAt(
  doc: NbtDocument,
  path: PathSegment[],
  newName: string,
): { doc: NbtDocument; newPath: PathSegment[] } | { error: string } {
  if (path.length === 0) return { error: "Cannot rename the root compound." };
  const trimmed = newName.trim();
  if (!trimmed) return { error: "Tag name cannot be empty." };
  const parentPath = path.slice(0, -1);
  const last = path[path.length - 1];
  if (typeof last !== "string") return { error: "List items do not have names." };
  const next = cloneDoc(doc);
  const parent = getTagAt(next.root, parentPath);
  if (parent?.type !== "compound") return { error: "Parent is not a compound." };
  if (trimmed !== last && parent.value.some((e) => e.name === trimmed)) {
    return { error: `A tag named "${trimmed}" already exists in this compound.` };
  }
  const idx = parent.value.findIndex((e) => e.name === last);
  if (idx < 0) return { error: "Tag not found." };
  parent.value[idx] = { name: trimmed, tag: parent.value[idx].tag };
  return { doc: next, newPath: [...parentPath, trimmed] };
}

function formatTagSummary(tag: NbtTag): string {
  switch (tag.type) {
    case "compound":
      return `${tag.value.length} ${tag.value.length === 1 ? "entry" : "entries"}`;
    case "list":
      return `${tag.value.length} ${tag.value.length === 1 ? "item" : "items"}${tag.elementType !== "end" ? ` (${NBT_TAG_META[tag.elementType].label})` : ""}`;
    case "byteArray":
      return `[${tag.value.join(", ")}]`;
    case "intArray":
      return `[${tag.value.join(", ")}]`;
    case "longArray":
      return `[${tag.value.join(", ")}]`;
    default:
      return String(tag.value);
  }
}

function parseScalarValue(type: NbtTagType, raw: string): NbtTag | { error: string } {
  const s = raw.trim();
  switch (type) {
    case "string":
      return { type: "string", value: raw };
    case "byte": {
      const n = Number(s);
      if (!Number.isInteger(n) || n < -128 || n > 127) {
        return { error: "Byte must be an integer between -128 and 127." };
      }
      return { type: "byte", value: n };
    }
    case "short": {
      const n = Number(s);
      if (!Number.isInteger(n) || n < -32768 || n > 32767) {
        return { error: "Short must be an integer between -32768 and 32767." };
      }
      return { type: "short", value: n };
    }
    case "int": {
      const n = Number(s);
      if (!Number.isInteger(n) || n < -2147483648 || n > 2147483647) {
        return { error: "Int must be a 32-bit signed integer." };
      }
      return { type: "int", value: n };
    }
    case "long": {
      try {
        const b = BigInt(s || "0");
        const min = -(1n << 63n);
        const max = (1n << 63n) - 1n;
        if (b < min || b > max) return { error: "Long must be a 64-bit signed integer." };
        return { type: "long", value: b.toString() };
      } catch {
        return { error: "Long must be a valid 64-bit integer." };
      }
    }
    case "float": {
      const n = Number(s);
      if (!Number.isFinite(n)) return { error: "Float must be a finite number." };
      return { type: "float", value: Math.fround(n) };
    }
    case "double": {
      const n = Number(s);
      if (!Number.isFinite(n)) return { error: "Double must be a finite number." };
      return { type: "double", value: n };
    }
    case "byteArray": {
      const cleaned = s.replace(/^\[|\]$/g, "").trim();
      if (!cleaned) return { type: "byteArray", value: [] };
      const nums = cleaned.split(/[\s,]+/).map(Number);
      if (nums.some((n) => !Number.isInteger(n) || n < -128 || n > 127)) {
        return { error: "Byte Array must contain comma-separated integers (-128..127)." };
      }
      return { type: "byteArray", value: nums };
    }
    case "intArray": {
      const cleaned = s.replace(/^\[|\]$/g, "").trim();
      if (!cleaned) return { type: "intArray", value: [] };
      const nums = cleaned.split(/[\s,]+/).map(Number);
      if (nums.some((n) => !Number.isInteger(n) || n < -2147483648 || n > 2147483647)) {
        return { error: "Int Array must contain comma-separated 32-bit integers." };
      }
      return { type: "intArray", value: nums };
    }
    case "longArray": {
      const cleaned = s.replace(/^\[|\]$/g, "").trim();
      if (!cleaned) return { type: "longArray", value: [] };
      const parts = cleaned.split(/[\s,]+/);
      const out: string[] = [];
      for (const p of parts) {
        try {
          out.push(BigInt(p).toString());
        } catch {
          return { error: "Long Array must contain comma-separated 64-bit integers." };
        }
      }
      return { type: "longArray", value: out };
    }
    default:
      return { error: "Compound and List tags cannot be edited as scalars." };
  }
}

interface FlatNode {
  key: string;
  path: PathSegment[];
  depth: number;
  label: string;
  isNamed: boolean;
  tag: NbtTag;
  expandable: boolean;
}

function flattenTree(
  doc: NbtDocument,
  fileName: string,
  expanded: Set<string>,
): FlatNode[] {
  const out: FlatNode[] = [];
  const walk = (path: PathSegment[], depth: number, label: string, isNamed: boolean, tag: NbtTag) => {
    const key = pathKey(path);
    const expandable = tag.type === "compound" || tag.type === "list";
    out.push({ key, path, depth, label, isNamed, tag, expandable });
    if (!expandable || !expanded.has(key)) return;
    if (tag.type === "compound") {
      for (const entry of tag.value) {
        walk([...path, entry.name], depth + 1, entry.name, true, entry.tag);
      }
    } else if (tag.type === "list") {
      tag.value.forEach((child, idx) => {
        walk([...path, idx], depth + 1, `[${idx}]`, false, child);
      });
    }
  };
  walk([], 0, doc.rootName ? `${fileName} (${doc.rootName})` : fileName, false, doc.root);
  return out;
}

function collectAllExpandableKeys(root: NbtTag): Set<string> {
  const keys = new Set<string>();
  const walk = (path: PathSegment[], tag: NbtTag) => {
    if (tag.type === "compound") {
      keys.add(pathKey(path));
      for (const entry of tag.value) walk([...path, entry.name], entry.tag);
    } else if (tag.type === "list") {
      keys.add(pathKey(path));
      tag.value.forEach((child, i) => walk([...path, i], child));
    }
  };
  walk([], root);
  return keys;
}

function MenuItem({
  label,
  shortcut,
  disabled,
  onClick,
}: {
  label: string;
  shortcut?: string;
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
      {shortcut && <span className="font-mono text-[11px] text-muted-foreground">{shortcut}</span>}
    </button>
  );
}

function isLongScalarOrArray(tag: NbtTag): boolean {
  if (tag.type === "string") {
    return tag.value.length >= 40 || tag.value.includes("\n");
  }
  if (tag.type === "byteArray" || tag.type === "intArray" || tag.type === "longArray") {
    return tag.value.length >= 8 || tag.value.join(", ").length >= 40;
  }
  return false;
}

function isStringOnlyList(tag: NbtTag): tag is Extract<NbtTag, { type: "list" }> {
  return (
    tag.type === "list" &&
    tag.value.length > 0 &&
    (tag.elementType === "string" || tag.value.every((t) => t.type === "string"))
  );
}

function isLongStringList(tag: NbtTag): boolean {
  if (!isStringOnlyList(tag)) return false;
  if (tag.value.length >= 4) return true;
  let total = 0;
  for (const item of tag.value) {
    if (item.type === "string") total += item.value.length;
    if (total >= 48) return true;
  }
  return false;
}

function StringListBoxEditor({
  tag,
  onCommit,
  onCancel,
}: {
  tag: Extract<NbtTag, { type: "list" }>;
  onCommit: (nextTag: NbtTag) => void;
  onCancel: () => void;
}) {
  const strings = tag.value.map((t) => (t.type === "string" ? t.value : ""));
  const hasNewlines = strings.some((s) => s.includes("\n"));
  const [format, setFormat] = useState<"lines" | "json">(hasNewlines ? "json" : "lines");
  const [draft, setDraft] = useState(() =>
    hasNewlines ? JSON.stringify(strings, null, 2) : strings.join("\n"),
  );
  const [error, setError] = useState<string | null>(null);

  const switchFormat = (next: "lines" | "json") => {
    if (next === format) return;
    setError(null);
    if (next === "json") {
      const items = draft === "" ? [] : draft.split("\n");
      setDraft(JSON.stringify(items, null, 2));
      setFormat("json");
    } else {
      try {
        const parsed = JSON.parse(draft);
        if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === "string")) {
          setError("JSON must be an array of strings to switch to line mode.");
          return;
        }
        setDraft(parsed.join("\n"));
        setFormat("lines");
      } catch {
        setError("Fix JSON syntax before switching to line mode.");
      }
    }
  };

  const apply = () => {
    setError(null);
    let items: string[];
    if (format === "json") {
      try {
        const parsed = JSON.parse(draft);
        if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === "string")) {
          setError("Expected a JSON array of strings, e.g. [\"a\", \"b\"].");
          return;
        }
        items = parsed;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Invalid JSON.");
        return;
      }
    } else {
      items = draft === "" ? [] : draft.split("\n");
    }
    if (items.length === 0) {
      onCommit({ type: "list", elementType: "end", value: [] });
    } else {
      onCommit({
        type: "list",
        elementType: "string",
        value: items.map((s) => ({ type: "string", value: s })),
      });
    }
  };

  const lineCount = draft === "" ? 0 : draft.split("\n").length;

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      className="my-1.5 mr-3 rounded-lg border border-border bg-muted/40 p-3 shadow-xs"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">String list box</span>
          <span>
            {format === "lines" ? `${lineCount} ${lineCount === 1 ? "entry" : "entries"} (one per line)` : "JSON string array"}
          </span>
        </div>
        <div className="inline-grid grid-cols-2 rounded-md border border-border bg-muted p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => switchFormat("lines")}
            className={cn(
              "rounded px-2 py-0.5 font-medium transition-colors",
              format === "lines" ? "bg-card text-foreground shadow-xs" : "text-muted-foreground",
            )}
          >
            Lines
          </button>
          <button
            type="button"
            onClick={() => switchFormat("json")}
            className={cn(
              "rounded px-2 py-0.5 font-medium transition-colors",
              format === "json" ? "bg-card text-foreground shadow-xs" : "text-muted-foreground",
            )}
          >
            JSON
          </button>
        </div>
      </div>
      <textarea
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          if (error) setError(null);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
            e.preventDefault();
            apply();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
        rows={Math.min(14, Math.max(4, lineCount + 1))}
        spellCheck={false}
        autoFocus
        aria-label="Edit string list entries"
        className="w-full resize-y rounded-md border border-input bg-background p-2 font-mono text-xs leading-5 text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
      />
      {error && (
        <p role="alert" className="mt-1.5 text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-[11px] text-muted-foreground">Ctrl+Enter to apply · Esc to cancel</span>
        <div className="flex items-center gap-1.5">
          <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" size="sm" className="h-7 text-xs" onClick={apply}>
            Apply
          </Button>
        </div>
      </div>
    </div>
  );
}

function InlineValueInput({
  tag,
  onCommit,
  onError,
}: {
  tag: NbtTag;
  onCommit: (nextTag: NbtTag) => void;
  onError: (msg: string | null) => void;
}) {
  const display =
    tag.type === "byteArray" || tag.type === "intArray" || tag.type === "longArray"
      ? tag.value.join(", ")
      : String(tag.value);
  const [draft, setDraft] = useState(display);
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    setDraft(display);
    setInvalid(false);
  }, [display]);

  const commit = () => {
    if (draft === display) {
      setInvalid(false);
      return;
    }
    const parsed = parseScalarValue(tag.type, draft);
    if ("error" in parsed) {
      setInvalid(true);
      onError(parsed.error);
      return;
    }
    setInvalid(false);
    onError(null);
    onCommit(parsed);
  };

  return (
    <input
      type="text"
      value={draft}
      aria-label={`Value (${NBT_TAG_META[tag.type].label})`}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => {
        setDraft(e.target.value);
        if (invalid) setInvalid(false);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
          (e.currentTarget as HTMLInputElement).blur();
        } else if (e.key === "Escape") {
          e.preventDefault();
          setDraft(display);
          setInvalid(false);
          onError(null);
          (e.currentTarget as HTMLInputElement).blur();
        }
      }}
      className={cn(
        "h-7 min-w-[140px] max-w-[320px] flex-1 rounded border bg-background px-2 font-mono text-xs text-foreground shadow-xs transition-colors focus:outline-none focus:ring-1 focus:ring-ring",
        invalid ? "border-destructive ring-1 ring-destructive" : "border-input",
      )}
    />
  );
}

export function NbtEditor({
  containerId,
  file,
  onExit,
  onSaved,
  onOpenPath,
  onEditAsText,
}: {
  containerId: string;
  file: FileContent;
  onExit: () => void;
  onSaved: () => void;
  onOpenPath: (path: string) => void;
  onEditAsText?: () => void;
}) {
  const queryClient = useQueryClient();
  const [doc, setDoc] = useState<NbtDocument | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState<string>("");
  const [parseError, setParseError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(["$"]));
  const [selectedPath, setSelectedPath] = useState<PathSegment[]>([]);
  const [undoStack, setUndoStack] = useState<NbtDocument[]>([]);
  const [redoStack, setRedoStack] = useState<NbtDocument[]>([]);
  const [clipboardTag, setClipboardTag] = useState<{ name: string; tag: NbtTag } | null>(null);

  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [boxEditListKey, setBoxEditListKey] = useState<string | null>(null);
  const [rawEditModal, setRawEditModal] = useState<{
    path: PathSegment[];
    label: string;
    tag: NbtTag;
  } | null>(null);
  const [rawEditDraft, setRawEditDraft] = useState("");
  const [rawEditError, setRawEditError] = useState<string | null>(null);
  const [addModal, setAddModal] = useState<{
    parentPath: PathSegment[];
    parentIsList: boolean;
    tagType: NbtTagType;
  } | null>(null);
  const [addNameDraft, setAddNameDraft] = useState("");
  const [addValueDraft, setAddValueDraft] = useState("");
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [saveAsName, setSaveAsName] = useState(baseName(file.path));
  const [confirmExitOpen, setConfirmExitOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findIndex, setFindIndex] = useState(0);
  const [reloading, setReloading] = useState(false);

  const menuBarRef = useRef<HTMLDivElement>(null);
  const menuTriggerRefs = useRef<Record<MenuKey, HTMLButtonElement | null>>({
    file: null,
    edit: null,
    search: null,
    help: null,
  });
  const menuDropdownRef = useRef<HTMLDivElement | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const saveAsInputRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const fileName = baseName(file.path);

  // Parse incoming base64 NBT payload.
  useEffect(() => {
    let cancelled = false;
    setParseError(null);
    if (!file.content_base64) {
      setParseError("No binary NBT payload was returned for this file.");
      return;
    }
    void (async () => {
      try {
        const bytes = base64ToBytes(file.content_base64 as string);
        const parsed = await parseNbt(bytes);
        if (cancelled) return;
        setDoc(parsed);
        setSavedSnapshot(JSON.stringify(parsed));
        setUndoStack([]);
        setRedoStack([]);
        // Auto-expand root and first-level compound (e.g. "Data") like NBTExplorer.
        const initial = new Set<string>(["$"]);
        for (const entry of parsed.root.value) {
          if (entry.tag.type === "compound") {
            initial.add(pathKey([entry.name]));
          }
        }
        setExpanded(initial);
        setSelectedPath([]);
      } catch (err) {
        if (!cancelled) {
          setParseError((err as Error).message || "Failed to parse NBT data.");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [file.content_base64]);

  const dirty = useMemo(() => {
    if (!doc) return false;
    return JSON.stringify(doc) !== savedSnapshot;
  }, [doc, savedSnapshot]);

  const applyEdit = useCallback(
    (updater: (current: NbtDocument) => NbtDocument) => {
      setDoc((prev) => {
        if (!prev) return prev;
        const next = updater(prev);
        setUndoStack((u) => [...u.slice(-49), prev]);
        setRedoStack([]);
        return next;
      });
    },
    [],
  );

  const undo = useCallback(() => {
    setOpenMenu(null);
    setUndoStack((u) => {
      if (u.length === 0 || !doc) return u;
      const prevDoc = u[u.length - 1];
      setRedoStack((r) => [...r, doc]);
      setDoc(prevDoc);
      return u.slice(0, -1);
    });
  }, [doc]);

  const redo = useCallback(() => {
    setOpenMenu(null);
    setRedoStack((r) => {
      if (r.length === 0 || !doc) return r;
      const nextDoc = r[r.length - 1];
      setUndoStack((u) => [...u, doc]);
      setDoc(nextDoc);
      return r.slice(0, -1);
    });
  }, [doc]);

  const writeMutation = useMutation({
    mutationFn: async (args: { path: string; document: NbtDocument }) => {
      const bytes = await serializeNbt(args.document);
      const b64 = bytesToBase64(bytes);
      return api.writeFileBase64(containerId, args.path, b64);
    },
    onSuccess: (_res, args) => {
      setActionError(null);
      if (args.path === file.path) {
        setSavedSnapshot(JSON.stringify(args.document));
      }
      onSaved();
      if (args.path !== file.path) {
        onOpenPath(args.path);
      }
    },
    onError: (err) => setActionError((err as Error).message),
  });

  const save = useCallback(() => {
    setOpenMenu(null);
    if (!doc || writeMutation.isPending) return;
    writeMutation.mutate({ path: file.path, document: doc });
  }, [doc, file.path, writeMutation]);

  const saveAndExit = useCallback(async () => {
    setOpenMenu(null);
    if (!dirty || !doc) {
      onExit();
      return;
    }
    if (writeMutation.isPending) return;
    try {
      await writeMutation.mutateAsync({ path: file.path, document: doc });
      onExit();
    } catch {
      // Error is surfaced by writeMutation.onError; keep editor open.
    }
  }, [dirty, doc, file.path, onExit, writeMutation]);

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
    setActionError(null);
    try {
      const fresh = await api.readFile(containerId, file.path);
      if (!fresh.content_base64) throw new Error("No NBT payload returned from disk.");
      const parsed = await parseNbt(base64ToBytes(fresh.content_base64));
      setDoc(parsed);
      setSavedSnapshot(JSON.stringify(parsed));
      setUndoStack([]);
      setRedoStack([]);
      queryClient.setQueryData(["file", containerId, file.path], fresh);
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setReloading(false);
    }
  }, [containerId, file.path, queryClient, reloading]);

  const selectedTag = useMemo(
    () => (doc ? getTagAt(doc.root, selectedPath) : null),
    [doc, selectedPath],
  );

  // Determine the container path where a new tag will be inserted (selected compound/list, or its parent).
  const insertContainerPath = useMemo(() => {
    if (!doc) return [];
    if (selectedTag && (selectedTag.type === "compound" || selectedTag.type === "list")) {
      return selectedPath;
    }
    return selectedPath.slice(0, -1);
  }, [doc, selectedPath, selectedTag]);

  const insertContainerTag = useMemo(
    () => (doc ? getTagAt(doc.root, insertContainerPath) : null),
    [doc, insertContainerPath],
  );

  const canAddType = useCallback(
    (type: NbtTagType) => {
      if (!insertContainerTag) return false;
      if (insertContainerTag.type === "compound") return true;
      if (insertContainerTag.type === "list") {
        return (
          insertContainerTag.value.length === 0 ||
          insertContainerTag.elementType === "end" ||
          insertContainerTag.elementType === type
        );
      }
      return false;
    },
    [insertContainerTag],
  );

  const startAddTag = useCallback(
    (type: NbtTagType) => {
      setOpenMenu(null);
      if (!doc || !insertContainerTag) return;
      if (insertContainerTag.type === "list") {
        if (!canAddType(type)) {
          setActionError(
            `This list only accepts ${NBT_TAG_META[insertContainerTag.elementType as NbtTagType].label} items.`,
          );
          return;
        }
        const defaultTag = createDefaultTag(type);
        const newIndex = insertContainerTag.value.length;
        applyEdit((cur) => {
          const next = cloneDoc(cur);
          const target = getTagAt(next.root, insertContainerPath);
          if (target?.type === "list") {
            target.elementType = type;
            target.value.push(defaultTag);
          }
          return next;
        });
        setExpanded((prev) => new Set(prev).add(pathKey(insertContainerPath)));
        setSelectedPath([...insertContainerPath, newIndex]);
        setActionError(null);
        return;
      }
      setAddNameDraft("");
      setAddValueDraft(
        type === "string" || type === "compound" || type === "list" || type.endsWith("Array")
          ? ""
          : "0",
      );
      setAddModal({
        parentPath: insertContainerPath,
        parentIsList: false,
        tagType: type,
      });
    },
    [applyEdit, canAddType, doc, insertContainerPath, insertContainerTag],
  );

  const confirmAddTag = () => {
    if (!addModal || !doc) return;
    const name = addNameDraft.trim();
    if (!name) {
      setActionError("Tag name cannot be empty.");
      return;
    }
    const parent = getTagAt(doc.root, addModal.parentPath);
    if (parent?.type !== "compound") return;
    if (parent.value.some((e) => e.name === name)) {
      setActionError(`Tag "${name}" already exists here.`);
      return;
    }
    let tag: NbtTag;
    if (addModal.tagType === "compound" || addModal.tagType === "list") {
      tag = createDefaultTag(addModal.tagType);
    } else {
      const parsed = parseScalarValue(addModal.tagType, addValueDraft);
      if ("error" in parsed) {
        setActionError(parsed.error);
        return;
      }
      tag = parsed;
    }
    const nextPath = [...addModal.parentPath, name];
    applyEdit((cur) => {
      const next = cloneDoc(cur);
      const target = getTagAt(next.root, addModal.parentPath);
      if (target?.type === "compound") {
        target.value.push({ name, tag });
      }
      return next;
    });
    setExpanded((prev) => new Set(prev).add(pathKey(addModal.parentPath)));
    setSelectedPath(nextPath);
    setAddModal(null);
    setActionError(null);
  };

  const handleCopy = useCallback(() => {
    setOpenMenu(null);
    if (!doc || !selectedTag || selectedPath.length === 0) return;
    const last = selectedPath[selectedPath.length - 1];
    setClipboardTag({
      name: typeof last === "string" ? last : "copiedTag",
      tag: structuredClone(selectedTag),
    });
  }, [doc, selectedPath, selectedTag]);

  const handleDelete = useCallback(() => {
    setOpenMenu(null);
    if (!doc || selectedPath.length === 0) return;
    const parentPath = selectedPath.slice(0, -1);
    applyEdit((cur) => deleteAt(cur, selectedPath));
    setSelectedPath(parentPath);
  }, [applyEdit, doc, selectedPath]);

  const handleCut = useCallback(() => {
    handleCopy();
    handleDelete();
  }, [handleCopy, handleDelete]);

  const handlePaste = useCallback(() => {
    setOpenMenu(null);
    if (!doc || !clipboardTag || !insertContainerTag) return;
    if (insertContainerTag.type === "compound") {
      const existing = new Set(insertContainerTag.value.map((e) => e.name));
      let name = clipboardTag.name;
      let suffix = 1;
      while (existing.has(name)) {
        name = `${clipboardTag.name}_${suffix++}`;
      }
      const nextEntry: NbtCompoundEntry = { name, tag: structuredClone(clipboardTag.tag) };
      applyEdit((cur) => {
        const next = cloneDoc(cur);
        const target = getTagAt(next.root, insertContainerPath);
        if (target?.type === "compound") target.value.push(nextEntry);
        return next;
      });
      setExpanded((prev) => new Set(prev).add(pathKey(insertContainerPath)));
      setSelectedPath([...insertContainerPath, name]);
    } else if (insertContainerTag.type === "list") {
      if (
        insertContainerTag.value.length > 0 &&
        insertContainerTag.elementType !== clipboardTag.tag.type
      ) {
        setActionError("Clipboard tag type does not match this list's element type.");
        return;
      }
      const newIndex = insertContainerTag.value.length;
      applyEdit((cur) => {
        const next = cloneDoc(cur);
        const target = getTagAt(next.root, insertContainerPath);
        if (target?.type === "list") {
          target.elementType = clipboardTag.tag.type;
          target.value.push(structuredClone(clipboardTag.tag));
        }
        return next;
      });
      setExpanded((prev) => new Set(prev).add(pathKey(insertContainerPath)));
      setSelectedPath([...insertContainerPath, newIndex]);
    }
  }, [applyEdit, clipboardTag, doc, insertContainerPath, insertContainerTag]);

  const startRename = useCallback(() => {
    setOpenMenu(null);
    if (selectedPath.length === 0) return;
    const last = selectedPath[selectedPath.length - 1];
    if (typeof last !== "string") return;
    setRenamingKey(pathKey(selectedPath));
    setRenameDraft(last);
  }, [selectedPath]);

  const commitRename = () => {
    if (!doc || !renamingKey) return;
    const result = renameAt(doc, selectedPath, renameDraft);
    if ("error" in result) {
      setActionError(result.error);
      return;
    }
    applyEdit(() => result.doc);
    setSelectedPath(result.newPath);
    setRenamingKey(null);
    setActionError(null);
  };

  // Search matches across the full NBT tree.
  const searchMatches = useMemo(() => {
    if (!doc || !findQuery.trim()) return [];
    const q = findQuery.trim().toLowerCase();
    const matches: PathSegment[][] = [];
    const walk = (path: PathSegment[], name: string, tag: NbtTag) => {
      const valueStr =
        tag.type === "compound" || tag.type === "list" ? "" : formatTagSummary(tag).toLowerCase();
      if (name.toLowerCase().includes(q) || valueStr.includes(q)) {
        matches.push(path);
      }
      if (tag.type === "compound") {
        for (const entry of tag.value) walk([...path, entry.name], entry.name, entry.tag);
      } else if (tag.type === "list") {
        tag.value.forEach((child, i) => walk([...path, i], `[${i}]`, child));
      }
    };
    walk([], doc.rootName, doc.root);
    return matches;
  }, [doc, findQuery]);

  const jumpToMatch = useCallback(
    (idx: number) => {
      if (searchMatches.length === 0) return;
      const safeIdx = ((idx % searchMatches.length) + searchMatches.length) % searchMatches.length;
      setFindIndex(safeIdx);
      const targetPath = searchMatches[safeIdx];
      // Expand all ancestors so the matched row is visible.
      setExpanded((prev) => {
        const next = new Set(prev);
        for (let i = 0; i < targetPath.length; i++) {
          next.add(pathKey(targetPath.slice(0, i)));
        }
        return next;
      });
      setSelectedPath(targetPath);
      requestAnimationFrame(() => {
        rowRefs.current.get(pathKey(targetPath))?.scrollIntoView({ block: "nearest" });
      });
    },
    [searchMatches],
  );

  const flatNodes = useMemo(
    () => (doc ? flattenTree(doc, fileName, expanded) : []),
    [doc, expanded, fileName],
  );

  const focusTopBar = useCallback(() => {
    setOpenMenu(null);
    menuTriggerRefs.current.file?.focus();
  }, []);

  // Close menus on outside click.
  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent) => {
      if (menuBarRef.current && !menuBarRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [openMenu]);

  useEffect(() => {
    if (saveAsOpen) {
      requestAnimationFrame(() => {
        saveAsInputRef.current?.focus();
        saveAsInputRef.current?.select();
      });
    }
  }, [saveAsOpen]);

  useEffect(() => {
    if (findOpen) {
      requestAnimationFrame(() => findInputRef.current?.focus());
    }
  }, [findOpen]);

  // Global keyboard shortcuts (Ctrl+S, Ctrl+Alt+S, Ctrl+R, Ctrl+Q Save & Exit, Ctrl+Shift+Q Exit without Saving, Ctrl+E, Ctrl+F, F3, Ctrl+Z/Y).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (saveAsOpen || addModal || helpOpen || confirmExitOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          setSaveAsOpen(false);
          setAddModal(null);
          setHelpOpen(false);
          setConfirmExitOpen(false);
        }
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && key === "s" && e.altKey) {
        e.preventDefault();
        openSaveAs();
      } else if (mod && key === "s" && !e.shiftKey) {
        e.preventDefault();
        save();
      } else if (mod && key === "r" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        void reloadFromDisk();
      } else if (mod && key === "q" && e.shiftKey && !e.altKey) {
        e.preventDefault();
        requestExitWithoutSaving();
      } else if (mod && key === "q" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        void saveAndExit();
      } else if (mod && key === "e" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        focusTopBar();
      } else if (mod && key === "f" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        setFindOpen(true);
      } else if (e.key === "F3") {
        e.preventDefault();
        jumpToMatch(findIndex + (e.shiftKey ? -1 : 1));
      } else if (mod && key === "z" && !(document.activeElement instanceof HTMLInputElement)) {
        e.preventDefault();
        undo();
      } else if (mod && key === "y" && !(document.activeElement instanceof HTMLInputElement)) {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    addModal,
    confirmExitOpen,
    findIndex,
    focusTopBar,
    helpOpen,
    jumpToMatch,
    openSaveAs,
    redo,
    reloadFromDisk,
    requestExitWithoutSaving,
    save,
    saveAndExit,
    saveAsOpen,
    undo,
  ]);

  const handleMenuBarKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const activeEl = document.activeElement as HTMLElement | null;
    const triggerIndex = MENU_ORDER.findIndex((k) => menuTriggerRefs.current[k] === activeEl);

    if (e.key === "Escape") {
      e.preventDefault();
      setOpenMenu(null);
      treeRef.current?.focus();
      return;
    }
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      const dir = e.key === "ArrowRight" ? 1 : -1;
      const currentIdx =
        triggerIndex >= 0 ? triggerIndex : openMenu ? MENU_ORDER.indexOf(openMenu) : 0;
      const nextKey = MENU_ORDER[(currentIdx + dir + MENU_ORDER.length) % MENU_ORDER.length];
      e.preventDefault();
      if (openMenu) setOpenMenu(nextKey);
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
        list[(idx + delta + list.length) % list.length]?.focus();
      }
    }
  };

  const handleTreeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (document.activeElement instanceof HTMLInputElement) return;
    if (flatNodes.length === 0) return;
    const curKey = pathKey(selectedPath);
    const curIdx = flatNodes.findIndex((n) => n.key === curKey);

    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = flatNodes[Math.min(flatNodes.length - 1, curIdx + 1)];
      if (next) {
        setSelectedPath(next.path);
        rowRefs.current.get(next.key)?.scrollIntoView({ block: "nearest" });
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prev = flatNodes[Math.max(0, curIdx - 1)];
      if (prev) {
        setSelectedPath(prev.path);
        rowRefs.current.get(prev.key)?.scrollIntoView({ block: "nearest" });
      }
    } else if (e.key === "ArrowRight") {
      const node = flatNodes[curIdx];
      if (!node) return;
      if (node.expandable) {
        e.preventDefault();
        if (!expanded.has(node.key)) {
          setExpanded((prev) => new Set(prev).add(node.key));
        } else if (curIdx + 1 < flatNodes.length && flatNodes[curIdx + 1].depth > node.depth) {
          setSelectedPath(flatNodes[curIdx + 1].path);
        }
      }
    } else if (e.key === "ArrowLeft") {
      const node = flatNodes[curIdx];
      if (!node) return;
      e.preventDefault();
      if (node.expandable && expanded.has(node.key)) {
        setExpanded((prev) => {
          const next = new Set(prev);
          next.delete(node.key);
          return next;
        });
      } else if (node.path.length > 0) {
        const parentPath = node.path.slice(0, -1);
        setSelectedPath(parentPath);
        rowRefs.current.get(pathKey(parentPath))?.scrollIntoView({ block: "nearest" });
      }
    } else if (e.key === "F2") {
      e.preventDefault();
      startRename();
    } else if (e.key === "Delete") {
      e.preventDefault();
      handleDelete();
    }
  };

  const confirmSaveAs = () => {
    if (!doc) return;
    const name = saveAsName.trim();
    if (!name) return;
    const dest = name.startsWith("/") ? name : `${parentOf(file.path)}/${name}`;
    setSaveAsOpen(false);
    writeMutation.mutate({ path: dest, document: doc });
  };

  const menuTriggerClass = (menu: MenuKey) =>
    cn(
      "rounded px-2.5 py-1 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
      openMenu === menu
        ? "bg-accent text-foreground"
        : "text-muted-foreground hover:bg-accent hover:text-foreground",
    );

  const selectedKey = pathKey(selectedPath);
  const canModifySelected = selectedPath.length > 0;
  const canRenameSelected =
    selectedPath.length > 0 && typeof selectedPath[selectedPath.length - 1] === "string";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card shadow-xs">
      {/* Header: file name/path + NBTExplorer menu bar + icon toolbar */}
      <div className="border-b bg-card px-3.5 pt-2.5 pb-2">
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

        {/* File | Edit | Search | Help menu bar */}
        <div
          ref={menuBarRef}
          role="menubar"
          aria-label="NBT editor menu bar"
          onKeyDown={handleMenuBarKeyDown}
          className="relative mt-1 flex items-center gap-0.5"
        >
          {/* File */}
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
                  disabled={!doc || writeMutation.isPending}
                  onClick={save}
                />
                <MenuItem
                  label="Save As..."
                  shortcut="Ctrl+Alt+S"
                  disabled={!doc || writeMutation.isPending}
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
                  disabled={!doc}
                  onClick={() => {
                    setOpenMenu(null);
                    if (!doc) return;
                    void serializeNbt(doc)
                      .then((bytes) => {
                        triggerBlobDownload(
                          new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" }),
                          baseName(file.path),
                        );
                      })
                      .catch((err: unknown) =>
                        setActionError(err instanceof Error ? err.message : "Failed to export NBT"),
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

          {/* Edit */}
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
                className="absolute left-0 top-full z-40 mt-1 min-w-[220px] rounded-md border border-border bg-popover p-1 shadow-lg"
              >
                <MenuItem label="Undo" shortcut="Ctrl+Z" disabled={undoStack.length === 0} onClick={undo} />
                <MenuItem label="Redo" shortcut="Ctrl+Y" disabled={redoStack.length === 0} onClick={redo} />
                <div className="my-1 h-px bg-border" role="separator" />
                <MenuItem label="Cut" shortcut="Ctrl+X" disabled={!canModifySelected} onClick={handleCut} />
                <MenuItem label="Copy" shortcut="Ctrl+C" disabled={!canModifySelected} onClick={handleCopy} />
                <MenuItem label="Paste" shortcut="Ctrl+V" disabled={!clipboardTag} onClick={handlePaste} />
                <div className="my-1 h-px bg-border" role="separator" />
                <MenuItem label="Rename" shortcut="F2" disabled={!canRenameSelected} onClick={startRename} />
                <MenuItem label="Delete" shortcut="Del" disabled={!canModifySelected} onClick={handleDelete} />
                <div className="my-1 h-px bg-border" role="separator" />
                <MenuItem
                  label="Expand All"
                  disabled={!doc}
                  onClick={() => {
                    setOpenMenu(null);
                    if (doc) setExpanded(collectAllExpandableKeys(doc.root));
                  }}
                />
                <MenuItem
                  label="Collapse All"
                  disabled={!doc}
                  onClick={() => {
                    setOpenMenu(null);
                    setExpanded(new Set(["$"]));
                  }}
                />
              </div>
            )}
          </div>

          {/* Search */}
          <div className="relative">
            <button
              ref={(el) => {
                menuTriggerRefs.current.search = el;
              }}
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={openMenu === "search"}
              onClick={() => setOpenMenu((m) => (m === "search" ? null : "search"))}
              onMouseEnter={() => {
                if (openMenu) setOpenMenu("search");
              }}
              className={menuTriggerClass("search")}
            >
              Search
            </button>
            {openMenu === "search" && (
              <div
                ref={menuDropdownRef}
                role="menu"
                className="absolute left-0 top-full z-40 mt-1 min-w-[210px] rounded-md border border-border bg-popover p-1 shadow-lg"
              >
                <MenuItem
                  label="Find..."
                  shortcut="Ctrl+F"
                  onClick={() => {
                    setOpenMenu(null);
                    setFindOpen(true);
                  }}
                />
                <MenuItem
                  label="Find Next"
                  shortcut="F3"
                  disabled={searchMatches.length === 0}
                  onClick={() => {
                    setOpenMenu(null);
                    jumpToMatch(findIndex + 1);
                  }}
                />
              </div>
            )}
          </div>

          {/* Help */}
          <div className="relative">
            <button
              ref={(el) => {
                menuTriggerRefs.current.help = el;
              }}
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={openMenu === "help"}
              onClick={() => setOpenMenu((m) => (m === "help" ? null : "help"))}
              onMouseEnter={() => {
                if (openMenu) setOpenMenu("help");
              }}
              className={menuTriggerClass("help")}
            >
              Help
            </button>
            {openMenu === "help" && (
              <div
                ref={menuDropdownRef}
                role="menu"
                className="absolute left-0 top-full z-40 mt-1 min-w-[210px] rounded-md border border-border bg-popover p-1 shadow-lg"
              >
                <MenuItem
                  label="NBT Tag Reference"
                  onClick={() => {
                    setOpenMenu(null);
                    setHelpOpen(true);
                  }}
                />
              </div>
            )}
          </div>
        </div>

        {/* NBTExplorer-style compact icon toolbar */}
        <div
          role="toolbar"
          aria-label="NBT tools"
          className="mt-1.5 flex flex-wrap items-center gap-1 border-t border-border/70 pt-1.5"
        >
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            title="Save (Ctrl+S)"
            disabled={!doc || writeMutation.isPending}
            onClick={save}
          >
            <Save className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            title="Reload from disk (Ctrl+R)"
            disabled={reloading}
            onClick={() => void reloadFromDisk()}
          >
            <RotateCcw className="size-3.5" />
          </Button>

          <span className="mx-0.5 h-4 w-px bg-border" aria-hidden />

          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            title="Cut tag (Ctrl+X)"
            disabled={!canModifySelected}
            onClick={handleCut}
          >
            <Scissors className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            title="Copy tag (Ctrl+C)"
            disabled={!canModifySelected}
            onClick={handleCopy}
          >
            <Copy className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            title="Paste tag (Ctrl+V)"
            disabled={!clipboardTag}
            onClick={handlePaste}
          >
            <Clipboard className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            title="Rename tag (F2)"
            disabled={!canRenameSelected}
            onClick={startRename}
          >
            <Pencil className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 text-destructive hover:text-destructive"
            title="Delete tag (Del)"
            disabled={!canModifySelected}
            onClick={handleDelete}
          >
            <Trash2 className="size-3.5" />
          </Button>

          <span className="mx-0.5 h-4 w-px bg-border" aria-hidden />

          {/* Add tag type badges (B, S, I, L, F, D, B[], I[], L[], Aa, [], {}) */}
          {ADD_TAG_TYPES.map((type) => {
            const meta = NBT_TAG_META[type];
            return (
              <button
                key={type}
                type="button"
                disabled={!doc || !canAddType(type)}
                onClick={() => startAddTag(type)}
                title={`Add ${meta.label} tag`}
                className={cn(
                  "inline-flex h-7 min-w-7 items-center justify-center rounded border px-1.5 font-mono text-[11px] font-semibold transition-colors",
                  "hover:brightness-95 dark:hover:brightness-110 disabled:pointer-events-none disabled:opacity-35",
                  meta.colorClass,
                )}
              >
                {meta.code}
              </button>
            );
          })}

          <span className="mx-0.5 h-4 w-px bg-border" aria-hidden />

          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            title="Find (Ctrl+F)"
            onClick={() => setFindOpen((v) => !v)}
          >
            <Search className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            title="NBT Tag Reference"
            onClick={() => setHelpOpen(true)}
          >
            <HelpCircle className="size-3.5" />
          </Button>
        </div>
      </div>

      {/* Find bar */}
      {findOpen && (
        <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-3.5 py-2">
          <Search className="size-3.5 text-muted-foreground" />
          <Input
            ref={findInputRef}
            value={findQuery}
            onChange={(e) => {
              setFindQuery(e.target.value);
              setFindIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                jumpToMatch(findIndex + (e.shiftKey ? -1 : 1));
              } else if (e.key === "Escape") {
                setFindOpen(false);
                treeRef.current?.focus();
              }
            }}
            placeholder="Find tag name or value…"
            className="h-7 max-w-xs text-xs"
          />
          <span className="font-mono text-[11px] text-muted-foreground">
            {findQuery.trim()
              ? searchMatches.length > 0
                ? `${(findIndex % searchMatches.length) + 1} / ${searchMatches.length}`
                : "0 matches"
              : ""}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2 text-xs"
            disabled={searchMatches.length === 0}
            onClick={() => jumpToMatch(findIndex - 1)}
          >
            Prev
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2 text-xs"
            disabled={searchMatches.length === 0}
            onClick={() => jumpToMatch(findIndex + 1)}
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

      {(parseError || actionError) && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 border-b bg-destructive/10 px-4 py-2 text-xs text-destructive"
        >
          <span className="flex items-center gap-2">
            <TriangleAlert className="size-4 shrink-0" />
            {parseError ?? actionError}
          </span>
          {actionError && !parseError && (
            <button
              type="button"
              aria-label="Dismiss error"
              onClick={() => setActionError(null)}
              className="rounded p-0.5 hover:bg-destructive/15"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      )}

      {/* NBT tree body */}
      <div
        ref={treeRef}
        tabIndex={0}
        role="tree"
        aria-label={`NBT structure for ${fileName}`}
        onKeyDown={handleTreeKeyDown}
        className="min-h-0 flex-1 overflow-auto p-2 focus:outline-none"
      >
        {parseError ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center text-sm text-muted-foreground">
            <TriangleAlert className="size-8 text-destructive" />
            <p className="font-medium text-foreground">Could not parse this file as Minecraft NBT.</p>
            <p className="max-w-md text-xs">{parseError}</p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {onEditAsText && (
                <Button size="sm" onClick={onEditAsText}>
                  <Pencil /> Edit as text
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={onExit}>
                Back to Files
              </Button>
            </div>
          </div>
        ) : !doc ? (
          <p className="p-4 text-sm text-muted-foreground">Decoding NBT…</p>
        ) : (
          <div className="min-w-[420px] space-y-0.5">
            {flatNodes.map((node) => {
              const isSelected = node.key === selectedKey;
              const isExpanded = expanded.has(node.key);
              const meta = NBT_TAG_META[node.tag.type];
              const isRenaming = renamingKey === node.key;
              const isScalarOrArray =
                node.tag.type !== "compound" && node.tag.type !== "list";

              return (
                <div key={node.key}>
                  <div
                    ref={(el) => {
                      if (el) rowRefs.current.set(node.key, el);
                      else rowRefs.current.delete(node.key);
                    }}
                  role="treeitem"
                  aria-expanded={node.expandable ? isExpanded : undefined}
                  aria-selected={isSelected}
                  onClick={() => setSelectedPath(node.path)}
                  onDoubleClick={() => {
                    if (node.expandable) {
                      setExpanded((prev) => {
                        const next = new Set(prev);
                        if (next.has(node.key)) next.delete(node.key);
                        else next.add(node.key);
                        return next;
                      });
                    }
                  }}
                  style={{ paddingLeft: `${node.depth * 20 + 8}px` }}
                  className={cn(
                    "flex min-h-[34px] cursor-default items-center gap-2 rounded-md pr-3 py-1 text-sm transition-colors",
                    isSelected ? "bg-accent text-foreground" : "hover:bg-accent/50",
                  )}
                >
                  {/* Expand/collapse chevron */}
                  {node.expandable ? (
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label={isExpanded ? "Collapse" : "Expand"}
                      onClick={(e) => {
                        e.stopPropagation();
                        setExpanded((prev) => {
                          const next = new Set(prev);
                          if (next.has(node.key)) next.delete(node.key);
                          else next.add(node.key);
                          return next;
                        });
                      }}
                      className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background/70 hover:text-foreground"
                    >
                      {isExpanded ? (
                        <ChevronDown className="size-3.5" />
                      ) : (
                        <ChevronRight className="size-3.5" />
                      )}
                    </button>
                  ) : (
                    <span className="inline-block size-5 shrink-0" aria-hidden />
                  )}

                  {/* Colored NBT type icon badge */}
                  <span
                    className={cn(
                      "inline-flex h-5 min-w-7 shrink-0 items-center justify-center rounded border px-1 font-mono text-[10px] font-semibold",
                      meta.colorClass,
                    )}
                    title={meta.label}
                  >
                    {meta.code}
                  </span>

                  {/* Tag name (or inline rename box) */}
                  {isRenaming ? (
                    <input
                      type="text"
                      value={renameDraft}
                      autoFocus
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onBlur={commitRename}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitRename();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          setRenamingKey(null);
                        }
                      }}
                      className="h-6 w-48 rounded border border-ring bg-background px-1.5 font-mono text-xs text-foreground focus:outline-none"
                    />
                  ) : (
                    <span
                      onDoubleClick={(e) => {
                        if (node.isNamed) {
                          e.stopPropagation();
                          setSelectedPath(node.path);
                          setRenamingKey(node.key);
                          setRenameDraft(node.label);
                        }
                      }}
                      className={cn(
                        "shrink-0 font-mono text-[13px]",
                        node.depth === 0 ? "font-semibold text-foreground" : "text-foreground",
                      )}
                    >
                      {node.label}
                    </span>
                  )}

                  {/* Inline value input (like `allowCommands [  1  ]` in the sketch!) or container count */}
                  {isScalarOrArray ? (
                    <div className="ml-2 flex min-w-0 flex-1 items-center gap-1.5">
                      <InlineValueInput
                        tag={node.tag}
                        onError={setActionError}
                        onCommit={(nextTag) => {
                          applyEdit((cur) => setTagAt(cur, node.path, nextTag));
                        }}
                      />
                      {(isLongScalarOrArray(node.tag) || isSelected) && (
                        <Button
                          type="button"
                          variant={isLongScalarOrArray(node.tag) ? "outline" : "ghost"}
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            const initial =
                              node.tag.type === "byteArray" ||
                              node.tag.type === "intArray" ||
                              node.tag.type === "longArray"
                                ? node.tag.value.join(", ")
                                : String(node.tag.value);
                            setRawEditDraft(initial);
                            setRawEditError(null);
                            setRawEditModal({
                              path: node.path,
                              label: node.label,
                              tag: node.tag,
                            });
                          }}
                          title="Open raw multiline editor"
                          className="h-7 shrink-0 gap-1 px-2 text-[11px]"
                        >
                          <FileCode2 className="size-3" />
                          Raw
                        </Button>
                      )}
                    </div>
                  ) : (
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="font-mono text-xs text-muted-foreground">
                        {formatTagSummary(node.tag)}
                      </span>
                      {isStringOnlyList(node.tag) && (
                        <Button
                          type="button"
                          variant={
                            boxEditListKey === node.key
                              ? "secondary"
                              : isLongStringList(node.tag)
                                ? "outline"
                                : "ghost"
                          }
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            setBoxEditListKey((prev) => (prev === node.key ? null : node.key));
                          }}
                          title="Edit all string entries in a text box"
                          className="h-6 shrink-0 gap-1 px-2 text-[11px]"
                        >
                          <List className="size-3" />
                          {boxEditListKey === node.key ? "Close box" : "Edit box"}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
                {boxEditListKey === node.key && isStringOnlyList(node.tag) && (
                  <div style={{ paddingLeft: `${node.depth * 20 + 28}px` }}>
                    <StringListBoxEditor
                      tag={node.tag}
                      onCancel={() => setBoxEditListKey(null)}
                      onCommit={(nextTag) => {
                        applyEdit((cur) => setTagAt(cur, node.path, nextTag));
                        setBoxEditListKey(null);
                      }}
                    />
                  </div>
                )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Status bar */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t bg-muted/50 px-3.5 py-1.5 font-mono text-xs text-foreground/80">
        <span className="truncate" title={selectedPath.join(" / ") || fileName}>
          {selectedPath.length > 0 ? selectedPath.join(" / ") : fileName}
        </span>
        {selectedTag && (
          <span className="text-[11px] text-muted-foreground">
            TAG_{NBT_TAG_META[selectedTag.type].label.replace(/\s+/g, "_")}
          </span>
        )}
        {doc && (
          <span className="text-[11px] text-muted-foreground">
            {doc.compression === "none" ? "uncompressed" : doc.compression}
          </span>
        )}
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
        <span className="ml-auto hidden text-[11px] text-muted-foreground sm:inline">
          Ctrl+E menu · Ctrl+S save · Ctrl+Q save &amp; exit
        </span>
        <span className="text-foreground/80">nbt file</span>
      </div>

      {/* Raw Value Editor modal for long entries */}
      {rawEditModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setRawEditModal(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="raw-nbt-edit-title"
            className="w-full max-w-2xl rounded-xl border bg-card p-5 shadow-xl"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <h2
                  id="raw-nbt-edit-title"
                  className="truncate font-mono text-base font-semibold text-foreground"
                >
                  {rawEditModal.label}
                </h2>
                <span
                  className={cn(
                    "inline-flex h-5 shrink-0 items-center justify-center rounded border px-1.5 font-mono text-[10px] font-semibold",
                    NBT_TAG_META[rawEditModal.tag.type].colorClass,
                  )}
                >
                  {NBT_TAG_META[rawEditModal.tag.type].label}
                </span>
              </div>
              <button
                type="button"
                aria-label="Close raw editor"
                onClick={() => setRawEditModal(null)}
                className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {rawEditModal.tag.type.endsWith("Array")
                ? "Enter values separated by commas, spaces, or newlines."
                : `Raw ${NBT_TAG_META[rawEditModal.tag.type].label} value (${rawEditDraft.length} chars).`}
            </p>
            <textarea
              value={rawEditDraft}
              onChange={(e) => {
                setRawEditDraft(e.target.value);
                if (rawEditError) setRawEditError(null);
              }}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  const normalized = rawEditModal.tag.type.endsWith("Array")
                    ? rawEditDraft.replace(/\s+/g, ", ").replace(/,\s*,+/g, ",")
                    : rawEditDraft;
                  const parsed = parseScalarValue(rawEditModal.tag.type, normalized);
                  if ("error" in parsed) {
                    setRawEditError(parsed.error);
                    return;
                  }
                  applyEdit((cur) => setTagAt(cur, rawEditModal.path, parsed));
                  setRawEditModal(null);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setRawEditModal(null);
                }
              }}
              rows={12}
              spellCheck={false}
              autoFocus
              aria-label={`Raw value for ${rawEditModal.label}`}
              className="mt-3 w-full resize-y rounded-md border border-input bg-background p-3 font-mono text-xs leading-5 text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            />
            {rawEditError && (
              <p role="alert" className="mt-2 text-xs text-destructive">
                {rawEditError}
              </p>
            )}
            <div className="mt-4 flex items-center justify-between gap-2">
              <span className="text-[11px] text-muted-foreground">
                Ctrl+Enter to apply · Esc to cancel
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setRawEditModal(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    const normalized = rawEditModal.tag.type.endsWith("Array")
                      ? rawEditDraft.replace(/\s+/g, ", ").replace(/,\s*,+/g, ",")
                      : rawEditDraft;
                    const parsed = parseScalarValue(rawEditModal.tag.type, normalized);
                    if ("error" in parsed) {
                      setRawEditError(parsed.error);
                      return;
                    }
                    applyEdit((cur) => setTagAt(cur, rawEditModal.path, parsed));
                    setRawEditModal(null);
                  }}
                >
                  Apply
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Add Tag modal dialog */}
      {addModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setAddModal(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-nbt-tag-title"
            className="w-full max-w-md rounded-xl border bg-card p-5 shadow-xl"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 id="add-nbt-tag-title" className="text-base font-semibold text-foreground">
                Add {NBT_TAG_META[addModal.tagType].label} Tag
              </h2>
              <button
                type="button"
                aria-label="Close dialog"
                onClick={() => setAddModal(null)}
                className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </div>
            <form
              className="mt-4 space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                confirmAddTag();
              }}
            >
              <div className="space-y-1">
                <label htmlFor="new-nbt-name" className="text-xs font-medium text-foreground">
                  Tag name
                </label>
                <Input
                  id="new-nbt-name"
                  value={addNameDraft}
                  onChange={(e) => setAddNameDraft(e.target.value)}
                  placeholder="allowCommands"
                  autoFocus
                  className="font-mono text-sm"
                />
              </div>
              {addModal.tagType !== "compound" && addModal.tagType !== "list" && (
                <div className="space-y-1">
                  <label htmlFor="new-nbt-value" className="text-xs font-medium text-foreground">
                    Initial value
                  </label>
                  <Input
                    id="new-nbt-value"
                    value={addValueDraft}
                    onChange={(e) => setAddValueDraft(e.target.value)}
                    placeholder={addModal.tagType.endsWith("Array") ? "1, 2, 3" : "0"}
                    className="font-mono text-sm"
                  />
                </div>
              )}
              <div className="flex justify-end gap-2 pt-1">
                <Button type="button" variant="outline" size="sm" onClick={() => setAddModal(null)}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={!addNameDraft.trim()}>
                  Add
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Save As modal dialog */}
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
            aria-labelledby="nbt-save-as-title"
            className="w-full max-w-md rounded-xl border bg-card p-5 shadow-xl"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 id="nbt-save-as-title" className="text-base font-semibold text-foreground">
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
              Enter a file name in{" "}
              <span className="font-mono text-foreground">{parentOf(file.path)}</span>, or an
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
                placeholder="level.dat"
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

      {/* Help modal */}
      {helpOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setHelpOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="nbt-help-title"
            className="w-full max-w-lg rounded-xl border bg-card p-5 shadow-xl"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 id="nbt-help-title" className="text-base font-semibold text-foreground">
                NBT Editor Reference
              </h2>
              <button
                type="button"
                aria-label="Close help"
                onClick={() => setHelpOpen(false)}
                className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
              {ADD_TAG_TYPES.map((type) => {
                const meta = NBT_TAG_META[type];
                return (
                  <div key={type} className="flex items-center gap-2">
                    <span
                      className={cn(
                        "inline-flex h-5 min-w-7 items-center justify-center rounded border px-1 font-mono text-[10px] font-semibold",
                        meta.colorClass,
                      )}
                    >
                      {meta.code}
                    </span>
                    <span className="text-foreground">{meta.label}</span>
                  </div>
                );
              })}
            </div>
            <p className="mt-4 text-xs leading-5 text-muted-foreground">
              Use <span className="font-mono text-foreground">Arrow</span> keys to move &amp;
              expand/collapse tags, <span className="font-mono text-foreground">F2</span> to rename,{" "}
              <span className="font-mono text-foreground">Del</span> to delete,{" "}
              <span className="font-mono text-foreground">Ctrl+F</span> to find,{" "}
              <span className="font-mono text-foreground">Ctrl+E</span> for the top menu bar, and{" "}
              <span className="font-mono text-foreground">Ctrl+S</span> to save back with original
              compression preserved.
            </p>
            <div className="mt-4 flex justify-end">
              <Button size="sm" onClick={() => setHelpOpen(false)}>
                Close
              </Button>
            </div>
          </div>
        </div>
      )}
      {/* Confirm Exit without Saving modal */}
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
            aria-labelledby="nbt-confirm-discard-title"
            className="w-full max-w-md rounded-xl border bg-card p-5 shadow-xl"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 id="nbt-confirm-discard-title" className="text-base font-semibold text-foreground">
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
              You have unsaved NBT changes in{" "}
              <span className="font-mono text-foreground">{fileName}</span>. Exiting without saving
              will discard all unsaved edits.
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
