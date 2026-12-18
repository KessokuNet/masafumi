//! Management of the adopted Compose project via the Docker Compose CLI
//! plugin (`docker compose …`) talking to Podman.
//!
//! Masafumi never drives Compose through the Docker daemon: every child
//! process gets `DOCKER_HOST=unix://<podman socket>` (see
//! [`crate::config::Config::compose_docker_host`]), so `docker compose`
//! creates/labels/controlls containers in Podman. On hosts where both
//! engines are installed (ryou has a real Docker daemon too, holding no
//! containers), pointing Compose at `/var/run/docker.sock` by mistake
//! would silently manage the wrong engine — hence forcing it here.
//!
//! Lifecycle actions are serialised behind a mutex: two `up`/`down` runs
//! against the same project at once would race inside Compose itself.
//! `down` never passes `-v/--volumes` unless explicitly requested, so
//! the Minecraft `data` directory survives a stack stop.

use crate::error::ApiError;
use crate::model::{ComposeActionResultDto, ComposeServiceDto, ComposeStatusDto};
use async_trait::async_trait;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

pub const OVERRIDE_FILE_NAME: &str = "compose.override.yml";

#[async_trait]
pub trait ComposeClient: Send + Sync {
    async fn status(&self) -> Result<ComposeStatusDto, ApiError>;
    async fn up(&self) -> Result<ComposeActionResultDto, ApiError>;
    async fn down(&self, volumes: bool) -> Result<ComposeActionResultDto, ApiError>;
    async fn pull(&self) -> Result<ComposeActionResultDto, ApiError>;
    async fn restart(&self, service: Option<&str>) -> Result<ComposeActionResultDto, ApiError>;
    async fn read_mc_env_overrides(&self) -> Result<BTreeMap<String, String>, ApiError>;
    async fn update_mc_env_overrides(
        &self,
        updates: BTreeMap<String, Option<String>>,
        apply: bool,
    ) -> Result<(BTreeMap<String, String>, Option<ComposeActionResultDto>), ApiError>;
}

/// Serialize Masafumi's env overrides as a minimal Docker Compose override file.
pub fn render_override_yaml(service: &str, env: &BTreeMap<String, String>) -> String {
    let mut out = String::from(
        "# Managed by Masafumi — itzg/minecraft-server environment overrides.\nservices:\n",
    );
    out.push_str(&format!("  {service}:\n    environment:\n"));
    for (k, v) in env {
        // Escape `$` as `$$` so Docker Compose does not interpolate it.
        let escaped = v.replace('$', "$$");
        let quoted = serde_json::to_string(&escaped).unwrap_or_else(|_| "\"\"".into());
        out.push_str(&format!("      {k}: {quoted}\n"));
    }
    out
}

/// Parse `compose.override.yml` written by `render_override_yaml`.
pub fn parse_override_yaml(text: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let mut in_env = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if trimmed == "environment:" {
            in_env = true;
            continue;
        }
        if !in_env {
            continue;
        }
        let indent = line.len() - line.trim_start().len();
        if indent < 6 {
            in_env = false;
            continue;
        }
        if let Some((raw_k, raw_v)) = trimmed.split_once(':') {
            let key = raw_k.trim();
            let val_part = raw_v.trim();
            if key.is_empty() {
                continue;
            }
            let val = serde_json::from_str::<String>(val_part)
                .unwrap_or_else(|_| val_part.trim_matches('"').to_string())
                .replace("$$", "$");
            map.insert(key.to_string(), val);
        }
    }
    map
}

/// Cap on CLI output echoed back to the browser (keeps responses sane;
/// `pull` of the itzg image can be chatty).
const MAX_OUTPUT_CHARS: usize = 32_000;

fn truncate_tail(s: &str) -> String {
    if s.chars().count() <= MAX_OUTPUT_CHARS {
        s.to_string()
    } else {
        let skip = s.chars().count() - MAX_OUTPUT_CHARS;
        format!(
            "… (truncated) …\n{}",
            s.chars().skip(skip).collect::<String>()
        )
    }
}

/// Parse `docker compose ps -a --format json` output. Compose emits one
/// JSON object per line (JSON-lines); accept a JSON array too so older/newer
/// plugin versions keep working.
pub fn parse_ps_json(text: &str) -> Vec<serde_json::Value> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if trimmed.starts_with('[') {
        if let Ok(serde_json::Value::Array(items)) = serde_json::from_str(trimmed) {
            return items;
        }
        return Vec::new();
    }
    trimmed
        .lines()
        .filter(|l| !l.trim().is_empty())
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect()
}

