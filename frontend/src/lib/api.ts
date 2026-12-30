/** Typed client for the Masafumi API. Types mirror `src/model.rs`. */
import { mockApi, mockSubscribeLogs, type LogHandlers } from "./mockApi";
import type { ServerPanelSettings } from "./settings";

export type { LogHandlers };

export interface Health {
  status: "ok" | "unavailable";
  mock: boolean;
  socket: string;
  engine: PodmanVersion | null;
  error: string | null;
  compose_project: string | null;
  compose_dir: string | null;
}

export interface PodmanVersion {
  version: string;
  api_version: string;
  os: string | null;
  arch: string | null;
}

export interface Port {
  container_port: number;
  host_port: number | null;
  protocol: string;
  host_ip: string | null;
}

export interface ContainerSummary {
  id: string;
  short_id: string;
  name: string;
  image: string;
  image_id: string | null;
  state: string;
  status: string;
  health: string | null;
  created: string | null;
  ports: Port[];
  labels: Record<string, string>;
  is_minecraft: boolean;
  compose_project: string | null;
  compose_service: string | null;
  compose_working_dir: string | null;
  role: string | null;
  is_sidecar: boolean;
}

export interface Mount {
  typ: string;
  name: string | null;
  source: string;
  destination: string;
  rw: boolean;
}

export interface ContainerDetail {
  id: string;
  short_id: string;
  name: string;
  image: string;
  running: boolean;
  status: string;
  health: string | null;
  started_at: string | null;
  finished_at: string | null;
  exit_code: number | null;
  oom_killed: boolean;
  pid: number | null;
  restart_count: number | null;
  created: string | null;
  cmd: string[];
  entrypoint: string[];
  env: Record<string, string>;
  labels: Record<string, string>;
  mounts: Mount[];
  networks: string[];
  exposed_ports: string[];
  is_minecraft: boolean;
  compose_project: string | null;
  compose_service: string | null;
  compose_working_dir: string | null;
  role: string | null;
  is_sidecar: boolean;
}

export interface Stats {
  cpu_percent: number;
  memory_used_bytes: number;
  memory_limit_bytes: number;
  memory_percent: number;
  pids: number;
}

export interface ExecResult {
  exit_code: number | null;
  stdout: string;
  stderr: string;
  output: string;
}

export interface McProperty {
  key: string;
  label: string;
  value: string;
}

export type ItzgPropertyKind = "boolean" | "integer" | "enum" | "string" | "list";

export interface ItzgProperty {
  key: string;
  property: string;
  label: string;
  description: string;
  category: string;
  kind: ItzgPropertyKind;
  options: string[];
  default_value: string;
  min: number | null;
  max: number | null;
  value: string | null;
  override_value: string | null;
}

export interface MinecraftPropertiesResponse {
  editable: boolean;
  override_file: string | null;
  properties: ItzgProperty[];
}

export interface UpdatePropertiesResponse {
  ok: boolean;
  applied: boolean;
  overrides: Record<string, string>;
  compose_result: ComposeActionResult | null;
}

export interface MinecraftSummary {
  container_name: string;
  found: boolean;
  container: ContainerDetail | null;
  properties: McProperty[];
  /** How the container was adopted: "compose" | "container_name" | "image" | null. */
  via: string | null;
}

export interface FileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size_bytes: number;
  modified_epoch: number | null;
}

export interface FileContent {
  path: string;
  binary: boolean;
  content: string | null;
  content_base64?: string | null;
  size_bytes: number;
  modified_epoch: number | null;
}

export interface ComposeService {
  name: string;
  container_name: string | null;
  container_id: string | null;
  short_id: string | null;
  image: string | null;
  state: string;
  status: string;
  role: string | null;
}

export interface ComposeStatus {
  configured: boolean;
  project: string | null;
  dir: string | null;
  compose_file: string | null;
  docker_host: string | null;
  compose_version: string | null;
  config_valid: boolean | null;
  services: ComposeService[];
  error: string | null;
}

