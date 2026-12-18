import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, ExternalLink, FolderOpen, LayoutGrid, Moon, PackagePlus, Settings, Sun, Terminal, TriangleAlert } from "lucide-react";

import { ComposePanel } from "@/components/ComposePanel";
import { ContainersPanel } from "@/components/ContainersPanel";
import { ConsolePanel } from "@/components/ConsolePanel";
// Monaco lives in the Files view; lazy-load it so the Panel stays light.
const FilesPanel = lazy(() =>
  import("@/components/FilesPanel").then((m) => ({ default: m.FilesPanel })),
);
import { PropertiesPanel } from "@/components/PropertiesPanel";
import { SettingsPanel } from "@/components/SettingsPanel";
import { LifecycleButtons, StatusPanel } from "@/components/StatusPanel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { DEFAULT_PANEL_SETTINGS, usePanelSettings, type PanelSettings } from "@/lib/settings";
import { cn } from "@/lib/utils";

const CREATE_SNIPPET = `docker run -d --name minecraft \\
  --restart unless-stopped \\
  -e EULA=TRUE -e TYPE=PAPER -e MEMORY=2G \\
  -p 25565:25565 -p 25575:25575 \\
  -v mc-data:/data \\
  docker.io/itzg/minecraft-server:latest`;

function CreateServerHint({
  containerName,
  composeDir,
  socket,
}: {
  containerName: string;
  composeDir?: string | null;
  socket?: string | null;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  // When a Compose project is configured, the stack (not a hand-run
  // container) is the thing to bring up — via the Compose CLI pointed
  // at the engine socket.
  const snippet = composeDir
    ? `cd ${composeDir}\nDOCKER_HOST=unix://${socket ?? "/run/podman/podman.sock"} docker compose up -d`
    : CREATE_SNIPPET.replace("--name minecraft", `--name ${containerName}`);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <PackagePlus className="size-4" />
          No server container yet
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          {composeDir ? (
            <>
              Masafumi has adopted the Compose project in{" "}
              <span className="font-mono text-foreground">{composeDir}</span>, but the
              server container does not exist yet. Bring the stack up, then reload — status,
              properties, and the live console will attach to its Minecraft service.
            </>
          ) : (
            <>
              Masafumi manages the container named{" "}
              <span className="font-mono text-foreground">{containerName}</span> (the
              <span className="font-mono text-foreground">MC_CONTAINER</span> setting). Create it
              with Docker or Podman, then reload — status, properties, and the live console will attach to
              it.
            </>
          )}
        </p>
        <div className="relative">
          <pre className="console-scroll overflow-x-auto rounded-lg border border-border/70 bg-zinc-950 text-zinc-100 p-3 font-mono text-xs leading-5">{snippet}</pre>
          <Button
            variant="outline"
            size="sm"
            className="absolute right-2 top-2 h-7 gap-1.5 text-xs"
            onClick={() => {
              void navigator.clipboard?.writeText(snippet);
              setCopied(true);
            }}
          >
            {copied ? <Check /> : <Copy />}
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          Set <span className="font-mono">EULA=TRUE</span> only if you agree to the Minecraft EULA. The
          25575 port is RCON — keep it bound to localhost or protected if you enable it.
        </p>
      </CardContent>
    </Card>
  );
}

type AppView = "panel" | "files" | "settings";

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia(query).matches : true,
  );

  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    setMatches(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);

  return matches;
}

function SidebarHeading({ settings }: { settings: PanelSettings }) {
  if (settings.headingMode === "none") return null;

  if (settings.headingMode === "image") {
    if (!settings.headingImage) {
      return (
        <div className="px-2 pb-4 text-xs text-muted-foreground">
          No heading image set
        </div>
      );
    }
    return (
      <div className="px-2 pb-4">
        <img
          src={settings.headingImage}
          alt={settings.headingText || "Panel heading"}
          className="max-h-10 max-w-full object-contain"
        />
      </div>
    );
  }

  const text = settings.headingText.trim() || DEFAULT_PANEL_SETTINGS.headingText;
  if (text === DEFAULT_PANEL_SETTINGS.headingText) {
    return (
      <div className="px-2 pb-4 text-[15px] font-bold tracking-tight text-foreground">
        Masafumi <span className="text-[#b45309] dark:text-amber-400">MC</span>
      </div>
    );
  }

  return (
    <div className="break-words px-2 pb-4 text-[15px] font-bold leading-snug tracking-tight text-foreground">
      {text}
    </div>
  );
}

