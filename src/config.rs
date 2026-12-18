use std::env;
use std::path::{Path, PathBuf};

/// Runtime configuration, sourced from the environment.
///
/// | Variable          | Default                              | Meaning                              |
/// |-------------------|--------------------------------------|--------------------------------------|
/// | `HOST`            | `127.0.0.1`                          | bind address                         |
/// | `PORT`            | `8080`                               | bind port                            |
/// | `OCI_SOCKET`      | (discovered, see below)              | engine socket path (Podman or Docker; `PODMAN_SOCKET`/`DOCKER_SOCKET` accepted as aliases), or `tcp://host:port` |
/// | `CONTAINER_HOST`  | —                                    | `unix://…`/`tcp://…` socket (Podman convention)|
/// | `DOCKER_HOST`     | —                                    | `unix://…`/`tcp://…` socket (Docker convention)|
/// | `MC_CONTAINER`    | `minecraft`                          | container treated as "the server"    |
/// | `MC_SERVICE`      | `mc`                                 | Compose service treated as the server|
/// | `COMPOSE_DIR`     | discovered (see below)               | directory holding the compose file   |
/// | `COMPOSE_FILE`    | `compose.yml` if present             | compose file name/path               |
/// | `COMPOSE_PROJECT_NAME` | derived from `COMPOSE_DIR` basename | Compose project name              |
/// | `DOCKER_BIN`      | `docker`                             | Docker CLI (with Compose plugin); Compose is always pointed at Podman via `DOCKER_HOST` |
/// | `STATIC_DIR`      | `frontend/dist` if it exists         | built web UI directory               |
/// | `SETTINGS_FILE`   | `$DATA_DIR/.masafumi-settings.json`, else `<COMPOSE_DIR>/.masafumi-settings.json`, else `./.masafumi-settings.json` | server-side panel settings JSON file |
/// | `DATA_DIR`        | —                                    | directory holding the settings file when `SETTINGS_FILE` is unset |
/// | `PODMAN_MOCK`     | unset                                | `1` enables the in-memory mock clients|
#[derive(Debug, Clone)]
pub struct Config {
    pub host: String,
    pub port: u16,
    /// Resolved Podman API endpoint: a local unix socket, or a TCP
    /// address (e.g. `192.168.1.37:2375` on a remote host's LAN).
    pub socket_target: Option<SocketTarget>,
    /// Human-readable socket location for status/error messages.
    pub socket_display: String,
    pub mc_container: String,
    /// Whether `MC_CONTAINER` was set explicitly. When it was not, the
    /// Minecraft container is adopted from the Compose project instead
    /// (e.g. `minecraft-mc-1`), falling back to the name/image heuristics.
    pub mc_container_explicit: bool,
    /// Compose service treated as "the server" (`MC_SERVICE`, default `mc`).
    pub mc_service: String,
    /// Compose project directory, if discovered/configured.
    pub compose_dir: Option<PathBuf>,
    /// Compose file to pass via `-f` (file name in `compose_dir`, or as given).
    pub compose_file: Option<String>,
    /// Compose project name. Derived from the `compose_dir` basename when
    /// neither `COMPOSE_PROJECT_NAME` nor the directory gives one.
    pub compose_project: Option<String>,
    /// Docker CLI binary used for `docker compose …` (`DOCKER_BIN`).
    pub docker_bin: String,
    pub mock: bool,
    pub static_dir: Option<PathBuf>,
    /// File where server-side panel settings (branding, theme) are persisted.
    pub settings_file: PathBuf,
}

/// Podman API endpoint: a local unix socket or a TCP address.
/// TCP exists for talking to a remote host's `podman system service`
/// listener on a trusted network (e.g. `tcp://192.168.1.37:2375`);
/// see the security note in the README before exposing that service.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SocketTarget {
    Unix(PathBuf),
    /// `host:port`, as written after `tcp://`.
    Tcp(String),
}

