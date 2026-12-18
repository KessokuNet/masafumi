//! Server-side persistence for panel UI settings (branding, theme).
//!
//! Stored as a single JSON file on disk (see `Config::settings_file`) and
//! served via `GET`/`PUT /api/settings`.

use crate::error::ApiError;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tokio::sync::RwLock;

const DEFAULT_HEADING_MODE: &str = "text";
const DEFAULT_HEADING_TEXT: &str = "Masafumi MC";
const DEFAULT_THEME: &str = "light";

/// Max length of `headingText` in bytes.
const MAX_HEADING_TEXT_BYTES: usize = 200;
/// Max length of `headingImage` (URL or base64 data URL) in bytes (~3 MiB,
/// comfortably holding a 1.5–2 MB raw image encoded as base64).
const MAX_HEADING_IMAGE_BYTES: usize = 3 * 1024 * 1024;

fn default_heading_mode() -> String {
    DEFAULT_HEADING_MODE.to_string()
}

fn default_heading_text() -> String {
    DEFAULT_HEADING_TEXT.to_string()
}

fn default_theme() -> String {
    DEFAULT_THEME.to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelSettings {
    #[serde(default = "default_heading_mode")]
    pub heading_mode: String,
    #[serde(default = "default_heading_text")]
    pub heading_text: String,
    #[serde(default)]
    pub heading_image: String,
    #[serde(default = "default_theme")]
    pub theme: String,
}

impl Default for PanelSettings {
    fn default() -> Self {
        Self {
            heading_mode: default_heading_mode(),
            heading_text: default_heading_text(),
            heading_image: String::new(),
            theme: default_theme(),
        }
    }
}

impl PanelSettings {
    fn is_valid_heading_mode(mode: &str) -> bool {
        matches!(mode, "none" | "text" | "image")
    }

    fn is_valid_theme(theme: &str) -> bool {
        matches!(theme, "light" | "dark" | "system")
    }

    /// Normalize loaded settings so corrupt/stale values fall back safely.
    fn sanitize(mut self) -> Self {
        if !Self::is_valid_heading_mode(&self.heading_mode) {
            self.heading_mode = default_heading_mode();
        }
        if !Self::is_valid_theme(&self.theme) {
            self.theme = default_theme();
        }
        if self.heading_text.len() > MAX_HEADING_TEXT_BYTES {
            self.heading_text = default_heading_text();
        }
        if self.heading_image.len() > MAX_HEADING_IMAGE_BYTES {
            self.heading_image = String::new();
        }
        self
    }

    /// Validate client-submitted settings before persisting.
    pub fn validate(&self) -> Result<(), ApiError> {
        if !Self::is_valid_heading_mode(&self.heading_mode) {
            return Err(ApiError::BadRequest(format!(
                "invalid headingMode '{}': expected none, text, or image",
                self.heading_mode
            )));
        }
        if !Self::is_valid_theme(&self.theme) {
            return Err(ApiError::BadRequest(format!(
                "invalid theme '{}': expected light, dark, or system",
                self.theme
            )));
        }
        if self.heading_text.len() > MAX_HEADING_TEXT_BYTES {
            return Err(ApiError::BadRequest(format!(
                "headingText is too long (max {MAX_HEADING_TEXT_BYTES} bytes)"
            )));
        }
        if self.heading_image.len() > MAX_HEADING_IMAGE_BYTES {
            return Err(ApiError::BadRequest(format!(
                "headingImage is too large (max {MAX_HEADING_IMAGE_BYTES} bytes)"
            )));
        }
        Ok(())
    }
}

/// Thread-safe, disk-backed store for `PanelSettings`.
pub struct SettingsStore {
    path: PathBuf,
    inner: RwLock<PanelSettings>,
}

impl SettingsStore {
    /// Load settings from `path`, falling back to defaults if the file does
    /// not yet exist or cannot be parsed.
    pub fn load(path: PathBuf) -> Self {
        let initial = match std::fs::read_to_string(&path) {
            Ok(raw) => match serde_json::from_str::<PanelSettings>(&raw) {
                Ok(parsed) => parsed.sanitize(),
                Err(e) => {
                    tracing::warn!(
                        path = %path.display(),
                        error = %e,
                        "failed to parse settings file; using defaults"
                    );
                    PanelSettings::default()
                }
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => PanelSettings::default(),
            Err(e) => {
                tracing::warn!(
                    path = %path.display(),
                    error = %e,
                    "failed to read settings file; using defaults"
                );
                PanelSettings::default()
            }
        };
        Self {
            path,
            inner: RwLock::new(initial),
        }
    }

    pub async fn get(&self) -> PanelSettings {
        self.inner.read().await.clone()
    }

    /// Validate, atomically persist to disk, and update the in-memory copy.
    pub async fn set(&self, next: PanelSettings) -> Result<PanelSettings, ApiError> {
        next.validate()?;
        let json = serde_json::to_string_pretty(&next)
            .map_err(|e| ApiError::Internal(format!("failed to serialize settings: {e}")))?;

        // Hold the write lock across the disk write so concurrent PUTs stay
        // ordered and memory never diverges from disk.
        let mut guard = self.inner.write().await;

        if let Some(parent) = self.path.parent() {
            if !parent.as_os_str().is_empty() {
                tokio::fs::create_dir_all(parent).await.map_err(|e| {
                    ApiError::Internal(format!(
                        "failed to create settings directory {}: {e}",
                        parent.display()
                    ))
                })?;
            }
        }

        let tmp_path = temp_path_for(&self.path);
        if let Err(e) = tokio::fs::write(&tmp_path, json.as_bytes()).await {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return Err(ApiError::Internal(format!(
                "failed to write temporary settings file {}: {e}",
                tmp_path.display()
            )));
        }

        if let Err(rename_err) = tokio::fs::rename(&tmp_path, &self.path).await {
            // Fall back to direct write if atomic rename fails (e.g. certain bind mounts).
            let _ = tokio::fs::remove_file(&tmp_path).await;
            tokio::fs::write(&self.path, json.as_bytes())
                .await
                .map_err(|write_err| {
                    ApiError::Internal(format!(
                        "failed to save settings to {} (rename: {rename_err}; write: {write_err})",
                        self.path.display()
                    ))
                })?;
        }

        *guard = next.clone();
        Ok(next)
    }
}

fn temp_path_for(path: &Path) -> PathBuf {
    let mut os = path.as_os_str().to_os_string();
    os.push(".tmp");
    PathBuf::from(os)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_temp_file(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("masafumi-test-{name}-{nanos}.json"))
    }

    #[tokio::test]
    async fn defaults_when_missing_and_persists_roundtrip() {
        let path = unique_temp_file("roundtrip");
        let store = SettingsStore::load(path.clone());
        assert_eq!(store.get().await, PanelSettings::default());

        let updated = PanelSettings {
            heading_mode: "image".into(),
            heading_text: "My Server".into(),
            heading_image: "data:image/png;base64,iVBORw0KGgo=".into(),
            theme: "dark".into(),
        };
        let saved = store.set(updated.clone()).await.unwrap();
        assert_eq!(saved, updated);

        // Reload from disk in a fresh store to verify persistence.
        let reloaded = SettingsStore::load(path.clone());
        assert_eq!(reloaded.get().await, updated);

        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn rejects_invalid_values() {
        let path = unique_temp_file("invalid");
        let store = SettingsStore::load(path.clone());

        let bad_mode = PanelSettings {
            heading_mode: "banner".into(),
            ..Default::default()
        };
        assert!(store.set(bad_mode).await.is_err());

        let bad_theme = PanelSettings {
            theme: "neon".into(),
            ..Default::default()
        };
        assert!(store.set(bad_theme).await.is_err());

        let long_text = PanelSettings {
            heading_text: "x".repeat(MAX_HEADING_TEXT_BYTES + 1),
            ..Default::default()
        };
        assert!(store.set(long_text).await.is_err());

        let huge_image = PanelSettings {
            heading_mode: "image".into(),
            heading_image: "x".repeat(MAX_HEADING_IMAGE_BYTES + 1),
            ..Default::default()
        };
        assert!(store.set(huge_image).await.is_err());

        assert!(!path.exists());
    }

    #[tokio::test]
    async fn sanitize_on_load_falls_back_for_oversized_values() {
        let path = unique_temp_file("sanitize");
        let raw = format!(
            "{{\"headingMode\":\"banner\",\"headingText\":\"{}\",\"headingImage\":\"{}\",\"theme\":\"neon\"}}",
            "x".repeat(MAX_HEADING_TEXT_BYTES + 1),
            "y".repeat(MAX_HEADING_IMAGE_BYTES + 1),
        );
        std::fs::write(&path, raw).unwrap();

        let store = SettingsStore::load(path.clone());
        assert_eq!(store.get().await, PanelSettings::default());

        let _ = std::fs::remove_file(path);
    }
}
