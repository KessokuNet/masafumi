import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  ArrowDownToLine,
  Eraser,
  ExternalLink,
  Pause,
  Play,
  SendHorizontal,
  Terminal,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api, subscribeLogs, type LogLine } from "@/lib/api";
import { stripAnsi } from "@/lib/format";
import { cn } from "@/lib/utils";

type ExecMode = "console" | "shell";
type WsState = "connecting" | "open" | "closed";

const MAX_LINES = 1000;
const QUICK_COMMANDS = ["list", "tps", "help"];

export function ConsolePanel({
  containerId,
  containerName,
  running,
  onOpenPopup,
}: {
  containerId: string | null;
  containerName: string | undefined;
  running: boolean;
  onOpenPopup?: () => void;
}) {
  const [lines, setLines] = useState<LogLine[]>([]);
  const [wsState, setWsState] = useState<WsState>("closed");
  const [paused, setPaused] = useState(false);
  const [filter, setFilter] = useState("");
  const [autoscroll, setAutoscroll] = useState(true);
  const [command, setCommand] = useState("");
  const [mode, setMode] = useState<ExecMode>("console");

  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const pausedRef = useRef(false);
  pausedRef.current = paused;

  useEffect(() => {
    setLines([]);
    setFilter("");
    if (!containerId) {
      setWsState("closed");
      return;
    }
    setWsState("connecting");
    const sub = subscribeLogs(containerId, 300, {
      onOpen: () => setWsState("open"),
      onLine: (line) => {
        if (pausedRef.current) return;
        setLines((prev) => [...prev.slice(-(MAX_LINES - 1)), line]);
      },
      onClose: () => setWsState("closed"),
    });
    return () => sub.close();
  }, [containerId]);

  const visible = filter
    ? lines.filter((l) => stripAnsi(l.line).toLowerCase().includes(filter.toLowerCase()))
    : lines;

  useEffect(() => {
    if (!autoscroll) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [visible.length, autoscroll]);

  const appendResult = (result: { output: string }) => {
    const outputLines = result.output.split("\n").filter(Boolean);
    setLines((prev) => [
      ...prev.slice(-(MAX_LINES - 1 - outputLines.length)),
      ...outputLines.map((line) => ({ stream: "stdout", line })),
    ]);
  };
  const appendError = (kind: string) => (err: Error) => {
    setLines((prev) => [
      ...prev.slice(-(MAX_LINES - 2)),
      { stream: "stderr", line: `${kind} failed: ${err.message}` },
    ]);
  };

  const execMutation = useMutation({
    mutationFn: (cmd: string[]) => {
      if (!containerId) throw new Error("no container selected");
      return api.exec(containerId, cmd);
    },
  });

  // Console mode goes through the backend's RCON client, not
  // `mc-send-to-console` (which needs the container's console pipe).
  const consoleMutation = useMutation({
    mutationFn: (command: string) => {
      if (!containerId) throw new Error("no container selected");
      return api.console(containerId, command);
    },
  });

  const sending = execMutation.isPending || consoleMutation.isPending;

  const sendCommand = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || !containerId || sending) return;
    setLines((prev) => [...prev.slice(-(MAX_LINES - 1)), { stream: "console", line: `> ${trimmed}` }]);
    if (mode === "console") {
      consoleMutation.mutate(trimmed, { onSuccess: appendResult, onError: appendError("console") });
    } else {
      execMutation.mutate(["sh", "-c", trimmed], { onSuccess: appendResult, onError: appendError("exec") });
    }
  };

  const wsDot =
    wsState === "open"
      ? "bg-emerald-400"
      : wsState === "connecting"
        ? "animate-pulse bg-amber-400"
        : "bg-zinc-500";
  const wsLabel = wsState === "open" ? "live" : wsState === "connecting" ? "connecting…" : "disconnected";

  const iconBtn =
    "text-zinc-300 hover:bg-white/10 hover:text-white disabled:text-zinc-600";

  return (
    <Card className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border-zinc-800 bg-[#17171a] text-zinc-100 shadow-sm">
      {/* Terminal header */}
      <div className="flex flex-wrap items-center gap-2 border-b border-white/10 bg-white/[0.03] px-3 py-2">
        <span className="flex items-center gap-2 text-[13px] font-medium">
          <Terminal className="size-4 text-zinc-400" />
          Console
          {containerName && (
            <span className="font-mono text-xs font-normal text-zinc-500">{containerName}</span>
          )}
        </span>
        <span className="flex items-center gap-1.5 text-[11px] text-zinc-400">
          <span aria-hidden className={cn("size-1.5 rounded-full", wsDot)} />
          {wsLabel}
          {paused && " · paused"}
        </span>
        <span className="text-[11px] tabular-nums text-zinc-500">
          {visible.length}
          {filter ? ` of ${lines.length}` : ""} lines
        </span>
        <Input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter…"
          aria-label="Filter log lines"
          className="h-7 w-36 border-white/10 bg-white/5 px-2 font-mono text-xs text-zinc-200 shadow-none placeholder:text-zinc-500 focus-visible:ring-white/25"
        />
        <span className="ml-auto flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon"
            className={cn("size-7", iconBtn)}
            title={autoscroll ? "Autoscroll on" : "Autoscroll off"}
            aria-pressed={autoscroll}
            onClick={() => setAutoscroll((v) => !v)}
          >
            <ArrowDownToLine className="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className={cn("size-7", iconBtn)}
            title={paused ? "Resume" : "Pause"}
            aria-pressed={paused}
            onClick={() => setPaused((v) => !v)}
          >
            {paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className={cn("size-7", iconBtn)}
            title="Clear"
            onClick={() => setLines([])}
          >
            <Eraser className="size-3.5" />
          </Button>
          {onOpenPopup && (
            <Button
              variant="ghost"
              size="sm"
              className={cn("ml-1 h-7 gap-1.5 border border-white/15 text-xs", iconBtn)}
              onClick={onOpenPopup}
              title="Open the console in a floating popup window"
            >
              <ExternalLink className="size-3.5" /> Open in popup
            </Button>
          )}
        </span>
      </div>

      {/* Log stream */}
      <div
        ref={scrollRef}
        className="console-scroll min-h-0 flex-1 overflow-y-auto px-3 py-2 font-mono text-xs leading-5"
        aria-live="off"
      >
        {visible.length === 0 ? (
          <p className="text-zinc-500">
            {containerId ? "Waiting for log lines…" : "Select a container to see its logs."}
          </p>
        ) : (
          visible.map((line, i) => (
            <div key={i} className="whitespace-pre-wrap break-words">
              <span
                className={cn(
                  line.stream === "stderr" && "text-red-300",
                  line.stream === "console" && "text-amber-300",
                  line.stream !== "stderr" && line.stream !== "console" && "text-zinc-200",
                )}
              >
                {stripAnsi(line.line).replace(/\n$/, "")}
              </span>
            </div>
          ))
        )}
      </div>

      {/* Quick commands + input, pinned to the bottom like the sketch */}
      <div className="border-t border-white/10 bg-black/30">
        {running && (
          <div className="flex flex-wrap items-center gap-1.5 px-3 pt-2 text-[11px] text-zinc-500">
            <span>Quick:</span>
            {QUICK_COMMANDS.map((cmd) => (
              <Button
                key={cmd}
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 border border-white/10 bg-white/5 px-2 font-mono text-[11px] text-zinc-300 hover:bg-white/10 hover:text-zinc-100"
                disabled={sending}
                onClick={() => {
                  sendCommand(cmd);
                  requestAnimationFrame(() => inputRef.current?.focus());
                }}
              >
                {cmd}
              </Button>
            ))}
          </div>
        )}
        <form
          className="flex items-center gap-2 px-3 py-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!running || sending || !command.trim()) {
              inputRef.current?.focus();
              return;
            }
            sendCommand(command);
            setCommand("");
            requestAnimationFrame(() => inputRef.current?.focus());
          }}
        >
          <span aria-hidden className="font-mono text-sm text-zinc-500">
            &gt;
          </span>
          <Input
            ref={inputRef}
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder={
              running
                ? mode === "console"
                  ? "command here — e.g. say hello, /op steve"
                  : "Run a shell command in the container…"
                : "Start the container to send commands"
            }
            disabled={!running}
            aria-label="Command to send to the container"
            className="h-9 min-w-0 flex-1 border-0 bg-transparent px-0 font-mono text-sm text-zinc-100 shadow-none placeholder:text-zinc-600 focus-visible:ring-0 disabled:text-zinc-600"
          />
          <div
            className="flex shrink-0 rounded-md border border-white/15"
            role="group"
            aria-label="Execution mode"
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={cn(
                "relative h-7 rounded-none rounded-l-[5px] px-2 text-[11px] text-zinc-400 hover:text-zinc-200 focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring",
                mode === "console" && "bg-white/10 text-white hover:bg-white/10",
              )}
              aria-pressed={mode === "console"}
              onClick={() => setMode("console")}
              title="Send to the server console via RCON (backend)"
            >
              Console
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={cn(
                "relative h-7 rounded-none rounded-r-[5px] border-l border-white/15 px-2 text-[11px] text-zinc-400 hover:text-zinc-200 focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring",
                mode === "shell" && "bg-white/10 text-white hover:bg-white/10",
              )}
              aria-pressed={mode === "shell"}
              onClick={() => setMode("shell")}
              title="Run with sh -c inside the container"
            >
              Shell
            </Button>
          </div>
          <Button
            type="submit"
            size="sm"
            disabled={!running || !command.trim() || sending}
            className="shrink-0 bg-zinc-100 text-zinc-900 hover:bg-white"
            aria-label="Send command"
          >
            <SendHorizontal />
            <span className="hidden sm:inline">Send</span>
          </Button>
        </form>
      </div>
    </Card>
  );
}
