/**
 * Frontend-only mock API (`VITE_MOCK=1`, `--mode mock`, or `?mock=1`).
 *
 * Implements the exact surface of `api` in `./api` with in-memory data, so
 * the whole React app runs with no Rust server and no Podman: lifecycle
 * buttons really flip state, stats jitter, exec answers server commands,
 * the file browser edits a tiny fake `/data`, and Compose up/down/pull/
 * restart mutate the fake stack. State lives for the page session.
 */
import type {
  ComposeActionResult,
  ComposeStatus,
  ContainerDetail,
  ContainerSummary,
  ExecResult,
  FileContent,
  FileEntry,
  Health,
  ImageInfo,
  ItzgProperty,
  LogLine,
  MinecraftPropertiesResponse,
  MinecraftSummary,
  Stats,
  UpdatePropertiesResponse,
} from "./api";

import { createMockLevelDatBase64, createMockPlayerDatBase64 } from "./nbt";
import type { ServerPanelSettings } from "./settings";

const delay = (ms = 120) => new Promise<void>((r) => setTimeout(r, ms));
const clone = <T,>(v: T): T => structuredClone(v);
const shortId = (id: string) => id.slice(0, 12);

// Mirrors the server-side defaults; the mock "server" keeps its own copy.
let mockPanelSettings: ServerPanelSettings = {
  headingMode: "text",
  headingText: "Masafumi MC",
  headingImage: "",
};

const MC_ID = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const WORMHOLE_ID = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
const BACKUP_ID = "0011223344556677001122334455667700112233445566770011223344556677";
const HOUR = 3600_000;
const nowIso = () => new Date().toISOString();
const hoursAgoIso = (h: number) => new Date(Date.now() - h * HOUR).toISOString();

interface MockContainer {
  id: string;
  name: string;
  image: string;
  imageId: string;
  state: string;
  status: string;
  health: string | null;
  created: string;
  startedAt: string | null;
  ports: ContainerSummary["ports"];
  labels: Record<string, string>;
  isMinecraft: boolean;
  composeProject: string | null;
  composeService: string | null;
  composeWorkingDir: string | null;
  role: string | null;
  isSidecar: boolean;
}

const containers: MockContainer[] = [
  {
    id: MC_ID,
    name: "minecraft-mc-1",
    image: "docker.io/itzg/minecraft-server:latest",
    imageId: "sha256:a822ffbe0b82541e1bd77bc92d1937f8b0e31df1ab8ed98da75dea8808ac",
    state: "running",
    status: "Up 3 hours (healthy)",
    health: "healthy",
    created: hoursAgoIso(24 * 30),
    startedAt: hoursAgoIso(3),
    ports: [
      { container_port: 25565, host_port: 25565, protocol: "tcp", host_ip: "0.0.0.0" },
      { container_port: 25575, host_port: 25575, protocol: "tcp", host_ip: "0.0.0.0" },
    ],
    labels: { "com.docker.compose.project": "minecraft", "com.docker.compose.service": "mc" },
    isMinecraft: true,
    composeProject: "minecraft",
    composeService: "mc",
    composeWorkingDir: "/root/minecraft",
    role: "server",
    isSidecar: false,
  },
  {
    id: WORMHOLE_ID,
    name: "minecraft-wormhole-1",
    image: "localhost/wormhole:local",
    imageId: "sha256:b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0",
    state: "running",
    status: "Up 3 hours",
    health: null,
    created: hoursAgoIso(24 * 30),
    startedAt: hoursAgoIso(3),
    ports: [],
    labels: { "com.docker.compose.project": "minecraft", "com.docker.compose.service": "wormhole" },
    isMinecraft: false,
    composeProject: "minecraft",
    composeService: "wormhole",
    composeWorkingDir: "/root/minecraft",
    role: "sidecar",
    isSidecar: true,
  },
  {
    id: BACKUP_ID,
    name: "mc-backup",
    image: "docker.io/library/alpine:latest",
    imageId: "sha256:c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1",
    state: "exited",
    status: "Exited (0) 2 hours ago",
    health: null,
    created: hoursAgoIso(24 * 7),
    startedAt: null,
    ports: [],
    labels: {},
    isMinecraft: false,
    composeProject: null,
    composeService: null,
    composeWorkingDir: null,
    role: null,
    isSidecar: false,
  },
];

const MC_ENV: Record<string, string> = {
  TYPE: "PAPER",
  VERSION: "1.21.4",
  EULA: "TRUE",
  MEMORY: "2G",
  MAX_PLAYERS: "20",
  VIEW_DISTANCE: "10",
  DIFFICULTY: "normal",
  GAMEMODE: "survival",
  SEED: "-123456789",
  ONLINE_MODE: "TRUE",
  PVP: "TRUE",
  MOTD: "A Minecraft Server",
  ENABLE_RCON: "TRUE",
  RCON_PORT: "25575",
  RCON_PASSWORD: "redacted",
  ENABLE_AUTOPAUSE: "TRUE",
  TZ: "Europe/Berlin",
  PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
};