export interface ComposeActionResult {
  ok: boolean;
  action: string;
  exit_code: number | null;
  stdout: string;
  stderr: string;
}

export interface ImageInfo {
  id: string;
  short_id: string;
  repo_tags: string[];
  size_bytes: number;
  created: string | null;
}

export interface LogLine {
  stream: string;
  line: string;
}

async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // Non-JSON error body; keep the status line.
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

function action(id: string, name: string, query = ""): Promise<unknown> {
  return fetchJson(`/api/containers/${encodeURIComponent(id)}/${name}${query}`, {
    method: "POST",
  });
}

const realApi = {
  health: () => fetchJson<Health>("/api/health"),
  containers: () => fetchJson<ContainerSummary[]>("/api/containers"),
  container: (id: string) => fetchJson<ContainerDetail>(`/api/containers/${encodeURIComponent(id)}`),
  start: (id: string) => action(id, "start"),
  stop: (id: string) => action(id, "stop"),
  restart: (id: string) => action(id, "restart"),
  kill: (id: string) => action(id, "kill"),
  stats: (id: string) => fetchJson<Stats>(`/api/containers/${encodeURIComponent(id)}/stats`),
  minecraft: () => fetchJson<MinecraftSummary>("/api/minecraft"),
  minecraftProperties: () =>
    fetchJson<MinecraftPropertiesResponse>("/api/minecraft/properties"),
  updateMinecraftProperties: (updates: Record<string, string | null>, apply = true) =>
    fetchJson<UpdatePropertiesResponse>("/api/minecraft/properties", {
      method: "PUT",
      body: JSON.stringify({ updates, apply }),
    }),
  images: () => fetchJson<ImageInfo[]>("/api/images"),
  exec: (id: string, cmd: string[]) =>
    fetchJson<ExecResult>(`/api/containers/${encodeURIComponent(id)}/exec`, {
      method: "POST",
      body: JSON.stringify({ cmd }),
    }),
  /** Send a command to the Minecraft server console (backend uses RCON). */
  console: (id: string, command: string) =>
    fetchJson<ExecResult>(`/api/containers/${encodeURIComponent(id)}/console`, {
      method: "POST",
      body: JSON.stringify({ command }),
    }),
  compose: () => fetchJson<ComposeStatus>("/api/compose"),
  composeUp: () =>
    fetchJson<ComposeActionResult>("/api/compose/up", { method: "POST", body: "{}" }),
  composeDown: (volumes = false) =>
    fetchJson<ComposeActionResult>("/api/compose/down", {
      method: "POST",
      body: JSON.stringify({ volumes }),
    }),
  composePull: () =>
    fetchJson<ComposeActionResult>("/api/compose/pull", { method: "POST", body: "{}" }),
  files: (id: string, path: string, recursive = false) =>
    fetchJson<FileEntry[]>(
      `/api/containers/${encodeURIComponent(id)}/files?path=${encodeURIComponent(path)}${recursive ? "&recursive=true" : ""}`,
    ),
  readFile: (id: string, path: string, forceText = false) =>
    fetchJson<FileContent>(
      `/api/containers/${encodeURIComponent(id)}/file?path=${encodeURIComponent(path)}${forceText ? "&text=true" : ""}`,
    ),
  writeFile: (id: string, path: string, content: string) =>
    fetchJson<{ ok: boolean; path: string }>(`/api/containers/${encodeURIComponent(id)}/files`, {
      method: "PUT",
      body: JSON.stringify({ path, content }),
    }),
  writeFileBase64: (id: string, path: string, contentBase64: string) =>
    fetchJson<{ ok: boolean; path: string }>(`/api/containers/${encodeURIComponent(id)}/files`, {
      method: "PUT",
      body: JSON.stringify({ path, content_base64: contentBase64 }),
    }),
  moveFile: (id: string, from: string, destDir: string) =>
    fetchJson<{ ok: boolean; path: string }>(`/api/containers/${encodeURIComponent(id)}/files/move`, {
      method: "POST",
      body: JSON.stringify({ from, dest_dir: destDir }),
    }),
  renameFile: (id: string, path: string, newName: string) =>
    fetchJson<{ ok: boolean; path: string }>(`/api/containers/${encodeURIComponent(id)}/files/rename`, {
      method: "POST",
      body: JSON.stringify({ path, new_name: newName }),
    }),
  createDir: (id: string, parent: string, name: string) =>
    fetchJson<{ ok: boolean; path: string }>(`/api/containers/${encodeURIComponent(id)}/files/mkdir`, {
      method: "POST",
      body: JSON.stringify({ parent, name }),
    }),
  copyFile: (id: string, from: string, destDir: string) =>
    fetchJson<{ ok: boolean; path: string }>(`/api/containers/${encodeURIComponent(id)}/files/copy`, {
      method: "POST",
      body: JSON.stringify({ from, dest_dir: destDir }),
    }),
  downloadFile: async (id: string, path: string): Promise<Blob> => {
    const res = await fetch(
      `/api/containers/${encodeURIComponent(id)}/file/raw?path=${encodeURIComponent(path)}`,
    );
    if (!res.ok) {
      let message = `${res.status} ${res.statusText}`;
      try {
        const body = (await res.json()) as { error?: string };
        if (body.error) message = body.error;
      } catch {
        // Non-JSON error body; keep the status line.
      }
      throw new Error(message);
    }
    return res.blob();
  },
  deleteFile: (id: string, path: string) =>
    fetchJson<{ ok: boolean; path: string }>(
      `/api/containers/${encodeURIComponent(id)}/file?path=${encodeURIComponent(path)}`,
      { method: "DELETE" },
    ),
  composeRestart: (service?: string) =>
    fetchJson<ComposeActionResult>("/api/compose/restart", {
      method: "POST",
      body: JSON.stringify(service ? { service } : {}),
    }),
  settings: () => fetchJson<ServerPanelSettings>("/api/settings"),
  updateSettings: (settings: ServerPanelSettings, init?: RequestInit) =>
    fetchJson<ServerPanelSettings>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(settings),
      ...init,
    }),
};

