//! Local persistence for non-sensitive ACP settings.
//! Never persists API keys, environment maps or the `Bypass` permission mode.

use super::protocol::{AcpHarnessConfig, AgentProvider, PermissionMode};
use crate::error::{AppError, AppResult};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tempfile::NamedTempFile;

/// Also the name of the keys of the app in the vault of the system.
pub(crate) const APP_DATA_DIR: &str = "dev.braid.app";
const TRUST_FILE_NAME: &str = "acp-adapter-trust-v1.json";
const CONFIG_FILE_NAME: &str = "acp-config-v1.json";

static CONFIG_WRITE_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn data_file_path(file_name: &str) -> AppResult<PathBuf> {
    let base = dirs::data_local_dir().ok_or_else(|| {
        AppError::InvalidInput("Pasta de dados locais indisponível neste sistema.".into())
    })?;
    Ok(base.join(APP_DATA_DIR).join(file_name))
}

/// For what can always be made again.
pub(crate) fn cache_file_path(file_name: &str) -> AppResult<PathBuf> {
    let base = dirs::cache_dir().ok_or_else(|| {
        AppError::InvalidInput("Pasta de cache indisponível neste sistema.".into())
    })?;
    Ok(base.join(APP_DATA_DIR).join(file_name))
}

/// Writes via `NamedTempFile::new_in` so Unix files are created with mode `0600`
/// and replaced atomically even when an older file had looser permissions.
pub(crate) fn write_private_atomic(path: &Path, bytes: &[u8]) -> AppResult<()> {
    let dir = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(dir)?;
    let mut tmp = NamedTempFile::new_in(dir)?;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path).map_err(|e| AppError::Io(e.error))?;
    Ok(())
}

/// The folders of the app and of the person.
pub struct AdapterTrustStore {
    path: PathBuf,
    home: PathBuf,
}

impl AdapterTrustStore {
    pub fn default_store() -> AppResult<Self> {
        Ok(Self {
            path: data_file_path(TRUST_FILE_NAME)?,
            home: dirs::home_dir().ok_or_else(|| {
                AppError::InvalidInput("Pasta pessoal indisponível neste sistema.".into())
            })?,
        })
    }

    /// The folder of `path` also takes the place of the person's home, so that tests never read the real one.
    pub fn with_path(path: PathBuf) -> Self {
        let home = path.parent().unwrap_or(Path::new("")).to_owned();
        Self { path, home }
    }

    /// The app data folder.
    pub(crate) fn folder(&self) -> &Path {
        self.path.parent().unwrap_or(Path::new(""))
    }

    pub(crate) fn home(&self) -> &Path {
        &self.home
    }
}

/// Separate persistence schema guarantees `env` can never be serialized.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedAcpConfig {
    #[serde(default)]
    provider: Option<AgentProvider>,
    binary: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    permission_mode: Option<PermissionMode>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    agent_type: Option<String>,
    #[serde(default)]
    use_mock_agent: bool,
}

pub struct ConfigStore {
    path: PathBuf,
}

impl ConfigStore {
    pub fn default_store() -> AppResult<Self> {
        Ok(Self {
            path: data_file_path(CONFIG_FILE_NAME)?,
        })
    }

    pub fn with_path(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn load(&self) -> Option<AcpHarnessConfig> {
        let bytes = fs::read(&self.path).ok()?;
        let persisted = serde_json::from_slice::<PersistedAcpConfig>(&bytes).ok()?;
        let mut config = AcpHarnessConfig {
            provider: persisted.provider,
            binary: persisted.binary,
            args: persisted.args,
            permission_mode: persisted.permission_mode,
            model: persisted.model,
            agent_type: persisted.agent_type,
            use_mock_agent: persisted.use_mock_agent,
            env: HashMap::new(),
        };
        config.reset_bypass();
        Some(config)
    }

    pub fn save(&self, config: &AcpHarnessConfig) -> AppResult<()> {
        let _guard = CONFIG_WRITE_LOCK.lock();
        let permission_mode = config.permission_mode.map(|mode| {
            if mode == PermissionMode::Bypass {
                PermissionMode::Manual
            } else {
                mode
            }
        });
        let persisted = PersistedAcpConfig {
            provider: config.provider,
            binary: config.binary.clone(),
            args: config.args.clone(),
            permission_mode,
            model: config.model.clone(),
            agent_type: config.agent_type.clone(),
            use_mock_agent: config.use_mock_agent,
        };
        let bytes = serde_json::to_vec_pretty(&persisted)?;
        write_private_atomic(&self.path, &bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_store_strips_env_and_downgrades_bypass_on_save() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(CONFIG_FILE_NAME);
        let store = ConfigStore::with_path(path.clone());
        let config = AcpHarnessConfig {
            provider: Some(AgentProvider::ClaudeCode),
            binary: String::new(),
            args: vec![],
            permission_mode: Some(PermissionMode::Bypass),
            model: Some("sonnet".into()),
            agent_type: None,
            use_mock_agent: false,
            env: [("ANTHROPIC_API_KEY".into(), "PRIVATE".into())].into(),
        };

        store.save(&config).unwrap();

        let raw = fs::read_to_string(&path).unwrap();
        assert!(!raw.contains("ANTHROPIC_API_KEY"));
        assert!(!raw.contains("PRIVATE"));
        assert!(!raw.contains("\"env\""));
        assert!(!raw.contains("bypass"));
        assert!(raw.contains("\"manual\""));

        let loaded = store.load().unwrap();
        assert_eq!(loaded.provider, Some(AgentProvider::ClaudeCode));
        assert_eq!(loaded.permission_mode, Some(PermissionMode::Manual));
        assert_eq!(loaded.model.as_deref(), Some("sonnet"));
        assert!(loaded.env.is_empty());

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
    }

    #[cfg(unix)]
    #[test]
    fn config_store_resets_loose_existing_file_permissions_to_0600() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(CONFIG_FILE_NAME);
        fs::write(&path, "{}").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();

        ConfigStore::with_path(path.clone())
            .save(&AcpHarnessConfig::default())
            .unwrap();

        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }

    #[test]
    fn config_store_handles_corrupt_and_tampered_files_safely() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(CONFIG_FILE_NAME);
        let store = ConfigStore::with_path(path.clone());

        assert!(store.load().is_none());

        fs::write(&path, "{not valid json").unwrap();
        assert!(store.load().is_none());

        fs::write(
            &path,
            r#"{"provider":"codex","binary":"","args":[],"permissionMode":"bypass","env":{"CODEX_API_KEY":"LEAK"}}"#,
        )
        .unwrap();
        let loaded = store.load().unwrap();
        assert_eq!(loaded.provider, Some(AgentProvider::Codex));
        assert_eq!(loaded.permission_mode, Some(PermissionMode::Manual));
        assert!(loaded.env.is_empty());
    }

    #[test]
    fn a_config_saved_with_a_removed_option_still_opens() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(CONFIG_FILE_NAME);
        let store = ConfigStore::with_path(path.clone());
        fs::write(&path, r#"{"provider":"devin","binary":"devin","args":["acp"],"model":"swe","attachMcpServer":false}"#).unwrap();
        let loaded = store.load().unwrap();
        assert_eq!((loaded.provider, loaded.model.as_deref()), (Some(AgentProvider::Devin), Some("swe")));
        store.save(&loaded).unwrap();
        assert!(!fs::read_to_string(&path).unwrap().contains("attachMcpServer"));
    }
}