const MC_PROPERTY_KEYS: Array<[string, string]> = [
  ["TYPE", "Server type"],
  ["VERSION", "Minecraft version"],
  ["SEED", "Seed"],
  ["MEMORY", "Memory"],
  ["MAX_PLAYERS", "Max players"],
  ["VIEW_DISTANCE", "View distance"],
  ["DIFFICULTY", "Difficulty"],
  ["GAMEMODE", "Gamemode"],
  ["PVP", "PvP"],
  ["ONLINE_MODE", "Online mode"],
  ["MOTD", "MOTD"],
  ["ENABLE_RCON", "RCON"],
  ["RCON_PORT", "RCON port"],
  ["ENABLE_AUTOPAUSE", "Autopause"],
  ["EULA", "EULA accepted"],
  ["TZ", "Timezone"],
];

function summaryOf(c: MockContainer): ContainerSummary {
  return {
    id: c.id,
    short_id: shortId(c.id),
    name: c.name,
    image: c.image,
    image_id: c.imageId,
    state: c.state,
    status: c.status,
    health: c.health,
    created: c.created,
    ports: clone(c.ports),
    labels: clone(c.labels),
    is_minecraft: c.isMinecraft,
    compose_project: c.composeProject,
    compose_service: c.composeService,
    compose_working_dir: c.composeWorkingDir,
    role: c.role,
    is_sidecar: c.isSidecar,
  };
}

function detailOf(c: MockContainer): ContainerDetail {
  const isMc = c.isMinecraft;
  return {
    id: c.id,
    short_id: shortId(c.id),
    name: c.name,
    image: c.image,
    running: c.state === "running",
    status: c.state,
    health: c.health,
    started_at: c.startedAt,
    finished_at: c.state === "running" ? null : nowIso(),
    exit_code: c.state === "running" ? null : 0,
    oom_killed: false,
    pid: c.state === "running" ? 4242 : null,
    restart_count: 0,
    created: c.created,
    cmd: isMc ? [] : ["sleep", "infinity"],
    entrypoint: isMc ? ["/init"] : [],
    env: isMc ? clone(MC_ENV) : { PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" },
    labels: clone(c.labels),
    mounts: isMc
      ? [
          {
            typ: "volume",
            name: "minecraft_mc-data",
            source: "/var/lib/containers/storage/volumes/minecraft_mc-data/_data",
            destination: "/data",
            rw: true,
          },
        ]
      : [],
    networks: ["minecraft_default"],
    exposed_ports: isMc ? ["25565/tcp", "25575/tcp"] : [],
    is_minecraft: c.isMinecraft,
    compose_project: c.composeProject,
    compose_service: c.composeService,
    compose_working_dir: c.composeWorkingDir,
    role: c.role,
    is_sidecar: c.isSidecar,
  };
}

function find(idOrName: string): MockContainer {
  const found = containers.find(
    (c) => c.id === idOrName || c.id.startsWith(idOrName) || c.name === idOrName,
  );
  if (!found) throw new Error(`no such container: ${idOrName}`);
  return found;
}

function setRunning(c: MockContainer, running: boolean, verb: string) {
  if (running) {
    c.state = "running";
    c.status = verb === "restart" ? "Up just now" : "Up just now";
    c.health = c.isMinecraft ? "healthy" : null;
    c.startedAt = nowIso();
  } else {
    c.state = "exited";
    c.status = verb === "kill" ? "Exited (137) just now" : "Exited (0) just now";
    c.health = null;
    c.startedAt = null;
  }
}

async function lifecycle(id: string, verb: "start" | "stop" | "restart" | "kill") {
  await delay(180);
  const c = find(id);
  if (verb === "start" || verb === "restart") setRunning(c, true, verb);
  else setRunning(c, false, verb);
  return { ok: true };
}

// --- fake /data tree for the Files view -------------------------------------
interface MockFile {
  content: string | null;
  contentBase64?: string;
  binary: boolean;
  modified: number;
}
const epoch = (hAgo: number) => Math.floor((Date.now() - hAgo * HOUR) / 1000);
const mockLevelDatB64 = createMockLevelDatBase64();
const mockPlayerDatB64 = createMockPlayerDatBase64();
const mockFiles = new Map<string, MockFile>([
  [
    "/data/server.properties",
    {
      content:
        "#Minecraft server properties\n#" + new Date().toISOString() + "\nmotd=A Minecraft Server\nmax-players=20\ndifficulty=normal\ngamemode=survival\nview-distance=10\nserver-port=25565\n",
      binary: false,
      modified: epoch(3),
    },
  ],
  ["/data/eula.txt", { content: "#By changing the setting below to TRUE you are indicating your agreement to our EULA.\neula=true\n", binary: false, modified: epoch(24 * 30) }],
  ["/data/banned-ips.json", { content: "[]\n", binary: false, modified: epoch(24 * 30) }],
  ["/data/banned-players.json", { content: "[]\n", binary: false, modified: epoch(24 * 30) }],
  ["/data/ops.json", { content: "[]\n", binary: false, modified: epoch(24 * 30) }],
  ["/data/whitelist.json", { content: "[]\n", binary: false, modified: epoch(24) }],
  ["/data/logs/latest.log", { content: "[12:00:10] [Server thread/INFO]: Done (6.204s)! For help, type \"help\"\n", binary: false, modified: epoch(3) }],
  ["/data/world/level.dat", { content: null, contentBase64: mockLevelDatB64, binary: true, modified: epoch(3) }],
  ["/data/world/playerdata/255.dat", { content: null, contentBase64: mockPlayerDatB64, binary: true, modified: epoch(2) }],
  ["/data/mods/amethyst_imbuement-1.19-11.jar", { content: null, binary: true, modified: epoch(24 * 10) }],
  ["/data/config/paper-global.yml", { content: "_version: 28\nproxies:\n  velocity:\n    enabled: false\n", binary: false, modified: epoch(24 * 7) }],
  ["/data/config/enhanced_bes.properties", { content: "render_chests=true\nrender_signs=true\n", binary: false, modified: epoch(24 * 5) }],
  ["/data/config/midnightlib.json", { content: "{\n  \"config_screen_list\": true\n}\n", binary: false, modified: epoch(24 * 5) }],
  ["/data/config/yttr.css", { content: "/* Yttr theme overrides */\n.panel {\n  color: #27272a;\n}\n", binary: false, modified: epoch(24 * 5) }],
  [
    "/data/config/fabrication/features.ini",
    {
      content:
        "; Comments are indicated with a semicolon.\n;\n; All toggles may be set to \"banned\", \"false\", \"true\", or \"unset\".\n; Broad features and global settings.\n;\n[general]\n\t; Enable all features in Balance\n\t; Changes to vanilla balance.\n\t;\n\tcategory.balance=false\n",
      binary: false,
      modified: epoch(12),
    },
  ],
  ["/data/config/NoChatReports/NCR-Server.json", { content: "{\n  \"convertToGameMessage\": true\n}\n", binary: false, modified: epoch(24 * 4) }],
]);
const mockDirs = new Set([
  "/",
  "/data",
  "/data/config",
  "/data/config/command-actions",
  "/data/config/fabrication",
  "/data/config/NoChatReports",
  "/data/config/yosbr",
  "/data/datapacks",
  "/data/libraries",
  "/data/logs",
  "/data/mods",
  "/data/versions",
  "/data/world",
  "/data/world/playerdata",
]);

function normalizeDir(path: string): string {
  const withSlash = path.startsWith("/") ? path : `/${path}`;
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, "") : withSlash;
}