impl SocketTarget {
    pub fn display(&self) -> String {
        match self {
            Self::Unix(path) => path.display().to_string(),
            Self::Tcp(addr) => format!("tcp://{addr}"),
        }
    }

    /// Value for `DOCKER_HOST` (used for `docker compose` children).
    pub fn docker_host(&self) -> String {
        match self {
            Self::Unix(path) => format!("unix://{}", path.display()),
            Self::Tcp(addr) => format!("tcp://{addr}"),
        }
    }

    fn is_reachable_candidate(&self) -> bool {
        match self {
            Self::Unix(path) => path.exists(),
            // Can't cheaply probe TCP here; an explicitly configured
            // TCP endpoint is taken as intended and the health check
            // reports it if it turns out to be unreachable.
            Self::Tcp(_) => true,
        }
    }
}

/// Parse an endpoint value: `unix:///path`, `tcp://host:port`, or a
/// plain filesystem path. Other schemes (`ssh://`, …) return `None`:
/// neither Bollard nor a Podman-targeted Compose can use them here
/// (Docker-over-SSH would land on a remote dockerd, not Podman).
fn parse_socket_value(v: &str) -> Option<SocketTarget> {
    if let Some(addr) = v.strip_prefix("tcp://") {
        if addr.is_empty() {
            None
        } else {
            Some(SocketTarget::Tcp(addr.to_string()))
        }
    } else if let Some(path) = v.strip_prefix("unix://") {
        if path.is_empty() {
            None
        } else {
            Some(SocketTarget::Unix(PathBuf::from(path)))
        }
    } else if v.starts_with('/') || v.starts_with('.') {
        Some(SocketTarget::Unix(PathBuf::from(v)))
    } else {
        None
    }
}

/// Compose file names looked for when discovering a project directory.
pub const COMPOSE_FILE_NAMES: &[&str] = &[
    "compose.yml",
    "compose.yaml",
    "docker-compose.yml",
    "docker-compose.yaml",
];

///turn a directory name into a Compose project name: lowercase
/// alphanumerics, `-` and `_`, everything else becomes `-`.
pub fn sanitize_project_name(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        } else if ch == '_' || ch == '-' {
            out.push(ch);
        } else {
            out.push('-');
        }
    }
    out.trim_matches('-').to_string()
}

fn compose_project_for(dir: &Path) -> Option<String> {
    if let Ok(v) = env::var("COMPOSE_PROJECT_NAME") {
        let v = sanitize_project_name(&v);
        if !v.is_empty() {
            return Some(v);
        }
    }
    dir.file_name()
        .map(|s| sanitize_project_name(&s.to_string_lossy()))
        .filter(|s| !s.is_empty())
}

fn env_flag(name: &str) -> bool {
    matches!(
        env::var(name).ok().as_deref(),
        Some("1" | "true" | "TRUE" | "yes")
    )
}

fn loginuid() -> Option<u32> {
    std::fs::read_to_string("/proc/self/loginuid")
        .ok()
        .and_then(|s| s.trim().parse().ok())
}

/// Socket candidates in preference order: explicit env first
/// (`OCI_SOCKET` may be a path or `tcp://host:port`, then
/// `CONTAINER_HOST`/`DOCKER_HOST` URLs), then local unix defaults.
/// `$XDG_RUNTIME_DIR` is the rootless default; `/run/podman/podman.sock`
/// is the rootful (system service) path.
fn socket_candidates() -> Vec<SocketTarget> {
    let mut candidates = Vec::new();
    for var in ["OCI_SOCKET", "PODMAN_SOCKET", "DOCKER_SOCKET"] {
        if let Ok(v) = env::var(var) {
            if !v.is_empty() {
                if let Some(target) = parse_socket_value(&v) {
                    candidates.push(target);
                }
            }
        }
    }
    for var in ["CONTAINER_HOST", "DOCKER_HOST"] {
        if let Ok(v) = env::var(var) {
            if let Some(target) = parse_socket_value(&v) {
                candidates.push(target);
            }
        }
    }
    if let Ok(xrd) = env::var("XDG_RUNTIME_DIR") {
        candidates.push(SocketTarget::Unix(
            PathBuf::from(xrd).join("podman").join("podman.sock"),
        ));
    }
    if let Some(uid) = loginuid() {
        candidates.push(SocketTarget::Unix(PathBuf::from(format!(
            "/run/user/{uid}/podman/podman.sock"
        ))));
    }
    candidates.push(SocketTarget::Unix(PathBuf::from("/run/podman/podman.sock")));
    // Docker defaults, checked after Podman's so a host running both
    // engines keeps resolving to Podman exactly as before.
    candidates.push(SocketTarget::Unix(PathBuf::from("/var/run/docker.sock")));
    if let Ok(home) = env::var("HOME") {
        if !home.is_empty() {
            candidates.push(SocketTarget::Unix(
                PathBuf::from(home)
                    .join(".docker")
                    .join("run")
                    .join("docker.sock"),
            ));
        }
    }
    candidates
}

