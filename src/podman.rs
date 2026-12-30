//! Access to Podman over its socket, behind a trait so the server can run
//! against a real Podman, or against an in-memory mock (`PODMAN_MOCK=1`)
//! for UI development and demos.
//!
//! The real client uses Bollard against Podman's Docker-compatible API,
//! which the socket serves alongside the native libpod API. Everything this
//! app needs (lifecycle, logs, stats, exec) is covered by the compat API.

use crate::error::ApiError;
use crate::model::*;
use async_trait::async_trait;
use bollard::container::LogOutput;
use bollard::exec::{CreateExecOptions, StartExecResults};
use bollard::query_parameters::{
    KillContainerOptionsBuilder, ListContainersOptionsBuilder, LogsOptionsBuilder,
    RestartContainerOptionsBuilder, StatsOptionsBuilder, StopContainerOptionsBuilder,
};
use bollard::Docker;
use futures::{Stream, StreamExt};
use std::collections::{BTreeMap, BTreeSet};
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

pub type LogStream = Pin<Box<dyn Stream<Item = Result<LogLine, ApiError>> + Send>>;

#[async_trait]
pub trait PodmanClient: Send + Sync {
    async fn version(&self) -> Result<PodmanVersion, ApiError>;
    async fn list_containers(&self) -> Result<Vec<ContainerSummaryDto>, ApiError>;
    async fn inspect_container(&self, id: &str) -> Result<ContainerDetailDto, ApiError>;
    async fn start(&self, id: &str) -> Result<(), ApiError>;
    async fn stop(&self, id: &str, timeout_secs: Option<i64>) -> Result<(), ApiError>;
    async fn restart(&self, id: &str, timeout_secs: Option<i64>) -> Result<(), ApiError>;
    async fn kill(&self, id: &str, signal: Option<&str>) -> Result<(), ApiError>;
    async fn stats(&self, id: &str) -> Result<StatsDto, ApiError>;
    /// Run a command in the container and collect its output.
    async fn exec(&self, id: &str, cmd: &[String]) -> Result<ExecResultDto, ApiError>;
    /// Send a command to the Minecraft server console. Real client uses
    /// RCON (see `crate::rcon`), falling back to the image's
    /// `mc-send-to-console` pipe helper when RCON isn't configured.
    async fn console(&self, id: &str, command: &str) -> Result<ExecResultDto, ApiError>;
    /// Like `exec`, feeding `input` to the command's stdin.
    async fn exec_input(
        &self,
        id: &str,
        cmd: &[String],
        input: &[u8],
    ) -> Result<ExecResultDto, ApiError>;
    /// List a directory inside the container's /data volume (optionally recursively).
    async fn list_files(
        &self,
        id: &str,
        path: &str,
        recursive: bool,
    ) -> Result<Vec<FileEntryDto>, ApiError>;
    /// Read a file inside /data (binary files return metadata only, except NBT files which include base64 bytes; `force_text` bypasses extension/NUL detection up to `MAX_TEXT_FILE_BYTES`).
    async fn read_file(
        &self,
        id: &str,
        path: &str,
        force_text: bool,
    ) -> Result<FileContentDto, ApiError>;
    /// Read raw bytes of a file inside /data for download.
    async fn read_file_raw(&self, id: &str, path: &str) -> Result<Vec<u8>, ApiError>;
    /// Write a text file inside /data, creating parent directories.
    async fn write_file(&self, id: &str, path: &str, content: &str) -> Result<(), ApiError>;
    /// Write raw binary bytes inside /data (used for NBT files and uploads), creating parent directories.
    async fn write_file_bytes(&self, id: &str, path: &str, bytes: &[u8]) -> Result<(), ApiError>;
    /// Move a file/dir inside /data into another directory (drag between columns).
    async fn move_file(&self, id: &str, from: &str, dest_dir: &str) -> Result<(), ApiError>;
    /// Rename a file/dir inside /data within its parent directory.
    async fn rename_file(
        &self,
        id: &str,
        path: &str,
        new_name: &str,
    ) -> Result<String, ApiError>;
    /// Create a new directory inside /data under `parent`.
    async fn create_dir(
        &self,
        id: &str,
        parent: &str,
        name: &str,
    ) -> Result<String, ApiError>;
    /// Copy a file/dir inside /data into another directory (auto-renaming on collision).
    async fn copy_file(&self, id: &str, from: &str, dest_dir: &str) -> Result<String, ApiError>;
    /// Delete a file or empty directory inside /data. Symlinks are
    /// removed as links; their targets are never touched.
    async fn delete_file(&self, id: &str, path: &str) -> Result<(), ApiError>;
    /// Tail/follow container logs as demuxed lines.
    fn logs(&self, id: &str, tail: Option<&str>, follow: bool) -> LogStream;
    async fn list_images(&self) -> Result<Vec<ImageDto>, ApiError>;
}

// ---------------------------------------------------------------------------
// Real client (Bollard over the Podman socket)
// ---------------------------------------------------------------------------

pub struct BollardPodman {
    docker: Docker,
    mc_container: String,
    mc_service: String,
    /// Shared persistent RCON connections (keyed by container id), so the
    /// console authenticates once instead of reconnecting per command.
    rcon_pool: Arc<tokio::sync::Mutex<crate::rcon::RconPool<tokio::net::TcpStream>>>,
}

impl BollardPodman {
    pub fn new(docker: Docker, mc_container: String, mc_service: String) -> Self {
        Self {
            docker,
            mc_container,
            mc_service,
            rcon_pool: Arc::new(tokio::sync::Mutex::new(crate::rcon::RconPool::new())),
        }
    }

    async fn exec_inner(
        &self,
        id: &str,
        cmd: &[String],
        input: Option<Vec<u8>>,
    ) -> Result<ExecResultDto, ApiError> {
        let config = CreateExecOptions {
            cmd: Some(cmd.to_vec()),
            attach_stdout: Some(true),
            attach_stdin: Some(input.is_some()),
            attach_stderr: Some(true),
            ..Default::default()
        };
        let created = self.docker.create_exec(id, config).await?;
        let started = self.docker.start_exec(&created.id, None).await?;
        let mut stdout = String::new();
        let mut stderr = String::new();
        let mut output = String::new();
        match started {
            StartExecResults::Attached {
                output: mut stream,
                input: mut writer,
            } => {
                if let Some(bytes) = input {
                    tokio::spawn(async move {
                        use tokio::io::AsyncWriteExt;
                        let _ = writer.write_all(&bytes).await;
                        let _ = writer.shutdown().await;
                    });
                }
                let collect = async {
                    while let Some(item) = stream.next().await {
                        let item = item?;
                        let text = item.to_string();
                        output.push_str(&text);
                        match &item {
                            LogOutput::StdErr { .. } => stderr.push_str(&text),
                            _ => stdout.push_str(&text),
                        }
                    }
                    Ok::<(), bollard::errors::Error>(())
                };
                tokio::time::timeout(Duration::from_secs(60), collect)
                    .await
                    .map_err(|_| ApiError::Internal("exec timed out after 60s".into()))??;
            }
            StartExecResults::Detached => {}
        }
        // Poll for the exit code; the output stream ending does not always
        // mean the exec instance has recorded its exit status yet.
        let exec_id = created.id.clone();
        let exit_code = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let info = self.docker.inspect_exec(&exec_id).await?;
                if !info.running.unwrap_or(false) {
                    return Ok::<Option<i64>, bollard::errors::Error>(info.exit_code);
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        })
        .await
        .ok()
        .and_then(Result::ok)
        .flatten();
        Ok(ExecResultDto {
            exit_code,
            stdout,
            stderr,
            output,
        })
    }

    async fn exec_ok(
        &self,
        id: &str,
        cmd: &[String],
        context: &str,
    ) -> Result<ExecResultDto, ApiError> {
        let r = self.exec_inner(id, cmd, None).await?;
        if r.exit_code == Some(0) {
            Ok(r)
        } else {
            Err(exec_failure(&r, context))
        }
    }
}

fn exec_failure(r: &ExecResultDto, context: &str) -> ApiError {
    let detail = r.stderr.trim();
    let message = if detail.is_empty() {
        format!("{context} failed")
    } else {
        format!("{context}: {detail}")
    };
    if detail.contains("No such file or directory") {
        ApiError::NotFound(message)
    } else {
        ApiError::BadRequest(message)
    }
}