function listDir(path: string, recursive = false): FileEntry[] {
  const dir = normalizeDir(path || "/");
  if (!mockDirs.has(dir)) throw new Error(`no such directory: ${dir}`);
  const prefix = dir === "/" ? "/" : `${dir}/`;
  const entries = new Map<string, FileEntry>();
  if (recursive) {
    for (const d of mockDirs) {
      if (d === dir || !d.startsWith(prefix)) continue;
      const name = d.split("/").pop() ?? d;
      entries.set(d, { name, path: d, is_dir: true, size_bytes: 0, modified_epoch: null });
    }
    for (const [p, f] of mockFiles) {
      if (!p.startsWith(prefix)) continue;
      const name = p.split("/").pop() ?? p;
      const size = f.content != null ? f.content.length : f.contentBase64 ? Math.floor((f.contentBase64.length * 3) / 4) : 4096;
      entries.set(p, { name, path: p, is_dir: false, size_bytes: size, modified_epoch: f.modified });
    }
    return [...entries.values()].sort((a, b) => Number(b.is_dir) - Number(a.is_dir) || a.path.localeCompare(b.path));
  }
  for (const d of mockDirs) {
    if (d === dir || !d.startsWith(prefix)) continue;
    const rest = d.slice(prefix.length);
    const name = rest.split("/")[0];
    if (name) entries.set(name, { name, path: `${prefix}${name}`, is_dir: true, size_bytes: 0, modified_epoch: null });
  }
  for (const [p, f] of mockFiles) {
    if (!p.startsWith(prefix)) continue;
    const rest = p.slice(prefix.length);
    if (rest.includes("/")) continue;
    const size = f.content != null ? f.content.length : f.contentBase64 ? Math.floor((f.contentBase64.length * 3) / 4) : 4096;
    entries.set(rest, { name: rest, path: p, is_dir: false, size_bytes: size, modified_epoch: f.modified });
  }
  return [...entries.values()].sort((a, b) => Number(b.is_dir) - Number(a.is_dir) || a.name.localeCompare(b.name));
}

// --- exec --------------------------------------------------------------------
function serverCommand(text: string): string {
  const t = text.trim();
  if (!t) return "";
  if (t === "list") return "There are 2 of a max of 20 players online: alex, steve";
  if (t === "tps") return "TPS from last 1m, 5m, 15m: 20.0, 19.9, 20.0";
  if (t === "help") return "[mock] Available: list, tps, seed, say <msg>, stop";
  if (t === "seed") return "Seed: [-123456789]";
  if (t.startsWith("say ")) return `[Server] ${t.slice(4)}`;
  if (t === "stop") return "Stopping the server (mock: still running — use the Stop button)";
  return `[mock] Ran "${t}" on the server console.`;
}

function shellCommand(script: string): ExecResult {
  const t = script.trim();
  const done = (output: string, exit_code = 0): ExecResult => ({ exit_code, stdout: output, stderr: exit_code ? output : "", output });
  if (t === "ls" || t.startsWith("ls ")) {
    const target = t.split(/\s+/)[1] ?? "/data";
    try {
      return done(listDir(target).map((e) => e.name).join("  "));
    } catch {
      return done(`ls: cannot access '${target}': No such file or directory`, 1);
    }
  }
  if (t.startsWith("cat ")) {
    const p = t.split(/\s+/)[1] ?? "";
    const f = mockFiles.get(p.startsWith("/") ? p : `/data/${p}`);
    return f && !f.binary ? done(f.content ?? "") : done(`cat: ${p}: No such file (mock)`, 1);
  }
  if (t.startsWith("echo ")) return done(t.slice(5));
  return done(`[mock shell] ran: ${t}`);
}

