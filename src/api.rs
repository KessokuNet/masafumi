//! HTTP API, all under `/api`. Errors are JSON: `{ "error", "code" }`.
//!
//! | Endpoint                                       | Purpose                              |
//! |------------------------------------------------|--------------------------------------|
//! | `GET  /api/health`                             | liveness + Podman reachability       |
//! | `GET  /api/containers`                         | list containers (incl. the server)   |
//! | `GET  /api/containers/{id}`                    | inspect one container                |
//! | `POST /api/containers/{id}/start\|stop\|restart\|kill` | lifecycle actions        |
//! | `GET  /api/containers/{id}/stats`              | one-shot CPU/memory snapshot         |
//! | `GET  /api/containers/{id}/logs?tail=200`       | plain-text log tail                  |
//! | `WS   /api/containers/{id}/logs/ws?tail=200`    | streamed logs (JSON lines)           |
//! | `POST /api/containers/{id}/exec`               | run a command in the container       |
//! | `POST /api/containers/{id}/console`            | send a command to the server console (RCON) |
//! | `GET  /api/minecraft`                          | the managed server, summarised       |
//! | `GET  /api/images`                             | local images                         |
//! | `GET  /api/compose`                            | adopted Compose project status       |
//! | `POST /api/compose/up\|pull\|restart`          | stack lifecycle (`restart` may name a service) |
//! | `POST /api/compose/down`                       | stop the stack (`{"volumes":true}` also removes volumes) |
//! | `GET  /api/settings`                           | server-side panel settings (branding, theme) |
//! | `PUT  /api/settings`                           | save server-side panel settings      |

use crate::compose::ComposeClient;
use crate::config::Config;
use crate::error::ApiError;
use crate::model::{
    mc_properties, ComposeActionResultDto, ComposeStatusDto, ContainerDetailDto, ExecResultDto,
    McProperty,
};
use crate::podman::PodmanClient;
use crate::settings::{PanelSettings, SettingsStore};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use futures::StreamExt;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Clone)]
pub struct AppState {
    /// `None` when no Podman socket was found — API calls then fail with a
    /// 503 explaining where we looked, instead of the process exiting.
    pub client: Option<Arc<dyn PodmanClient>>,
    /// Compose client; `None` when no project directory was discovered.
    /// `GET /api/compose` still answers (configured: false) in that case.
    pub compose: Option<Arc<dyn ComposeClient>>,
    pub config: Config,
    pub settings: Arc<SettingsStore>,
}

impl AppState {
    fn client(&self) -> Result<&Arc<dyn PodmanClient>, ApiError> {
        self.client
            .as_ref()
            .ok_or_else(|| ApiError::Unavailable(self.config.socket_hint()))
    }

    fn compose(&self) -> Result<&Arc<dyn ComposeClient>, ApiError> {
        self.compose
            .as_ref()
            .ok_or_else(|| ApiError::Conflict(self.config.compose_hint()))
    }
}

pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/containers", get(list_containers))
        .route("/api/containers/{id}", get(inspect_container))
        .route("/api/containers/{id}/start", post(start_container))
        .route("/api/containers/{id}/stop", post(stop_container))
        .route("/api/containers/{id}/restart", post(restart_container))
        .route("/api/containers/{id}/kill", post(kill_container))
        .route("/api/containers/{id}/stats", get(container_stats))
        .route("/api/containers/{id}/logs", get(container_logs_http))
        .route("/api/containers/{id}/logs/ws", get(container_logs_ws))
        .route("/api/containers/{id}/exec", post(container_exec))
        .route("/api/containers/{id}/console", post(container_console))
        .route(
            "/api/containers/{id}/files",
            get(list_files)
                .put(write_file)
                .layer(DefaultBodyLimit::max(36 * 1024 * 1024)),
        )
        .route(
            "/api/containers/{id}/file",
            get(read_file).delete(delete_file),
        )
        .route("/api/containers/{id}/file/raw", get(read_file_raw))
        .route("/api/containers/{id}/files/move", post(move_file))
        .route("/api/containers/{id}/files/rename", post(rename_file))
        .route("/api/containers/{id}/files/mkdir", post(create_dir))
        .route("/api/containers/{id}/files/copy", post(copy_file))
        .route("/api/minecraft", get(minecraft_summary))
        .route(
            "/api/minecraft/properties",
            get(minecraft_properties).put(update_minecraft_properties),
        )
        .route("/api/images", get(list_images))
        .route("/api/compose", get(compose_status))
        .route("/api/compose/up", post(compose_up))
        .route("/api/compose/down", post(compose_down))
        .route("/api/compose/pull", post(compose_pull))
        .route("/api/compose/restart", post(compose_restart))
        .route(
            "/api/settings",
            get(get_settings)
                .put(update_settings)
                .layer(DefaultBodyLimit::max(4 * 1024 * 1024)),
        )
        .with_state(Arc::new(state))
}