fn parent_of(path: &str) -> &str {
    match path.rsplit_once('/') {
        Some(("", _)) => "/",
        Some((parent, _)) => parent,
        None => "/",
    }
}

fn base_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn copy_candidate_name(name: &str, is_dir: bool, n: usize) -> String {
    let suffix = if n == 1 {
        " (copy)".to_string()
    } else {
        format!(" (copy {n})")
    };
    if is_dir {
        return format!("{name}{suffix}");
    }
    if let Some(dot) = name.rfind('.') {
        if dot > 0 {
            return format!("{}{suffix}{}", &name[..dot], &name[dot..]);
        }
    }
    format!("{name}{suffix}")
}

fn log_output_to_line(out: LogOutput) -> LogLine {
    let (stream, bytes) = match &out {
        LogOutput::StdOut { message } => ("stdout", message),
        LogOutput::StdErr { message } => ("stderr", message),
        LogOutput::StdIn { message } => ("stdin", message),
        LogOutput::Console { message } => ("console", message),
    };
    LogLine {
        stream: stream.to_string(),
        line: String::from_utf8_lossy(bytes).into_owned(),
    }
}

#[async_trait]
impl PodmanClient for BollardPodman {
    async fn version(&self) -> Result<PodmanVersion, ApiError> {
        Ok(PodmanVersion::from(&self.docker.version().await?))
    }

    async fn list_containers(&self) -> Result<Vec<ContainerSummaryDto>, ApiError> {
        let options = ListContainersOptionsBuilder::default().all(true).build();
        let containers = self.docker.list_containers(Some(options)).await?;
        Ok(containers
            .iter()
            .map(|c| summary_from(c, &self.mc_container, &self.mc_service))
            .collect())
    }

    async fn inspect_container(&self, id: &str) -> Result<ContainerDetailDto, ApiError> {
        let inspected = self.docker.inspect_container(id, None).await?;
        Ok(detail_from(
            &inspected,
            &self.mc_container,
            &self.mc_service,
        ))
    }

    async fn start(&self, id: &str) -> Result<(), ApiError> {
        self.docker.start_container(id, None).await?;
        Ok(())
    }

    async fn stop(&self, id: &str, timeout_secs: Option<i64>) -> Result<(), ApiError> {
        let mut builder = StopContainerOptionsBuilder::default();
        if let Some(t) = timeout_secs {
            builder = builder.t(t.clamp(i32::MIN as i64, i32::MAX as i64) as i32);
        }
        self.docker
            .stop_container(id, Some(builder.build()))
            .await?;
        Ok(())
    }

    async fn restart(&self, id: &str, timeout_secs: Option<i64>) -> Result<(), ApiError> {
        let mut builder = RestartContainerOptionsBuilder::default();
        if let Some(t) = timeout_secs {
            builder = builder.t(t.clamp(i32::MIN as i64, i32::MAX as i64) as i32);
        }
        self.docker
            .restart_container(id, Some(builder.build()))
            .await?;
        Ok(())
    }

    async fn kill(&self, id: &str, signal: Option<&str>) -> Result<(), ApiError> {
        let mut builder = KillContainerOptionsBuilder::default();
        if let Some(signal) = signal {
            builder = builder.signal(signal);
        }
        self.docker
            .kill_container(id, Some(builder.build()))
            .await?;
        Ok(())
    }

    async fn exec(&self, id: &str, cmd: &[String]) -> Result<ExecResultDto, ApiError> {
        self.exec_inner(id, cmd, None).await
    }

    async fn console(&self, id: &str, command: &str) -> Result<ExecResultDto, ApiError> {
        // Raw inspect (not the redacted DTO): we need the container's own
        // RCON configuration, which never leaves this process.
        let inspected = self.docker.inspect_container(id, None).await?;
        let env: BTreeMap<String, String> = inspected
            .config
            .as_ref()
            .and_then(|c| c.env.as_ref())
            .map(|entries| {
                entries
                    .iter()
                    .filter_map(|e| {
                        e.split_once('=')
                            .map(|(k, v)| (k.to_string(), v.to_string()))
                    })
                    .collect()
            })
            .unwrap_or_default();
        let password = env.get("RCON_PASSWORD").filter(|p| !p.is_empty()).cloned();
        let container_port: u16 = env
            .get("RCON_PORT")
            .and_then(|p| p.parse().ok())
            .unwrap_or(25575);
        let binding = inspected
            .network_settings
            .as_ref()
            .and_then(|ns| ns.ports.as_ref())
            .and_then(|ports| {
                ports
                    .get(&format!("{container_port}/tcp"))
                    .cloned()
                    .flatten()
            });

        if let Some(password) = &password {
            // Candidate endpoints, in order: the published host port, then
            // the container's own IPs. The latter work when Masafumi shares
            // a Compose network with the server (the sidecar deployment)
            // even when RCON's port is not published on the host.
            let mut candidates: Vec<String> = Vec::new();
            if let Some(first) = binding.as_ref().and_then(|b| b.first()) {
                if let Some(host_port) = first
                    .host_port
                    .as_deref()
                    .and_then(|p| p.parse::<u16>().ok())
                {
                    let host_ip = first
                        .host_ip
                        .as_deref()
                        .filter(|ip| !ip.is_empty() && *ip != "0.0.0.0" && *ip != "::")
                        .unwrap_or("127.0.0.1");
                    candidates.push(format!("{host_ip}:{host_port}"));
                }
            }
            if let Some(networks) = inspected
                .network_settings
                .as_ref()
                .and_then(|ns| ns.networks.as_ref())
            {
                for endpoint in networks.values() {
                    if let Some(ip) = endpoint.ip_address.as_deref().filter(|ip| !ip.is_empty()) {
                        candidates.push(format!("{ip}:{container_port}"));
                    }
                }
            }
            let mut last_err: Option<ApiError> = None;
            for addr in candidates {
                let connect = {
                    let addr = addr.clone();
                    move || {
                        let addr = addr.clone();
                        async move { crate::rcon::connect_tcp(&addr).await }
                    }
                };
                let mut pool = self.rcon_pool.lock().await;
                let result = pool.execute(id, &addr, password, command, &connect).await;
                drop(pool);
                match result {
                    Ok(output) => {
                        return Ok(ExecResultDto {
                            exit_code: Some(0),
                            stdout: output.clone(),
                            stderr: String::new(),
                            output,
                        })
                    }
                    Err(e) => last_err = Some(e),
                }
            }
            if let Some(e) = last_err {
                return Err(match e {
                    // Auth failure: surface as-is.
                    ApiError::Conflict(m) => ApiError::Conflict(m),
                    other => ApiError::Unavailable(format!(
                        "RCON console unreachable ({other}). Check ENABLE_RCON=true and RCON_PASSWORD on the container, restart it, and either publish {container_port} or run Masafumi on the same Compose network."
                    )),
                });
            }
        }

        // No usable RCON config: fall back to the image's console-pipe
        // helper, which works when the container was created with
        // CREATE_CONSOLE_IN_PIPE=true.
        let fallback = self
            .exec(id, &["mc-send-to-console".into(), command.to_string()])
            .await;
        match fallback {
            Ok(result) if result.exit_code == Some(0) && !result.output.contains("[ERROR]") => Ok(result),
            Ok(result) => Err(ApiError::Conflict(format!(
                "Console command could not be delivered. RCON is not configured on this container (no RCON_PASSWORD / published RCON port) and mc-send-to-console failed: {}. Enable RCON (ENABLE_RCON=true, RCON_PASSWORD, publish {container_port}) or set CREATE_CONSOLE_IN_PIPE=true, then recreate/restart the container.",
                result.output.trim()
            ))),
            Err(e) => Err(ApiError::Conflict(format!(
                "Console command could not be delivered ({e}). Enable RCON (ENABLE_RCON=true, RCON_PASSWORD, publish {container_port}) or set CREATE_CONSOLE_IN_PIPE=true, then recreate/restart the container."
            ))),
        }
    }

    async fn exec_input(
        &self,
        id: &str,
        cmd: &[String],
        input: &[u8],
    ) -> Result<ExecResultDto, ApiError> {
        self.exec_inner(id, cmd, Some(input.to_vec())).await
    }