// --- log streaming ------------------------------------------------------------
const BOOT_LINES = [
  "[12:00:01] [main/INFO]: Starting minecraft server version 1.21.4",
  "[12:00:02] [main/INFO]: Loading properties",
  "[12:00:03] [main/INFO]: Default game type: SURVIVAL",
  "[12:00:05] [Server thread/INFO]: Preparing level \"world\"",
  "[12:00:08] [Server thread/INFO]: Preparing spawn area: 100%",
  "[12:00:09] [Server thread/INFO]: Time elapsed: 4120 ms",
  "[12:00:10] [Server thread/INFO]: Done (6.204s)! For help, type \"help\"",
  "[12:00:10] [Server thread/INFO]: [mock] Frontend-only mode: no backend attached.",
];
const AMBIENT_LINES = [
  "[Server thread/INFO]: [alex] anyone up for the end fight?",
  "[Server thread/INFO]: steve has made the advancement [Diamonds!]",
  "[Server thread/INFO]: Saving players and worlds...",
  "[Server thread/INFO]: [steve] brb, grabbing food",
  "[Server thread/INFO]: ThreadedAnvilChunkStorage: All dimensions are saved",
];

export interface LogHandlers {
  onLine(line: LogLine): void;
  onOpen?: () => void;
  onClose?: () => void;
}

export function mockSubscribeLogs(id: string, tail: number, handlers: LogHandlers): { close(): void } {
  let ambient = 0;
  const boot = BOOT_LINES.slice(-Math.max(0, tail));
  const intro = setTimeout(() => {
    handlers.onOpen?.();
    for (const line of boot) handlers.onLine({ stream: "stdout", line });
  }, 60);
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    if (find(id).state === "running") {
      timer = setInterval(() => {
        handlers.onLine({ stream: "stdout", line: AMBIENT_LINES[ambient++ % AMBIENT_LINES.length] });
      }, 7000);
    }
  } catch {
    // Unknown container: emit the boot tail anyway, like `docker logs` would fail —
    // the UI selection only ever passes real ids.
  }
  return {
    close() {
      clearTimeout(intro);
      if (timer) clearInterval(timer);
    },
  };
}

// --- compose ------------------------------------------------------------------
function actionResult(action: string, stdout: string): ComposeActionResult {
  return { ok: true, action, exit_code: 0, stdout, stderr: "" };
}

function composeServiceOf(c: MockContainer) {
  return {
    name: c.composeService ?? "",
    container_name: c.name,
    container_id: c.id,
    short_id: shortId(c.id),
    image: c.image,
    state: c.state,
    status: c.status,
    role: c.role,
  };
}

const mockOverrides = new Map<string, string>();