fn str_field(v: &serde_json::Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

/// Role for a `compose ps` entry: the `masafumi.role` label when the
/// service carries one (ps renders labels as `k=v,k=v`), else the
/// `MC_SERVICE` service defaults to `server`.
fn role_from_ps_labels(
    entry: &serde_json::Value,
    service: &str,
    mc_service: &str,
) -> Option<String> {
    if let Some(labels) = entry.get("Labels").and_then(|v| v.as_str()) {
        for part in labels.split(',') {
            if let Some((key, value)) = part.split_once('=') {
                if key.trim() == "masafumi.role" {
                    if let Some(role) = crate::model::normalize_role(value) {
                        return Some(role);
                    }
                }
            }
        }
    }
    (service == mc_service).then(|| "server".to_string())
}

fn ps_entry_to_service(entry: &serde_json::Value, mc_service: &str) -> Option<ComposeServiceDto> {
    let name = str_field(entry, "Service")?;
    let role = role_from_ps_labels(entry, &name, mc_service);
    let id = str_field(entry, "ID");
    Some(ComposeServiceDto {
        name,
        container_name: str_field(entry, "Name"),
        short_id: id.as_deref().map(|i| i.chars().take(12).collect()),
        container_id: id,
        image: str_field(entry, "Image"),
        state: str_field(entry, "State").unwrap_or_else(|| "unknown".into()),
        status: str_field(entry, "Status").unwrap_or_default(),
        role,
    })
}

/// Real client: shells out to the Docker CLI's Compose plugin.
pub struct CliCompose {
    dir: PathBuf,
    file: Option<String>,
    project: Option<String>,
    docker_bin: String,
    docker_host: Option<String>,
    mc_service: String,
    lock: tokio::sync::Mutex<()>,
}

struct RawOutput {
    success: bool,
    exit_code: Option<i32>,
    stdout: String,
    stderr: String,
}

impl CliCompose {
    pub fn new(
        dir: PathBuf,
        file: Option<String>,
        project: Option<String>,
        docker_bin: String,
        docker_host: Option<String>,
        mc_service: String,
    ) -> Self {
        Self {
            dir,
            file,
            project,
            docker_bin,
            docker_host,
            mc_service,
            lock: tokio::sync::Mutex::new(()),
        }
    }

    fn base_compose_file(&self) -> Option<String> {
        self.file.clone().or_else(|| {
            crate::config::COMPOSE_FILE_NAMES
                .iter()
                .find(|n| self.dir.join(n).is_file())
                .map(|n| n.to_string())
        })
    }

    fn override_path(&self) -> PathBuf {
        self.dir.join(OVERRIDE_FILE_NAME)
    }

    fn base_command(&self) -> Command {
        let mut cmd = Command::new(&self.docker_bin);
        cmd.arg("compose");
        let has_override = self.override_path().is_file();
        if has_override {
            if let Some(base) = self.base_compose_file() {
                cmd.arg("-f").arg(base);
            }
            cmd.arg("-f").arg(OVERRIDE_FILE_NAME);
        } else if let Some(file) = &self.file {
            cmd.arg("-f").arg(file);
        }
        cmd.arg("--project-directory").arg(&self.dir);
        if let Some(project) = &self.project {
            cmd.arg("--project-name").arg(project);
        }
        // Relative paths in the compose file (./data, ./wormhole.crt,
        // env_file: .env) resolve from the project directory; running
        // with cwd there keeps that true regardless of our own cwd.
        cmd.current_dir(&self.dir);
        if let Some(host) = &self.docker_host {
            cmd.env("DOCKER_HOST", host);
        }
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        cmd
    }

    async fn run(&self, args: &[&str], timeout: Duration) -> Result<RawOutput, ApiError> {
        let spawn_hint = format!(
            "cannot run `{}`: is the Docker Compose CLI plugin installed? \
             (expected `{} compose …` with DOCKER_HOST pointing at the Podman socket)",
            self.docker_bin, self.docker_bin
        );
        let mut cmd = self.base_command();
        cmd.args(args);
        let child = cmd.spawn().map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => ApiError::Unavailable(spawn_hint),
            _ => ApiError::Internal(format!("failed to run compose {args:?}: {e}")),
        })?;
        let output = tokio::time::timeout(timeout, child.wait_with_output())
            .await
            .map_err(|_| ApiError::Internal(format!("compose {args:?} timed out")))?
            .map_err(|e| ApiError::Internal(format!("compose {args:?} failed: {e}")))?;
        Ok(RawOutput {
            success: output.status.success(),
            exit_code: output.status.code(),
            stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        })
    }

    async fn action(
        &self,
        action: &str,
        args: Vec<&str>,
        timeout: Duration,
    ) -> Result<ComposeActionResultDto, ApiError> {
        let _guard = self.lock.lock().await;
        let out = self.run(&args, timeout).await?;
        Ok(ComposeActionResultDto {
            ok: out.success,
            action: action.to_string(),
            exit_code: out.exit_code,
            stdout: truncate_tail(&out.stdout),
            stderr: truncate_tail(&out.stderr),
        })
    }
}