    async fn list_files(
        &self,
        id: &str,
        path: &str,
        recursive: bool,
    ) -> Result<Vec<FileEntryDto>, ApiError> {
        let path = validate_data_path(path)?;
        let is_dir = self
            .exec_inner(id, &["test".into(), "-d".into(), path.clone()], None)
            .await?;
        if is_dir.exit_code != Some(0) {
            let exists = self
                .exec_inner(id, &["test".into(), "-e".into(), path.clone()], None)
                .await?;
            return Err(if exists.exit_code == Some(0) {
                ApiError::BadRequest(format!("not a directory: {path}"))
            } else {
                ApiError::NotFound(format!("no such directory: {path}"))
            });
        }
        let maxdepth = if recursive { "8" } else { "1" };
        let fmt = if recursive {
            "%y\t%s\t%T@\t%P\n"
        } else {
            "%y\t%s\t%T@\t%f\n"
        };
        let cmd: Vec<String> = [
            "find",
            &path,
            "-maxdepth",
            maxdepth,
            "-mindepth",
            "1",
            "-printf",
            fmt,
        ]
        .iter()
        .map(|v| v.to_string())
        .collect();
        let r = self.exec_inner(id, &cmd, None).await?;
        if r.exit_code != Some(0) {
            return Err(exec_failure(&r, &format!("listing {path}")));
        }
        let mut entries = Vec::new();
        for line in r.stdout.lines().take(5000) {
            let mut parts = line.splitn(4, '\t');
            let (Some(kind), Some(size), Some(mtime), Some(rel)) =
                (parts.next(), parts.next(), parts.next(), parts.next())
            else {
                continue;
            };
            if rel.is_empty() {
                continue;
            }
            let entry_path = if path == "/data" {
                format!("/data/{rel}")
            } else {
                format!("{path}/{rel}")
            };
            let name = base_name(rel).to_string();
            entries.push(FileEntryDto {
                name,
                path: entry_path,
                is_dir: kind == "d",
                size_bytes: size.parse().unwrap_or(0),
                modified_epoch: mtime.parse::<f64>().ok().map(|v| v as i64),
            });
        }
        entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.path.to_lowercase().cmp(&b.path.to_lowercase()))
        });
        Ok(entries)
    }

    async fn read_file(
        &self,
        id: &str,
        path: &str,
        force_text: bool,
    ) -> Result<FileContentDto, ApiError> {
        let path = validate_data_path(path)?;
        let is_dir = self
            .exec_inner(id, &["test".into(), "-d".into(), path.clone()], None)
            .await?;
        if is_dir.exit_code == Some(0) {
            return Err(ApiError::BadRequest(format!("is a directory: {path}")));
        }
        let stat_r = self
            .exec_inner(
                id,
                &["stat".into(), "-c".into(), "%s %Y".into(), path.clone()],
                None,
            )
            .await?;
        if stat_r.exit_code != Some(0) {
            return Err(exec_failure(&stat_r, &format!("reading {path}")));
        }
        let mut fields = stat_r.stdout.split_whitespace();
        let size_bytes: i64 = fields.next().and_then(|v| v.parse().ok()).unwrap_or(0);
        let modified_epoch: Option<i64> = fields.next().and_then(|v| v.parse().ok());
        let binary_meta = FileContentDto {
            path: path.clone(),
            binary: true,
            content: None,
            content_base64: None,
            size_bytes,
            modified_epoch,
        };
        if force_text {
            if size_bytes > MAX_TEXT_FILE_BYTES as i64 {
                return Err(ApiError::BadRequest(format!(
                    "file too large to edit as text (max {MAX_TEXT_FILE_BYTES} bytes)"
                )));
            }
            let r = self
                .exec_inner(id, &["cat".into(), path.clone()], None)
                .await?;
            if r.exit_code != Some(0) {
                return Err(exec_failure(&r, &format!("reading {path}")));
            }
            return Ok(FileContentDto {
                path,
                binary: false,
                content: Some(r.stdout),
                content_base64: None,
                size_bytes,
                modified_epoch,
            });
        }
        if is_nbt_path(&path) && size_bytes <= MAX_NBT_FILE_BYTES as i64 {
            let b64_r = self
                .exec_inner(id, &["base64".into(), path.clone()], None)
                .await?;
            if b64_r.exit_code != Some(0) {
                return Err(exec_failure(&b64_r, &format!("reading {path}")));
            }
            let content_base64: String = b64_r
                .stdout
                .chars()
                .filter(|c| !c.is_ascii_whitespace())
                .collect();
            return Ok(FileContentDto {
                content_base64: Some(content_base64),
                ..binary_meta
            });
        }
        if is_binary_path(&path) || size_bytes > MAX_TEXT_FILE_BYTES as i64 {
            return Ok(binary_meta);
        }
        let r = self
            .exec_inner(id, &["cat".into(), path.clone()], None)
            .await?;
        if r.exit_code != Some(0) {
            return Err(exec_failure(&r, &format!("reading {path}")));
        }
        if r.stdout.contains('\0') {
            Ok(binary_meta)
        } else {
            Ok(FileContentDto {
                path,
                binary: false,
                content: Some(r.stdout),
                content_base64: None,
                size_bytes,
                modified_epoch,
            })
        }
    }

    async fn read_file_raw(&self, id: &str, path: &str) -> Result<Vec<u8>, ApiError> {
        let path = validate_data_path(path)?;
        let is_dir = self
            .exec_inner(id, &["test".into(), "-d".into(), path.clone()], None)
            .await?;
        if is_dir.exit_code == Some(0) {
            return Err(ApiError::BadRequest(format!("is a directory: {path}")));
        }
        let stat_r = self
            .exec_inner(
                id,
                &["stat".into(), "-c".into(), "%s".into(), path.clone()],
                None,
            )
            .await?;
        if stat_r.exit_code != Some(0) {
            return Err(exec_failure(&stat_r, &format!("reading {path}")));
        }
        let size_bytes: u64 = stat_r.stdout.trim().parse().unwrap_or(0);
        if size_bytes > MAX_DOWNLOAD_FILE_BYTES {
            return Err(ApiError::BadRequest(format!(
                "file too large to download here (max {MAX_DOWNLOAD_FILE_BYTES} bytes)"
            )));
        }
        let b64_r = self
            .exec_inner(id, &["base64".into(), path.clone()], None)
            .await?;
        if b64_r.exit_code != Some(0) {
            return Err(exec_failure(&b64_r, &format!("reading {path}")));
        }
        let cleaned: String = b64_r
            .stdout
            .chars()
            .filter(|c| !c.is_ascii_whitespace())
            .collect();
        base64_decode(&cleaned)
    }

    async fn write_file(&self, id: &str, path: &str, content: &str) -> Result<(), ApiError> {
        if content.len() as u64 > MAX_TEXT_FILE_BYTES {
            return Err(ApiError::BadRequest(format!(
                "file too large to edit here (max {} bytes)",
                MAX_TEXT_FILE_BYTES
            )));
        }
        self.write_file_bytes(id, path, content.as_bytes()).await
    }

    async fn write_file_bytes(&self, id: &str, path: &str, bytes: &[u8]) -> Result<(), ApiError> {
        if bytes.len() as u64 > MAX_UPLOAD_FILE_BYTES {
            return Err(ApiError::BadRequest(format!(
                "file too large to write here (max {} bytes)",
                MAX_UPLOAD_FILE_BYTES
            )));
        }
        let path = validate_data_path(path)?;
        if path == "/data" {
            return Err(ApiError::BadRequest("cannot write to a directory".into()));
        }
        let parent = parent_of(&path).to_string();
        self.exec_ok(
            id,
            &["mkdir".into(), "-p".into(), parent],
            &format!("creating parent directory for {path}"),
        )
        .await?;
        let r = self
            .exec_input(
                id,
                &[
                    "sh".into(),
                    "-c".into(),
                    "cat > \"$1\"".into(),
                    "sh".into(),
                    path.clone(),
                ],
                bytes,
            )
            .await?;
        if r.exit_code != Some(0) {
            return Err(exec_failure(&r, &format!("writing {path}")));
        }
        Ok(())
    }

    async fn move_file(&self, id: &str, from: &str, dest_dir: &str) -> Result<(), ApiError> {
        let from = validate_data_path(from)?;
        let dest_dir = validate_data_path(dest_dir)?;
        if from == "/data" {
            return Err(ApiError::BadRequest("cannot move /data itself".into()));
        }
        let exists = self
            .exec_inner(id, &["test".into(), "-e".into(), from.clone()], None)
            .await?;
        if exists.exit_code != Some(0) {
            return Err(ApiError::NotFound(format!("no such file: {from}")));
        }
        self.exec_ok(
            id,
            &["mkdir".into(), "-p".into(), dest_dir.clone()],
            &format!("creating destination {dest_dir}"),
        )
        .await?;
        let target = format!("{dest_dir}/{}", base_name(&from));
        self.exec_ok(
            id,
            &["mv".into(), from.clone(), target.clone()],
            &format!("moving {from} to {target}"),
        )
        .await?;
        Ok(())
    }

    async fn rename_file(
        &self,
        id: &str,
        path: &str,
        new_name: &str,
    ) -> Result<String, ApiError> {
        let (from, target) = validate_rename_target(path, new_name)?;
        let is_symlink = self
            .exec_inner(id, &["test".into(), "-L".into(), from.clone()], None)
            .await?
            .exit_code
            == Some(0);
        if !is_symlink {
            let exists = self
                .exec_inner(id, &["test".into(), "-e".into(), from.clone()], None)
                .await?;
            if exists.exit_code != Some(0) {
                return Err(ApiError::NotFound(format!("no such file: {from}")));
            }
        }
        if target == from {
            return Ok(target);
        }
        let target_is_symlink = self
            .exec_inner(id, &["test".into(), "-L".into(), target.clone()], None)
            .await?
            .exit_code
            == Some(0);
        let target_exists = target_is_symlink
            || self
                .exec_inner(id, &["test".into(), "-e".into(), target.clone()], None)
                .await?
                .exit_code
                == Some(0);
        if target_exists {
            return Err(ApiError::Conflict(format!(
                "already exists: {target}"
            )));
        }
        self.exec_ok(
            id,
            &["mv".into(), "--".into(), from.clone(), target.clone()],
            &format!("renaming {from} to {target}"),
        )
        .await?;
        Ok(target)
    }

    async fn create_dir(
        &self,
        id: &str,
        parent: &str,
        name: &str,
    ) -> Result<String, ApiError> {
        let (parent, target) = validate_new_child_target(parent, name)?;
        let parent_is_dir = self
            .exec_inner(id, &["test".into(), "-d".into(), parent.clone()], None)
            .await?
            .exit_code
            == Some(0);
        if !parent_is_dir {
            return Err(ApiError::NotFound(format!(
                "parent directory not found: {parent}"
            )));
        }
        let target_exists = self
            .exec_inner(id, &["test".into(), "-L".into(), target.clone()], None)
            .await?
            .exit_code
            == Some(0)
            || self
                .exec_inner(id, &["test".into(), "-e".into(), target.clone()], None)
                .await?
                .exit_code
                == Some(0);
        if target_exists {
            return Err(ApiError::Conflict(format!("already exists: {target}")));
        }
        self.exec_ok(
            id,
            &["mkdir".into(), "--".into(), target.clone()],
            &format!("creating directory {target}"),
        )
        .await?;
        Ok(target)
    }

    async fn copy_file(&self, id: &str, from: &str, dest_dir: &str) -> Result<String, ApiError> {
        let from = validate_data_path(from)?;
        let dest_dir = validate_data_path(dest_dir)?;
        if from == "/data" {
            return Err(ApiError::BadRequest("cannot copy /data itself".into()));
        }
        if dest_dir == from || dest_dir.starts_with(&format!("{from}/")) {
            return Err(ApiError::BadRequest(
                "cannot copy a folder into itself".into(),
            ));
        }
        let exists = self
            .exec_inner(id, &["test".into(), "-e".into(), from.clone()], None)
            .await?;
        if exists.exit_code != Some(0) {
            return Err(ApiError::NotFound(format!("no such file: {from}")));
        }
        let is_dir = self
            .exec_inner(id, &["test".into(), "-d".into(), from.clone()], None)
            .await?
            .exit_code
            == Some(0);
        self.exec_ok(
            id,
            &["mkdir".into(), "-p".into(), dest_dir.clone()],
            &format!("creating destination {dest_dir}"),
        )
        .await?;

        let orig_name = base_name(&from);
        let mut target = format!("{dest_dir}/{orig_name}");
        let mut n = 1usize;
        loop {
            let clash = self
                .exec_inner(id, &["test".into(), "-e".into(), target.clone()], None)
                .await?;
            if clash.exit_code != Some(0) {
                break;
            }
            target = format!("{dest_dir}/{}", copy_candidate_name(orig_name, is_dir, n));
            n += 1;
            if n > 999 {
                return Err(ApiError::Conflict(format!(
                    "too many copies of {orig_name} in {dest_dir}"
                )));
            }
        }
        self.exec_ok(
            id,
            &[
                "cp".into(),
                "-a".into(),
                "--".into(),
                from.clone(),
                target.clone(),
            ],
            &format!("copying {from} to {target}"),
        )
        .await?;
        Ok(target)
    }

    async fn delete_file(&self, id: &str, path: &str) -> Result<(), ApiError> {
        let path = validate_data_path(path)?;
        if path == "/data" {
            return Err(ApiError::BadRequest("cannot delete /data itself".into()));
        }
        // `test -e`/`-d` follow symlinks, so check for a symlink first:
        // removing a link (even dangling, or pointing at a directory)
        // only ever removes the link itself, never the target.
        let is_symlink = self
            .exec_inner(id, &["test".into(), "-L".into(), path.clone()], None)
            .await?
            .exit_code
            == Some(0);
        if !is_symlink {
            let exists = self
                .exec_inner(id, &["test".into(), "-e".into(), path.clone()], None)
                .await?;
            if exists.exit_code != Some(0) {
                return Err(ApiError::NotFound(format!("no such file: {path}")));
            }
            let is_dir = self
                .exec_inner(id, &["test".into(), "-d".into(), path.clone()], None)
                .await?;
            if is_dir.exit_code == Some(0) {
                let r = self
                    .exec_inner(id, &["rmdir".into(), "--".into(), path.clone()], None)
                    .await?;
                if r.exit_code != Some(0) {
                    return Err(ApiError::BadRequest(format!(
                        "directory is not empty: {path}"
                    )));
                }
                return Ok(());
            }
        }
        self.exec_ok(
            id,
            &["rm".into(), "--".into(), path.clone()],
            &format!("deleting {path}"),
        )
        .await?;
        Ok(())
    }

    async fn stats(&self, id: &str) -> Result<StatsDto, ApiError> {
        let options = StatsOptionsBuilder::default().stream(false).build();
        let mut stream = self.docker.stats(id, Some(options));
        match stream.next().await {
            Some(Ok(stats)) => Ok(stats_from(&stats)),
            Some(Err(e)) => Err(e.into()),
            None => Err(ApiError::Internal("stats stream ended without data".into())),
        }
    }

    fn logs(&self, id: &str, tail: Option<&str>, follow: bool) -> LogStream {
        let mut builder = LogsOptionsBuilder::default()
            .stdout(true)
            .stderr(true)
            .follow(follow);
        if let Some(tail) = tail {
            builder = builder.tail(tail);
        }
        let stream = self
            .docker
            .logs(id, Some(builder.build()))
            .map(|r| r.map(log_output_to_line).map_err(ApiError::from));
        Box::pin(stream)
    }

    async fn list_images(&self) -> Result<Vec<ImageDto>, ApiError> {
        let images = self
            .docker
            .list_images(None::<bollard::query_parameters::ListImagesOptions>)
            .await?;
        Ok(images.iter().map(ImageDto::from).collect())
    }
}