const MOCK_ITZG_SPECS: Array<Omit<ItzgProperty, "value" | "override_value"> & { alias?: string }> = [
  { key: "MODE", alias: "GAMEMODE", property: "gamemode", label: "Game mode", description: "Default game mode for new players.", category: "gameplay", kind: "enum", options: ["survival", "creative", "adventure", "spectator"], default_value: "survival", min: null, max: null },
  { key: "FORCE_GAMEMODE", property: "force-gamemode", label: "Force game mode", description: "Force players to join in the default game mode.", category: "gameplay", kind: "boolean", options: [], default_value: "false", min: null, max: null },
  { key: "DIFFICULTY", property: "difficulty", label: "Difficulty", description: "Server gameplay difficulty.", category: "gameplay", kind: "enum", options: ["peaceful", "easy", "normal", "hard"], default_value: "easy", min: null, max: null },
  { key: "HARDCORE", property: "hardcore", label: "Hardcore", description: "Players are switched to spectator mode upon death.", category: "gameplay", kind: "boolean", options: [], default_value: "false", min: null, max: null },
  { key: "PVP", property: "pvp", label: "PvP", description: "Allow players to damage each other.", category: "gameplay", kind: "boolean", options: [], default_value: "true", min: null, max: null },
  { key: "ALLOW_NETHER", property: "allow-nether", label: "Allow Nether", description: "Allow players to travel to the Nether dimension.", category: "gameplay", kind: "boolean", options: [], default_value: "true", min: null, max: null },
  { key: "ALLOW_FLIGHT", property: "allow-flight", label: "Allow flight", description: "Allow players to fly in Survival mode (useful for mods).", category: "gameplay", kind: "boolean", options: [], default_value: "false", min: null, max: null },
  { key: "ENABLE_COMMAND_BLOCK", property: "enable-command-block", label: "Command blocks", description: "Enable command blocks on the server.", category: "gameplay", kind: "boolean", options: [], default_value: "false", min: null, max: null },
  { key: "SPAWN_ANIMALS", property: "spawn-animals", label: "Spawn animals", description: "Allow passive animals to spawn.", category: "gameplay", kind: "boolean", options: [], default_value: "true", min: null, max: null },
  { key: "SPAWN_MONSTERS", property: "spawn-monsters", label: "Spawn monsters", description: "Allow hostile monsters to spawn.", category: "gameplay", kind: "boolean", options: [], default_value: "true", min: null, max: null },
  { key: "SPAWN_NPCS", property: "spawn-npcs", label: "Spawn villagers", description: "Allow villagers (NPCs) to spawn.", category: "gameplay", kind: "boolean", options: [], default_value: "true", min: null, max: null },
  { key: "LEVEL", property: "level-name", label: "World / level name", description: "World directory name inside /data.", category: "world", kind: "string", options: [], default_value: "world", min: null, max: null },
  { key: "SEED", property: "level-seed", label: "World seed", description: "Seed used when generating a new world.", category: "world", kind: "string", options: [], default_value: "", min: null, max: null },
  { key: "LEVEL_TYPE", property: "level-type", label: "Level type", description: "World preset used for newly generated chunks.", category: "world", kind: "enum", options: ["minecraft:normal", "minecraft:flat", "minecraft:large_biomes", "minecraft:amplified", "minecraft:single_biome_surface"], default_value: "minecraft:normal", min: null, max: null },
  { key: "GENERATE_STRUCTURES", property: "generate-structures", label: "Generate structures", description: "Generate villages, temples, and other structures.", category: "world", kind: "boolean", options: [], default_value: "true", min: null, max: null },
  { key: "SPAWN_PROTECTION", property: "spawn-protection", label: "Spawn protection", description: "Radius around world spawn protected from non-op edits (0 disables).", category: "world", kind: "integer", options: [], default_value: "16", min: 0, max: 1024 },
  { key: "MAX_WORLD_SIZE", property: "max-world-size", label: "Max world size", description: "Maximum world border radius in blocks.", category: "world", kind: "integer", options: [], default_value: "29999984", min: 1, max: 29999984 },
  { key: "MOTD", property: "motd", label: "MOTD", description: "Message of the day shown in the multiplayer server list.", category: "players", kind: "string", options: [], default_value: "A Minecraft Server", min: null, max: null },
  { key: "MAX_PLAYERS", property: "max-players", label: "Max players", description: "Maximum simultaneous players allowed online.", category: "players", kind: "integer", options: [], default_value: "20", min: 1, max: 100000 },
  { key: "ONLINE_MODE", property: "online-mode", label: "Online mode", description: "Authenticate connecting players against Mojang/Microsoft servers.", category: "players", kind: "boolean", options: [], default_value: "true", min: null, max: null },
  { key: "ENABLE_WHITELIST", property: "white-list", label: "Enable whitelist", description: "Restrict server access to whitelisted players.", category: "players", kind: "boolean", options: [], default_value: "false", min: null, max: null },
  { key: "ENFORCE_WHITELIST", property: "enforce-whitelist", label: "Enforce whitelist", description: "Kick online non-whitelisted players when the whitelist reloads.", category: "players", kind: "boolean", options: [], default_value: "false", min: null, max: null },
  { key: "WHITELIST", property: "whitelist.json", label: "Whitelist users", description: "Comma-separated usernames or UUIDs added to the whitelist.", category: "players", kind: "list", options: [], default_value: "", min: null, max: null },
  { key: "OPS", property: "ops.json", label: "Server operators (OPs)", description: "Comma-separated usernames or UUIDs granted operator permissions.", category: "players", kind: "list", options: [], default_value: "", min: null, max: null },
  { key: "OP_PERMISSION_LEVEL", property: "op-permission-level", label: "OP permission level", description: "Default permission level (1–4) for server operators.", category: "players", kind: "enum", options: ["1", "2", "3", "4"], default_value: "4", min: null, max: null },
  { key: "PLAYER_IDLE_TIMEOUT", property: "player-idle-timeout", label: "Idle timeout (minutes)", description: "Kick idle players after this many minutes (0 disables).", category: "players", kind: "integer", options: [], default_value: "0", min: 0, max: 10080 },
  { key: "ENFORCE_SECURE_PROFILE", property: "enforce-secure-profile", label: "Enforce secure profile", description: "Require Mojang-signed public keys for chat signing.", category: "players", kind: "boolean", options: [], default_value: "true", min: null, max: null },
  { key: "HIDE_ONLINE_PLAYERS", property: "hide-online-players", label: "Hide online players", description: "Omit player names from server list status queries.", category: "players", kind: "boolean", options: [], default_value: "false", min: null, max: null },
  { key: "ENABLE_STATUS", property: "enable-status", label: "Enable status ping", description: "Respond to server list status pings.", category: "players", kind: "boolean", options: [], default_value: "true", min: null, max: null },
  { key: "VIEW_DISTANCE", property: "view-distance", label: "View distance", description: "Chunks sent to each player in every direction (2–32).", category: "performance", kind: "integer", options: [], default_value: "10", min: 2, max: 32 },
  { key: "SIMULATION_DISTANCE", property: "simulation-distance", label: "Simulation distance", description: "Chunk radius around players where entities and blocks tick (3–32).", category: "performance", kind: "integer", options: [], default_value: "10", min: 3, max: 32 },
  { key: "MAX_TICK_TIME", property: "max-tick-time", label: "Max tick time (ms)", description: "Watchdog timeout per tick in ms (-1 disables watchdog).", category: "performance", kind: "integer", options: [], default_value: "60000", min: -1, max: 3600000 },
  { key: "SERVER_PORT", property: "server-port", label: "Server port", description: "TCP port Minecraft listens on inside the container.", category: "performance", kind: "integer", options: [], default_value: "25565", min: 1, max: 65535 },
  { key: "ENABLE_RCON", property: "enable-rcon", label: "Enable RCON", description: "Enable remote console protocol (used by Masafumi's console).", category: "performance", kind: "boolean", options: [], default_value: "true", min: null, max: null },
  { key: "RCON_PORT", property: "rcon.port", label: "RCON port", description: "Port for the RCON listener.", category: "performance", kind: "integer", options: [], default_value: "25575", min: 1, max: 65535 },
  { key: "ENABLE_QUERY", property: "enable-query", label: "Enable GS4 Query", description: "Enable GameSpy4 server query protocol.", category: "performance", kind: "boolean", options: [], default_value: "false", min: null, max: null },
  { key: "QUERY_PORT", property: "query.port", label: "Query port", description: "UDP port for GS4 query listener.", category: "performance", kind: "integer", options: [], default_value: "25565", min: 1, max: 65535 },
  { key: "RESOURCE_PACK", property: "resource-pack", label: "Resource pack URL", description: "Optional download URL for a server resource pack.", category: "controls", kind: "string", options: [], default_value: "", min: null, max: null },
  { key: "RESOURCE_PACK_SHA1", property: "resource-pack-sha1", label: "Resource pack SHA-1", description: "Optional SHA-1 checksum for the resource pack.", category: "controls", kind: "string", options: [], default_value: "", min: null, max: null },
  { key: "RESOURCE_PACK_ENFORCE", property: "require-resource-pack", label: "Require resource pack", description: "Disconnect players who decline the server resource pack.", category: "controls", kind: "boolean", options: [], default_value: "false", min: null, max: null },
  { key: "OVERRIDE_SERVER_PROPERTIES", property: "(itzg control)", label: "Override server.properties", description: "When false, keeps manual edits made directly to server.properties.", category: "controls", kind: "boolean", options: [], default_value: "true", min: null, max: null },
  { key: "SKIP_SERVER_PROPERTIES", property: "(itzg control)", label: "Skip server.properties", description: "Skip generating or touching server.properties at startup.", category: "controls", kind: "boolean", options: [], default_value: "false", min: null, max: null },
  { key: "DUMP_SERVER_PROPERTIES", property: "(itzg control)", label: "Dump server.properties", description: "Log the final server.properties contents before server start.", category: "controls", kind: "boolean", options: [], default_value: "false", min: null, max: null },
];