export default function App() {
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("container");
  });
  const [panelSettings, updatePanelSettings, isDark, settingsStatus] = usePanelSettings();
  const canFitConsole = useMediaQuery("(min-width: 640px)");
  const [view, setView] = useState<AppView>(() => {
    if (typeof window === "undefined") return "panel";
    const param = new URLSearchParams(window.location.search).get("view");
    if (param === "files" || param === "settings") return param;
    return "panel";
  });
  const popupConsole =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("popup") === "console";

  const health = useQuery({
    queryKey: ["health"],
    queryFn: api.health,
    refetchInterval: 10_000,
    retry: false,
  });
  const containers = useQuery({
    queryKey: ["containers"],
    queryFn: api.containers,
    refetchInterval: 3000,
    retry: false,
  });
  const minecraft = useQuery({
    queryKey: ["minecraft"],
    queryFn: api.minecraft,
    refetchInterval: 5000,
    retry: false,
  });
  const compose = useQuery({
    queryKey: ["compose"],
    queryFn: api.compose,
    refetchInterval: 5000,
    retry: false,
  });

  const minecraftDetail = minecraft.data?.container ?? null;
  const containerList = containers.data;

  // The console/status target: explicit selection wins, then the Minecraft
  // container (labelled server / the mc service). A sidecar (e.g. wormhole)
  // is only ever the target when the user selects it, or when it is the
  // only container there is — never as the silent default.
  const targetId = useMemo(() => {
    if (selectedId && containerList?.some((c) => c.id === selectedId)) return selectedId;
    if (minecraftDetail) return minecraftDetail.id;
    const primary =
      containerList?.find((c) => c.role === "server") ??
      containerList?.find((c) => c.is_minecraft && !c.is_sidecar);
    if (primary) return primary.id;
    return containerList?.find((c) => !c.is_sidecar)?.id ?? containerList?.[0]?.id ?? selectedId;
  }, [selectedId, containerList, minecraftDetail]);

  const targetSummary = containerList?.find((c) => c.id === targetId);
  const targetIsMinecraft = minecraftDetail?.id === targetId;

  const detail = useQuery({
    queryKey: ["container", targetId],
    queryFn: () => api.container(targetId as string),
    enabled: !!targetId && !targetIsMinecraft,
    refetchInterval: 5000,
    retry: false,
  });

  const targetRunning = targetIsMinecraft
    ? minecraftDetail?.running
    : targetSummary?.state === "running";

  const stats = useQuery({
    queryKey: ["stats", targetId],
    queryFn: () => api.stats(targetId as string),
    enabled: !!targetId && !!targetRunning,
    refetchInterval: 2000,
    retry: false,
  });

  const effectiveDetail = targetIsMinecraft ? minecraftDetail : (detail.data ?? null);
  // Files belong to the Minecraft server container specifically.
  const filesContainerId =
    minecraftDetail?.id ??
    containerList?.find((c) => c.role === "server")?.id ??
    containerList?.find((c) => c.is_minecraft && !c.is_sidecar)?.id ??
    null;
  const filesRunning = filesContainerId
    ? minecraftDetail?.id === filesContainerId
      ? !!minecraftDetail?.running
      : containerList?.find((c) => c.id === filesContainerId)?.state === "running"
    : false;
  const engineUnavailable = (health.data && health.data.status === "unavailable") || (!!health.error && !health.data);


  if (popupConsole) {
    return (
      <div className="fixed inset-0 bg-zinc-300 p-3 dark:bg-zinc-950">
        <ConsolePanel
          containerId={targetId ?? null}
          containerName={effectiveDetail?.name ?? targetSummary?.name}
          running={!!targetRunning}
        />
      </div>
    );
  }

  const serverTitle =
    effectiveDetail?.name ?? targetSummary?.name ?? minecraft.data?.container_name ?? "minecraft";
  const online = !engineUnavailable && !!targetRunning;
  const showCreateHint = !!minecraft.data && !minecraft.data.found;

  const navButton = (value: AppView, label: string, Icon: typeof LayoutGrid) => (
    <Button
      type="button"
      variant="ghost"
      onClick={() => setView(value)}
      aria-pressed={view === value}
      className={cn(
        "flex h-auto w-full items-center justify-start gap-2.5 whitespace-normal rounded-md border px-2.5 py-2 text-left text-sm",
        view === value
          ? "border-border bg-card font-semibold text-foreground shadow-sm hover:bg-card"
          : "border-transparent text-muted-foreground hover:bg-accent/80 hover:text-foreground",
      )}
    >
      <Icon className="size-4" />
      {label}
    </Button>
  );

  const mobileNavButton = (value: AppView, label: string, Icon: typeof LayoutGrid) => (
    <button
      type="button"
      onClick={() => setView(value)}
      aria-pressed={view === value}
      className={cn(
        "flex flex-col items-center justify-center gap-1 rounded-md px-2 py-1.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        view === value
          ? "font-semibold text-foreground"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      <Icon className={cn("size-5", view === value && "text-[#b45309] dark:text-amber-400")} />
      <span>{label}</span>
    </button>
  );

  const statusText = engineUnavailable ? "unreachable" : online ? "Online" : "Offline";
  const toggleTheme = () => updatePanelSettings({ theme: isDark ? "light" : "dark" });
  const openConsolePopup = () => {
    const params = new URLSearchParams({ popup: "console" });
    if (selectedId) params.set("container", selectedId);
    window.open(`?${params.toString()}`, "masafumi-console", "popup,width=940,height=640");
  };

  const sidebarBadge = health.data?.mock
    ? "mock data · no engine"
    : health.data?.engine
      ? `Engine ${health.data.engine.version}`
      : health.data && health.data.status === "unavailable"
        ? "Engine unreachable"
        : "connecting…";

  return (
    <div className="fixed inset-0 flex overflow-hidden bg-background">
      {/* Sidebar (per the sketch): heading, nav, status badge pinned low */}
      <aside className="hidden h-full w-[210px] shrink-0 flex-col border-r border-border bg-[#f5f5f4] px-2.5 py-3.5 dark:bg-[#151519] md:flex">
        <SidebarHeading settings={panelSettings} />
        <nav className="flex flex-col gap-0.5" aria-label="Main navigation">
          {navButton("panel", "Panel", LayoutGrid)}
          {navButton("files", "Files", FolderOpen)}
          {navButton("settings", "Settings", Settings)}
        </nav>
        <div
          className={cn(
            "mt-auto rounded-full border px-2 py-1 text-center text-[11px] font-medium",
            engineUnavailable
              ? "border-red-200 bg-red-50 text-red-700 dark:border-red-900/70 dark:bg-red-950/50 dark:text-red-300"
              : "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-300",
          )}
        >
          {sidebarBadge}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Header: stacked server address + Online on mobile (sketch 3), inline on desktop */}
        <header className="flex shrink-0 items-center gap-2.5 border-b bg-card px-4 py-2.5 md:h-[52px] md:py-0">
          <div className="flex min-w-0 flex-col md:flex-row md:items-center md:gap-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <span
                aria-hidden
                className={cn(
                  "hidden size-2 shrink-0 rounded-full md:inline-block",
                  engineUnavailable ? "bg-red-500" : online ? "bg-emerald-500" : "bg-zinc-400 dark:bg-zinc-600",
                )}
              />
              <span className="min-w-0 truncate text-base font-semibold text-foreground md:text-[15px]">
                {serverTitle}
              </span>
            </div>
            <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <span
                aria-hidden
                className={cn(
                  "size-2 shrink-0 rounded-full md:hidden",
                  engineUnavailable ? "bg-red-500" : online ? "bg-emerald-500" : "bg-zinc-400 dark:bg-zinc-600",
                )}
              />
              <span className="hidden md:inline">—</span>
              <span className="shrink-0">{statusText}</span>
            </div>
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-2">
            <span className="hidden text-xs text-muted-foreground sm:inline">
              {health.data?.mock
                ? "mock server · wins instantly, no fake spinners"
                : health.data?.engine
                  ? `Engine ${health.data.engine.version} · API ${health.data.engine.api_version}`
                  : "Engine unreachable"}
            </span>
            {health.data?.mock && <Badge variant="secondary">Mock engine</Badge>}
            {health.data?.compose_project && (
              <Badge variant="outline" className="hidden font-mono text-[11px] sm:inline-flex">
                compose {health.data.compose_project}
              </Badge>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 text-muted-foreground hover:text-foreground"
              onClick={toggleTheme}
              title={isDark ? "Switch to light mode" : "Switch to dark mode"}
              aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
              aria-pressed={isDark}
            >
              {isDark ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </Button>
          </div>
        </header>

        {view === "settings" ? (
          <main className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
            <SettingsPanel
              settings={panelSettings}
              onChange={updatePanelSettings}
              saving={settingsStatus.saving}
              saveError={settingsStatus.saveError}
            />
          </main>
        ) : view === "files" ? (
          <main className="flex min-h-0 flex-1 flex-col p-3 sm:p-4">
            <Suspense
              fallback={
                <div className="space-y-3 rounded-xl border bg-card p-4">
                  <Skeleton className="h-6 w-64" />
                  <Skeleton className="h-96 w-full" />
                </div>
              }
            >
              <FilesPanel
                containerId={filesContainerId}
                containerName={serverTitle}
                running={filesRunning}
                isDark={isDark}
              />
            </Suspense>
          </main>
        ) : (
          <main className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
            <div className="mx-auto flex max-w-[1500px] flex-col gap-4 pb-2">
              {engineUnavailable && (
                <Alert variant="destructive">
                  <TriangleAlert className="size-4" />
                  <AlertTitle>Container engine is not reachable</AlertTitle>
                  <AlertDescription className="space-y-1">
                    <p>{health.data?.error ?? (health.error as Error)?.message ?? "The API could not reach the engine socket."}</p>
                    <p className="font-mono text-xs">socket: {health.data?.socket ?? "unknown"}</p>
                    <p>Start your engine's socket service (Docker, or Podman via systemd), or set OCI_SOCKET/DOCKER_HOST and restart Masafumi.</p>
                  </AlertDescription>
                </Alert>
              )}

              {minecraft.isLoading ? (
                <>
                  <Skeleton className="h-10 w-full sm:h-[420px] lg:h-[min(62vh,640px)]" />
                  <Skeleton className="h-56 w-full" />
                </>
              ) : showCreateHint ? (
                <CreateServerHint
                  containerName={minecraft.data?.container_name ?? "minecraft"}
                  composeDir={compose.data?.configured ? compose.data.dir : null}
                  socket={health.data?.socket}
                />
              ) : (
                <div className="flex flex-col gap-4 lg:flex-row">
                  {/* Mobile 2x2 action grid above console (per mobile sketch) */}
                  <div className="lg:hidden">
                    <LifecycleButtons
                      id={effectiveDetail?.id ?? targetSummary?.id}
                      running={!!targetRunning}
                      layout="grid"
                    />
                  </div>
                  {canFitConsole ? (
                    <div className="h-[420px] min-w-0 flex-1 lg:h-[min(62vh,640px)]">
                      <ConsolePanel
                        containerId={targetId ?? null}
                        containerName={effectiveDetail?.name ?? targetSummary?.name}
                        running={!!targetRunning}
                        onOpenPopup={openConsolePopup}
                      />
                    </div>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={openConsolePopup}
                      className="h-10 w-full justify-between bg-card px-3.5 text-sm font-medium"
                    >
                      <span className="flex items-center gap-2">
                        <Terminal className="size-4 text-muted-foreground" />
                        Open console
                      </span>
                      <ExternalLink className="size-4 text-muted-foreground" />
                    </Button>
                  )}
                  <div className="w-full shrink-0 space-y-3 lg:w-[240px]">
                    <StatusPanel
                      detail={effectiveDetail}
                      summary={targetSummary}
                      stats={stats.data}
                      loading={detail.isLoading && !effectiveDetail}
                      hideActionsBelowLg
                    />
                    {canFitConsole && (
                      <p className="px-1 text-xs leading-5 text-muted-foreground">
                        Console accepts: help · say … · stop · start · restart · time · list
                      </p>
                    )}
                  </div>
                </div>
              )}

              {minecraft.data?.found && targetIsMinecraft && (
                <PropertiesPanel minecraft={minecraft.data} />
              )}

              <ComposePanel compose={compose.data} loading={compose.isLoading} />

              <ContainersPanel
                containers={containerList}
                selectedId={targetId ?? null}
                onSelect={(id) => {
                  setSelectedId(id);
                  setView("panel");
                }}
              />

              <p className="pb-2 font-mono text-[11px] text-muted-foreground">
                Masafumi talks to Podman over its unix socket and manages the Compose project with
                the Docker Compose CLI pointed at that socket. Server settings come from the
                container environment; secrets are never sent to the browser.
              </p>
            </div>
          </main>
        )}

        {/* Mobile bottom nav bar (per mobile sketch) */}
        <nav
          aria-label="Mobile navigation"
          className="grid shrink-0 grid-cols-3 border-t border-border bg-card px-2 py-1.5 md:hidden"
        >
          {mobileNavButton("panel", "Panel", LayoutGrid)}
          {mobileNavButton("files", "Files", FolderOpen)}
          {mobileNavButton("settings", "Settings", Settings)}
        </nav>
      </div>
    </div>
  );
}