impl Config {
    pub fn from_env() -> Self {
        let mock = env_flag("PODMAN_MOCK") || env_flag("MOCK_PODMAN");
        let host = env::var("HOST")
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "127.0.0.1".into());
        let port: u16 = env::var("PORT")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(8080);
        let mc_container_var = env::var("MC_CONTAINER").ok().filter(|s| !s.is_empty());
        let mc_container_explicit = mc_container_var.is_some();
        let mc_container = mc_container_var.unwrap_or_else(|| "minecraft".into());
        let mc_service = env::var("MC_SERVICE")
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "mc".into());
        let docker_bin = env::var("DOCKER_BIN")
            .ok()
            .filter(|s| !s.is_empty())
            .or_else(|| env::var("COMPOSE_BIN").ok().filter(|s| !s.is_empty()))
            .unwrap_or_else(|| "docker".into());
        let (compose_dir, compose_file) = discover_compose_dir();
        let compose_project = compose_dir.as_ref().and_then(|d| compose_project_for(d));

        let candidates = socket_candidates();
        // First reachable candidate wins (TCP endpoints count as intended
        // when explicitly configured); keep the first candidate as the
        // display string so errors can say where we expected the socket.
        let socket_target = candidates
            .iter()
            .find(|t| t.is_reachable_candidate())
            .cloned();
        let socket_display = socket_target
            .as_ref()
            .or_else(|| candidates.first())
            .map(|t| t.display())
            .unwrap_or_default();

        let static_dir = env::var_os("STATIC_DIR")
            .map(PathBuf::from)
            .filter(|p| p.is_dir())
            .or_else(|| {
                let mut options = vec![PathBuf::from("frontend/dist")];
                if let Ok(exe) = env::current_exe() {
                    if let Some(dir) = exe.parent() {
                        options.push(dir.join("frontend/dist"));
                        options.push(dir.join("static"));
                    }
                }
                options.into_iter().find(|p| p.is_dir())
            });

        let settings_file = env::var_os("SETTINGS_FILE")
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                env::var_os("DATA_DIR")
                    .filter(|s| !s.is_empty())
                    .map(|d| PathBuf::from(d).join(".masafumi-settings.json"))
            })
            .or_else(|| {
                compose_dir
                    .as_ref()
                    .map(|d| d.join(".masafumi-settings.json"))
            })
            .unwrap_or_else(|| PathBuf::from(".masafumi-settings.json"));

        Self {
            host,
            port,
            socket_target,
            socket_display,
            mc_container,
            mc_container_explicit,
            mc_service,
            compose_dir,
            compose_file,
            compose_project,
            docker_bin,
            mock,
            static_dir,
            settings_file,
        }
    }

    /// `DOCKER_HOST` value passed to `docker compose` child processes.
    /// This is what makes the Compose CLI talk to Podman instead of any
    /// Docker daemon that also happens to be installed (on ryou,
    /// `/var/run/docker.sock` exists but holds none of the real containers).
    /// For a TCP endpoint this is `tcp://host:port` — Podman's compat API
    /// over TCP, *not* `ssh://…` (Docker-over-SSH would land on a remote
    /// dockerd instead of Podman). `None` in mock mode.
    pub fn compose_docker_host(&self) -> Option<String> {
        if self.mock {
            return None;
        }
        self.socket_target.as_ref().map(|t| t.docker_host())
    }

    /// Hint shown when no Compose project directory was found.
    pub fn compose_hint(&self) -> String {
        "No compose file found. Set COMPOSE_DIR to the directory holding compose.yml (e.g. /root/minecraft), or run Masafumi from that directory.".into()
    }

    /// Hint shown when the Podman socket cannot be reached.
    pub fn socket_hint(&self) -> String {
        match &self.socket_target {
            Some(SocketTarget::Tcp(_)) => format!(
                "Cannot reach the container engine API at {}. Check that the engine is listening there (e.g. `curl http://{}/version`) and that no firewall blocks the port.",
                self.socket_display,
                self.socket_display.trim_start_matches("tcp://")
            ),
            _ => format!(
                "Cannot reach the container engine socket at {}. Start your engine's socket service (Docker, or Podman via systemd), or set OCI_SOCKET/DOCKER_HOST to its endpoint (path or tcp://host:port).",
                self.socket_display
            ),
        }
    }
}

