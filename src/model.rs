//! DTOs returned by the HTTP API, plus conversions from Bollard's
//! Docker-compatible types (which is what Podman's socket serves).
//!
//! The API exposes only these DTOs — never Bollard types directly — so the
//! mock client and a future native-libpod client can produce the same JSON.

use bollard::models::{
    ContainerInspectResponse, ContainerStatsResponse, ContainerSummary, ImageSummary, SystemVersion,
};
use serde::Serialize;
use std::collections::BTreeMap;

fn enum_string<T: Serialize>(value: &T) -> String {
    serde_json::to_value(value)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default()
}

fn short_id(id: &str) -> String {
    id.chars().take(12).collect()
}

/// Environment values that look like secrets are never sent to the browser.
fn is_secret_key(key: &str) -> bool {
    let k = key.to_ascii_uppercase();
    k.contains("PASSWORD")
        || k.contains("PASSWD")
        || k.contains("SECRET")
        || k.contains("TOKEN")
        || k.ends_with("_KEY")
}

pub const REDACTED: &str = "redacted";

fn redact_env(env: &BTreeMap<String, String>) -> BTreeMap<String, String> {
    env.iter()
        .map(|(k, v)| {
            (
                k.clone(),
                if is_secret_key(k) {
                    REDACTED.to_string()
                } else {
                    v.clone()
                },
            )
        })
        .collect()
}

fn parse_env(entries: &[String]) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for entry in entries {
        match entry.split_once('=') {
            Some((k, v)) => {
                map.insert(k.to_string(), v.to_string());
            }
            None => {
                map.insert(entry.clone(), String::new());
            }
        }
    }
    redact_env(&map)
}

#[derive(Debug, Clone, Serialize)]
pub struct PodmanVersion {
    pub version: String,
    pub api_version: String,
    pub os: Option<String>,
    pub arch: Option<String>,
}

