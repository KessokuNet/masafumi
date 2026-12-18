import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownToLine,
  FolderTree,
  Layers,
  Play,
  RotateCw,
  Square,
  TriangleAlert,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { StateBadge } from "@/components/state-badge";
import {
  api,
  type ComposeActionResult,
  type ComposeStatus,
} from "@/lib/api";
import { cn } from "@/lib/utils";

type StackAction = "up" | "down" | "pull" | "restart";

export function ComposePanel({
  compose,
  loading,
}: {
  compose: ComposeStatus | undefined;
  loading: boolean;
}) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmingDown, setConfirmingDown] = useState(false);
  const [result, setResult] = useState<ComposeActionResult | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const run = async (key: string, action: () => Promise<ComposeActionResult>) => {
    setBusy(key);
    setActionError(null);
    try {
      const out = await action();
      setResult(out);
    } catch (err) {
      setActionError((err as Error).message);
      setResult(null);
    } finally {
      setBusy(null);
      setConfirmingDown(false);
      void queryClient.invalidateQueries();
    }
  };

  const act = (action: StackAction, service?: string) => {
    const key = service ? `restart:${service}` : action;
    switch (action) {
      case "up":
        return run(key, () => api.composeUp());
      case "pull":
        return run(key, () => api.composePull());
      case "down":
        return run(key, () => api.composeDown(false));
      case "restart":
        return run(key, () => api.composeRestart(service));
    }
  };

  if (loading && !compose) {
    return (
      <Card>
        <CardContent className="space-y-3 p-6">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-4 w-72" />
        </CardContent>
      </Card>
    );
  }

  const configured = compose?.configured ?? false;
  const invalid = compose?.config_valid === false;
  const anyRunning = compose?.services.some((s) => s.state === "running") ?? false;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <Layers className="size-4" />
            Compose stack
          </CardTitle>
          {configured && compose?.project && (
            <Badge variant="secondary" className="font-mono text-[11px]">
              {compose.project}
            </Badge>
          )}
          {compose?.compose_version && (
            <span className="font-mono text-xs text-muted-foreground">
              docker compose {compose.compose_version}
            </span>
          )}
          <span className="ml-auto flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              onClick={() => void act("up")}
              disabled={!configured || invalid || busy !== null}
            >
              <Play /> Up
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void act("pull")}
              disabled={!configured || invalid || busy !== null}
            >
              <ArrowDownToLine /> Pull
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void act("restart")}
              disabled={!configured || invalid || busy !== null || !anyRunning}
            >
              <RotateCw /> Restart stack
            </Button>
            {confirmingDown ? (
              <>
                <Button size="sm" variant="secondary" onClick={() => setConfirmingDown(false)} disabled={busy !== null}>
                  Keep running
                </Button>
                <Button size="sm" variant="destructive" onClick={() => void act("down")} disabled={busy !== null}>
                  Confirm down
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setConfirmingDown(true)}
                disabled={!configured || busy !== null || !anyRunning}
              >
                <Square /> Down
              </Button>
            )}
          </span>
        </div>
        {configured ? (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-1 text-xs text-muted-foreground">
            <FolderTree className="size-3.5" />
            <span className="break-all font-mono">
              {compose?.dir}
              {compose?.compose_file ? `/${compose.compose_file}` : ""}
            </span>
            {compose?.docker_host && (
              <span className="font-mono">DOCKER_HOST={compose.docker_host}</span>
            )}
            <span>Volumes and the data directory are kept on down.</span>
          </p>
        ) : (
          <p className="pt-1 text-xs leading-5 text-muted-foreground">
            No Compose project is configured. Point Masafumi at the directory holding{" "}
            <span className="font-mono">compose.yml</span> — for example{" "}
            <span className="font-mono">COMPOSE_DIR=/path/to/minecraft</span> with{" "}
            <span className="font-mono">OCI_SOCKET=…</span>. The stack is
            then driven with the Docker Compose CLI against your engine.
          </p>
        )}
      </CardHeader>

      <CardContent className="space-y-3">
        {invalid && compose?.error && (
          <div
            role="alert"
            className="flex gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs leading-5 text-destructive"
          >
            <TriangleAlert className="mt-0.5 size-4 shrink-0" />
            <div className="whitespace-pre-wrap break-words">
              <p className="font-medium">Compose configuration is invalid</p>
              <p className="font-mono">{compose.error}</p>
            </div>
          </div>
        )}

        {configured && compose && compose.services.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="pb-2 pr-4 font-medium">Service</th>
                  <th className="pb-2 pr-4 font-medium">Container</th>
                  <th className="pb-2 pr-4 font-medium">Image</th>
                  <th className="pb-2 pr-4 font-medium">State</th>
                  <th className="pb-2 pr-4 font-medium">Status</th>
                  <th className="pb-2 font-medium"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {compose.services.map((s) => (
                  <tr key={s.name} className="border-b border-border/60 last:border-0">
                    <td className="py-2.5 pr-4 font-mono font-medium">
                      <span className="inline-flex items-center gap-2">
                        {s.name}
                        {s.role === "server" && (
                          <Badge variant="success" className="text-[10px]">server</Badge>
                        )}
                        {s.role === "sidecar" && (
                          <Badge variant="outline" className="text-[10px]">sidecar</Badge>
                        )}
                      </span>
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-xs text-muted-foreground">
                      {s.container_name ?? "—"}
                    </td>
                    <td className="max-w-56 truncate py-2.5 pr-4 font-mono text-xs text-muted-foreground" title={s.image ?? ""}>
                      {s.image?.replace("docker.io/", "") ?? "—"}
                    </td>
                    <td className="py-2.5 pr-4">
                      <StateBadge state={s.state} />
                    </td>
                    <td className="py-2.5 pr-4 text-xs text-muted-foreground">{s.status}</td>
                    <td className="py-2.5">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-7"
                        title={`Restart ${s.name}`}
                        disabled={!configured || invalid || busy !== null || s.state !== "running"}
                        onClick={() => void act("restart", s.name)}
                      >
                        <RotateCw className={cn("size-3.5", busy === `restart:${s.name}` && "animate-spin")} />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : configured ? (
          <p className="text-sm text-muted-foreground">
            No services found in this project yet. Use <span className="font-mono">Up</span> to
            create the stack from the compose file.
          </p>
        ) : null}

        {(result || actionError) && (
          <>
            <Separator />
            <div>
              <p className="mb-1.5 text-xs text-muted-foreground">
                Last action:{" "}
                <span className="font-mono text-foreground">
                  docker compose {result?.action ?? "…"}
                </span>
                {result && (
                  <span className={cn("ml-2 font-mono", result.ok ? "text-primary" : "text-destructive")}>
                    {result.ok ? "ok" : `failed (${result.exit_code ?? "?"})`}
                  </span>
                )}
                {busy && <span className="ml-2">running {busy}…</span>}
              </p>
              {actionError && (
                <p role="alert" className="mb-1.5 text-xs text-destructive">
                  {actionError}
                </p>
              )}
              {result && (result.stdout || result.stderr) && (
                <pre className="console-scroll max-h-56 overflow-auto rounded-lg border border-border/70 bg-zinc-950 text-zinc-100 p-3 font-mono text-xs leading-5">
                  {result.stdout}
                  {result.stderr && <span className="text-red-300">{result.stderr}</span>}
                </pre>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
