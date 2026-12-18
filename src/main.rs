mod api;
mod compose;
mod config;
mod error;
mod itzg;
mod model;
mod podman;
mod rcon;
mod settings;

use api::AppState;
use bollard::{Docker, API_DEFAULT_VERSION};
use compose::{CliCompose, ComposeClient, MockCompose};
use podman::{BollardPodman, MockPodman, PodmanClient};
use settings::SettingsStore;
use std::sync::Arc;
use tokio::net::TcpListener;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let config = config::Config::from_env();
    tracing::info!(
        host = %config.host,
        port = config.port,
        mc_container = %config.mc_container,
        mc_service = %config.mc_service,
        compose_dir = ?config.compose_dir,
        compose_project = ?config.compose_project,
        mock = config.mock,
        socket = %config.socket_display,
        static_dir = ?config.static_dir,
        settings_file = %config.settings_file.display(),
        "starting masafumi"
    );

    let compose_project_for_mock = config
        .compose_project
        .clone()
        .unwrap_or_else(|| "minecraft".into());
    let compose_wdir_for_mock = config
        .compose_dir
        .as_ref()
        .map(|d| d.display().to_string())
        .unwrap_or_else(|| "/root/minecraft".into());
    let client: Option<Arc<dyn PodmanClient>> = if config.mock {
        tracing::warn!("PODMAN_MOCK is set: using the in-memory mock Podman client");
        Some(Arc::new(MockPodman::new(
            config.mc_container.clone(),
            config.mc_service.clone(),
            Some(compose_project_for_mock.clone()),
            Some(compose_wdir_for_mock.clone()),
        )))
    } else {
        use config::SocketTarget;
        let docker = match &config.socket_target {
            Some(SocketTarget::Unix(path)) => match path.to_str() {
                Some(path_str) => Docker::connect_with_unix(path_str, 120, API_DEFAULT_VERSION)
                    .map_err(|e| e.to_string()),
                None => Err("Podman socket path is not valid UTF-8".into()),
            },
            Some(SocketTarget::Tcp(addr)) => {
                Docker::connect_with_http(&format!("tcp://{addr}"), 120, API_DEFAULT_VERSION)
                    .map_err(|e| e.to_string())
            }
            None => {
                tracing::warn!(socket = %config.socket_display, "no engine socket found; /api will report unavailable until one appears (set OCI_SOCKET)");
                Err("no socket endpoint configured".into())
            }
        };
        match docker {
            // Let Bollard negotiate the API version from Podman's
            // /version response instead of pinning our default.
            Ok(docker) => match docker.negotiate_version().await {
                Ok(docker) => Some(Arc::new(BollardPodman::new(
                    docker,
                    config.mc_container.clone(),
                    config.mc_service.clone(),
                ))),
                Err(e) => {
                    tracing::error!(error = %e, socket = %config.socket_display, "Podman API version negotiation failed");
                    None
                }
            },
            Err(e) => {
                tracing::error!(error = %e, socket = %config.socket_display, "failed to connect to Podman socket");
                None
            }
        }
    };

    // Compose management always goes through the Docker CLI's Compose
    // plugin, with DOCKER_HOST forced to the Podman socket (never the
    // Docker daemon socket), so the adopted project lives in Podman.
    let compose_client: Option<Arc<dyn ComposeClient>> = if config.mock {
        Some(Arc::new(MockCompose::new(
            config.compose_dir.clone(),
            compose_project_for_mock,
            config.mc_service.clone(),
        )))
    } else {
        config.compose_dir.as_ref().map(|dir| {
            let client: Arc<dyn ComposeClient> = Arc::new(CliCompose::new(
                dir.clone(),
                config.compose_file.clone(),
                config.compose_project.clone(),
                config.docker_bin.clone(),
                config.compose_docker_host(),
                config.mc_service.clone(),
            ));
            client
        })
    };
    if compose_client.is_none() && !config.mock {
        tracing::warn!(
            "no Compose project found; /api/compose will report not configured (set COMPOSE_DIR)"
        );
    }

    let settings = Arc::new(SettingsStore::load(config.settings_file.clone()));

    let mut app = api::router(AppState {
        client,
        compose: compose_client,
        config: config.clone(),
        settings,
    })
    .layer(TraceLayer::new_for_http());

    if let Some(static_dir) = &config.static_dir {
        tracing::info!(dir = %static_dir.display(), "serving built web UI");
        let index = static_dir.join("index.html");
        app = app.fallback_service(ServeDir::new(static_dir).fallback(ServeFile::new(index)));
    } else {
        tracing::info!("no built web UI found; serving API only (run `npm --prefix frontend run build`, or use the Vite dev server)");
    }

    let addr = format!("{}:{}", config.host, config.port);
    let listener = TcpListener::bind(&addr).await?;
    tracing::info!(addr = %addr, "listening");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

/// Ctrl-C or SIGTERM (the latter is what systemd sends on stop).
async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    let terminate = async {
        #[cfg(unix)]
        {
            use tokio::signal::unix::{signal, SignalKind};
            match signal(SignalKind::terminate()) {
                Ok(mut sig) => {
                    let _ = sig.recv().await;
                }
                Err(_) => futures::future::pending::<()>().await,
            }
        }
        #[cfg(not(unix))]
        {
            futures::future::pending::<()>().await
        }
    };
    tokio::select! {
        _ = ctrl_c => {}
        _ = terminate => {}
    }
    tracing::info!("shutdown signal received");
}