#[async_trait]
impl ComposeClient for CliCompose {
    async fn status(&self) -> Result<ComposeStatusDto, ApiError> {
        let dir_display = self.dir.display().to_string();
        let mut dto = ComposeStatusDto {
            configured: true,
            project: self.project.clone(),
            dir: Some(dir_display.clone()),
            compose_file: self.file.clone().or_else(|| {
                crate::config::COMPOSE_FILE_NAMES
                    .iter()
                    .find(|n| self.dir.join(n).is_file())
                    .map(|n| n.to_string())
            }),
            docker_host: self.docker_host.clone(),
            compose_version: None,
            config_valid: None,
            services: Vec::new(),
            error: None,
        };
        if !self.dir.is_dir() {
            dto.configured = false;
            dto.error = Some(format!(
                "Compose directory {dir_display} does not exist. Set COMPOSE_DIR to the directory holding compose.yml."
            ));
            return Ok(dto);
        }

        let mut errors: Vec<String> = Vec::new();

        // Version is informational; its absence degrades to "unknown".
        if let Ok(out) = self
            .run(&["version", "--short"], Duration::from_secs(15))
            .await
        {
            if out.success {
                let v = out.stdout.trim().trim_start_matches('v').to_string();
                if !v.is_empty() {
                    dto.compose_version = Some(v);
                }
            }
        }

        // `config --quiet` validates + interpolates without printing values
        // (in particular it never echoes .env secrets back to the browser).
        // Compose warns about podman-unsupported secret uid/gid/mode here —
        // warnings go to stderr with a zero exit, which stays valid.
        match self
            .run(&["config", "--quiet"], Duration::from_secs(30))
            .await
        {
            Ok(out) => {
                dto.config_valid = Some(out.success);
                if !out.success {
                    let msg = truncate_tail(out.stderr.trim());
                    errors.push(if msg.is_empty() {
                        "compose configuration is invalid".into()
                    } else {
                        msg
                    });
                }
            }
            Err(e) => {
                dto.config_valid = Some(false);
                errors.push(e.to_string());
            }
        }

        // Desired services from the file, overlaid with live `ps` state.
        let mut by_name: BTreeMap<String, ComposeServiceDto> = BTreeMap::new();
        if dto.config_valid == Some(true) {
            if let Ok(out) = self
                .run(&["config", "--services"], Duration::from_secs(30))
                .await
            {
                if out.success {
                    for line in out.stdout.lines() {
                        let name = line.trim();
                        if !name.is_empty() {
                            by_name.insert(
                                name.to_string(),
                                ComposeServiceDto {
                                    name: name.to_string(),
                                    container_name: None,
                                    container_id: None,
                                    short_id: None,
                                    image: None,
                                    state: "absent".into(),
                                    status: "Not created".into(),
                                    role: (name == self.mc_service).then(|| "server".to_string()),
                                },
                            );
                        }
                    }
                }
            }
            match self
                .run(&["ps", "-a", "--format", "json"], Duration::from_secs(30))
                .await
            {
                Ok(out) if out.success => {
                    for entry in parse_ps_json(&out.stdout) {
                        if let Some(svc) = ps_entry_to_service(&entry, &self.mc_service) {
                            by_name.insert(svc.name.clone(), svc);
                        }
                    }
                }
                Ok(out) => {
                    let msg = truncate_tail(out.stderr.trim());
                    if !msg.is_empty() {
                        errors.push(msg);
                    }
                }
                Err(e) => errors.push(e.to_string()),
            }
        }
        dto.services = by_name.into_values().collect();
        if !errors.is_empty() {
            dto.error = Some(errors.join("\n"));
        }
        Ok(dto)
    }

    async fn up(&self) -> Result<ComposeActionResultDto, ApiError> {
        // `pull_policy` in the file (e.g. wormhole: always) still applies;
        // plain `up -d` is the least surprising stack bring-up.
        self.action("up", vec!["up", "-d"], Duration::from_secs(600))
            .await
    }