#[derive(Serialize)]
struct Health {
    status: &'static str,
    mock: bool,
    socket: String,
    engine: Option<crate::model::PodmanVersion>,
    error: Option<String>,
    compose_project: Option<String>,
    compose_dir: Option<String>,
}

async fn health(State(state): State<Arc<AppState>>) -> Json<Health> {
    let base = Health {
        status: "ok",
        mock: state.config.mock,
        socket: if state.config.mock {
            "mock (in-memory)".into()
        } else {
            state.config.socket_display.clone()
        },
        engine: None,
        error: None,
        compose_project: state.config.compose_project.clone(),
        compose_dir: state
            .config
            .compose_dir
            .as_ref()
            .map(|d| d.display().to_string()),
    };
    match state.client() {
        Err(e) => Json(Health {
            status: "unavailable",
            error: Some(e.to_string()),
            ..base
        }),
        Ok(client) => match client.version().await {
            Ok(version) => Json(Health {
                engine: Some(version),
                ..base
            }),
            Err(e) => Json(Health {
                status: "unavailable",
                error: Some(e.to_string()),
                ..base
            }),
        },
    }
}

async fn list_containers(
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<crate::model::ContainerSummaryDto>>, ApiError> {
    Ok(Json(state.client()?.list_containers().await?))
}

async fn inspect_container(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<crate::model::ContainerDetailDto>, ApiError> {
    Ok(Json(state.client()?.inspect_container(&id).await?))
}

#[derive(Serialize)]
struct ActionOk {
    ok: bool,
    action: &'static str,
    id: String,
}

async fn start_container(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<ActionOk>, ApiError> {
    state.client()?.start(&id).await?;
    Ok(Json(ActionOk {
        ok: true,
        action: "start",
        id,
    }))
}

#[derive(Deserialize)]
struct TimeoutQuery {
    timeout: Option<i64>,
}

async fn stop_container(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<TimeoutQuery>,
) -> Result<Json<ActionOk>, ApiError> {
    state.client()?.stop(&id, q.timeout).await?;
    Ok(Json(ActionOk {
        ok: true,
        action: "stop",
        id,
    }))
}

async fn restart_container(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<TimeoutQuery>,
) -> Result<Json<ActionOk>, ApiError> {
    state.client()?.restart(&id, q.timeout).await?;
    Ok(Json(ActionOk {
        ok: true,
        action: "restart",
        id,
    }))
}

#[derive(Deserialize)]
struct KillQuery {
    signal: Option<String>,
}

async fn kill_container(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<KillQuery>,
) -> Result<Json<ActionOk>, ApiError> {
    state.client()?.kill(&id, q.signal.as_deref()).await?;
    Ok(Json(ActionOk {
        ok: true,
        action: "kill",
        id,
    }))
}

async fn container_stats(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<crate::model::StatsDto>, ApiError> {
    Ok(Json(state.client()?.stats(&id).await?))
}

#[derive(Deserialize)]
struct LogsQuery {
    tail: Option<usize>,
}

/// Plain-text log tail (no follow). For live streaming use the WebSocket.
async fn container_logs_http(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<LogsQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let tail = q.tail.unwrap_or(200).to_string();
    let mut stream = state.client()?.logs(&id, Some(&tail), false);
    let mut text = String::new();
    while let Some(line) = stream.next().await {
        text.push_str(&line?.line);
    }
    Ok((
        [(
            axum::http::header::CONTENT_TYPE,
            "text/plain; charset=utf-8",
        )],
        text,
    ))
}

async fn container_logs_ws(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<LogsQuery>,
    ws: WebSocketUpgrade,
) -> Result<impl IntoResponse, ApiError> {
    // Fail before upgrading if Podman is unreachable.
    let client = state.client().cloned()?;
    let tail = q.tail.unwrap_or(200).to_string();
    Ok(ws.on_upgrade(move |socket| stream_logs(socket, client, id, tail)))
}

async fn stream_logs(socket: WebSocket, client: Arc<dyn PodmanClient>, id: String, tail: String) {
    let mut stream = client.logs(&id, Some(&tail), true);
    let mut socket = socket;
    loop {
        tokio::select! {
            biased;
            msg = socket.recv() => {
                match msg {
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(_)) => {}
                    Some(Err(_)) => break,
                }
            }
            item = stream.next() => {
                match item {
                    Some(Ok(line)) => {
                        let payload = serde_json::to_string(&line).unwrap_or_default();
                        if socket.send(Message::Text(payload.into())).await.is_err() {
                            break;
                        }
                    }
                    Some(Err(e)) => {
                        let payload = serde_json::json!({ "error": e.to_string() }).to_string();
                        let _ = socket.send(Message::Text(payload.into())).await;
                        break;
                    }
                    None => break,
                }
            }
        }
    }
}

#[derive(Deserialize)]
struct ExecRequest {
    /// Command and arguments, e.g. `["mc-send-to-console", "say hi"]`.
    cmd: Option<Vec<String>>,
    /// A single command line, split shell-style, as a convenience.
    command: Option<String>,
}

async fn container_exec(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(req): Json<ExecRequest>,
) -> Result<Json<ExecResultDto>, ApiError> {
    let cmd: Vec<String> = match req.cmd {
        Some(cmd) if !cmd.is_empty() => cmd,
        _ => match req.command {
            Some(command) => shell_words::split(&command)
                .map_err(|e| ApiError::BadRequest(format!("cannot parse command: {e}")))?,
            None => Vec::new(),
        },
    };
    if cmd.is_empty() {
        return Err(ApiError::BadRequest(
            "empty command: pass { \"cmd\": [...], ... } or { \"command\": \"...\" }".into(),
        ));
    }
    Ok(Json(state.client()?.exec(&id, &cmd).await?))
}

#[derive(Deserialize)]
struct ConsoleRequest {
    command: String,
}

/// Send one command to the Minecraft server console (via RCON; see
/// `crate::rcon`). Unlike `/exec`, this does not need the container's
/// console pipe, and it returns the server's response text.
async fn container_console(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(req): Json<ConsoleRequest>,
) -> Result<Json<ExecResultDto>, ApiError> {
    let command = req.command.trim();
    if command.is_empty() {
        return Err(ApiError::BadRequest("empty console command".into()));
    }
    Ok(Json(state.client()?.console(&id, command).await?))
}

#[derive(Deserialize)]
struct FilePathQuery {
    path: Option<String>,
    recursive: Option<bool>,
    text: Option<bool>,
}

async fn list_files(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<FilePathQuery>,
) -> Result<Json<Vec<crate::model::FileEntryDto>>, ApiError> {
    let path = q.path.as_deref().unwrap_or("/data");
    let recursive = q.recursive.unwrap_or(false);
    Ok(Json(
        state.client()?.list_files(&id, path, recursive).await?,
    ))
}

async fn read_file(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<FilePathQuery>,
) -> Result<Json<crate::model::FileContentDto>, ApiError> {
    let path = q.path.as_deref().unwrap_or("/data");
    let force_text = q.text.unwrap_or(false);
    Ok(Json(
        state.client()?.read_file(&id, path, force_text).await?,
    ))
}

async fn read_file_raw(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<FilePathQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let path = q
        .path
        .as_deref()
        .ok_or_else(|| ApiError::BadRequest("missing `path` query parameter".into()))?;
    let bytes = state.client()?.read_file_raw(&id, path).await?;
    let name = path
        .rsplit('/')
        .next()
        .unwrap_or("download")
        .replace(['"', '\\', '\r', '\n'], "_");
    let disp = HeaderValue::from_str(&format!("attachment; filename=\"{name}\""))
        .unwrap_or_else(|_| HeaderValue::from_static("attachment"));
    Ok((
        StatusCode::OK,
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/octet-stream"),
            ),
            (header::CONTENT_DISPOSITION, disp),
        ],
        bytes,
    ))
}

#[derive(Deserialize)]
struct WriteFileRequest {
    path: String,
    content: Option<String>,
    content_base64: Option<String>,
}

#[derive(Serialize)]
struct WriteFileOk {
    ok: bool,
    path: String,
}

async fn write_file(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(req): Json<WriteFileRequest>,
) -> Result<Json<WriteFileOk>, ApiError> {
    if let Some(b64) = &req.content_base64 {
        let bytes = crate::model::base64_decode(b64)?;
        state
            .client()?
            .write_file_bytes(&id, &req.path, &bytes)
            .await?;
    } else if let Some(content) = &req.content {
        state.client()?.write_file(&id, &req.path, content).await?;
    } else {
        return Err(ApiError::BadRequest(
            "expected `content` or `content_base64`".into(),
        ));
    }
    Ok(Json(WriteFileOk {
        ok: true,
        path: req.path,
    }))
}

#[derive(Deserialize)]
struct MoveFileRequest {
    from: String,
    dest_dir: String,
}

async fn move_file(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(req): Json<MoveFileRequest>,
) -> Result<Json<WriteFileOk>, ApiError> {
    state
        .client()?
        .move_file(&id, &req.from, &req.dest_dir)
        .await?;
    let target = format!(
        "{}/{}",
        req.dest_dir.trim_end_matches('/'),
        req.from.rsplit('/').next().unwrap_or(&req.from)
    );
    Ok(Json(WriteFileOk {
        ok: true,
        path: target,
    }))
}

#[derive(Deserialize)]
struct RenameFileRequest {
    path: String,
    new_name: String,
}

async fn rename_file(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(req): Json<RenameFileRequest>,
) -> Result<Json<WriteFileOk>, ApiError> {
    let path = state
        .client()?
        .rename_file(&id, &req.path, &req.new_name)
        .await?;
    Ok(Json(WriteFileOk { ok: true, path }))
}

#[derive(Deserialize)]
struct CreateDirRequest {
    parent: String,
    name: String,
}

async fn create_dir(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(req): Json<CreateDirRequest>,
) -> Result<Json<WriteFileOk>, ApiError> {
    let path = state
        .client()?
        .create_dir(&id, &req.parent, &req.name)
        .await?;
    Ok(Json(WriteFileOk { ok: true, path }))
}

async fn copy_file(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(req): Json<MoveFileRequest>,
) -> Result<Json<WriteFileOk>, ApiError> {
    let path = state
        .client()?
        .copy_file(&id, &req.from, &req.dest_dir)
        .await?;
    Ok(Json(WriteFileOk { ok: true, path }))
}

async fn delete_file(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<FilePathQuery>,
) -> Result<Json<WriteFileOk>, ApiError> {
    let path = q
        .path
        .as_deref()
        .ok_or_else(|| ApiError::BadRequest("missing `path` query parameter".into()))?;
    state.client()?.delete_file(&id, path).await?;
    Ok(Json(WriteFileOk {
        ok: true,
        path: path.to_string(),
    }))
}

#[derive(Serialize)]
struct MinecraftSummary {
    container_name: String,
    found: bool,
    container: Option<ContainerDetailDto>,
    properties: Vec<McProperty>,
    /// How the container was adopted: `compose` (project+service labels),
    /// `container_name` (MC_CONTAINER), or `image` (itzg image heuristic).
    via: Option<&'static str>,
}

/// Resolve "the Minecraft server" container, adopting the Compose stack
/// when there is one. Order:
///
/// 1. explicit `MC_CONTAINER` name (only when the operator set it);
/// 2. Compose labels — service `MC_SERVICE` in project
///    `COMPOSE_PROJECT_NAME`/derived project (ryou: `minecraft`/`mc`,
///    i.e. container `minecraft-mc-1`, *not* a literal `minecraft`);
/// 3. any container that looks like an itzg server (name/image);
/// 4. legacy direct inspect of `MC_CONTAINER` (keeps mock/simple setups).
async fn resolve_minecraft(
    state: &AppState,
    client: &Arc<dyn PodmanClient>,
) -> Result<Option<(ContainerDetailDto, &'static str)>, ApiError> {
    let cfg = &state.config;
    if cfg.mc_container_explicit {
        match client.inspect_container(&cfg.mc_container).await {
            Ok(detail) => return Ok(Some((detail, "container_name"))),
            Err(ApiError::NotFound(_)) => {}
            Err(e) => return Err(e),
        }
    }
    if let Ok(list) = client.list_containers().await {
        let project = cfg.compose_project.as_deref();
        let in_project = |c: &crate::model::ContainerSummaryDto| {
            project.is_none() || c.compose_project.as_deref() == project
        };
        // 2a. Explicitly labelled server (`masafumi.role: server`) — the
        // stack's own declaration of which service is the actual
        // Minecraft service. Project match preferred, any labelled
        // server accepted. Sidecars (wormhole & co.) are never picked.
        let labelled = list
            .iter()
            .find(|c| c.role.as_deref() == Some("server") && in_project(c))
            .or_else(|| list.iter().find(|c| c.role.as_deref() == Some("server")));
        // 2b. The MC_SERVICE compose service in the adopted project
        // (default convention, no labels required).
        let by_compose = list.iter().find(|c| {
            c.compose_service.as_deref() == Some(cfg.mc_service.as_str())
                && c.role.as_deref() != Some("sidecar")
                && in_project(c)
        });
        // 2c. Heuristic (name/image); sidecars excluded by is_minecraft.
        let heuristic = list.iter().find(|c| c.is_minecraft);
        let (found, via) = if let Some(c) = labelled {
            (Some(c), "label")
        } else if let Some(c) = by_compose {
            (Some(c), "compose")
        } else {
            (heuristic, "image")
        };
        if let Some(summary) = found {
            let id = summary.id.clone();
            match client.inspect_container(&id).await {
                Ok(detail) => return Ok(Some((detail, via))),
                Err(ApiError::NotFound(_)) => {}
                Err(e) => return Err(e),
            }
        }
    }
    match client.inspect_container(&cfg.mc_container).await {
        Ok(detail) => Ok(Some((detail, "container_name"))),
        Err(ApiError::NotFound(_)) => Ok(None),
        Err(e) => Err(e),
    }
}

/// The managed itzg server: detail + the itzg settings worth showing.
/// Responds 200 with `found: false` when the container does not exist yet,
/// so the UI can offer create guidance instead of an error state.
async fn minecraft_summary(
    State(state): State<Arc<AppState>>,
) -> Result<Json<MinecraftSummary>, ApiError> {
    let client = state.client()?.clone();
    match resolve_minecraft(&state, &client).await? {
        Some((detail, via)) => {
            let container_name = detail.name.clone();
            let properties = mc_properties(&detail.env);
            Ok(Json(MinecraftSummary {
                container_name,
                found: true,
                container: Some(detail),
                properties,
                via: Some(via),
            }))
        }
        None => Ok(Json(MinecraftSummary {
            container_name: state.config.mc_container.clone(),
            found: false,
            container: None,
            properties: Vec::new(),
            via: None,
        })),
    }
}

#[derive(Serialize)]
struct MinecraftPropertiesResponse {
    editable: bool,
    override_file: Option<String>,
    properties: Vec<crate::itzg::ItzgPropertyDto>,
}

async fn minecraft_properties(
    State(state): State<Arc<AppState>>,
) -> Result<Json<MinecraftPropertiesResponse>, ApiError> {
    let container_env = match state.client() {
        Ok(client) => match resolve_minecraft(&state, client).await? {
            Some((detail, _)) => detail.env,
            None => std::collections::BTreeMap::new(),
        },
        Err(_) => std::collections::BTreeMap::new(),
    };
    let (editable, overrides) = match &state.compose {
        Some(compose) => (true, compose.read_mc_env_overrides().await?),
        None => (false, std::collections::BTreeMap::new()),
    };
    let properties = crate::itzg::build_property_dtos(&container_env, &overrides);
    Ok(Json(MinecraftPropertiesResponse {
        editable,
        override_file: editable.then(|| crate::compose::OVERRIDE_FILE_NAME.to_string()),
        properties,
    }))
}

#[derive(Deserialize)]
struct UpdatePropertiesRequest {
    updates: std::collections::BTreeMap<String, Option<String>>,
    #[serde(default = "default_apply_true")]
    apply: bool,
}

fn default_apply_true() -> bool {
    true
}

#[derive(Serialize)]
struct UpdatePropertiesResponse {
    ok: bool,
    applied: bool,
    overrides: std::collections::BTreeMap<String, String>,
    compose_result: Option<ComposeActionResultDto>,
}

async fn update_minecraft_properties(
    State(state): State<Arc<AppState>>,
    Json(req): Json<UpdatePropertiesRequest>,
) -> Result<Json<UpdatePropertiesResponse>, ApiError> {
    if req.updates.is_empty() {
        return Err(ApiError::BadRequest("no property updates provided".into()));
    }
    let mut validated = std::collections::BTreeMap::new();
    for (k, v) in &req.updates {
        let normalized = crate::itzg::validate_property_update(k, v.as_deref())?;
        validated.insert(k.clone(), normalized);
    }
    let compose = state.compose()?;
    let (overrides, compose_result) = compose
        .update_mc_env_overrides(validated, req.apply)
        .await?;
    let ok = compose_result.as_ref().map(|r| r.ok).unwrap_or(true);
    Ok(Json(UpdatePropertiesResponse {
        ok,
        applied: req.apply && ok,
        overrides,
        compose_result,
    }))
}

async fn list_images(
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<crate::model::ImageDto>>, ApiError> {
    Ok(Json(state.client()?.list_images().await?))
}

// ---------------------------------------------------------------------------
// Compose stack endpoints
// ---------------------------------------------------------------------------

/// Adopted project status. Always 200: `configured: false` / `error`
/// carry setup guidance so the UI can explain, not fail.
async fn compose_status(
    State(state): State<Arc<AppState>>,
) -> Result<Json<ComposeStatusDto>, ApiError> {
    match &state.compose {
        Some(compose) => Ok(Json(compose.status().await?)),
        None => Ok(Json(ComposeStatusDto::not_configured(
            state.config.compose_hint(),
        ))),
    }
}

async fn compose_up(
    State(state): State<Arc<AppState>>,
) -> Result<Json<ComposeActionResultDto>, ApiError> {
    Ok(Json(state.compose()?.up().await?))
}

#[derive(Deserialize, Default)]
struct DownRequest {
    /// Only with explicit opt-in; default keeps named volumes / ./data.
    volumes: Option<bool>,
}

async fn compose_down(
    State(state): State<Arc<AppState>>,
    body: Option<Json<DownRequest>>,
) -> Result<Json<ComposeActionResultDto>, ApiError> {
    let volumes = body.and_then(|Json(r)| r.volumes).unwrap_or(false);
    Ok(Json(state.compose()?.down(volumes).await?))
}

async fn compose_pull(
    State(state): State<Arc<AppState>>,
) -> Result<Json<ComposeActionResultDto>, ApiError> {
    Ok(Json(state.compose()?.pull().await?))
}

#[derive(Deserialize, Default)]
struct RestartRequest {
    service: Option<String>,
}

async fn compose_restart(
    State(state): State<Arc<AppState>>,
    body: Option<Json<RestartRequest>>,
) -> Result<Json<ComposeActionResultDto>, ApiError> {
    let service = body.and_then(|Json(r)| r.service);
    // Clone the String so the borrow does not outlive the Json extractor.
    let service = service.as_deref().map(str::to_string);
    Ok(Json(state.compose()?.restart(service.as_deref()).await?))
}

// ---------------------------------------------------------------------------
// Panel settings (branding, theme)
// ---------------------------------------------------------------------------

async fn get_settings(State(state): State<Arc<AppState>>) -> Json<PanelSettings> {
    Json(state.settings.get().await)
}

async fn update_settings(
    State(state): State<Arc<AppState>>,
    Json(req): Json<PanelSettings>,
) -> Result<Json<PanelSettings>, ApiError> {
    let saved = state.settings.set(req).await?;
    Ok(Json(saved))
}