// ---------------------------------------------------------------------------
// Mock client (`PODMAN_MOCK=1`): a believable itzg server, entirely in memory.
// ---------------------------------------------------------------------------

pub struct MockPodman {
    mc_container: String,
    mc_service: String,
    compose_project: Option<String>,
    compose_working_dir: Option<String>,
    state: std::sync::Mutex<MockState>,
}

struct MockState {
    running: bool,
    player_count: usize,
    files: BTreeMap<String, Vec<u8>>,
    dirs: BTreeSet<String>,
}

const MOCK_ID: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const MOCK_LOG_LINES: &[&str] = &[
    "[12:00:01] [main/INFO]: Starting minecraft server version 1.21.4",
    "[12:00:02] [main/INFO]: Loading properties",
    "[12:00:03] [main/INFO]: Default game type: SURVIVAL",
    "[12:00:05] [Server thread/INFO]: Preparing level \"world\"",
    "[12:00:08] [Server thread/INFO]: Preparing spawn area: 100%",
    "[12:00:09] [Server thread/INFO]: Time elapsed: 4120 ms",
    "[12:00:10] [Server thread/INFO]: Done (6.204s)! For help, type \"help\"",
    "[12:00:10] [Server thread/INFO]: Starting GS4 status listener",
    "[12:00:10] [Server thread/INFO]: Thread RCON Listener started",
    "[12:00:11] [Server thread/INFO]: RCON running on 0.0.0.0:25575",
];

