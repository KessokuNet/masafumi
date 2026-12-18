import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Clock, Cpu, HeartPulse, MemoryStick, OctagonX, Play, RotateCw, Square } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { StateBadge } from "@/components/state-badge";
import { api, type ContainerDetail, type ContainerSummary, type Stats } from "@/lib/api";
import { formatBytes, formatUptime } from "@/lib/format";
import { cn } from "@/lib/utils";

type Action = "start" | "stop" | "restart" | "kill";

function StatBar({ label, icon, display, percent }: { label: string; icon: React.ReactNode; display: string; percent: number }) {
  return (
    <div>
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          {icon}
          {label}
        </span>
        <span className="font-mono tabular-nums text-foreground">{display}</span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
        <div
          className="h-full rounded-full bg-primary transition-[width] duration-500"
          style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
        />
      </div>
    </div>
  );
}

export function LifecycleButtons({
  id,
  running,
  layout = "stack",
}: {
  id: string | undefined;
  running: boolean;
  layout?: "stack" | "grid";
}) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState<Action | null>(null);

  const mutation = useMutation({
    mutationFn: (action: Action) => {
      if (!id) throw new Error("no container selected");
      return api[action](id);
    },
    onSuccess: () => {
      setConfirming(null);
      void queryClient.invalidateQueries();
    },
  });

  const act = (action: Action) => mutation.mutate(action);
  const busy = mutation.isPending;

  if (layout === "grid") {
    return (
      <div className="space-y-2">
        <div className="grid grid-cols-2 gap-2">
          <Button onClick={() => act("start")} disabled={!id || running || busy} className="w-full justify-start">
            <Play /> Start
          </Button>
          <Button
            variant="outline"
            onClick={() => setConfirming(confirming === "stop" ? null : "stop")}
            disabled={!id || !running || busy}
            className="w-full justify-start bg-card"
          >
            <Square /> Stop
          </Button>
          <Button
            variant="outline"
            onClick={() => act("restart")}
            disabled={!id || !running || busy}
            className="w-full justify-start bg-card"
          >
            <RotateCw /> Restart
          </Button>
          <Button
            variant="outline"
            onClick={() => setConfirming(confirming === "kill" ? null : "kill")}
            disabled={!id || !running || busy}
            className="w-full justify-start border-red-300 bg-card text-red-600 hover:bg-red-50 hover:text-red-700 dark:border-red-900/70 dark:text-red-400 dark:hover:bg-red-950/50 dark:hover:text-red-300"
          >
            <OctagonX /> Kill
          </Button>
        </div>

        {confirming === "stop" && (
          <div className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-card p-2 shadow-sm">
            <Button variant="secondary" size="sm" onClick={() => setConfirming(null)} disabled={busy}>
              Keep running
            </Button>
            <Button variant="destructive" size="sm" onClick={() => act("stop")} disabled={busy}>
              Confirm stop
            </Button>
          </div>
        )}

        {confirming === "kill" && (
          <div className="grid grid-cols-2 gap-2 rounded-lg border border-red-200 bg-red-50/70 p-2 shadow-sm dark:border-red-900/60 dark:bg-red-950/40">
            <Button variant="secondary" size="sm" onClick={() => setConfirming(null)} disabled={busy}>
              Don&apos;t kill
            </Button>
            <Button variant="destructive" size="sm" onClick={() => act("kill")} disabled={busy}>
              Confirm kill
            </Button>
          </div>
        )}

        {mutation.isError && (
          <p role="alert" className="text-xs text-destructive">
            {(mutation.error as Error).message}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-col gap-2">
        <Button onClick={() => act("start")} disabled={!id || running || busy} className="w-full justify-start">
          <Play /> Start
        </Button>
        {confirming === "stop" ? (
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" size="sm" onClick={() => setConfirming(null)} disabled={busy}>
              Keep running
            </Button>
            <Button variant="destructive" size="sm" onClick={() => act("stop")} disabled={busy}>
              Confirm stop
            </Button>
          </div>
        ) : (
          <Button variant="outline" onClick={() => setConfirming("stop")} disabled={!id || !running || busy} className="w-full justify-start">
            <Square /> Stop
          </Button>
        )}
        <Button variant="outline" onClick={() => act("restart")} disabled={!id || !running || busy} className="w-full justify-start">
          <RotateCw /> Restart
        </Button>
        {confirming === "kill" ? (
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" size="sm" onClick={() => setConfirming(null)} disabled={busy}>
              Don&apos;t kill
            </Button>
            <Button variant="destructive" size="sm" onClick={() => act("kill")} disabled={busy}>
              Confirm kill
            </Button>
          </div>
        ) : (
          <Button
            variant="outline"
            onClick={() => setConfirming("kill")}
            disabled={!id || !running || busy}
            className="w-full justify-start border-red-300 text-red-600 hover:bg-red-50 hover:text-red-700 dark:border-red-900/70 dark:text-red-400 dark:hover:bg-red-950/50 dark:hover:text-red-300"
          >
            <OctagonX /> Kill
          </Button>
        )}
      </div>
      {mutation.isError && (
        <p role="alert" className="text-xs text-destructive">
          {(mutation.error as Error).message}
        </p>
      )}
    </div>
  );
}

export function StatusPanel({
  detail,
  summary,
  stats,
  loading,
  hideActionsBelowLg = false,
}: {
  detail: ContainerDetail | null | undefined;
  summary: ContainerSummary | undefined;
  stats: Stats | undefined;
  loading: boolean;
  hideActionsBelowLg?: boolean;
}) {
  const [now, setNow] = useState(() => new Date());

  const running = detail?.running ?? summary?.state === "running";
  const id = detail?.id ?? summary?.id;

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, [running]);

  const state = detail?.status || summary?.state || "";

  if (loading && !detail && !summary) {
    return (
      <Card>
        <CardContent className="space-y-3 p-6">
          <Skeleton className="h-6 w-32" />
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-9 w-full" />
        </CardContent>
      </Card>
    );
  }

  if (!detail && !summary) {
    return (
      <Card>
        <CardContent className="p-6 text-sm text-muted-foreground">
          No container selected. Start a Minecraft container with Docker or Podman and it will
          appear here.
        </CardContent>
      </Card>
    );
  }

  const name = detail?.name || summary?.name;
  const image = detail?.image || summary?.image;
  const health = detail?.health ?? summary?.health;
  const ports = summary?.ports ?? [];
  const uptime = running && detail?.started_at ? formatUptime(detail.started_at, now) : null;

  return (
    <Card>
      <CardHeader className="pb-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <CardTitle className="text-base">{name}</CardTitle>
            <p className="mt-1 break-all font-mono text-xs text-muted-foreground">{image}</p>
          </div>
          <StateBadge state={state} />
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span className="font-mono">{detail?.short_id || summary?.short_id}</span>
          {uptime && (
            <span className="inline-flex items-center gap-1">
              <Clock className="size-3.5" /> Up {uptime}
            </span>
          )}
          {health && (
            <span className="inline-flex items-center gap-1">
              <HeartPulse className="size-3.5" /> {health}
            </span>
          )}
          {summary?.is_minecraft && <Badge variant="success">Minecraft server</Badge>}
          {(detail?.is_sidecar || summary?.is_sidecar) && (
            <Badge variant="outline">Sidecar</Badge>
          )}
          {(detail?.compose_service || summary?.compose_service) && (
            <Badge variant="outline" className="font-mono text-[11px]">
              {detail?.compose_project || summary?.compose_project
                ? `${detail?.compose_project || summary?.compose_project}/`
                : ""}
              {detail?.compose_service || summary?.compose_service}
            </Badge>
          )}
          {ports.length > 0 && (
            <span className="font-mono">
              {ports
                .map((p) => `${p.host_port ?? "?"}→${p.container_port}/${p.protocol}`)
                .join("  ")}
            </span>
          )}
        </div>
        {(summary?.status || detail?.oom_killed) && (
          <p className="text-xs text-muted-foreground">
            {summary?.status}
            {detail?.oom_killed ? " · OOM killed" : ""}
          </p>
        )}

        <div className={cn(hideActionsBelowLg && "hidden lg:block")}>
          <LifecycleButtons id={id} running={!!running} layout="stack" />
        </div>

        <Separator className={cn(hideActionsBelowLg && "hidden lg:block")} />

        <div className="space-y-3">
          <StatBar
            label="CPU"
            icon={<Cpu className="size-3.5" />}
            display={stats ? `${stats.cpu_percent.toFixed(1)}%` : "—"}
            percent={stats?.cpu_percent ?? 0}
          />
          <StatBar
            label="Memory"
            icon={<MemoryStick className="size-3.5" />}
            display={
              stats
                ? `${formatBytes(stats.memory_used_bytes)} / ${formatBytes(stats.memory_limit_bytes)}`
                : "—"
            }
            percent={stats?.memory_percent ?? 0}
          />
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Processes</span>
            <span className={cn("font-mono tabular-nums text-foreground")}>{stats ? stats.pids : "—"}</span>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