export function logsWsUrl(id: string, tail = 300): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/api/containers/${encodeURIComponent(id)}/logs/ws?tail=${tail}`;
}

/**
 * Frontend-only mock mode: `VITE_MOCK=1` at build/dev time (see
 * `npm run dev:mock` / `build:mock`, which use `--mode mock`), or the
 * runtime `?mock=1` query flag. In mock mode every call below is served
 * from `./mockApi` — no Rust server, no Podman, no network API.
 */
export const USE_MOCK: boolean =
  import.meta.env.VITE_MOCK === "1" ||
  new URLSearchParams(window.location.search).get("mock") === "1";

export const api = (USE_MOCK ? mockApi : realApi) as typeof realApi;

/**
 * Subscribe to a container's live logs, over WebSocket normally or from
 * the mock generator in mock mode. Returns an unsubscribe handle.
 */
export function subscribeLogs(
  id: string,
  tail: number,
  handlers: LogHandlers,
): { close(): void } {
  if (USE_MOCK) return mockSubscribeLogs(id, tail, handlers);
  const ws = new WebSocket(logsWsUrl(id, tail));
  ws.onopen = () => handlers.onOpen?.();
  ws.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data as string) as LogLine & { error?: string };
      handlers.onLine(
        data.error
          ? { stream: "stderr", line: `log stream error: ${data.error}` }
          : { stream: data.stream ?? "stdout", line: data.line ?? "" },
      );
    } catch {
      // Ignore malformed frames.
    }
  };
  ws.onclose = () => handlers.onClose?.();
  ws.onerror = () => handlers.onClose?.();
  return { close: () => ws.close() };
}