impl MockPodman {
    pub fn new(
        mc_container: String,
        mc_service: String,
        compose_project: Option<String>,
        compose_working_dir: Option<String>,
    ) -> Self {
        Self {
            mc_container,
            mc_service,
            compose_project,
            compose_working_dir,
            state: std::sync::Mutex::new(MockState {
                running: true,
                player_count: 2,
                files: {
                    let mut m: BTreeMap<String, Vec<u8>> = [
                        (
                            "/data/server.properties",
                            b"motd=A Minecraft Server\nmax-players=20\nonline-mode=true\n"
                                .as_slice(),
                        ),
                        ("/data/eula.txt", b"eula=true\n".as_slice()),
                        ("/data/user_jvm_args.txt", b"-Xms1G\n-Xmx5G\n".as_slice()),
                        (
                            "/data/config/neet.ini",
                            b"[feature]\nenabled=true\n".as_slice(),
                        ),
                        ("/data/mods/file.jar", b"PK\0\0mock-jar-bytes".as_slice()),
                    ]
                    .iter()
                    .map(|(k, v)| (k.to_string(), v.to_vec()))
                    .collect();
                    // Minimal valid uncompressed NBT compound: "" -> { Data: { allowCommands: 1b, LevelName: "world" } }
                    let mut nbt: Vec<u8> = Vec::new();
                    nbt.extend_from_slice(&[0x0a, 0x00, 0x00]); // root TAG_Compound ""
                    nbt.extend_from_slice(&[0x0a, 0x00, 0x04]); // TAG_Compound "Data"
                    nbt.extend_from_slice(b"Data");
                    nbt.extend_from_slice(&[0x01, 0x00, 0x0d]); // TAG_Byte "allowCommands" = 1
                    nbt.extend_from_slice(b"allowCommands");
                    nbt.push(1);
                    nbt.extend_from_slice(&[0x08, 0x00, 0x09]); // TAG_String "LevelName" = "world"
                    nbt.extend_from_slice(b"LevelName");
                    nbt.extend_from_slice(&[0x00, 0x05]);
                    nbt.extend_from_slice(b"world");
                    nbt.push(0x00); // end Data
                    nbt.push(0x00); // end root
                    m.insert("/data/world/level.dat".into(), nbt);
                    m
                },
                dirs: ["/data", "/data/config", "/data/mods", "/data/world"]
                    .iter()
                    .map(|d| d.to_string())
                    .collect(),
            }),
        }
    }

    fn wormhole_id(&self) -> String {
        "06f3bfab3b82".repeat(6)[..64].to_string()
    }

    fn wormhole_name(&self) -> String {
        format!(
            "{}-wormhole-1",
            self.compose_project.as_deref().unwrap_or("minecraft")
        )
    }

    fn env(&self) -> BTreeMap<String, String> {
        [
            ("TYPE", "PAPER"),
            ("VERSION", "1.21.4"),
            ("EULA", "TRUE"),
            ("MEMORY", "2G"),
            ("MAX_PLAYERS", "20"),
            ("VIEW_DISTANCE", "10"),
            ("DIFFICULTY", "normal"),
            ("GAMEMODE", "survival"),
            ("SEED", "-123456789"),
            ("ONLINE_MODE", "TRUE"),
            ("PVP", "TRUE"),
            ("MOTD", "A Minecraft Server"),
            ("ENABLE_RCON", "TRUE"),
            ("RCON_PASSWORD", "hunter2"), // redacted before it reaches the API
            ("TZ", "Europe/Berlin"),
        ]
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
    }

    fn summary(&self) -> ContainerSummaryDto {
        let running = self.state.lock().unwrap().running;
        ContainerSummaryDto {
            id: MOCK_ID.into(),
            short_id: MOCK_ID[..12].into(),
            name: self.mc_container.clone(),
            image: "docker.io/itzg/minecraft-server:latest".into(),
            image_id: Some("sha256:mock".into()),
            state: if running {
                "running".into()
            } else {
                "exited".into()
            },
            status: if running {
                "Up 3 hours (healthy)".into()
            } else {
                "Exited (0) 5 minutes ago".into()
            },
            health: running.then(|| "healthy".into()),
            created: None,
            ports: vec![
                PortDto {
                    container_port: 25565,
                    host_port: Some(25565),
                    protocol: "tcp".into(),
                    host_ip: Some("0.0.0.0".into()),
                },
                PortDto {
                    container_port: 25575,
                    host_port: Some(25575),
                    protocol: "tcp".into(),
                    host_ip: Some("0.0.0.0".into()),
                },
            ],
            labels: BTreeMap::new(),
            is_minecraft: true,
            compose_project: self.compose_project.clone(),
            compose_service: Some(self.mc_service.clone()),
            compose_working_dir: self.compose_working_dir.clone(),
            role: Some("server".into()),
            is_sidecar: false,
        }
    }

    fn wormhole_summary(&self) -> ContainerSummaryDto {
        let running = self.state.lock().unwrap().running;
        let id = self.wormhole_id();
        ContainerSummaryDto {
            id: id.clone(),
            short_id: id[..12].into(),
            name: self.wormhole_name(),
            image: "ghcr.io/kessokunet/wormhole:main".into(),
            image_id: Some("sha256:mockwormhole".into()),
            state: if running {
                "running".into()
            } else {
                "exited".into()
            },
            status: if running {
                "Up 3 hours".into()
            } else {
                "Exited (0) 5 minutes ago".into()
            },
            health: None,
            created: None,
            ports: vec![],
            labels: BTreeMap::new(),
            is_minecraft: false,
            compose_project: self.compose_project.clone(),
            compose_service: Some("wormhole".into()),
            compose_working_dir: self.compose_working_dir.clone(),
            role: Some("sidecar".into()),
            is_sidecar: true,
        }
    }

    fn detail(&self) -> ContainerDetailDto {
        let s = self.summary();
        let mut detail_env = self.env();
        // Run through the same redaction the real client path applies.
        for (k, v) in detail_env.iter_mut() {
            let ku = k.to_ascii_uppercase();
            if ku.contains("PASSWORD")
                || ku.contains("SECRET")
                || ku.contains("TOKEN")
                || ku.ends_with("_KEY")
            {
                *v = REDACTED.into();
            }
        }
        ContainerDetailDto {
            id: s.id,
            short_id: s.short_id,
            name: s.name,
            image: s.image,
            running: s.state == "running",
            status: s.state,
            health: s.health,
            started_at: Some("2026-01-01T12:00:00.000000000Z".into()),
            finished_at: None,
            exit_code: None,
            oom_killed: false,
            pid: Some(1234),
            restart_count: Some(0),
            created: Some("2025-12-31T12:00:00.000000000Z".into()),
            cmd: vec![],
            entrypoint: vec!["/init".into()],
            env: detail_env,
            labels: BTreeMap::new(),
            mounts: vec![MountDto {
                typ: "volume".into(),
                name: Some("mc-data".into()),
                source: "/var/home/user/.local/share/containers/storage/volumes/mc-data/_data"
                    .into(),
                destination: "/data".into(),
                rw: true,
            }],
            networks: vec!["bridge".into()],
            exposed_ports: vec!["25565/tcp".into(), "25575/tcp".into()],
            is_minecraft: true,
            compose_project: self.compose_project.clone(),
            compose_service: Some(self.mc_service.clone()),
            compose_working_dir: self.compose_working_dir.clone(),
            role: Some("server".into()),
            is_sidecar: false,
        }
    }