impl From<&SystemVersion> for PodmanVersion {
    fn from(v: &SystemVersion) -> Self {
        Self {
            version: v.version.clone().unwrap_or_default(),
            api_version: v.api_version.clone().unwrap_or_default(),
            os: v.os.clone(),
            arch: v.arch.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct PortDto {
    pub container_port: u16,
    pub host_port: Option<u16>,
    pub protocol: String,
    pub host_ip: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ContainerSummaryDto {
    pub id: String,
    pub short_id: String,
    pub name: String,
    pub image: String,
    pub image_id: Option<String>,
    /// Coarse lifecycle state: created|running|paused|restarting|exited|dead|removing
    pub state: String,
    /// Human-readable status from Podman, e.g. "Up 3 hours (healthy)".
    pub status: String,
    pub health: Option<String>,
    pub created: Option<String>,
    pub ports: Vec<PortDto>,
    pub labels: BTreeMap<String, String>,
    pub is_minecraft: bool,
    /// `com.docker.compose.*` labels, when the container belongs to a
    /// Compose project (see [`compose_fields`]).
    pub compose_project: Option<String>,
    pub compose_service: Option<String>,
    pub compose_working_dir: Option<String>,
    /// Explicit role from `masafumi.role` (normalized: `server`/`sidecar`),
    /// or `None` when the stack doesn't label its services.
    pub role: Option<String>,
    /// True when this container is an explicitly-labelled sidecar.
    pub is_sidecar: bool,
}

/// Normalize a `masafumi.role` label value. `server` is the actual
/// Minecraft service; `sidecar` marks auxiliaries (e.g. wormhole).
/// Unknown non-empty values are preserved (lowercased) for display.
pub fn normalize_role(raw: &str) -> Option<String> {
    let v = raw.trim().to_ascii_lowercase();
    match v.as_str() {
        "" => None,
        "server" | "minecraft" | "minecraft-server" | "minecraft_server" | "primary" | "main"
        | "actual" => Some("server".into()),
        "sidecar" => Some("sidecar".into()),
        other => Some(other.to_string()),
    }
}

/// Role assigned via labels, in precedence order: `masafumi.role`,
/// then the boolean shorthands `masafumi.minecraft=true` (server) and
/// `masafumi.sidecar=true` (sidecar).
pub fn masafumi_role(labels: &BTreeMap<String, String>) -> Option<String> {
    if let Some(v) = labels.get("masafumi.role") {
        if let Some(role) = normalize_role(v) {
            return Some(role);
        }
    }
    let truthy = |key: &str| {
        labels
            .get(key)
            .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "true" | "1" | "yes"))
            .unwrap_or(false)
    };
    if truthy("masafumi.minecraft") {
        return Some("server".into());
    }
    if truthy("masafumi.sidecar") {
        return Some("sidecar".into());
    }
    None
}

/// Extract the managed-Compose identity from container labels.
///
/// Docker Compose stamps every container it creates (also when the engine
/// is Podman) with `com.docker.compose.project`, `.service` and
/// `.project.working_dir`. That is how Masafumi *adopts* an existing
/// stack such as ryou's `minecraft-mc-1` / `minecraft-wormhole-1`
/// instead of assuming a hand-run container literally named `minecraft`.
pub fn compose_fields(
    labels: &BTreeMap<String, String>,
) -> (Option<String>, Option<String>, Option<String>) {
    let get = |key: &str| labels.get(key).filter(|v| !v.is_empty()).cloned();
    (
        get("com.docker.compose.project"),
        get("com.docker.compose.service"),
        get("com.docker.compose.project.working_dir"),
    )
}

pub fn is_minecraft_container(
    name: &str,
    image: &str,
    compose_service: Option<&str>,
    role: Option<&str>,
    mc_container: &str,
    mc_service: &str,
) -> bool {
    // Explicit labels win over every heuristic: a labelled server is
    // the Minecraft container even if renamed, and a labelled sidecar
    // never is — even if it happens to run a minecraft-ish image.
    if role == Some("server") {
        return true;
    }
    if role == Some("sidecar") {
        return false;
    }
    name == mc_container
        || image.to_ascii_lowercase().contains("minecraft")
        || compose_service == Some(mc_service)
}

pub fn summary_from(
    s: &ContainerSummary,
    mc_container: &str,
    mc_service: &str,
) -> ContainerSummaryDto {
    let name = s
        .names
        .as_ref()
        .and_then(|names| names.first())
        .map(|n| n.trim_start_matches('/').to_string())
        .unwrap_or_default();
    let image = s.image.clone().unwrap_or_default();
    let labels: BTreeMap<String, String> =
        s.labels.clone().unwrap_or_default().into_iter().collect();
    let (compose_project, compose_service, compose_working_dir) = compose_fields(&labels);
    let role = masafumi_role(&labels);
    let is_minecraft = is_minecraft_container(
        &name,
        &image,
        compose_service.as_deref(),
        role.as_deref(),
        mc_container,
        mc_service,
    );
    ContainerSummaryDto {
        id: s.id.clone().unwrap_or_default(),
        short_id: short_id(s.id.as_deref().unwrap_or_default()),
        name,
        image,
        image_id: s.image_id.clone(),
        state: s.state.as_ref().map(enum_string).unwrap_or_default(),
        status: s.status.clone().unwrap_or_default(),
        health: s.health.as_ref().map(|h| enum_string(&h.status)),
        created: s.created.map(|ts| ts.to_string()),
        ports: s
            .ports
            .as_ref()
            .map(|ports| {
                ports
                    .iter()
                    .map(|p| PortDto {
                        container_port: p.private_port,
                        host_port: p.public_port,
                        protocol: {
                            let t = enum_string(&p.typ).to_ascii_lowercase();
                            if t.is_empty() {
                                "tcp".into()
                            } else {
                                t
                            }
                        },
                        host_ip: p.ip.clone(),
                    })
                    .collect()
            })
            .unwrap_or_default(),
        labels,
        is_minecraft,
        compose_project,
        compose_service,
        compose_working_dir,
        is_sidecar: role.as_deref() == Some("sidecar"),
        role,
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct MountDto {
    pub typ: String,
    pub name: Option<String>,
    pub source: String,
    pub destination: String,
    pub rw: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct LogLine {
    /// "stdout", "stderr", "console", …
    pub stream: String,
    pub line: String,
}

impl LogLine {
    pub fn stdout(line: impl Into<String>) -> Self {
        Self {
            stream: "stdout".into(),
            line: line.into(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ContainerDetailDto {
    pub id: String,
    pub short_id: String,
    pub name: String,
    pub image: String,
    pub running: bool,
    pub status: String,
    pub health: Option<String>,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub exit_code: Option<i64>,
    pub oom_killed: bool,
    pub pid: Option<i64>,
    pub restart_count: Option<i64>,
    pub created: Option<String>,
    pub cmd: Vec<String>,
    pub entrypoint: Vec<String>,
    /// Container environment, with secret-looking values redacted.
    pub env: BTreeMap<String, String>,
    pub labels: BTreeMap<String, String>,
    pub mounts: Vec<MountDto>,
    pub networks: Vec<String>,
    pub exposed_ports: Vec<String>,
    pub is_minecraft: bool,
    pub compose_project: Option<String>,
    pub compose_service: Option<String>,
    pub compose_working_dir: Option<String>,
    pub role: Option<String>,
    pub is_sidecar: bool,
}

pub fn detail_from(
    c: &ContainerInspectResponse,
    mc_container: &str,
    mc_service: &str,
) -> ContainerDetailDto {
    let name = c
        .name
        .clone()
        .unwrap_or_default()
        .trim_start_matches('/')
        .to_string();
    let config = c.config.as_ref();
    let image = config
        .and_then(|cfg| cfg.image.clone())
        .or_else(|| c.image.clone())
        .unwrap_or_default();
    let state = c.state.as_ref();
    let env = config
        .and_then(|cfg| cfg.env.as_ref())
        .map(|entries| parse_env(entries))
        .unwrap_or_default();
    let labels: BTreeMap<String, String> = config
        .and_then(|cfg| cfg.labels.clone())
        .unwrap_or_default()
        .into_iter()
        .collect();
    let (compose_project, compose_service, compose_working_dir) = compose_fields(&labels);
    let role = masafumi_role(&labels);
    let is_mc = is_minecraft_container(
        &name,
        &image,
        compose_service.as_deref(),
        role.as_deref(),
        mc_container,
        mc_service,
    );
    ContainerDetailDto {
        id: c.id.clone().unwrap_or_default(),
        short_id: short_id(c.id.as_deref().unwrap_or_default()),
        name: name.clone(),
        image: image.clone(),
        running: state.and_then(|s| s.running).unwrap_or(false),
        status: state
            .and_then(|s| s.status.as_ref().map(enum_string))
            .unwrap_or_default(),
        health: state
            .and_then(|s| s.health.as_ref())
            .and_then(|h| h.status.as_ref().map(enum_string)),
        started_at: state.and_then(|s| s.started_at.clone()),
        finished_at: state.and_then(|s| s.finished_at.clone()),
        exit_code: state.and_then(|s| s.exit_code),
        oom_killed: state.and_then(|s| s.oom_killed).unwrap_or(false),
        pid: state.and_then(|s| s.pid),
        restart_count: c.restart_count,
        created: c.created.clone(),
        cmd: config.and_then(|cfg| cfg.cmd.clone()).unwrap_or_default(),
        entrypoint: config
            .and_then(|cfg| cfg.entrypoint.clone())
            .unwrap_or_default(),
        is_minecraft: is_mc,
        compose_project,
        compose_service,
        compose_working_dir,
        is_sidecar: role.as_deref() == Some("sidecar"),
        role,
        labels,
        mounts: c
            .mounts
            .as_ref()
            .map(|mounts| {
                mounts
                    .iter()
                    .map(|m| MountDto {
                        typ: m.typ.clone().unwrap_or_default(),
                        name: m.name.clone(),
                        source: m.source.clone().unwrap_or_default(),
                        destination: m.destination.clone().unwrap_or_default(),
                        rw: m.rw.unwrap_or(false),
                    })
                    .collect()
            })
            .unwrap_or_default(),
        networks: c
            .network_settings
            .as_ref()
            .and_then(|ns| ns.networks.as_ref())
            .map(|networks| networks.keys().cloned().collect())
            .unwrap_or_default(),
        // Bollard 0.22 models exposed_ports as a plain list.
        exposed_ports: config
            .and_then(|cfg| cfg.exposed_ports.clone())
            .unwrap_or_default(),
        env,
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct StatsDto {
    pub cpu_percent: f64,
    pub memory_used_bytes: u64,
    pub memory_limit_bytes: u64,
    pub memory_percent: f64,
    pub pids: u64,
}

pub fn stats_from(s: &ContainerStatsResponse) -> StatsDto {
    let cpu = s.cpu_stats.as_ref();
    let precpu = s.precpu_stats.as_ref();
    let cpu_percent = match (cpu, precpu) {
        (Some(cur), Some(prev)) => {
            let cur_usage = cur
                .cpu_usage
                .as_ref()
                .and_then(|u| u.total_usage)
                .unwrap_or(0) as f64;
            let prev_usage = prev
                .cpu_usage
                .as_ref()
                .and_then(|u| u.total_usage)
                .unwrap_or(0) as f64;
            let cur_system = cur.system_cpu_usage.unwrap_or(0) as f64;
            let prev_system = prev.system_cpu_usage.unwrap_or(0) as f64;
            let cpus = cur.online_cpus.unwrap_or(1) as f64;
            let cpu_delta = cur_usage - prev_usage;
            let system_delta = cur_system - prev_system;
            if system_delta > 0.0 && cpu_delta > 0.0 {
                cpu_delta / system_delta * cpus * 100.0
            } else {
                0.0
            }
        }
        _ => 0.0,
    };
    let mem = s.memory_stats.as_ref();
    // cgroup v2 reports page cache in `usage`; Docker subtracts `inactive_file`
    // so the number matches what `docker stats` shows.
    let inactive_file = mem
        .and_then(|m| m.stats.as_ref())
        .and_then(|stats| stats.get("inactive_file"))
        .copied()
        .unwrap_or(0);
    let memory_used = mem
        .map(|m| m.usage.unwrap_or(0))
        .unwrap_or(0)
        .saturating_sub(inactive_file);
    let memory_limit = mem.and_then(|m| m.limit).unwrap_or(0);
    StatsDto {
        cpu_percent,
        memory_used_bytes: memory_used,
        memory_limit_bytes: memory_limit,
        memory_percent: if memory_limit > 0 {
            memory_used as f64 / memory_limit as f64 * 100.0
        } else {
            0.0
        },
        pids: s.pids_stats.as_ref().and_then(|p| p.current).unwrap_or(0),
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ExecResultDto {
    pub exit_code: Option<i64>,
    pub stdout: String,
    pub stderr: String,
    /// stdout and stderr interleaved, as received.
    pub output: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImageDto {
    pub id: String,
    pub short_id: String,
    pub repo_tags: Vec<String>,
    pub size_bytes: i64,
    pub created: Option<String>,
}

impl From<&ImageSummary> for ImageDto {
    fn from(img: &ImageSummary) -> Self {
        let id = img.id.clone();
        Self {
            short_id: short_id(id.trim_start_matches("sha256:")),
            id,
            repo_tags: img.repo_tags.clone(),
            size_bytes: img.size,
            created: (img.created != 0).then(|| img.created.to_string()),
        }
    }
}

/// One `itzg/minecraft-server` setting, in the order the UI presents them.
#[derive(Debug, Clone, Serialize)]
pub struct McProperty {
    pub key: String,
    pub label: String,
    pub value: String,
}

/// Known itzg environment variables and their display labels, in UI order.
pub const MC_PROPERTY_KEYS: &[(&str, &str)] = &[
    ("TYPE", "Server type"),
    ("VERSION", "Minecraft version"),
    ("LEVEL", "World / level"),
    ("SEED", "Seed"),
    ("MEMORY", "Memory"),
    ("MAX_PLAYERS", "Max players"),
    ("VIEW_DISTANCE", "View distance"),
    ("DIFFICULTY", "Difficulty"),
    ("GAMEMODE", "Gamemode"),
    ("PVP", "PvP"),
    ("ONLINE_MODE", "Online mode"),
    ("WHITELIST", "Whitelist"),
    ("MOTD", "MOTD"),
    ("SERVER_PORT", "Server port"),
    ("ENABLE_RCON", "RCON"),
    ("RCON_PORT", "RCON port"),
    ("QUERY_ENABLED", "Query"),
    ("QUERY_PORT", "Query port"),
    ("ENABLE_AUTOPAUSE", "Autopause"),
    ("ENABLE_AUTOSTOP", "Autostop"),
    ("EULA", "EULA accepted"),
    ("TZ", "Timezone"),
];

pub fn mc_properties(env: &BTreeMap<String, String>) -> Vec<McProperty> {
    MC_PROPERTY_KEYS
        .iter()
        .filter_map(|(key, label)| {
            env.get(*key).map(|value| McProperty {
                key: key.to_string(),
                label: label.to_string(),
                value: value.clone(),
            })
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Compose stack DTOs (`docker compose` against the Podman engine)
// ---------------------------------------------------------------------------

/// One service in the adopted Compose project.
#[derive(Debug, Clone, Serialize)]
pub struct ComposeServiceDto {
    pub name: String,
    pub container_name: Option<String>,
    pub container_id: Option<String>,
    pub short_id: Option<String>,
    pub image: Option<String>,
    /// `running|exited|created|…` from `compose ps`, or `absent` when the
    /// service is defined in the file but has no container yet.
    pub state: String,
    pub status: String,
    /// `server` for the actual Minecraft service (labelled, or the
    /// `MC_SERVICE` service by default), `sidecar` for labelled
    /// auxiliaries, else `None`.
    pub role: Option<String>,
}

/// Status of the adopted Compose project. Returned with HTTP 200 even
/// when `configured` is false or `config_valid` is false, so the UI can
/// show setup guidance instead of an error state.
#[derive(Debug, Clone, Serialize)]
pub struct ComposeStatusDto {
    pub configured: bool,
    pub project: Option<String>,
    pub dir: Option<String>,
    pub compose_file: Option<String>,
    /// `DOCKER_HOST` handed to the Compose CLI (the Podman socket).
    pub docker_host: Option<String>,
    pub compose_version: Option<String>,
    /// Result of `docker compose config --quiet`; `None` if not checked.
    pub config_valid: Option<bool>,
    pub services: Vec<ComposeServiceDto>,
    pub error: Option<String>,
}

impl ComposeStatusDto {
    pub fn not_configured(hint: String) -> Self {
        Self {
            configured: false,
            project: None,
            dir: None,
            compose_file: None,
            docker_host: None,
            compose_version: None,
            config_valid: None,
            services: Vec::new(),
            error: Some(hint),
        }
    }
}

/// Result of a Compose lifecycle action (`up`, `down`, `pull`, `restart`).
/// A non-zero exit is reported with `ok: false` in a 200 response so the
/// UI can show the CLI output; transport failures (no CLI, no socket)
/// are API errors instead.
#[derive(Debug, Clone, Serialize)]
pub struct ComposeActionResultDto {
    pub ok: bool,
    pub action: String,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

// ---------------------------------------------------------------------------
// Files inside the server container (the sketch's Files view), rooted /data
// ---------------------------------------------------------------------------

/// Max size of a text file the editor will open or write (1 MiB).
pub const MAX_TEXT_FILE_BYTES: u64 = 1_048_576;

/// Max size of a binary NBT file the NBT editor will open or write (8 MiB).
pub const MAX_NBT_FILE_BYTES: u64 = 8 * 1024 * 1024;

/// Max size of a file uploaded through the web UI (24 MiB).
pub const MAX_UPLOAD_FILE_BYTES: u64 = 24 * 1024 * 1024;

/// Max size of a file downloaded raw through the web UI (64 MiB).
pub const MAX_DOWNLOAD_FILE_BYTES: u64 = 64 * 1024 * 1024;

/// One entry in a container directory listing.
#[derive(Debug, Clone, Serialize)]
pub struct FileEntryDto {
    pub name: String,
    /// Absolute path inside the container (always under `/data`).
    pub path: String,
    pub is_dir: bool,
    pub size_bytes: i64,
    pub modified_epoch: Option<i64>,
}

/// File content for the editor. Binary files (known binary extension,
/// oversized, or non-text content) come back with `binary: true` and
/// `content: None`; supported NBT files also include `content_base64`.
#[derive(Debug, Clone, Serialize)]
pub struct FileContentDto {
    pub path: String,
    pub binary: bool,
    pub content: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_base64: Option<String>,
    pub size_bytes: i64,
    pub modified_epoch: Option<i64>,
}

/// Normalize a requested container path and confine it to `/data`.
/// Rejects `..` escapes and anything outside the data volume, so the
/// Files API can never touch the rest of the container filesystem.
pub fn validate_data_path(path: &str) -> Result<String, crate::error::ApiError> {
    use crate::error::ApiError;
    let mut parts: Vec<&str> = Vec::new();
    for seg in path.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                return Err(ApiError::BadRequest(format!(
                    "path must stay inside /data: {path}"
                )))
            }
            s => parts.push(s),
        }
    }
    if parts.first() != Some(&"data") {
        return Err(ApiError::BadRequest(format!(
            "path must be inside /data: {path}"
        )));
    }
    Ok(format!("/{}", parts.join("/")))
}

/// Extensions that hold Minecraft NBT binary data and can be edited in the NBT editor.
pub fn is_nbt_path(path: &str) -> bool {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "dat" | "dat_old" | "nbt" | "schem" | "schematic"
    )
}

/// Extensions treated as binary without even reading the file as text
/// (jars/mods, archives, media, world chunks, NBT…).
pub fn is_binary_path(path: &str) -> bool {
    if is_nbt_path(path) {
        return true;
    }
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "jar"
            | "zip"
            | "gz"
            | "tgz"
            | "xz"
            | "bz2"
            | "7z"
            | "rar"
            | "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "ico"
            | "pdf"
            | "so"
            | "dll"
            | "exe"
            | "class"
            | "bin"
            | "mca"
            | "mcr"
            | "ogg"
            | "mp3"
            | "wav"
            | "wasm"
    )
}

const B64_TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard RFC 4648 base64 encoder (no external crate needed).
pub fn base64_encode(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(B64_TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            B64_TABLE[((n >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            B64_TABLE[(n & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

/// Standard RFC 4648 base64 decoder (ignores ASCII whitespace).
pub fn base64_decode(input: &str) -> Result<Vec<u8>, crate::error::ApiError> {
    let mut vals: Vec<u8> = Vec::with_capacity(input.len());
    let mut pad = 0usize;
    for b in input.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        if b == b'=' {
            pad += 1;
            vals.push(0);
            continue;
        }
        if pad > 0 {
            return Err(crate::error::ApiError::BadRequest(
                "invalid base64 padding".into(),
            ));
        }
        let v = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => {
                return Err(crate::error::ApiError::BadRequest(
                    "invalid base64 character".into(),
                ))
            }
        };
        vals.push(v);
    }
    if !vals.len().is_multiple_of(4) || pad > 2 {
        return Err(crate::error::ApiError::BadRequest(
            "invalid base64 length".into(),
        ));
    }
    let mut out = Vec::with_capacity((vals.len() / 4) * 3);
    for (idx, chunk) in vals.as_chunks::<4>().0.iter().enumerate() {
        let is_last = (idx + 1) * 4 == vals.len();
        let n = ((chunk[0] as u32) << 18)
            | ((chunk[1] as u32) << 12)
            | ((chunk[2] as u32) << 6)
            | (chunk[3] as u32);
        out.push(((n >> 16) & 0xff) as u8);
        if !is_last || pad < 2 {
            out.push(((n >> 8) & 0xff) as u8);
        }
        if !is_last || pad == 0 {
            out.push((n & 0xff) as u8);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_compose_labels() {
        let mut labels = BTreeMap::new();
        labels.insert("com.docker.compose.project".into(), "minecraft".into());
        labels.insert("com.docker.compose.service".into(), "mc".into());
        labels.insert(
            "com.docker.compose.project.working_dir".into(),
            "/root/minecraft".into(),
        );
        let (project, service, dir) = compose_fields(&labels);
        assert_eq!(project.as_deref(), Some("minecraft"));
        assert_eq!(service.as_deref(), Some("mc"));
        assert_eq!(dir.as_deref(), Some("/root/minecraft"));
        assert!(is_minecraft_container(
            "minecraft-mc-1",
            "itzg/minecraft-server:stable",
            service.as_deref(),
            None,
            "minecraft",
            "mc"
        ));
        assert!(!is_minecraft_container(
            "minecraft-wormhole-1",
            "ghcr.io/kessokunet/wormhole:main",
            Some("wormhole"),
            None,
            "minecraft",
            "mc"
        ));
        // Explicit roles override heuristics in both directions.
        assert!(is_minecraft_container(
            "whatever",
            "alpine",
            Some("svc"),
            Some("server"),
            "minecraft",
            "mc"
        ));
        assert!(!is_minecraft_container(
            "minecraft",
            "itzg/minecraft-server:stable",
            Some("mc"),
            Some("sidecar"),
            "minecraft",
            "mc"
        ));
        let mut role_labels = BTreeMap::new();
        role_labels.insert("masafumi.role".into(), "Sidecar".into());
        assert_eq!(masafumi_role(&role_labels).as_deref(), Some("sidecar"));
        role_labels.insert("masafumi.role".into(), "minecraft-server".into());
        assert_eq!(masafumi_role(&role_labels).as_deref(), Some("server"));
        let mut shorthand = BTreeMap::new();
        shorthand.insert("masafumi.sidecar".into(), "true".into());
        assert_eq!(masafumi_role(&shorthand).as_deref(), Some("sidecar"));
    }

    #[test]
    fn confines_paths_to_data() {
        assert_eq!(validate_data_path("/data").unwrap(), "/data");
        assert_eq!(
            validate_data_path("/data/config/x.ini").unwrap(),
            "/data/config/x.ini"
        );
        assert_eq!(
            validate_data_path("/data//config/./x.ini").unwrap(),
            "/data/config/x.ini"
        );
        assert!(validate_data_path("/data/../etc/passwd").is_err());
        assert!(validate_data_path("/etc/passwd").is_err());
        assert!(validate_data_path("relative/path").is_err());
        assert!(is_binary_path("/data/mods/foo.jar"));
        assert!(is_nbt_path("/data/world/level.dat"));
        assert!(!is_binary_path("/data/server.properties"));
        let sample = b"\x0a\x00\x00hello world\x00";
        let enc = base64_encode(sample);
        assert_eq!(base64_decode(&enc).unwrap(), sample);
    }
}
