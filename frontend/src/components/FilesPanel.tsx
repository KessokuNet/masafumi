import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Check,
  CheckSquare,
  ChevronRight,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Database,
  Download,
  Eye,
  File,
  FileArchive,
  FileCode2,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderUp,
  MoreVertical,
  Pencil,
  Play,
  Search,
  Square,
  TextCursorInput,
  Trash2,
  TriangleAlert,
  Upload,
  X,
} from "lucide-react";

// Monaco (via FileEditor) is heavy; load it only when a text file is opened.
const FileEditor = lazy(() =>
  import("@/components/FileEditor").then((m) => ({ default: m.FileEditor })),
);
import { DeleteFileDialog } from "@/components/DeleteFileDialog";
import { FileViewer } from "@/components/FileViewer";
import { NbtEditor } from "@/components/NbtEditor";
import { NewFolderDialog } from "@/components/NewFolderDialog";
import { RenameFileDialog } from "@/components/RenameFileDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { api, type FileContent, type FileEntry } from "@/lib/api";
import {
  baseName,
  extOf,
  fileToBase64,
  formatModified,
  isKnownTextPath,
  isNbtPath,
  parentOf,
  triggerBlobDownload,
  typeLabel,
} from "@/lib/files";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";

const ROOT_DIR = "/data";
const DEFAULT_COL_WIDTH = 300;
const MIN_COL_WIDTH = 180;
const MAX_COL_WIDTH = 640;

function EntryIcon({ entry, className }: { entry: FileEntry; className?: string }) {
  const cls = cn("size-5 shrink-0", className);
  if (entry.is_dir) {
    return (
      <Folder
        className={cn(
          cls,
          "fill-amber-200/70 text-amber-600 dark:fill-amber-500/20 dark:text-amber-400",
        )}
      />
    );
  }
  if (isNbtPath(entry.path)) {
    return <Database className={cn(cls, "text-orange-600 dark:text-orange-400")} />;
  }
  switch (extOf(entry.path)) {
    case "json":
    case "jsonc":
    case "json5":
      return <FileJson className={cn(cls, "text-amber-600 dark:text-amber-400")} />;
    case "jar":
    case "zip":
    case "gz":
    case "png":
    case "jpg":
    case "jpeg":
    case "gif":
    case "webp":
    case "mca":
      return <FileArchive className={cn(cls, "text-zinc-500 dark:text-zinc-400")} />;
    case "ini":
    case "cfg":
    case "conf":
    case "properties":
    case "yaml":
    case "yml":
    case "toml":
    case "css":
    case "html":
    case "xml":
    case "sh":
    case "java":
    case "js":
    case "ts":
      return <FileCode2 className={cn(cls, "text-sky-600 dark:text-sky-400")} />;
    case "log":
    case "txt":
    case "md":
      return <FileText className={cn(cls, "text-zinc-500 dark:text-zinc-400")} />;
    default:
      return <File className={cn(cls, "text-zinc-500 dark:text-zinc-400")} />;
  }
}

function canDropOn(from: string | null, destDir: string): boolean {
  if (!from) return false;
  if (parentOf(from) === destDir) return false;
  if (destDir === from || destDir.startsWith(`${from}/`)) return false;
  return true;
}

function Breadcrumbs({
  dirs,
  onNavigateIndex,
}: {
  dirs: string[];
  onNavigateIndex: (index: number) => void;
}) {
  return (
    <nav aria-label="Current directory path" className="flex flex-wrap items-center gap-1 text-sm">
      {dirs.map((dir, i) => {
        const isLast = i === dirs.length - 1;
        const label = i === 0 ? "Files" : baseName(dir);
        return (
          <span key={dir} className="flex items-center gap-1">
            {i > 0 && <span className="text-muted-foreground">/</span>}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-current={isLast ? "page" : undefined}
              onClick={() => onNavigateIndex(i)}
              className={cn(
                "h-auto rounded px-1.5 py-0.5 font-mono text-[13px] leading-5",
                isLast
                  ? "font-semibold text-foreground hover:bg-transparent hover:text-foreground"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              {label}
            </Button>
          </span>
        );
      })}
    </nav>
  );
}

function ColumnResizeHandle({
  currentWidth,
  onResize,
  onReset,
  label,
}: {
  currentWidth: number;
  onResize: (nextWidth: number) => void;
  onReset: () => void;
  label: string;
}) {
  const [dragging, setDragging] = useState(false);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = currentWidth;
    setDragging(true);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const onMove = (ev: PointerEvent) => {
      const next = Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH, startW + (ev.clientX - startX)));
      onResize(next);
    };
    const onUp = () => {
      setDragging(false);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      title="Drag to resize column (double-click to reset)"
      onPointerDown={onPointerDown}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onReset();
      }}
      className={cn(
        "absolute top-0 right-0 z-10 hidden h-full w-2 translate-x-1/2 cursor-col-resize touch-none md:block",
        "after:absolute after:inset-y-0 after:left-1/2 after:w-[2px] after:-translate-x-1/2 after:transition-colors",
        dragging
          ? "after:bg-amber-500"
          : "after:bg-transparent hover:after:bg-amber-500/70",
      )}
    />
  );
}