    fn wormhole_detail(&self) -> ContainerDetailDto {
        let s = self.wormhole_summary();
        let env: BTreeMap<String, String> = [
            ("WORMHOLE_RELAY_ADDR", "net.example.invalid:4433"),
            ("WORMHOLE_TLS_CA", "/run/secrets/ca_crt"),
            ("WORMHOLE_TOKEN", "redacted"),
        ]
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
        ContainerDetailDto {
            id: s.id,
            short_id: s.short_id,
            name: s.name,
            image: s.image,
            running: s.state == "running",
            status: s.state,
            health: s.health,
            started_at: Some("2026-01-01T12:00:00.000000000Z".into()),
            finished_at: None,
            exit_code: None,
            oom_killed: false,
            pid: Some(1235),
            restart_count: Some(0),
            created: Some("2025-12-31T12:00:00.000000000Z".into()),
            cmd: vec!["client".into(), "-p".into(), "25565:mc:25565".into()],
            entrypoint: vec![],
            env,
            labels: BTreeMap::new(),
            mounts: vec![MountDto {
                typ: "bind".into(),
                name: None,
                source: "/run/secrets/ca_crt".into(),
                destination: "/run/secrets/ca_crt".into(),
                rw: false,
            }],
            networks: vec![format!(
                "{}_default",
                self.compose_project.as_deref().unwrap_or("minecraft")
            )],
            exposed_ports: vec![],
            is_minecraft: false,
            compose_project: self.compose_project.clone(),
            compose_service: Some("wormhole".into()),
            compose_working_dir: self.compose_working_dir.clone(),
            role: Some("sidecar".into()),
            is_sidecar: true,
        }
    }
}

#[async_trait]
impl PodmanClient for MockPodman {
    async fn version(&self) -> Result<PodmanVersion, ApiError> {
        Ok(PodmanVersion {
            version: "6.1.3 (mock)".into(),
            api_version: "1.44".into(),
            os: Some("linux".into()),
            arch: Some("amd64".into()),
        })
    }

    async fn list_containers(&self) -> Result<Vec<ContainerSummaryDto>, ApiError> {
        Ok(vec![self.summary(), self.wormhole_summary()])
    }

    async fn inspect_container(&self, id: &str) -> Result<ContainerDetailDto, ApiError> {
        let wormhole_id = self.wormhole_id();
        if id == self.wormhole_name() || wormhole_id.starts_with(id) {
            Ok(self.wormhole_detail())
        } else if id == self.mc_container || MOCK_ID.starts_with(id) || id == MOCK_ID {
            Ok(self.detail())
        } else {
            Err(ApiError::NotFound(format!("no such container: {id}")))
        }
    }

    async fn start(&self, id: &str) -> Result<(), ApiError> {
        self.inspect_container(id).await?;
        self.state.lock().unwrap().running = true;
        Ok(())
    }

    async fn stop(&self, id: &str, _timeout_secs: Option<i64>) -> Result<(), ApiError> {
        self.inspect_container(id).await?;
        self.state.lock().unwrap().running = false;
        Ok(())
    }

    async fn restart(&self, id: &str, _timeout_secs: Option<i64>) -> Result<(), ApiError> {
        self.inspect_container(id).await?;
        self.state.lock().unwrap().running = true;
        Ok(())
    }

    async fn kill(&self, id: &str, _signal: Option<&str>) -> Result<(), ApiError> {
        self.inspect_container(id).await?;
        self.state.lock().unwrap().running = false;
        Ok(())
    }

    async fn stats(&self, _id: &str) -> Result<StatsDto, ApiError> {
        let running = self.state.lock().unwrap().running;
        Ok(StatsDto {
            cpu_percent: if running { 12.5 } else { 0.0 },
            memory_used_bytes: 1_450_000_000,
            memory_limit_bytes: 8_589_934_592,
            memory_percent: 16.9,
            pids: if running { 42 } else { 0 },
        })
    }

    async fn exec(&self, id: &str, cmd: &[String]) -> Result<ExecResultDto, ApiError> {
        self.inspect_container(id).await?;
        let joined = cmd.join(" ");
        let players = self.state.lock().unwrap().player_count;
        let stdout = if joined.contains("list") {
            format!("There are {players} of a max of 20 players online: alex, steve")
        } else if joined.contains("mc-send-to-console") {
            format!(
                "[mock] sent to console: {}",
                cmd.last().cloned().unwrap_or_default()
            )
        } else {
            format!("[mock] ran: {joined}")
        };
        Ok(ExecResultDto {
            exit_code: Some(0),
            stdout: stdout.clone(),
            stderr: String::new(),
            output: stdout,
        })
    }

    async fn console(&self, id: &str, command: &str) -> Result<ExecResultDto, ApiError> {
        // Reuse the mock exec path: it recognises list/tps/say/etc.
        self.exec(id, &["mc-send-to-console".into(), command.to_string()])
            .await
    }

    async fn exec_input(
        &self,
        id: &str,
        cmd: &[String],
        _input: &[u8],
    ) -> Result<ExecResultDto, ApiError> {
        self.exec(id, cmd).await
    }