    async fn down(&self, volumes: bool) -> Result<ComposeActionResultDto, ApiError> {
        let mut args = vec!["down"];
        if volumes {
            args.push("--volumes");
        }
        self.action("down", args, Duration::from_secs(300)).await
    }

    async fn pull(&self) -> Result<ComposeActionResultDto, ApiError> {
        self.action("pull", vec!["pull"], Duration::from_secs(900))
            .await
    }

    async fn restart(&self, service: Option<&str>) -> Result<ComposeActionResultDto, ApiError> {
        let mut args = vec!["restart"];
        if let Some(s) = service.filter(|s| !s.is_empty()) {
            args.push(s);
        }
        self.action("restart", args, Duration::from_secs(300)).await
    }

    async fn read_mc_env_overrides(&self) -> Result<BTreeMap<String, String>, ApiError> {
        let path = self.override_path();
        if !path.is_file() {
            return Ok(BTreeMap::new());
        }
        let text = tokio::fs::read_to_string(&path)
            .await
            .map_err(|e| ApiError::Internal(format!("failed to read {}: {e}", path.display())))?;
        Ok(parse_override_yaml(&text))
    }

    async fn update_mc_env_overrides(
        &self,
        updates: BTreeMap<String, Option<String>>,
        apply: bool,
    ) -> Result<(BTreeMap<String, String>, Option<ComposeActionResultDto>), ApiError> {
        let _guard = self.lock.lock().await;
        if !self.dir.is_dir() {
            return Err(ApiError::Conflict(format!(
                "Compose directory {} does not exist",
                self.dir.display()
            )));
        }
        let path = self.override_path();
        let mut current = if path.is_file() {
            let text = tokio::fs::read_to_string(&path).await.map_err(|e| {
                ApiError::Internal(format!("failed to read {}: {e}", path.display()))
            })?;
            parse_override_yaml(&text)
        } else {
            BTreeMap::new()
        };
        for (k, v) in updates {
            match v {
                Some(val) => {
                    current.insert(k, val);
                }
                None => {
                    current.remove(&k);
                }
            }
        }
        if current.is_empty() {
            if path.is_file() {
                tokio::fs::remove_file(&path).await.map_err(|e| {
                    ApiError::Internal(format!("failed to remove {}: {e}", path.display()))
                })?;
            }
        } else {
            let yaml = render_override_yaml(&self.mc_service, &current);
            tokio::fs::write(&path, yaml).await.map_err(|e| {
                ApiError::Internal(format!("failed to write {}: {e}", path.display()))
            })?;
        }
        let compose_result = if apply {
            let out = self
                .run(&["up", "-d", &self.mc_service], Duration::from_secs(600))
                .await?;
            Some(ComposeActionResultDto {
                ok: out.success,
                action: format!("up -d {}", self.mc_service),
                exit_code: out.exit_code,
                stdout: truncate_tail(&out.stdout),
                stderr: truncate_tail(&out.stderr),
            })
        } else {
            None
        };
        Ok((current, compose_result))
    }
}

// ---------------------------------------------------------------------------
// Mock client (`PODMAN_MOCK=1`): mirrors ryou's minecraft stack shape.
// ---------------------------------------------------------------------------

pub struct MockCompose {
    dir: Option<PathBuf>,
    project: String,
    mc_service: String,
    running: tokio::sync::Mutex<bool>,
    overrides: tokio::sync::Mutex<BTreeMap<String, String>>,
}

impl MockCompose {
    pub fn new(dir: Option<PathBuf>, project: String, mc_service: String) -> Self {
        Self {
            dir,
            project,
            mc_service,
            running: tokio::sync::Mutex::new(true),
            overrides: tokio::sync::Mutex::new(BTreeMap::new()),
        }
    }

    fn services(&self, running: bool) -> Vec<ComposeServiceDto> {
        let state = if running { "running" } else { "exited" };
        let status = if running {
            "Up 3 hours"
        } else {
            "Exited (0) 5 minutes ago"
        };
        vec![
            ComposeServiceDto {
                name: self.mc_service.clone(),
                container_name: Some(format!("{}-{}-1", self.project, self.mc_service)),
                container_id: Some("320022ba941a".repeat(6)[..64].to_string()),
                short_id: Some("320022ba941a".into()),
                image: Some("itzg/minecraft-server:stable".into()),
                state: state.into(),
                status: status.into(),
                role: Some("server".into()),
            },
            ComposeServiceDto {
                name: "wormhole".into(),
                container_name: Some(format!("{}-wormhole-1", self.project)),
                container_id: Some("06f3bfab3b82".repeat(6)[..64].to_string()),
                short_id: Some("06f3bfab3b82".into()),
                image: Some("ghcr.io/kessokunet/wormhole:main".into()),
                state: state.into(),
                status: status.into(),
                role: Some("sidecar".into()),
            },
        ]
    }