// --- the mock surface (mirrors `realApi` in ./api) ------------------------------
export const mockApi = {
  health: async (): Promise<Health> => {
    await delay(60);
    return {
      status: "ok",
      mock: true,
      socket: "mock (browser-only)",
      engine: { version: "6.1.3 (mock)", api_version: "1.44", os: "linux", arch: "amd64" },
      error: null,
      compose_project: "minecraft",
      compose_dir: "/root/minecraft",
    };
  },
  containers: async (): Promise<ContainerSummary[]> => {
    await delay();
    return containers.map(summaryOf);
  },
  container: async (id: string): Promise<ContainerDetail> => {
    await delay();
    return detailOf(find(id));
  },
  start: (id: string) => lifecycle(id, "start"),
  stop: (id: string) => lifecycle(id, "stop"),
  restart: (id: string) => lifecycle(id, "restart"),
  kill: (id: string) => lifecycle(id, "kill"),
  stats: async (id: string): Promise<Stats> => {
    await delay(40);
    const c = find(id);
    const running = c.state === "running";
    const used = running ? Math.round(1.45e9 + (Math.random() - 0.5) * 2e8) : 0;
    const limit = 8_589_934_592;
    return {
      cpu_percent: running ? 8 + Math.random() * 14 : 0,
      memory_used_bytes: used,
      memory_limit_bytes: limit,
      memory_percent: (used / limit) * 100,
      pids: running ? 38 + Math.round(Math.random() * 9) : 0,
    };
  },
  minecraft: async (): Promise<MinecraftSummary> => {
    await delay();
    const mc = containers.find((c) => c.isMinecraft);
    if (!mc) throw new Error("mock minecraft container missing");
    return {
      container_name: mc.name,
      found: true,
      container: detailOf(mc),
      properties: MC_PROPERTY_KEYS.filter(([k]) => k in MC_ENV).map(([key, label]) => ({
        key,
        label,
        value: MC_ENV[key],
      })),
      via: "compose",
    };
  },
  minecraftProperties: async (): Promise<MinecraftPropertiesResponse> => {
    await delay(60);
    return {
      editable: true,
      override_file: "compose.override.yml",
      properties: MOCK_ITZG_SPECS.map(({ alias, ...spec }) => {
        const overrideValue = mockOverrides.get(spec.key) ?? null;
        const envVal = MC_ENV[spec.key] ?? (alias ? MC_ENV[alias] : undefined) ?? null;
        return {
          ...spec,
          value: overrideValue ?? envVal,
          override_value: overrideValue,
        };
      }),
    };
  },
  updateMinecraftProperties: async (
    updates: Record<string, string | null>,
    apply = true,
  ): Promise<UpdatePropertiesResponse> => {
    await delay(180);
    for (const [k, v] of Object.entries(updates)) {
      if (v === null) {
        mockOverrides.delete(k);
      } else {
        mockOverrides.set(k, v);
        if (apply) MC_ENV[k] = v;
      }
    }
    const overrides = Object.fromEntries(mockOverrides.entries());
    return {
      ok: true,
      applied: apply,
      overrides,
      compose_result: apply
        ? actionResult("up -d mc", "[+] Running 1/1\n ✔ Container minecraft-mc-1 Recreated")
        : null,
    };
  },
  images: async (): Promise<ImageInfo[]> => {
    await delay();
    return [
      { id: containers[0].imageId, short_id: shortId(containers[0].imageId), repo_tags: [containers[0].image], size_bytes: 917_153_350, created: null },
      { id: containers[1].imageId, short_id: shortId(containers[1].imageId), repo_tags: [containers[1].image], size_bytes: 12_400_000, created: null },
      { id: containers[2].imageId, short_id: shortId(containers[2].imageId), repo_tags: [containers[2].image], size_bytes: 3_500_000, created: null },
    ];
  },
  exec: async (id: string, cmd: string[]): Promise<ExecResult> => {
    await delay(220);
    find(id);
    if (cmd[0] === "mc-send-to-console") {
      const out = serverCommand(cmd.slice(1).join(" "));
      return { exit_code: 0, stdout: out, stderr: "", output: out };
    }
    if (cmd[0] === "sh" && cmd[1] === "-c") return shellCommand(cmd.slice(2).join(" "));
    const out = serverCommand(cmd.join(" "));
    return { exit_code: 0, stdout: out, stderr: "", output: out };
  },
  console: async (id: string, command: string): Promise<ExecResult> => {
    await delay(180);
    find(id);
    const out = `[mock RCON] ${serverCommand(command)}`;
    return { exit_code: 0, stdout: out, stderr: "", output: out };
  },
  compose: async (): Promise<ComposeStatus> => {
    await delay();
    const stack = containers.filter((c) => c.composeProject === "minecraft");
    return {
      configured: true,
      project: "minecraft",
      dir: "/root/minecraft",
      compose_file: "compose.yml",
      docker_host: "unix:///run/user/1000/podman/podman.sock",
      compose_version: "5.0.2 (mock)",
      config_valid: true,
      services: stack.map(composeServiceOf),
      error: null,
    };
  },
  composeUp: async (): Promise<ComposeActionResult> => {
    await delay(300);
    for (const c of containers) if (c.composeProject === "minecraft") setRunning(c, true, "start");
    return actionResult("up", "[+] Running 2/2\n ✔ Container minecraft-mc-1 Started\n ✔ Container minecraft-wormhole-1 Started");
  },
  composeDown: async (volumes = false): Promise<ComposeActionResult> => {
    await delay(300);
    for (const c of containers) if (c.composeProject === "minecraft") setRunning(c, false, "stop");
    return actionResult("down", `[+] Running 2/2\n ✔ Container minecraft-mc-1 Removed\n ✔ Container minecraft-wormhole-1 Removed${volumes ? "\n ✔ Volume minecraft_mc-data Removed" : ""}`);
  },
  composePull: async (): Promise<ComposeActionResult> => {
    await delay(400);
    return actionResult("pull", "mc Pulling\n Image docker.io/itzg/minecraft-server:latest Pulled");
  },
  files: async (_id: string, path: string, recursive = false): Promise<FileEntry[]> => {
    await delay(80);
    return listDir(path, recursive);
  },
  readFile: async (_id: string, path: string, forceText = false): Promise<FileContent> => {
    await delay(80);
    const f = mockFiles.get(path);
    if (!f) throw new Error(`no such file: ${path}`);
    const byteSize = f.content != null
      ? f.content.length
      : f.contentBase64
        ? Math.floor((f.contentBase64.length * 3) / 4)
        : 4096;
    if (forceText) {
      return {
        path,
        binary: false,
        content: f.content ?? (f.contentBase64 ? atob(f.contentBase64) : ""),
        content_base64: null,
        size_bytes: byteSize,
        modified_epoch: f.modified,
      };
    }
    return {
      path,
      binary: f.binary,
      content: f.content,
      content_base64: f.contentBase64 ?? null,
      size_bytes: byteSize,
      modified_epoch: f.modified,
    };
  },
  writeFile: async (_id: string, path: string, content: string) => {
    await delay(80);
    const parts = path.split("/").filter(Boolean);
    for (let i = 1; i < parts.length; i++) {
      mockDirs.add("/" + parts.slice(0, i).join("/"));
    }
    mockFiles.set(path, { content, binary: false, modified: Math.floor(Date.now() / 1000) });
    return { ok: true, path };
  },
  writeFileBase64: async (_id: string, path: string, contentBase64: string) => {
    await delay(80);
    const parts = path.split("/").filter(Boolean);
    for (let i = 1; i < parts.length; i++) {
      mockDirs.add("/" + parts.slice(0, i).join("/"));
    }
    mockFiles.set(path, {
      content: null,
      contentBase64,
      binary: true,
      modified: Math.floor(Date.now() / 1000),
    });
    return { ok: true, path };
  },
  moveFile: async (_id: string, from: string, destDir: string) => {
    await delay(80);
    const dest = `${normalizeDir(destDir)}/${from.split("/").pop()}`;
    for (const d of [...mockDirs]) {
      if (d === from || d.startsWith(`${from}/`)) {
        mockDirs.add(dest + d.slice(from.length));
        mockDirs.delete(d);
      }
    }
    for (const [p, f] of [...mockFiles]) {
      if (p === from || p.startsWith(`${from}/`)) {
        mockFiles.set(dest + p.slice(from.length), f);
        mockFiles.delete(p);
      }
    }
    return { ok: true, path: dest };
  },
  renameFile: async (_id: string, path: string, newName: string) => {
    await delay(80);
    if (path === "/data") throw new Error("cannot rename /data itself");
    const name = newName.trim();
    if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\\")) {
      throw new Error("invalid file name: must not be empty, `.`, `..`, or contain path separators");
    }
    const isFile = mockFiles.has(path);
    const isDir = mockDirs.has(path);
    if (!isFile && !isDir) throw new Error(`no such file: ${path}`);
    const lastSlash = path.lastIndexOf("/");
    const parent = lastSlash > 0 ? path.slice(0, lastSlash) : "/data";
    const target = `${parent}/${name}`;
    if (target === path) return { ok: true, path: target };
    if (mockFiles.has(target) || mockDirs.has(target)) {
      throw new Error(`already exists: ${target}`);
    }
    if (isFile) {
      const f = mockFiles.get(path)!;
      mockFiles.delete(path);
      mockFiles.set(target, f);
      return { ok: true, path: target };
    }
    const prefix = `${path}/`;
    for (const d of [...mockDirs]) {
      if (d === path || d.startsWith(prefix)) {
        mockDirs.delete(d);
        mockDirs.add(`${target}${d.slice(path.length)}`);
      }
    }
    for (const [p, f] of [...mockFiles]) {
      if (p.startsWith(prefix)) {
        mockFiles.delete(p);
        mockFiles.set(`${target}${p.slice(path.length)}`, f);
      }
    }
    return { ok: true, path: target };
  },
  createDir: async (_id: string, parent: string, name: string) => {
    await delay(80);
    const normParent = normalizeDir(parent);
    const trimmed = name.trim();
    if (!trimmed || trimmed === "." || trimmed === ".." || trimmed.includes("/") || trimmed.includes("\\")) {
      throw new Error("invalid name: must not be empty, `.`, `..`, or contain path separators");
    }
    if (!mockDirs.has(normParent)) {
      throw new Error(`parent directory not found: ${normParent}`);
    }
    const target = `${normParent}/${trimmed}`;
    if (mockFiles.has(target) || mockDirs.has(target)) {
      throw new Error(`already exists: ${target}`);
    }
    mockDirs.add(target);
    return { ok: true, path: target };
  },
  copyFile: async (_id: string, from: string, destDir: string) => {
    await delay(80);
    const normDest = normalizeDir(destDir);
    if (normDest === from || normDest.startsWith(`${from}/`)) {
      throw new Error("cannot copy a folder into itself");
    }
    const isFile = mockFiles.has(from);
    const isDir = mockDirs.has(from);
    if (!isFile && !isDir) throw new Error(`no such file: ${from}`);
    mockDirs.add(normDest);
    const origName = from.split("/").pop() ?? from;
    const candidate = (n: number) => {
      const suffix = n === 1 ? " (copy)" : ` (copy ${n})`;
      if (isDir) return `${origName}${suffix}`;
      const dot = origName.lastIndexOf(".");
      return dot > 0 ? `${origName.slice(0, dot)}${suffix}${origName.slice(dot)}` : `${origName}${suffix}`;
    };
    let target = `${normDest}/${origName}`;
    let n = 1;
    while (mockFiles.has(target) || mockDirs.has(target)) {
      target = `${normDest}/${candidate(n++)}`;
    }
    if (isFile) {
      mockFiles.set(target, clone(mockFiles.get(from)!));
      return { ok: true, path: target };
    }
    const prefix = `${from}/`;
    for (const d of [...mockDirs]) {
      if (d === from || d.startsWith(prefix)) {
        mockDirs.add(`${target}${d.slice(from.length)}`);
      }
    }
    for (const [p, f] of [...mockFiles]) {
      if (p.startsWith(prefix)) {
        mockFiles.set(`${target}${p.slice(from.length)}`, clone(f));
      }
    }
    return { ok: true, path: target };
  },
  downloadFile: async (_id: string, path: string): Promise<Blob> => {
    await delay(60);
    const f = mockFiles.get(path);
    if (!f) throw new Error(`no such file: ${path}`);
    if (f.contentBase64) {
      const bin = atob(f.contentBase64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: "application/octet-stream" });
    }
    return new Blob([f.content ?? ""], { type: "application/octet-stream" });
  },
  deleteFile: async (_id: string, path: string) => {
    await delay(80);
    if (path === "/data") throw new Error("cannot delete /data itself");
    if (mockDirs.has(path)) {
      const prefix = `${path}/`;
      const hasChildren =
        [...mockFiles.keys()].some((p) => p.startsWith(prefix)) ||
        [...mockDirs].some((d) => d.startsWith(prefix));
      if (hasChildren) throw new Error(`directory is not empty: ${path}`);
      mockDirs.delete(path);
      return { ok: true, path };
    }
    if (!mockFiles.has(path)) throw new Error(`no such file: ${path}`);
    mockFiles.delete(path);
    return { ok: true, path };
  },
  composeRestart: async (service?: string): Promise<ComposeActionResult> => {
    await delay(300);
    for (const c of containers) {
      if (c.composeProject === "minecraft" && (!service || c.composeService === service)) {
        setRunning(c, true, "restart");
      }
    }
    return actionResult("restart", service ? `Container minecraft-${service}-1 Restarted` : "[+] Running 2/2\n ✔ Container minecraft-mc-1 Restarted\n ✔ Container minecraft-wormhole-1 Restarted");
  },
  settings: async (): Promise<ServerPanelSettings> => {
    await delay(40);
    return clone(mockPanelSettings);
  },
  updateSettings: async (settings: ServerPanelSettings): Promise<ServerPanelSettings> => {
    await delay(40);
    mockPanelSettings = clone(settings);
    return clone(settings);
  },
};