/// Discover the Compose project directory and file.
///
/// Preference: `$COMPOSE_DIR`, then `$COMPOSE_FILE`'s parent, then a
/// `compose.yml`/`docker-compose.yml` next to the working directory or
/// the executable. Returns `(None, None)` when nothing is found — the
/// API then reports the stack as not configured instead of failing.
fn discover_compose_dir() -> (Option<PathBuf>, Option<String>) {
    if let Ok(v) = env::var("COMPOSE_DIR") {
        if !v.is_empty() {
            let dir = PathBuf::from(&v);
            let file = env::var("COMPOSE_FILE").ok().filter(|s| !s.is_empty());
            return (Some(dir), file);
        }
    }
    if let Ok(v) = env::var("COMPOSE_FILE") {
        if !v.is_empty() {
            let path = PathBuf::from(&v);
            let dir = path
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .map(|p| p.to_path_buf())
                .or_else(|| env::current_dir().ok())
                .unwrap_or_else(|| PathBuf::from("."));
            let file = path
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .or(Some(v.clone()));
            return (Some(dir), file);
        }
    }
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = env::current_dir() {
        dirs.push(cwd);
    }
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            dirs.push(dir.to_path_buf());
        }
    }
    for dir in dirs {
        for name in COMPOSE_FILE_NAMES {
            if dir.join(name).is_file() {
                return (Some(dir), Some(name.to_string()));
            }
        }
    }
    (None, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_socket_values() {
        assert_eq!(
            parse_socket_value("tcp://192.168.1.37:2375"),
            Some(SocketTarget::Tcp("192.168.1.37:2375".into()))
        );
        assert_eq!(
            parse_socket_value("unix:///run/podman/podman.sock"),
            Some(SocketTarget::Unix(PathBuf::from("/run/podman/podman.sock")))
        );
        assert_eq!(
            parse_socket_value("/run/user/1000/podman/podman.sock"),
            Some(SocketTarget::Unix(PathBuf::from(
                "/run/user/1000/podman/podman.sock"
            )))
        );
        assert_eq!(parse_socket_value("ssh://root@ryou"), None);
        assert_eq!(parse_socket_value("tcp://"), None);
        assert_eq!(
            SocketTarget::Tcp("192.168.1.37:2375".into()).docker_host(),
            "tcp://192.168.1.37:2375"
        );
    }

    #[test]
    fn sanitizes_project_names() {
        assert_eq!(sanitize_project_name("minecraft"), "minecraft");
        assert_eq!(sanitize_project_name("My_Craft.Server"), "my_craft-server");
        assert_eq!(sanitize_project_name("--weird--"), "weird");
        assert_eq!(sanitize_project_name("neet craft"), "neet-craft");
    }
}