    async fn list_files(
        &self,
        id: &str,
        path: &str,
        recursive: bool,
    ) -> Result<Vec<FileEntryDto>, ApiError> {
        self.inspect_container(id).await?;
        let path = validate_data_path(path)?;
        let st = self.state.lock().unwrap();
        if !st.dirs.contains(&path) {
            return Err(if st.files.contains_key(&path) {
                ApiError::BadRequest(format!("not a directory: {path}"))
            } else {
                ApiError::NotFound(format!("no such directory: {path}"))
            });
        }
        let prefix = format!("{path}/");
        let mut entries = Vec::new();
        for dir in st.dirs.iter().filter(|d| {
            if recursive {
                d.starts_with(&prefix)
            } else {
                parent_of(d) == path && d.as_str() != path
            }
        }) {
            entries.push(FileEntryDto {
                name: base_name(dir).to_string(),
                path: dir.clone(),
                is_dir: true,
                size_bytes: 0,
                modified_epoch: Some(1_700_000_000),
            });
        }
        for (file, content) in st.files.iter().filter(|(f, _)| {
            if recursive {
                f.starts_with(&prefix)
            } else {
                parent_of(f) == path
            }
        }) {
            entries.push(FileEntryDto {
                name: base_name(file).to_string(),
                path: file.clone(),
                is_dir: false,
                size_bytes: content.len() as i64,
                modified_epoch: Some(1_700_000_000),
            });
        }
        entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.path.to_lowercase().cmp(&b.path.to_lowercase()))
        });
        Ok(entries)
    }

    async fn read_file(
        &self,
        id: &str,
        path: &str,
        force_text: bool,
    ) -> Result<FileContentDto, ApiError> {
        self.inspect_container(id).await?;
        let path = validate_data_path(path)?;
        let st = self.state.lock().unwrap();
        if st.dirs.contains(&path) {
            return Err(ApiError::BadRequest(format!("is a directory: {path}")));
        }
        let bytes = st
            .files
            .get(&path)
            .cloned()
            .ok_or_else(|| ApiError::NotFound(format!("no such file: {path}")))?;
        if force_text {
            if bytes.len() as u64 > MAX_TEXT_FILE_BYTES {
                return Err(ApiError::BadRequest(format!(
                    "file too large to edit as text (max {MAX_TEXT_FILE_BYTES} bytes)"
                )));
            }
            return Ok(FileContentDto {
                path,
                binary: false,
                content: Some(String::from_utf8_lossy(&bytes).into_owned()),
                content_base64: None,
                size_bytes: bytes.len() as i64,
                modified_epoch: Some(1_700_000_000),
            });
        }
        let nbt = is_nbt_path(&path);
        let binary = nbt || is_binary_path(&path) || bytes.contains(&0);
        let content_base64 = nbt.then(|| base64_encode(&bytes));
        let content = (!binary).then(|| String::from_utf8_lossy(&bytes).into_owned());
        Ok(FileContentDto {
            path,
            binary,
            content,
            content_base64,
            size_bytes: bytes.len() as i64,
            modified_epoch: Some(1_700_000_000),
        })
    }

    async fn read_file_raw(&self, id: &str, path: &str) -> Result<Vec<u8>, ApiError> {
        self.inspect_container(id).await?;
        let path = validate_data_path(path)?;
        let st = self.state.lock().unwrap();
        if st.dirs.contains(&path) {
            return Err(ApiError::BadRequest(format!("is a directory: {path}")));
        }
        st.files
            .get(&path)
            .cloned()
            .ok_or_else(|| ApiError::NotFound(format!("no such file: {path}")))
    }

    async fn write_file(&self, id: &str, path: &str, content: &str) -> Result<(), ApiError> {
        self.write_file_bytes(id, path, content.as_bytes()).await
    }

    async fn write_file_bytes(&self, id: &str, path: &str, bytes: &[u8]) -> Result<(), ApiError> {
        self.inspect_container(id).await?;
        let path = validate_data_path(path)?;
        if path == "/data" {
            return Err(ApiError::BadRequest("cannot write to a directory".into()));
        }
        let mut st = self.state.lock().unwrap();
        if st.dirs.contains(&path) {
            return Err(ApiError::BadRequest(format!("is a directory: {path}")));
        }
        // mkdir -p semantics for the parent chain.
        let mut parent = parent_of(&path).to_string();
        loop {
            st.dirs.insert(parent.clone());
            if parent == "/data" {
                break;
            }
            parent = parent_of(&parent).to_string();
        }
        st.files.insert(path, bytes.to_vec());
        Ok(())
    }

    async fn move_file(&self, id: &str, from: &str, dest_dir: &str) -> Result<(), ApiError> {
        self.inspect_container(id).await?;
        let from = validate_data_path(from)?;
        let dest_dir = validate_data_path(dest_dir)?;
        if from == "/data" {
            return Err(ApiError::BadRequest("cannot move /data itself".into()));
        }
        let target = format!("{dest_dir}/{}", base_name(&from));
        let mut st = self.state.lock().unwrap();
        st.dirs.insert(dest_dir.clone());
        if st.files.contains_key(&from) {
            let content = st.files.remove(&from).unwrap();
            st.files.insert(target, content);
            return Ok(());
        }
        if st.dirs.contains(&from) {
            let prefix = format!("{from}/");
            let dirs: Vec<String> = st
                .dirs
                .iter()
                .filter(|d| d.as_str() == from || d.starts_with(&prefix))
                .cloned()
                .collect();
            for d in &dirs {
                st.dirs.remove(d);
                st.dirs.insert(format!("{target}{}", &d[from.len()..]));
            }
            let files: Vec<String> = st
                .files
                .keys()
                .filter(|f| f.starts_with(&prefix))
                .cloned()
                .collect();
            for f in files {
                let content = st.files.remove(&f).unwrap();
                st.files
                    .insert(format!("{target}{}", &f[from.len()..]), content);
            }
            return Ok(());
        }
        Err(ApiError::NotFound(format!("no such file: {from}")))
    }

    async fn rename_file(
        &self,
        id: &str,
        path: &str,
        new_name: &str,
    ) -> Result<String, ApiError> {
        self.inspect_container(id).await?;
        let (from, target) = validate_rename_target(path, new_name)?;
        let mut st = self.state.lock().unwrap();
        let is_file = st.files.contains_key(&from);
        let is_dir = st.dirs.contains(&from);
        if !is_file && !is_dir {
            return Err(ApiError::NotFound(format!("no such file: {from}")));
        }
        if target == from {
            return Ok(target);
        }
        if st.files.contains_key(&target) || st.dirs.contains(&target) {
            return Err(ApiError::Conflict(format!("already exists: {target}")));
        }
        if is_file {
            let content = st.files.remove(&from).unwrap();
            st.files.insert(target.clone(), content);
            return Ok(target);
        }
        let prefix = format!("{from}/");
        let dirs: Vec<String> = st
            .dirs
            .iter()
            .filter(|d| d.as_str() == from || d.starts_with(&prefix))
            .cloned()
            .collect();
        for d in &dirs {
            st.dirs.remove(d);
            st.dirs.insert(format!("{target}{}", &d[from.len()..]));
        }
        let files: Vec<String> = st
            .files
            .keys()
            .filter(|f| f.starts_with(&prefix))
            .cloned()
            .collect();
        for f in files {
            let content = st.files.remove(&f).unwrap();
            st.files
                .insert(format!("{target}{}", &f[from.len()..]), content);
        }
        Ok(target)
    }

    async fn create_dir(
        &self,
        id: &str,
        parent: &str,
        name: &str,
    ) -> Result<String, ApiError> {
        self.inspect_container(id).await?;
        let (parent, target) = validate_new_child_target(parent, name)?;
        let mut st = self.state.lock().unwrap();
        if !st.dirs.contains(&parent) {
            return Err(ApiError::NotFound(format!(
                "parent directory not found: {parent}"
            )));
        }
        if st.files.contains_key(&target) || st.dirs.contains(&target) {
            return Err(ApiError::Conflict(format!("already exists: {target}")));
        }
        st.dirs.insert(target.clone());
        Ok(target)
    }

    async fn copy_file(&self, id: &str, from: &str, dest_dir: &str) -> Result<String, ApiError> {
        self.inspect_container(id).await?;
        let from = validate_data_path(from)?;
        let dest_dir = validate_data_path(dest_dir)?;
        if from == "/data" {
            return Err(ApiError::BadRequest("cannot copy /data itself".into()));
        }
        if dest_dir == from || dest_dir.starts_with(&format!("{from}/")) {
            return Err(ApiError::BadRequest(
                "cannot copy a folder into itself".into(),
            ));
        }
        let mut st = self.state.lock().unwrap();
        let is_file = st.files.contains_key(&from);
        let is_dir = st.dirs.contains(&from);
        if !is_file && !is_dir {
            return Err(ApiError::NotFound(format!("no such file: {from}")));
        }
        st.dirs.insert(dest_dir.clone());
        let orig_name = base_name(&from);
        let mut target = format!("{dest_dir}/{orig_name}");
        let mut n = 1usize;
        while st.files.contains_key(&target) || st.dirs.contains(&target) {
            target = format!("{dest_dir}/{}", copy_candidate_name(orig_name, is_dir, n));
            n += 1;
        }
        if is_file {
            let content = st.files.get(&from).cloned().unwrap();
            st.files.insert(target.clone(), content);
            return Ok(target);
        }
        let prefix = format!("{from}/");
        let dirs: Vec<String> = st
            .dirs
            .iter()
            .filter(|d| d.as_str() == from || d.starts_with(&prefix))
            .cloned()
            .collect();
        for d in dirs {
            st.dirs.insert(format!("{target}{}", &d[from.len()..]));
        }
        let files: Vec<(String, Vec<u8>)> = st
            .files
            .iter()
            .filter(|(f, _)| f.starts_with(&prefix))
            .map(|(f, b)| (f.clone(), b.clone()))
            .collect();
        for (f, b) in files {
            st.files.insert(format!("{target}{}", &f[from.len()..]), b);
        }
        Ok(target)
    }

    async fn delete_file(&self, id: &str, path: &str) -> Result<(), ApiError> {
        self.inspect_container(id).await?;
        let path = validate_data_path(path)?;
        if path == "/data" {
            return Err(ApiError::BadRequest("cannot delete /data itself".into()));
        }
        let mut st = self.state.lock().unwrap();
        if st.dirs.contains(&path) {
            let prefix = format!("{path}/");
            let has_children = st.files.keys().any(|f| f.starts_with(&prefix))
                || st.dirs.iter().any(|d| d.starts_with(&prefix));
            if has_children {
                return Err(ApiError::BadRequest(format!(
                    "directory is not empty: {path}"
                )));
            }
            st.dirs.remove(&path);
            return Ok(());
        }
        if st.files.remove(&path).is_none() {
            return Err(ApiError::NotFound(format!("no such file: {path}")));
        }
        Ok(())
    }

    fn logs(&self, _id: &str, tail: Option<&str>, follow: bool) -> LogStream {
        let count: usize = tail
            .and_then(|t| t.parse().ok())
            .unwrap_or(MOCK_LOG_LINES.len());
        let mut lines: Vec<LogLine> = MOCK_LOG_LINES
            .iter()
            .rev()
            .take(count)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .map(|l| LogLine::stdout(l.to_string()))
            .collect();
        if follow {
            lines.push(LogLine::stdout("[Server thread/INFO]: [mock] following logs… (new lines appear here every few seconds)"));
        }
        let (mut tx, rx) = futures::channel::mpsc::channel::<Result<LogLine, ApiError>>(64);
        let mc_message =
            follow.then(|| "[Server thread/INFO]: [mock] player steve joined the game".to_string());
        tokio::spawn(async move {
            for line in lines {
                if tx.try_send(Ok(line)).is_err() {
                    return;
                }
            }
            if let Some(msg) = mc_message {
                loop {
                    tokio::time::sleep(Duration::from_secs(8)).await;
                    if tx.try_send(Ok(LogLine::stdout(msg.clone()))).is_err() {
                        return;
                    }
                }
            }
        });
        Box::pin(rx.map(|r| r))
    }

    async fn list_images(&self) -> Result<Vec<ImageDto>, ApiError> {
        Ok(vec![ImageDto {
            id: "sha256:mockitzg".into(),
            short_id: "mockitzg".into(),
            repo_tags: vec!["docker.io/itzg/minecraft-server:latest".into()],
            size_bytes: 917_153_350,
            created: None,
        }])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mock() -> MockPodman {
        let mock = MockPodman::new("minecraft".into(), "mc".into(), None, None);
        {
            let mut st = mock.state.lock().unwrap();
            st.files
                .insert("/data/test.txt".to_string(), b"hello".to_vec());
            st.dirs.insert("/data/testdir".to_string());
        }
        mock
    }

    #[tokio::test]
    async fn deletes_existing_file() {
        let mock = mock();
        mock.delete_file("minecraft", "/data/test.txt")
            .await
            .unwrap();
        assert!(!mock
            .state
            .lock()
            .unwrap()
            .files
            .contains_key("/data/test.txt"));
        // A second delete reports the file as gone.
        let err = mock
            .delete_file("minecraft", "/data/test.txt")
            .await
            .unwrap_err();
        assert!(matches!(err, ApiError::NotFound(_)), "{err:?}");
    }

    #[tokio::test]
    async fn rejects_nonempty_directory_and_data_root_but_deletes_empty_dir() {
        let mock = mock();
        mock.write_file("minecraft", "/data/nonempty/a.txt", "hi")
            .await
            .unwrap();
        for path in ["/data/nonempty", "/data", "/data/"] {
            let err = mock.delete_file("minecraft", path).await.unwrap_err();
            assert!(matches!(err, ApiError::BadRequest(_)), "{path}: {err:?}");
        }
        assert!(mock.state.lock().unwrap().dirs.contains("/data/nonempty"));

        // Empty directory succeeds.
        mock.delete_file("minecraft", "/data/testdir")
            .await
            .unwrap();
        assert!(!mock.state.lock().unwrap().dirs.contains("/data/testdir"));
    }

    #[tokio::test]
    async fn missing_file_is_not_found() {
        let mock = mock();
        let err = mock
            .delete_file("minecraft", "/data/nope.txt")
            .await
            .unwrap_err();
        assert!(matches!(err, ApiError::NotFound(_)), "{err:?}");
    }

    #[tokio::test]
    async fn rejects_escape_and_unknown_container() {
        let mock = mock();
        let err = mock
            .delete_file("minecraft", "/data/../etc/passwd")
            .await
            .unwrap_err();
        assert!(matches!(err, ApiError::BadRequest(_)), "{err:?}");
        let err = mock
            .delete_file("no-such-container", "/data/test.txt")
            .await
            .unwrap_err();
        assert!(matches!(err, ApiError::NotFound(_)), "{err:?}");
        // Rejected deletes leave state untouched.
        assert!(mock
            .state
            .lock()
            .unwrap()
            .files
            .contains_key("/data/test.txt"));
    }

    #[tokio::test]
    async fn renames_file_and_directory() {
        let mock = mock();
        let new_path = mock
            .rename_file("minecraft", "/data/test.txt", "renamed.txt")
            .await
            .unwrap();
        assert_eq!(new_path, "/data/renamed.txt");
        {
            let st = mock.state.lock().unwrap();
            assert!(!st.files.contains_key("/data/test.txt"));
            assert_eq!(st.files.get("/data/renamed.txt").unwrap(), b"hello");
        }

        // Renaming a directory also updates nested paths.
        mock.write_file("minecraft", "/data/testdir/sub.txt", "nested")
            .await
            .unwrap();
        let new_dir = mock
            .rename_file("minecraft", "/data/testdir", "moveddir")
            .await
            .unwrap();
        assert_eq!(new_dir, "/data/moveddir");
        {
            let st = mock.state.lock().unwrap();
            assert!(!st.dirs.contains("/data/testdir"));
            assert!(st.dirs.contains("/data/moveddir"));
            assert!(!st.files.contains_key("/data/testdir/sub.txt"));
            assert_eq!(st.files.get("/data/moveddir/sub.txt").unwrap(), b"nested");
        }
    }

    #[tokio::test]
    async fn rename_validates_inputs_and_conflicts() {
        let mock = mock();
        mock.write_file("minecraft", "/data/other.txt", "world")
            .await
            .unwrap();

        // Conflict with existing target.
        let err = mock
            .rename_file("minecraft", "/data/test.txt", "other.txt")
            .await
            .unwrap_err();
        assert!(matches!(err, ApiError::Conflict(_)), "{err:?}");

        // Invalid new names or root path.
        for bad in ["", "   ", ".", "..", "a/b", "a\\b", "bad\0name"] {
            let err = mock
                .rename_file("minecraft", "/data/test.txt", bad)
                .await
                .unwrap_err();
            assert!(matches!(err, ApiError::BadRequest(_)), "{bad:?}: {err:?}");
        }
        let err = mock
            .rename_file("minecraft", "/data", "something")
            .await
            .unwrap_err();
        assert!(matches!(err, ApiError::BadRequest(_)), "{err:?}");

        // Missing source.
        let err = mock
            .rename_file("minecraft", "/data/missing.txt", "x.txt")
            .await
            .unwrap_err();
        assert!(matches!(err, ApiError::NotFound(_)), "{err:?}");
    }

    #[tokio::test]
    async fn creates_directory_and_validates() {
        let mock = mock();
        let created = mock
            .create_dir("minecraft", "/data", "datapacks")
            .await
            .unwrap();
        assert_eq!(created, "/data/datapacks");
        assert!(mock.state.lock().unwrap().dirs.contains("/data/datapacks"));

        // Duplicate name fails with Conflict.
        let err = mock
            .create_dir("minecraft", "/data", "datapacks")
            .await
            .unwrap_err();
        assert!(matches!(err, ApiError::Conflict(_)), "{err:?}");

        // Conflict with existing file also fails.
        let err = mock
            .create_dir("minecraft", "/data", "test.txt")
            .await
            .unwrap_err();
        assert!(matches!(err, ApiError::Conflict(_)), "{err:?}");

        // Invalid names fail with BadRequest.
        for bad in ["", "  ", ".", "..", "a/b", "a\\b", "bad\0name"] {
            let err = mock
                .create_dir("minecraft", "/data", bad)
                .await
                .unwrap_err();
            assert!(matches!(err, ApiError::BadRequest(_)), "{bad:?}: {err:?}");
        }

        // Missing parent fails with NotFound.
        let err = mock
            .create_dir("minecraft", "/data/no-such-dir", "child")
            .await
            .unwrap_err();
        assert!(matches!(err, ApiError::NotFound(_)), "{err:?}");
    }
}

fn validate_entry_name(name: &str) -> Result<&str, ApiError> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains('\0')
    {
        return Err(ApiError::BadRequest(
            "invalid name: must not be empty, `.`, `..`, or contain path separators".into(),
        ));
    }
    Ok(trimmed)
}

fn validate_rename_target(path: &str, new_name: &str) -> Result<(String, String), ApiError> {
    let from = validate_data_path(path)?;
    if from == "/data" {
        return Err(ApiError::BadRequest("cannot rename /data itself".into()));
    }
    let name = validate_entry_name(new_name)?;
    let parent = match from.rsplit_once('/') {
        Some(("", _)) | None => "/data",
        Some((p, _)) => p,
    };
    let target = validate_data_path(&format!("{parent}/{name}"))?;
    Ok((from, target))
}

fn validate_new_child_target(parent: &str, name: &str) -> Result<(String, String), ApiError> {
    let parent = validate_data_path(parent)?;
    let name = validate_entry_name(name)?;
    let target = validate_data_path(&format!("{parent}/{name}"))?;
    Ok((parent, target))
}