export function FilesPanel({
  containerId,
  containerName,
  running,
  isDark = false,
}: {
  containerId: string | null;
  containerName?: string;
  running: boolean;
  isDark?: boolean;
}) {
  const queryClient = useQueryClient();
  const [openDirs, setOpenDirs] = useState<string[]>([ROOT_DIR]);
  const [focusedCol, setFocusedCol] = useState<number>(0);
  const [filter, setFilter] = useState("");
  const [searchScope, setSearchScope] = useState<"pane" | "all">("pane");
  const [selectedFile, setSelectedFile] = useState<FileEntry | null>(null);
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [openMode, setOpenMode] = useState<"view" | "edit">("edit");
  const [openForceText, setOpenForceText] = useState(false);
  const [dragFrom, setDragFrom] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [deleteTargets, setDeleteTargets] = useState<string[]>([]);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<string | null>(null);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [newFolderParent, setNewFolderParent] = useState<string | null>(null);
  const [newFolderError, setNewFolderError] = useState<string | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set());
  const [copiedPaths, setCopiedPaths] = useState<string[]>([]);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [uploadDropDir, setUploadDropDir] = useState<string | null>(null);
  const [colWidths, setColWidths] = useState<Record<string, number>>({});

  const columnsRef = useRef<HTMLDivElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const uploadFolderInputRef = useRef<HTMLInputElement>(null);
  const mobileMenuRef = useRef<HTMLDivElement>(null);
  const itemButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const colContainerRefs = useRef<Map<number, HTMLElement>>(new Map());
  const pendingFocusPathRef = useRef<string | null>(null);
  const pendingEnterColRef = useRef<number | null>(null);

  const activeDir = openDirs[Math.min(focusedCol, openDirs.length - 1)] ?? ROOT_DIR;
  const selectedList = useMemo(() => [...selectedPaths], [selectedPaths]);
  const singleSelectedPath =
    selectedList.length === 1
      ? selectedList[0]
      : !selectMode && selectedFile
        ? selectedFile.path
        : null;

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (mobileMenuRef.current && !mobileMenuRef.current.contains(e.target as Node)) {
        setMobileMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileMenuOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [mobileMenuOpen]);

  const enabled = !!containerId && running;

  const columnQueries = useQueries({
    queries: openDirs.map((dirPath) => ({
      queryKey: ["files", containerId, dirPath],
      queryFn: () => api.files(containerId as string, dirPath),
      enabled,
      retry: false,
    })),
  });

  const filteredEntriesByCol = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return columnQueries.map((q) => {
      const all = q.data ?? [];
      return f ? all.filter((e) => e.name.toLowerCase().includes(f)) : all;
    });
  }, [columnQueries, filter]);

  const focusEntryButton = useCallback((path: string) => {
    const btn = itemButtonRefs.current.get(path);
    if (btn) {
      btn.focus({ preventScroll: false });
      btn.scrollIntoView({ block: "nearest", inline: "nearest" });
      pendingFocusPathRef.current = null;
      return true;
    }
    pendingFocusPathRef.current = path;
    return false;
  }, []);

  // Fulfill deferred focus when newly opened column finishes loading.
  useEffect(() => {
    if (pendingFocusPathRef.current) {
      focusEntryButton(pendingFocusPathRef.current);
    }
    const targetCol = pendingEnterColRef.current;
    if (targetCol !== null && targetCol < openDirs.length) {
      const q = columnQueries[targetCol];
      const entries = filteredEntriesByCol[targetCol] ?? [];
      if (q && !q.isLoading) {
        pendingEnterColRef.current = null;
        if (entries.length > 0) {
          const first = entries[0];
          if (first.is_dir) {
            setSelectedFile(null);
            setOpenDirs((prev) => [...prev.slice(0, targetCol + 1), first.path]);
          } else {
            setOpenDirs((prev) => prev.slice(0, targetCol + 1));
            setSelectedFile(first);
          }
          requestAnimationFrame(() => focusEntryButton(first.path));
        } else {
          colContainerRefs.current.get(targetCol)?.focus();
        }
      }
    }
  }, [columnQueries, filteredEntriesByCol, focusEntryButton, openDirs.length]);

  // Auto-scroll right when a deeper column or file preview opens.
  useEffect(() => {
    const el = columnsRef.current;
    if (!el) return;
    el.scrollTo({ left: el.scrollWidth, behavior: "smooth" });
  }, [openDirs.length, selectedFile?.path]);

  const openFileWithMode = useCallback(
    (path: string, mode: "view" | "edit", forceText = false) => {
      setOpenForceText(forceText);
      setOpenMode(mode);
      setOpenPath(path);
    },
    [],
  );

  const jumpToDirInColumns = useCallback((dirPath: string) => {
    const clean = dirPath.replace(/\/+$/, "");
    const parts = clean.split("/").filter(Boolean);
    const chain: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      chain.push("/" + parts.slice(0, i + 1).join("/"));
    }
    const nextDirs = chain.length > 0 ? chain : [ROOT_DIR];
    setOpenDirs(nextDirs);
    setFocusedCol(nextDirs.length - 1);
    setSelectedFile(null);
    setSearchScope("pane");
  }, []);

  const recursiveListing = useQuery({
    queryKey: ["files-recursive", containerId, ROOT_DIR],
    queryFn: () => api.files(containerId as string, ROOT_DIR, true),
    enabled: enabled && searchScope === "all",
    retry: false,
  });

  const recursiveMatches = useMemo(() => {
    const all = recursiveListing.data ?? [];
    const q = filter.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (e) =>
        e.name.toLowerCase().includes(q) ||
        e.path.toLowerCase().includes(q),
    );
  }, [recursiveListing.data, filter]);

  const openFile = useQuery({
    queryKey: ["file", containerId, openPath, openForceText],
    queryFn: () => api.readFile(containerId as string, openPath as string, openForceText),
    enabled: enabled && !!openPath,
    retry: false,
  });

  const invalidateFiles = () => {
    void queryClient.invalidateQueries({ queryKey: ["files", containerId] });
    void queryClient.invalidateQueries({ queryKey: ["files-recursive", containerId] });
    void queryClient.invalidateQueries({ queryKey: ["file", containerId] });
  };

  const moveMutation = useMutation({
    mutationFn: (args: { from: string; destDir: string }) =>
      api.moveFile(containerId as string, args.from, args.destDir),
    onSuccess: (_data, args) => {
      setActionError(null);
      invalidateFiles();
      setOpenDirs((prev) => {
        const idx = prev.findIndex((d) => d === args.from || d.startsWith(`${args.from}/`));
        return idx > 0 ? prev.slice(0, idx) : prev;
      });
      if (
        selectedFile &&
        (selectedFile.path === args.from || selectedFile.path.startsWith(`${args.from}/`))
      ) {
        setSelectedFile(null);
      }
    },
    onError: (err) => setActionError((err as Error).message),
  });

  const deleteMutation = useMutation({
    mutationFn: async (paths: string[]) => {
      // Delete deepest paths first so files inside a selected folder are
      // removed before attempting `rmdir` on the folder itself.
      const ordered = [...paths].sort((a, b) => b.length - a.length);
      for (const path of ordered) {
        await api.deleteFile(containerId as string, path);
      }
      return ordered;
    },
    onSuccess: (deletedPaths) => {
      const deletedSet = new Set(deletedPaths);
      setDeleteTargets([]);
      setDeleteError(null);
      setActionError(null);
      invalidateFiles();
      setSelectedPaths((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set(prev);
        for (const p of deletedPaths) next.delete(p);
        return next;
      });
      setCopiedPaths((prev) => prev.filter((p) => !deletedSet.has(p)));
      setOpenDirs((prev) => {
        const idx = prev.findIndex((d) => deletedSet.has(d));
        return idx > 0 ? prev.slice(0, idx) : prev;
      });
      if (selectedFile && deletedSet.has(selectedFile.path)) {
        setSelectedFile(null);
      }
      if (openPath && deletedSet.has(openPath)) {
        setOpenPath(null);
      }
    },
    onError: (err) => setDeleteError((err as Error).message),
  });

  const copyMutation = useMutation({
    mutationFn: async (items: Array<{ from: string; destDir: string }>) => {
      for (const item of items) {
        await api.copyFile(containerId as string, item.from, item.destDir);
      }
    },
    onSuccess: () => {
      setActionError(null);
      invalidateFiles();
    },
    onError: (err) => setActionError((err as Error).message),
  });

  const renameMutation = useMutation({
    mutationFn: (args: { path: string; newName: string }) =>
      api.renameFile(containerId as string, args.path, args.newName),
    onSuccess: (data, args) => {
      const oldPath = args.path;
      const newPath = data.path;
      const remap = (p: string) =>
        p === oldPath
          ? newPath
          : p.startsWith(`${oldPath}/`)
            ? `${newPath}${p.slice(oldPath.length)}`
            : p;

      setRenameTarget(null);
      setRenameError(null);
      setActionError(null);
      invalidateFiles();
      setOpenDirs((prev) => prev.map(remap));
      setSelectedFile((prev) => {
        if (!prev) return prev;
        const nextPath = remap(prev.path);
        return nextPath === prev.path ? prev : { ...prev, path: nextPath, name: baseName(nextPath) };
      });
      setOpenPath((prev) => (prev ? remap(prev) : prev));
      setSelectedPaths((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set<string>();
        for (const p of prev) next.add(remap(p));
        return next;
      });
      setCopiedPaths((prev) => prev.map(remap));
    },
    onError: (err) => setRenameError((err as Error).message),
  });

  const requestRename = (path: string) => {
    setRenameError(null);
    setRenameTarget(path);
  };

  const createDirMutation = useMutation({
    mutationFn: (args: { parent: string; name: string }) =>
      api.createDir(containerId as string, args.parent, args.name),
    onSuccess: () => {
      setNewFolderParent(null);
      setNewFolderError(null);
      setActionError(null);
      invalidateFiles();
    },
    onError: (err) => setNewFolderError((err as Error).message),
  });

  const requestNewFolder = (parentDir: string) => {
    setNewFolderError(null);
    setNewFolderParent(parentDir);
  };

  const requestDelete = (paths: string | string[]) => {
    const list = Array.isArray(paths) ? paths : [paths];
    if (list.length === 0) return;
    setDeleteError(null);
    setDeleteTargets(list);
  };

  const toggleSelectMode = () => {
    setSelectMode((prev) => {
      if (prev) setSelectedPaths(new Set());
      return !prev;
    });
  };

  const toggleSelectedPath = (path: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const handleDuplicateSelected = () => {
    if (selectedList.length === 0 || copyMutation.isPending) return;
    setActionError(null);
    copyMutation.mutate(selectedList.map((from) => ({ from, destDir: parentOf(from) })));
  };

  const handleCopySelected = () => {
    if (selectedList.length === 0) return;
    setActionError(null);
    setCopiedPaths(selectedList);
  };

  const handlePaste = () => {
    if (copiedPaths.length === 0 || copyMutation.isPending) return;
    setActionError(null);
    copyMutation.mutate(copiedPaths.map((from) => ({ from, destDir: activeDir })));
  };

  const handleDownloadPath = async (path: string) => {
    if (!containerId) return;
    setActionError(null);
    try {
      const blob = await api.downloadFile(containerId, path);
      triggerBlobDownload(blob, baseName(path));
    } catch (err) {
      setActionError((err as Error).message);
    }
  };

  const uploadFilesToDir = async (files: FileList | File[], destDir: string) => {
    if (!containerId) return;
    const list = Array.from(files);
    if (list.length === 0) return;
    setActionError(null);
    const errors: string[] = [];
    for (let i = 0; i < list.length; i++) {
      const file = list[i];
      const relPath = (file.webkitRelativePath || file.name).replace(/^\/+/, "");
      setUploadStatus(`Uploading ${i + 1}/${list.length}: ${relPath}…`);
      try {
        const b64 = await fileToBase64(file);
        const destPath = `${destDir.replace(/\/+$/, "")}/${relPath}`;
        await api.writeFileBase64(containerId, destPath, b64);
      } catch (err) {
        errors.push(`${relPath}: ${(err as Error).message}`);
      }
    }
    setUploadStatus(null);
    invalidateFiles();
    if (errors.length > 0) {
      setActionError(`Upload failed: ${errors.join("; ")}`);
    }
  };

  const isExternalFileDrag = (e: React.DragEvent) =>
    !dragFrom && Array.from(e.dataTransfer.types).includes("Files");

  const dropOnDir = (destDir: string) => {
    if (!dragFrom) return;
    const from = dragFrom;
    setDragFrom(null);
    setDropTarget(null);
    if (!canDropOn(from, destDir)) return;
    moveMutation.mutate({ from, destDir });
  };

  const selectEntryInColumn = useCallback(
    (colIndex: number, entry: FileEntry, focus = false) => {
      setFocusedCol(colIndex);
      if (entry.is_dir) {
        setSelectedFile(null);
        setOpenDirs((prev) => [...prev.slice(0, colIndex + 1), entry.path]);
      } else {
        setOpenDirs((prev) => prev.slice(0, colIndex + 1));
        setSelectedFile(entry);
      }
      if (focus) {
        requestAnimationFrame(() => focusEntryButton(entry.path));
      }
    },
    [focusEntryButton],
  );

  // Active selected path in column `colIdx` (either the opened child directory or selectedFile).
  const activePathInCol = useCallback(
    (colIdx: number): string | null => {
      if (openDirs[colIdx + 1]) return openDirs[colIdx + 1];
      if (selectedFile && colIdx === openDirs.length - 1) return selectedFile.path;
      return null;
    },
    [openDirs, selectedFile],
  );

  // Keyboard navigation: ArrowUp/ArrowDown, Tab/ArrowRight (go in), Shift+Tab/ArrowLeft (go out), Enter (open).
  const handleBrowserKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const colIdx = Math.min(focusedCol, openDirs.length - 1);
    const entries = filteredEntriesByCol[colIdx] ?? [];
    const currentSelectedPath = activePathInCol(colIdx);
    const currentIdx = currentSelectedPath
      ? entries.findIndex((item) => item.path === currentSelectedPath)
      : -1;

    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (entries.length === 0) return;
      e.preventDefault();
      let nextIdx: number;
      if (currentIdx < 0) {
        nextIdx = e.key === "ArrowDown" ? 0 : entries.length - 1;
      } else {
        const delta = e.key === "ArrowDown" ? 1 : -1;
        nextIdx = Math.max(0, Math.min(entries.length - 1, currentIdx + delta));
      }
      selectEntryInColumn(colIdx, entries[nextIdx], true);
      return;
    }

    const goIn = (e.key === "Tab" && !e.shiftKey) || e.key === "ArrowRight";
    const goOut = (e.key === "Tab" && e.shiftKey) || e.key === "ArrowLeft";

    if (goIn) {
      const activeEntry = currentIdx >= 0 ? entries[currentIdx] : null;
      if (activeEntry?.is_dir) {
        e.preventDefault();
        const nextCol = colIdx + 1;
        setFocusedCol(nextCol);
        // Ensure the child directory is open at nextCol.
        if (openDirs[nextCol] !== activeEntry.path) {
          setSelectedFile(null);
          setOpenDirs((prev) => [...prev.slice(0, nextCol), activeEntry.path]);
          pendingEnterColRef.current = nextCol;
          return;
        }
        const childQuery = columnQueries[nextCol];
        const childEntries = filteredEntriesByCol[nextCol] ?? [];
        if (childQuery?.isLoading) {
          pendingEnterColRef.current = nextCol;
        } else if (childEntries.length > 0) {
          const existingChildPath = activePathInCol(nextCol);
          const targetEntry =
            childEntries.find((x) => x.path === existingChildPath) ?? childEntries[0];
          selectEntryInColumn(nextCol, targetEntry, true);
        } else {
          colContainerRefs.current.get(nextCol)?.focus();
        }
        return;
      }
      // If Tab is pressed on a file, keep focus cleanly inside or allow opening with Enter.
      if (e.key === "Tab" && activeEntry && !activeEntry.is_dir) {
        e.preventDefault();
        openFileWithMode(activeEntry.path, "edit");
        return;
      }
      return;
    }

    if (goOut) {
      if (colIdx > 0) {
        e.preventDefault();
        const parentCol = colIdx - 1;
        const parentSelectedDir = openDirs[colIdx];
        setFocusedCol(parentCol);
        setSelectedFile(null);
        // Keep the parent's folder selected (so its column stays visible as a peek) and focus it!
        setOpenDirs((prev) => prev.slice(0, parentCol + 2));
        requestAnimationFrame(() => focusEntryButton(parentSelectedDir));
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
      }
      return;
    }

    if (e.key === "Enter") {
      const activeEntry = currentIdx >= 0 ? entries[currentIdx] : null;
      if (!activeEntry) return;
      e.preventDefault();
      if (activeEntry.is_dir) {
        const nextCol = colIdx + 1;
        setFocusedCol(nextCol);
        const childEntries = filteredEntriesByCol[nextCol] ?? [];
        if (childEntries.length > 0) {
          selectEntryInColumn(nextCol, childEntries[0], true);
        } else {
          pendingEnterColRef.current = nextCol;
        }
      } else {
        openFileWithMode(activeEntry.path, "edit");
      }
    }
  };

  if (!containerId) {
    return (
      <div className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">
        No server container selected. Start the Minecraft server and its{" "}
        <span className="font-mono">/data</span> files will appear here.
      </div>
    );
  }
  if (!running) {
    return (
      <div className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">
        The server container
        {containerName ? (
          <>
            {" "}
            <span className="font-mono text-foreground">{containerName}</span>
          </>
        ) : null}{" "}
        is not running, so its files can&apos;t be browsed. Start it from the Panel, then come back
        here.
      </div>
    );
  }

  const deleteDialog = (
    <DeleteFileDialog
      paths={deleteTargets}
      deleting={deleteMutation.isPending}
      error={deleteError}
      onCancel={() => {
        if (deleteMutation.isPending) return;
        setDeleteTargets([]);
        setDeleteError(null);
      }}
      onConfirm={(paths) => {
        setDeleteError(null);
        deleteMutation.mutate(paths);
      }}
    />
  );

  const renameDialog = (
    <RenameFileDialog
      path={renameTarget}
      renaming={renameMutation.isPending}
      error={renameError}
      onCancel={() => {
        if (renameMutation.isPending) return;
        setRenameTarget(null);
        setRenameError(null);
      }}
      onConfirm={(path, newName) => {
        setRenameError(null);
        renameMutation.mutate({ path, newName });
      }}
    />
  );

  const newFolderDialog = (
    <NewFolderDialog
      parentDir={newFolderParent}
      creating={createDirMutation.isPending}
      error={newFolderError}
      onCancel={() => {
        if (createDirMutation.isPending) return;
        setNewFolderParent(null);
        setNewFolderError(null);
      }}
      onConfirm={(parent, name) => {
        setNewFolderError(null);
        createDirMutation.mutate({ parent, name });
      }}
    />
  );

  // ---- Editor / NBT editor / binary view for the opened file ----
  if (openPath) {
    if (openFile.isLoading) {
      return (
        <div className="space-y-3 rounded-xl border bg-card p-4">
          <Skeleton className="h-6 w-64" />
          <Skeleton className="h-96 w-full" />
        </div>
      );
    }
    if (openFile.error || !openFile.data) {
      return (
        <div className="rounded-xl border bg-card p-6">
          <p role="alert" className="text-sm text-destructive">
            {(openFile.error as Error)?.message ?? "Could not open this file."}
          </p>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => setOpenPath(null)}>
            <ArrowLeft /> Back to Files
          </Button>
        </div>
      );
    }
    const file = openFile.data;
    if (!openForceText && isNbtPath(file.path) && file.content_base64) {
      return (
        <>
          <NbtEditor
            key={`${file.path}:${openFile.dataUpdatedAt}`}
            containerId={containerId}
            file={file}
            onExit={() => {
              setOpenPath(null);
              setOpenForceText(false);
            }}
            onSaved={invalidateFiles}
            onOpenPath={(p) => openFileWithMode(p, "edit", false)}
            onEditAsText={() => openFileWithMode(file.path, "edit", true)}
          />
          {deleteDialog}
          {renameDialog}
        </>
      );
    }
    if (!openForceText && file.binary) {
      return (
        <>
          <BinaryFileView
            file={file}
            onBack={() => {
              setOpenPath(null);
              setOpenForceText(false);
            }}
            onEditAsText={() => openFileWithMode(file.path, "edit", true)}
            onRename={() => requestRename(file.path)}
            onDownload={() => void handleDownloadPath(file.path)}
            onDelete={() => requestDelete(file.path)}
          />
          {deleteDialog}
          {renameDialog}
        </>
      );
    }
    if (openMode === "view") {
      return (
        <>
          <FileViewer
            file={file}
            onBack={() => setOpenPath(null)}
            onEdit={() => setOpenMode("edit")}
            onRename={() => requestRename(file.path)}
            onDownload={() => void handleDownloadPath(file.path)}
            onDelete={() => requestDelete(file.path)}
          />
          {deleteDialog}
          {renameDialog}
        </>
      );
    }
    return (
      <Suspense
        fallback={
          <div className="flex min-h-0 flex-1 flex-col rounded-xl border bg-card p-4">
            <Skeleton className="h-6 w-64" />
            <Skeleton className="mt-3 h-full w-full" />
          </div>
        }
      >
        <FileEditor
          key={`${file.path}:${openFile.dataUpdatedAt}`}
          containerId={containerId}
          file={file}
          isDark={isDark}
          onExit={() => setOpenPath(null)}
          onSaved={invalidateFiles}
          onOpenPath={(p) => openFileWithMode(p, "edit")}
        />
      </Suspense>
    );
  }

  const previewWidth = colWidths["__preview__"] ?? 310;

  // ---- Browse view: Resizable Miller columns with keyboard nav & drag-and-drop ----
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card shadow-xs">
      {/* Hidden upload inputs (files & folders) */}
      <input
        ref={uploadInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void uploadFilesToDir(e.target.files, activeDir);
          }
          e.target.value = "";
        }}
      />
      <input
        ref={uploadFolderInputRef}
        type="file"
        multiple
        {...({ webkitdirectory: "", directory: "" } as React.InputHTMLAttributes<HTMLInputElement>)}
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void uploadFilesToDir(e.target.files, activeDir);
          }
          e.target.value = "";
        }}
      />

      {/* Compact top bar: breadcrumbs + desktop actions + search + mobile top-right menu */}
      <div className="flex flex-wrap items-center gap-2 border-b px-3.5 py-2.5">
        <div className="flex min-w-0 flex-1 items-center justify-between gap-2 md:flex-initial">
          <Breadcrumbs
            dirs={openDirs}
            onNavigateIndex={(idx) => {
              setOpenDirs((prev) => prev.slice(0, idx + 1));
              setFocusedCol(idx);
              setSelectedFile(null);
            }}
          />

          {/* Mobile top-right corner menu popup */}
          <div ref={mobileMenuRef} className="relative md:hidden">
            <Button
              type="button"
              variant={selectMode ? "secondary" : "ghost"}
              size="icon"
              className="relative size-8"
              aria-label="File actions menu"
              aria-haspopup="menu"
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen((v) => !v)}
            >
              <MoreVertical className="size-4" />
              {(selectMode || copiedPaths.length > 0) && (
                <span
                  aria-hidden
                  className="absolute right-1 top-1 size-1.5 rounded-full bg-amber-500"
                />
              )}
            </Button>
            {mobileMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 top-full z-40 mt-1 min-w-[210px] rounded-lg border border-border bg-popover p-1 shadow-lg"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    toggleSelectMode();
                    setMobileMenuOpen(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-foreground hover:bg-accent"
                >
                  <CheckSquare className="size-3.5 text-muted-foreground" />
                  {selectMode ? "Exit select mode" : "Select files"}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    requestNewFolder(activeDir);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-foreground hover:bg-accent"
                >
                  <FolderPlus className="size-3.5 text-muted-foreground" />
                  New folder in {baseName(activeDir)}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!!uploadStatus}
                  onClick={() => {
                    setMobileMenuOpen(false);
                    uploadInputRef.current?.click();
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-foreground hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
                >
                  <Upload className="size-3.5 text-muted-foreground" />
                  Upload files to {baseName(activeDir)}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!!uploadStatus}
                  onClick={() => {
                    setMobileMenuOpen(false);
                    uploadFolderInputRef.current?.click();
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-foreground hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
                >
                  <FolderUp className="size-3.5 text-muted-foreground" />
                  Upload folder to {baseName(activeDir)}
                </button>
                <div className="my-1 h-px bg-border" role="separator" />
                {singleSelectedPath && (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={renameMutation.isPending}
                    onClick={() => {
                      requestRename(singleSelectedPath);
                      setMobileMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-foreground hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
                  >
                    <TextCursorInput className="size-3.5 text-muted-foreground" />
                    Rename
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  disabled={selectedList.length === 0 || copyMutation.isPending}
                  onClick={() => {
                    handleDuplicateSelected();
                    setMobileMenuOpen(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-foreground hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
                >
                  <CopyPlus className="size-3.5 text-muted-foreground" />
                  Duplicate {selectedList.length > 0 ? `(${selectedList.length})` : ""}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={selectedList.length === 0}
                  onClick={() => {
                    handleCopySelected();
                    setMobileMenuOpen(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-foreground hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
                >
                  <Copy className="size-3.5 text-muted-foreground" />
                  Copy {selectedList.length > 0 ? `(${selectedList.length})` : ""}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={copiedPaths.length === 0 || copyMutation.isPending}
                  onClick={() => {
                    handlePaste();
                    setMobileMenuOpen(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-foreground hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
                >
                  <ClipboardPaste className="size-3.5 text-muted-foreground" />
                  Paste {copiedPaths.length > 0 ? `(${copiedPaths.length})` : ""}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={selectedList.length === 0}
                  onClick={() => {
                    requestDelete(selectedList);
                    setMobileMenuOpen(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-red-600 hover:bg-red-50 disabled:pointer-events-none disabled:opacity-40 dark:text-red-400 dark:hover:bg-red-950/50"
                >
                  <Trash2 className="size-3.5" />
                  Delete {selectedList.length > 0 ? `(${selectedList.length})` : ""}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Desktop controls: Select toggle, Upload, and Paste (when clipboard has items) */}
        <div className="hidden items-center gap-1.5 md:flex">
          <Button
            type="button"
            variant={selectMode ? "secondary" : "outline"}
            size="sm"
            aria-pressed={selectMode}
            onClick={toggleSelectMode}
            className="h-8 gap-1.5 px-2.5 text-xs"
          >
            <CheckSquare className="size-3.5" />
            {selectMode ? `Select (${selectedList.length})` : "Select"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => requestNewFolder(activeDir)}
            disabled={createDirMutation.isPending}
            title={`Create a new folder inside ${activeDir}`}
            className="h-8 gap-1.5 px-2.5 text-xs"
          >
            <FolderPlus className="size-3.5" />
            New folder
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => uploadInputRef.current?.click()}
            disabled={!!uploadStatus}
            title={`Upload files into ${activeDir}`}
            className="h-8 gap-1.5 px-2.5 text-xs"
          >
            <Upload className="size-3.5" />
            Upload
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => uploadFolderInputRef.current?.click()}
            disabled={!!uploadStatus}
            title={`Upload a folder into ${activeDir}`}
            className="h-8 gap-1.5 px-2.5 text-xs"
          >
            <FolderUp className="size-3.5" />
            Upload folder
          </Button>
          {copiedPaths.length > 0 && !selectMode && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={copyMutation.isPending}
              onClick={handlePaste}
              title={`Paste ${copiedPaths.length} item(s) into ${activeDir}`}
              className="h-8 gap-1.5 px-2.5 text-xs"
            >
              <ClipboardPaste className="size-3.5" />
              Paste ({copiedPaths.length})
            </Button>
          )}
        </div>

        <div className="ml-auto flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <div
            role="radiogroup"
            aria-label="Filter scope"
            className="inline-grid grid-cols-2 rounded-md border border-border bg-muted p-0.5 text-xs"
          >
            <button
              type="button"
              role="radio"
              aria-checked={searchScope === "pane"}
              onClick={() => setSearchScope("pane")}
              className={cn(
                "rounded px-2 py-1 font-medium transition-colors",
                searchScope === "pane"
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Each pane
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={searchScope === "all"}
              onClick={() => setSearchScope("all")}
              className={cn(
                "rounded px-2 py-1 font-medium transition-colors",
                searchScope === "all"
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              All folders
            </button>
          </div>
          <div className="relative flex-1 sm:w-52 sm:flex-initial">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" && searchScope === "pane") {
                  const entries = filteredEntriesByCol[focusedCol] ?? [];
                  if (entries.length > 0) {
                    e.preventDefault();
                    selectEntryInColumn(focusedCol, entries[0], true);
                  }
                }
              }}
              placeholder={
                searchScope === "all" ? "Search all subdirectories…" : "Filter files"
              }
              aria-label="Filter files"
              className="h-8 pl-8 text-xs"
            />
          </div>
        </div>
      </div>

      {/* Desktop bulk selection toolbar when select mode is active */}
      {selectMode && (
        <div className="hidden flex-wrap items-center gap-2 border-b bg-muted/40 px-3.5 py-2 text-xs md:flex">
          <span className="font-medium text-foreground">
            {selectedList.length === 0
              ? "Select files or empty folders"
              : `${selectedList.length} selected`}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {selectedList.length === 1 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={renameMutation.isPending}
                onClick={() => requestRename(selectedList[0])}
                className="h-7 gap-1 px-2 text-xs"
              >
                <TextCursorInput className="size-3.5" /> Rename
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={selectedList.length === 0 || copyMutation.isPending}
              onClick={handleDuplicateSelected}
              className="h-7 gap-1 px-2 text-xs"
            >
              <CopyPlus className="size-3.5" /> Duplicate
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={selectedList.length === 0}
              onClick={handleCopySelected}
              className="h-7 gap-1 px-2 text-xs"
            >
              <Copy className="size-3.5" /> Copy
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={copiedPaths.length === 0 || copyMutation.isPending}
              onClick={handlePaste}
              title={`Paste into ${activeDir}`}
              className="h-7 gap-1 px-2 text-xs"
            >
              <ClipboardPaste className="size-3.5" /> Paste
              {copiedPaths.length > 0 ? ` (${copiedPaths.length})` : ""}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={selectedList.length === 0}
              onClick={() => requestDelete(selectedList)}
              className="h-7 gap-1 border-red-300 px-2 text-xs text-red-600 hover:bg-red-50 hover:text-red-700 dark:border-red-900/70 dark:text-red-400 dark:hover:bg-red-950/50 dark:hover:text-red-300"
            >
              <Trash2 className="size-3.5" /> Delete
            </Button>
          </div>
          {selectedList.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setSelectedPaths(new Set())}
              className="h-7 px-2 text-xs text-muted-foreground"
            >
              Clear
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={toggleSelectMode}
            className="ml-auto h-7 gap-1 px-2 text-xs text-muted-foreground"
          >
            <X className="size-3.5" /> Done
          </Button>
        </div>
      )}

      {uploadStatus && (
        <div
          aria-live="polite"
          className="flex items-center gap-2 border-b bg-sky-500/10 px-4 py-2 text-xs text-sky-700 dark:text-sky-300"
        >
          <Upload className="size-3.5 animate-pulse" />
          {uploadStatus}
        </div>
      )}

      {actionError && (
        <p
          role="alert"
          className="flex items-center gap-2 border-b bg-destructive/10 px-4 py-2 text-xs text-destructive"
        >
          <TriangleAlert className="size-4 shrink-0" />
          {actionError}
        </p>
      )}

      {searchScope === "all" ? (
        <div className="min-h-0 flex-1 overflow-y-auto bg-card">
          <div className="flex items-center justify-between border-b border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
            <span>
              Searching all subdirectories under <span className="font-mono text-foreground">{ROOT_DIR}</span>
            </span>
            {recursiveListing.data && (
              <span className="font-mono tabular-nums">
                {recursiveMatches.length} {recursiveMatches.length === 1 ? "result" : "results"}
              </span>
            )}
          </div>
          {recursiveListing.isLoading ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-3/4" />
            </div>
          ) : recursiveListing.error ? (
            <p role="alert" className="flex items-center gap-2 p-4 text-xs text-destructive">
              <TriangleAlert className="size-4 shrink-0" />
              {(recursiveListing.error as Error).message}
            </p>
          ) : recursiveMatches.length === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground">
              {filter.trim()
                ? `No files or folders match "${filter.trim()}".`
                : "No files found under /data."}
            </p>
          ) : (
            <ul className="divide-y divide-border/60">
              {recursiveMatches.map((entry) => {
                const relPath = entry.path.startsWith(`${ROOT_DIR}/`)
                  ? entry.path.slice(ROOT_DIR.length)
                  : entry.path;
                const nbt = !entry.is_dir && isNbtPath(entry.path);
                const isChecked = selectedPaths.has(entry.path);
                return (
                  <li
                    key={entry.path}
                    className={cn(
                      "flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-accent/50",
                      isChecked && "bg-accent/60",
                    )}
                  >
                    {selectMode && (
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={isChecked}
                        aria-label={`Select ${entry.name}`}
                        onClick={() => toggleSelectedPath(entry.path)}
                        className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                      >
                        {isChecked ? (
                          <span className="inline-flex size-4 items-center justify-center rounded bg-primary text-primary-foreground">
                            <Check className="size-3" />
                          </span>
                        ) : (
                          <Square className="size-4" />
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        if (selectMode) {
                          toggleSelectedPath(entry.path);
                          return;
                        }
                        if (entry.is_dir) {
                          jumpToDirInColumns(entry.path);
                        } else if (nbt) {
                          openFileWithMode(entry.path, "edit");
                        } else {
                          openFileWithMode(entry.path, "view");
                        }
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      <EntryIcon entry={entry} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-medium text-foreground">
                          {entry.name}
                        </div>
                        <div className="truncate font-mono text-[11px] text-muted-foreground">
                          {relPath}
                        </div>
                      </div>
                    </button>
                    <span className="hidden shrink-0 font-mono text-[11px] text-muted-foreground sm:inline">
                      {entry.is_dir
                        ? "Directory"
                        : `${typeLabel(entry.path, false)} · ${formatBytes(entry.size_bytes)}`}
                    </span>
                    {!entry.is_dir && (
                      <div className="flex shrink-0 items-center gap-1">
                        {nbt ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-xs"
                            onClick={() => openFileWithMode(entry.path, "edit")}
                          >
                            <Play className="size-3" /> NBT
                          </Button>
                        ) : (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-7 px-2 text-xs"
                              onClick={() => openFileWithMode(entry.path, "view")}
                            >
                              <Eye className="size-3" /> View
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-xs"
                              onClick={() => openFileWithMode(entry.path, "edit")}
                            >
                              <Pencil className="size-3" /> Edit
                            </Button>
                          </>
                        )}
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-7 text-muted-foreground hover:text-foreground"
                          title={`Download ${entry.name}`}
                          aria-label={`Download ${entry.name}`}
                          onClick={() => void handleDownloadPath(entry.path)}
                        >
                          <Download className="size-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-7 text-red-600 hover:bg-red-50 hover:text-red-700 dark:text-red-400 dark:hover:bg-red-950/50 dark:hover:text-red-300"
                          title={`Delete ${entry.name}`}
                          aria-label={`Delete ${entry.name}`}
                          onClick={() => requestDelete(entry.path)}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : (
      /* Horizontal Miller columns container (single pane on mobile, multi-column on md+) */
      <div
        ref={columnsRef}
        onKeyDown={handleBrowserKeyDown}
        className="miller-scroll flex min-h-0 flex-1 flex-row overflow-x-hidden overflow-y-hidden bg-muted/25 md:overflow-x-scroll"
      >
        {openDirs.map((dirPath, idx) => {
          const query = columnQueries[idx];
          const entries = filteredEntriesByCol[idx] ?? [];
          const headerTitle = idx === 0 ? "Files" : `/${baseName(dirPath)}`;
          const columnDropActive = dropTarget === `col:${dirPath}`;
          const colWidth = colWidths[String(idx)] ?? DEFAULT_COL_WIDTH;
          const activeChildPath = openDirs[idx + 1] ?? null;
          const isFocusedColumn = focusedCol === idx;
          const isMobileActive = !selectedFile && idx === openDirs.length - 1;

          return (
            <section
              key={`${idx}:${dirPath}`}
              ref={(el) => {
                if (el) colContainerRefs.current.set(idx, el);
                else colContainerRefs.current.delete(idx);
              }}
              tabIndex={-1}
              aria-label={`Directory ${dirPath}`}
              style={{ "--col-w": `${colWidth}px` } as React.CSSProperties}
              onClick={() => setFocusedCol(idx)}
              className={cn(
                "relative h-full w-full shrink-0 flex-col bg-card transition-colors focus:outline-none md:w-[var(--col-w)] md:border-r md:border-border",
                isMobileActive ? "flex" : "hidden md:flex",
                columnDropActive &&
                  "bg-amber-50/70 ring-2 ring-inset ring-amber-400 dark:bg-amber-950/35",
                uploadDropDir === `col:${dirPath}` &&
                  "bg-sky-50/70 ring-2 ring-inset ring-sky-400 dark:bg-sky-950/35",
              )}
              onDragOver={(e) => {
                if (isExternalFileDrag(e)) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "copy";
                  setUploadDropDir(`col:${dirPath}`);
                  return;
                }
                if (canDropOn(dragFrom, dirPath)) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  setDropTarget(`col:${dirPath}`);
                }
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  if (dropTarget === `col:${dirPath}`) setDropTarget(null);
                  if (uploadDropDir === `col:${dirPath}`) setUploadDropDir(null);
                }
              }}
              onDrop={(e) => {
                if (isExternalFileDrag(e)) {
                  e.preventDefault();
                  setUploadDropDir(null);
                  if (e.dataTransfer.files.length > 0) {
                    void uploadFilesToDir(e.dataTransfer.files, dirPath);
                  }
                  return;
                }
                e.preventDefault();
                if (canDropOn(dragFrom, dirPath)) dropOnDir(dirPath);
              }}
            >
              {/* Column header: "Files", "/config", "/fabrication", etc. (with Back button on mobile) */}
              <div
                className={cn(
                  "flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-3.5 transition-colors",
                  isFocusedColumn ? "bg-muted/80" : "bg-muted/40",
                )}
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  {idx > 0 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 shrink-0 gap-1 px-1.5 text-xs md:hidden"
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpenDirs((prev) => prev.slice(0, idx));
                        setFocusedCol(Math.max(0, idx - 1));
                      }}
                    >
                      <ArrowLeft className="size-3.5" /> Back
                    </Button>
                  )}
                  <h2
                    className="min-w-0 truncate text-[15px] font-semibold tracking-tight text-foreground"
                    title={dirPath}
                  >
                    {headerTitle}
                  </h2>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {idx > 0 && query?.data && query.data.length === 0 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-7 text-red-600 hover:bg-red-50 hover:text-red-700 dark:text-red-400 dark:hover:bg-red-950/50 dark:hover:text-red-300"
                      title={`Delete empty folder ${baseName(dirPath)}`}
                      aria-label={`Delete empty folder ${baseName(dirPath)}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        requestDelete(dirPath);
                      }}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  )}
                  {query?.data && (
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {entries.length}
                    </span>
                  )}
                </div>
              </div>

              {/* Scrollable entry list */}
              <div className="min-h-0 flex-1 overflow-y-auto">
                {query?.isLoading ? (
                  <div className="space-y-2 p-3">
                    <Skeleton className="h-9 w-full" />
                    <Skeleton className="h-9 w-full" />
                    <Skeleton className="h-9 w-4/5" />
                  </div>
                ) : query?.error ? (
                  <p role="alert" className="flex items-start gap-2 p-3.5 text-xs text-destructive">
                    <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                    <span>{(query.error as Error).message}</span>
                  </p>
                ) : entries.length === 0 ? (
                  <p className="p-4 text-xs text-muted-foreground">
                    {filter ? "No matching items." : "Empty directory."}
                  </p>
                ) : (
                  <ul className="divide-y divide-border/50 py-1">
                    {entries.map((entry) => {
                      const isSelected = entry.is_dir
                        ? activeChildPath === entry.path
                        : selectedFile?.path === entry.path;
                      const isFolderDrop = entry.is_dir && dropTarget === `entry:${entry.path}`;
                      const isFolderUploadDrop =
                        entry.is_dir && uploadDropDir === `entry:${entry.path}`;
                      const isChecked = selectedPaths.has(entry.path);

                      return (
                        <li key={entry.path} className="px-1.5 py-0.5">
                          <button
                            ref={(el) => {
                              if (el) itemButtonRefs.current.set(entry.path, el);
                              else itemButtonRefs.current.delete(entry.path);
                            }}
                            type="button"
                            draggable={!selectMode}
                            onFocus={() => setFocusedCol(idx)}
                            onDragStart={(e) => {
                              e.dataTransfer.effectAllowed = "move";
                              e.dataTransfer.setData("text/plain", entry.path);
                              setDragFrom(entry.path);
                              setActionError(null);
                            }}
                            onDragEnd={() => {
                              setDragFrom(null);
                              setDropTarget(null);
                            }}
                            onDragOver={(e) => {
                              if (entry.is_dir && isExternalFileDrag(e)) {
                                e.preventDefault();
                                e.stopPropagation();
                                e.dataTransfer.dropEffect = "copy";
                                setUploadDropDir(`entry:${entry.path}`);
                                return;
                              }
                              if (entry.is_dir && canDropOn(dragFrom, entry.path)) {
                                e.preventDefault();
                                e.stopPropagation();
                                e.dataTransfer.dropEffect = "move";
                                setDropTarget(`entry:${entry.path}`);
                              }
                            }}
                            onDragLeave={(e) => {
                              e.stopPropagation();
                              if (dropTarget === `entry:${entry.path}`) setDropTarget(null);
                              if (uploadDropDir === `entry:${entry.path}`) setUploadDropDir(null);
                            }}
                            onDrop={(e) => {
                              if (entry.is_dir && isExternalFileDrag(e)) {
                                e.preventDefault();
                                e.stopPropagation();
                                setUploadDropDir(null);
                                if (e.dataTransfer.files.length > 0) {
                                  void uploadFilesToDir(e.dataTransfer.files, entry.path);
                                }
                                return;
                              }
                              if (entry.is_dir && canDropOn(dragFrom, entry.path)) {
                                e.preventDefault();
                                e.stopPropagation();
                                dropOnDir(entry.path);
                              }
                            }}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (selectMode) {
                                setFocusedCol(idx);
                                toggleSelectedPath(entry.path);
                                return;
                              }
                              selectEntryInColumn(idx, entry, false);
                            }}
                            onDoubleClick={() => {
                              if (selectMode) {
                                if (entry.is_dir) selectEntryInColumn(idx, entry, false);
                                return;
                              }
                              if (!entry.is_dir) openFileWithMode(entry.path, "edit");
                            }}
                            className={cn(
                              "group flex w-full items-center gap-2.5 rounded-md border px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                              isChecked
                                ? "border-primary/40 bg-accent text-foreground shadow-xs"
                                : isSelected
                                  ? "border-border bg-accent text-foreground shadow-xs"
                                  : "border-transparent text-foreground/90 hover:bg-accent/60",
                              isFolderDrop &&
                                "border-amber-500 bg-amber-100/90 text-amber-950 ring-1 ring-amber-400 dark:bg-amber-950/60 dark:text-amber-100",
                              isFolderUploadDrop &&
                                "border-sky-500 bg-sky-100/90 text-sky-950 ring-1 ring-sky-400 dark:bg-sky-950/60 dark:text-sky-100",
                              dragFrom === entry.path && "opacity-45",
                            )}
                            title={
                              selectMode
                                ? `${entry.path} — click to toggle selection${entry.is_dir ? ", double-click to open folder" : ""}`
                                : entry.is_dir
                                  ? `${entry.path} — click to browse, drop files here to move or upload`
                                  : `${entry.path} — click to inspect, double-click to open`
                            }
                          >
                            {selectMode && (
                              <span
                                aria-hidden
                                className={cn(
                                  "inline-flex size-4 shrink-0 items-center justify-center rounded border transition-colors",
                                  isChecked
                                    ? "border-primary bg-primary text-primary-foreground"
                                    : "border-muted-foreground/50 bg-background",
                                )}
                              >
                                {isChecked && <Check className="size-3" />}
                              </span>
                            )}
                            <EntryIcon entry={entry} />
                            <div className="min-w-0 flex-1">
                              <div
                                className={cn(
                                  "truncate text-[13px] leading-tight",
                                  isSelected ? "font-semibold" : "font-medium",
                                )}
                              >
                                {entry.name}
                              </div>
                              {!entry.is_dir && (
                                <div className="mt-0.5 truncate text-[11px] leading-tight text-muted-foreground">
                                  {typeLabel(entry.path, false)}
                                  {entry.size_bytes > 0 ? ` · ${formatBytes(entry.size_bytes)}` : ""}
                                </div>
                              )}
                            </div>
                            {entry.is_dir && (
                              <ChevronRight
                                className={cn(
                                  "size-4 shrink-0 transition-transform",
                                  isSelected
                                    ? "text-foreground"
                                    : "text-muted-foreground group-hover:text-foreground",
                                )}
                              />
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              {/* Resizable divider handle on the right edge of every column */}
              <ColumnResizeHandle
                currentWidth={colWidth}
                label={`Resize ${headerTitle} column`}
                onResize={(w) => setColWidths((prev) => ({ ...prev, [String(idx)]: w }))}
                onReset={() =>
                  setColWidths((prev) => {
                    const next = { ...prev };
                    delete next[String(idx)];
                    return next;
                  })
                }
              />
            </section>
          );
        })}

        {/* Resizable file preview column when a file is selected (full-width single pane on mobile with Back button) */}
        {selectedFile ? (
          <section
            aria-label={`File details for ${selectedFile.name}`}
            style={{ "--col-w": `${previewWidth}px` } as React.CSSProperties}
            className="relative flex h-full w-full shrink-0 flex-col bg-card md:w-[var(--col-w)] md:border-r md:border-border"
          >
            <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-border bg-muted/40 px-3.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 shrink-0 gap-1 px-1.5 text-xs md:hidden"
                onClick={() => setSelectedFile(null)}
              >
                <ArrowLeft className="size-3.5" /> Back
              </Button>
              <h2 className="min-w-0 truncate text-sm font-semibold text-foreground">
                {selectedFile.name}
              </h2>
            </div>
            <div className="flex flex-1 flex-col items-center justify-center gap-4 overflow-y-auto p-6 text-center">
              <EntryIcon entry={selectedFile} className="size-12" />
              <div className="space-y-1">
                <p className="break-all font-mono text-sm font-semibold text-foreground">
                  {selectedFile.name}
                </p>
                <p className="text-xs text-muted-foreground">
                  {typeLabel(selectedFile.path, false)} · {formatBytes(selectedFile.size_bytes)}
                </p>
                <p className="text-xs text-muted-foreground">
                  Modified {formatModified(selectedFile.modified_epoch)}
                </p>
                <p className="pt-1 break-all font-mono text-[11px] text-muted-foreground/80">
                  {selectedFile.path}
                </p>
              </div>
              <div className="flex w-full max-w-[220px] flex-col gap-2">
                {isNbtPath(selectedFile.path) ? (
                  <>
                    <Button
                      size="sm"
                      className="w-full"
                      onClick={() => openFileWithMode(selectedFile.path, "edit")}
                    >
                      <Play /> Open in NBT Editor
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="w-full"
                      onClick={() => openFileWithMode(selectedFile.path, "edit", true)}
                    >
                      <Pencil /> Edit as text
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      size="sm"
                      className="w-full"
                      onClick={() => openFileWithMode(selectedFile.path, "view")}
                    >
                      <Eye /> View
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="w-full"
                      onClick={() =>
                        openFileWithMode(
                          selectedFile.path,
                          "edit",
                          !isKnownTextPath(selectedFile.path),
                        )
                      }
                    >
                      <Pencil />{" "}
                      {isKnownTextPath(selectedFile.path) ? "Edit" : "Edit as text"}
                    </Button>
                  </>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="w-full"
                  onClick={() => requestRename(selectedFile.path)}
                >
                  <TextCursorInput /> Rename
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="w-full"
                  onClick={() => void handleDownloadPath(selectedFile.path)}
                >
                  <Download /> Download
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => requestDelete(selectedFile.path)}
                  className="w-full border-red-300 text-red-600 hover:bg-red-50 hover:text-red-700 dark:border-red-900/70 dark:text-red-400 dark:hover:bg-red-950/50 dark:hover:text-red-300"
                >
                  <Trash2 /> Delete
                </Button>
              </div>
            </div>
            <ColumnResizeHandle
              currentWidth={previewWidth}
              label="Resize file preview column"
              onResize={(w) => setColWidths((prev) => ({ ...prev, __preview__: w }))}
              onReset={() =>
                setColWidths((prev) => {
                  const next = { ...prev };
                  delete next["__preview__"];
                  return next;
                })
              }
            />
          </section>
        ) : (
          openDirs.length === 1 && (
            <div className="hidden min-w-[260px] flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-sm text-muted-foreground md:flex">
              <FolderOpen className="size-8 text-muted-foreground/40" />
              <p>Select a folder to open the next column, or select a file to inspect it.</p>
              <p className="text-xs">
                Use ↑/↓ to move, Tab / Shift+Tab (or ←/→) to enter/leave folders, Enter or
                double-click to open files, and drag column dividers to resize.
              </p>
            </div>
          )
        )}
      </div>
      )}
      {deleteDialog}
      {renameDialog}
      {newFolderDialog}
    </div>
  );
}

function BinaryFileView({
  file,
  onBack,
  onEditAsText,
  onRename,
  onDownload,
  onDelete,
}: {
  file: FileContent;
  onBack: () => void;
  onEditAsText?: () => void;
  onRename?: () => void;
  onDownload?: () => void;
  onDelete?: () => void;
}) {
  const tooLargeForText = file.size_bytes > 1_048_576;
  const rows: Array<[string, string]> = [
    ["Type", typeLabel(file.path, false)],
    ["Size", formatBytes(file.size_bytes)],
    ["Modified", formatModified(file.modified_epoch)],
    ["Path", file.path],
  ];
  return (
    <div className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
        <Button variant="outline" size="sm" onClick={onBack}>
          <ArrowLeft /> Back to Files
        </Button>
        <span className="min-w-0 flex-1 truncate font-mono text-sm font-medium">
          {baseName(file.path)}
        </span>
        {onEditAsText && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={tooLargeForText}
            title={
              tooLargeForText
                ? "File exceeds 1 MiB text editor limit"
                : "Open this file in the plain text editor"
            }
            onClick={onEditAsText}
            className="shrink-0"
          >
            <Pencil /> Edit as text
          </Button>
        )}
        {onRename && (
          <Button type="button" variant="outline" size="sm" onClick={onRename} className="shrink-0">
            <TextCursorInput /> Rename
          </Button>
        )}
        {onDownload && (
          <Button type="button" variant="outline" size="sm" onClick={onDownload} className="shrink-0">
            <Download /> Download
          </Button>
        )}
        {onDelete && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onDelete}
            className="shrink-0 border-red-300 text-red-600 hover:bg-red-50 hover:text-red-700 dark:border-red-900/70 dark:text-red-400 dark:hover:bg-red-950/50 dark:hover:text-red-300"
          >
            <Trash2 /> Delete
          </Button>
        )}
      </div>
      <div className="flex flex-col items-center gap-3 p-10 text-center">
        <FileArchive className="size-12 text-muted-foreground/40" />
        <p className="text-sm font-medium text-foreground">Binary or unrecognized file — no automatic preview.</p>
        <p className="max-w-md text-xs leading-5 text-muted-foreground">
          {tooLargeForText
            ? "This file is larger than 1 MiB, so it cannot be opened in the text editor. You can still download it."
            : "If this file actually contains plain text, you can force-open it in the text editor."}
        </p>
        {onEditAsText && !tooLargeForText && (
          <Button type="button" variant="outline" size="sm" onClick={onEditAsText}>
            <Pencil /> Edit as text
          </Button>
        )}
      </div>
      <dl className="mx-auto w-full max-w-md space-y-2 px-6 pb-8">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-4 text-sm">
            <dt className="shrink-0 text-muted-foreground">{label}</dt>
            <dd className="break-all text-right font-mono text-[13px]">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