    fn canned(&self, action: &str, line: &str) -> ComposeActionResultDto {
        ComposeActionResultDto {
            ok: true,
            action: action.into(),
            exit_code: Some(0),
            stdout: format!("[mock] docker compose {action}: {line}\n"),
            stderr: String::new(),
        }
    }
}

#[async_trait]
impl ComposeClient for MockCompose {
    async fn status(&self) -> Result<ComposeStatusDto, ApiError> {
        let running = *self.running.lock().await;
        Ok(ComposeStatusDto {
            configured: true,
            project: Some(self.project.clone()),
            dir: Some(
                self.dir
                    .as_ref()
                    .map(|d| d.display().to_string())
                    .unwrap_or_else(|| "/root/minecraft".into()),
            ),
            compose_file: Some("compose.yml".into()),
            docker_host: None,
            compose_version: Some("5.6.0 (mock)".into()),
            config_valid: Some(true),
            services: self.services(running),
            error: None,
        })
    }

    async fn up(&self) -> Result<ComposeActionResultDto, ApiError> {
        *self.running.lock().await = true;
        Ok(self.canned("up", "stack started"))
    }

    async fn down(&self, volumes: bool) -> Result<ComposeActionResultDto, ApiError> {
        *self.running.lock().await = false;
        Ok(self.canned(
            "down",
            if volumes {
                "stack removed incl. volumes"
            } else {
                "stack stopped (volumes kept)"
            },
        ))
    }

    async fn pull(&self) -> Result<ComposeActionResultDto, ApiError> {
        Ok(self.canned("pull", "images up to date"))
    }

    async fn restart(&self, service: Option<&str>) -> Result<ComposeActionResultDto, ApiError> {
        *self.running.lock().await = true;
        Ok(self.canned("restart", service.unwrap_or("whole stack")))
    }

    async fn read_mc_env_overrides(&self) -> Result<BTreeMap<String, String>, ApiError> {
        Ok(self.overrides.lock().await.clone())
    }

    async fn update_mc_env_overrides(
        &self,
        updates: BTreeMap<String, Option<String>>,
        apply: bool,
    ) -> Result<(BTreeMap<String, String>, Option<ComposeActionResultDto>), ApiError> {
        let mut map = self.overrides.lock().await;
        for (k, v) in updates {
            match v {
                Some(val) => {
                    map.insert(k, val);
                }
                None => {
                    map.remove(&k);
                }
            }
        }
        let snapshot = map.clone();
        drop(map);
        let result = if apply {
            *self.running.lock().await = true;
            Some(self.canned(
                "up",
                &format!("recreated {} with updated env", self.mc_service),
            ))
        } else {
            None
        };
        Ok((snapshot, result))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ps_json_lines() {
        let text = "{\"Service\":\"mc\",\"Name\":\"minecraft-mc-1\",\"ID\":\"320022ba941a\",\"Image\":\"itzg/minecraft-server:stable\",\"State\":\"running\",\"Status\":\"Up 26 minutes\"}\n{\"Service\":\"wormhole\",\"Name\":\"minecraft-wormhole-1\",\"State\":\"running\"}\n";
        let parsed = parse_ps_json(text);
        assert_eq!(parsed.len(), 2);
        let svc = ps_entry_to_service(&parsed[0], "mc").unwrap();
        assert_eq!(svc.name, "mc");
        assert_eq!(svc.container_name.as_deref(), Some("minecraft-mc-1"));
        assert_eq!(svc.state, "running");
    }

    #[test]
    fn parses_ps_json_array() {
        let parsed = parse_ps_json("[{\"Service\":\"mc\",\"State\":\"exited\"}]");
        assert_eq!(parsed.len(), 1);
        assert_eq!(
            ps_entry_to_service(&parsed[0], "mc").unwrap().state,
            "exited"
        );
    }

    #[test]
    fn truncates_long_output() {
        let long = "x".repeat(MAX_OUTPUT_CHARS + 10);
        assert!(truncate_tail(&long).chars().count() <= MAX_OUTPUT_CHARS + 32);
        assert_eq!(truncate_tail("short"), "short");
    }
}
