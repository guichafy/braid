//! Local trust ledger for repository dev-server commands.
//! Stores only SHA-256 hashes and approval timestamps under `dev.figmify.app`.
//! Never persists repository paths, scripts, or environment values.

use crate::error::{AppError, AppResult};
use crate::fs_atomic::write_atomic;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrustedEntry {
    fingerprint: String,
    approved_at: DateTime<Utc>,
    /// Which folder was at the path. Older versions did not keep it, and those entries approve
    /// nothing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    folder: Option<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct TrustLedger {
    version: u32,
    entries: BTreeMap<String, TrustedEntry>,
}

pub(super) const LEDGER_FILE: &str = "dev-server-trust-v1.json";

/// Keeps ledgers bounded, so disposable folders do not make them grow forever.
pub(super) const MAX_ENTRIES: usize = 256;

/// Folder shared by every approval ledger.
pub(crate) fn data_dir() -> AppResult<PathBuf> {
    let base = dirs::data_local_dir().ok_or_else(|| {
        AppError::InvalidInput("Pasta de dados locais indisponível neste sistema.".into())
    })?;
    Ok(base.join("dev.figmify.app"))
}

/// Held while a ledger is read, changed and written, so that no approval is lost. Creating a project
/// records its approvals while another operation of the server may be running.
pub(crate) fn lock_ledgers() -> MutexGuard<'static, ()> {
    static LEDGERS: Mutex<()> = Mutex::new(());
    // Nothing is left half changed in memory by a panic.
    LEDGERS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Creates the folder, which does not exist before the first approval on a computer.
pub(crate) fn write_ledger(path: &Path, ledger: &impl Serialize) -> AppResult<()> {
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    write_atomic(path, &serde_json::to_vec_pretty(ledger)?)?;
    Ok(())
}

/// Tells a folder from another one that takes its path later, whatever is inside. The number of the
/// device stays out, because it can change each time that a disk is mounted. `None` when the system
/// gives nothing to tell them apart.
fn folder_identity(root: &Path) -> Option<String> {
    let folder = fs::metadata(root).ok()?;
    let created = folder
        .created()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok());
    #[cfg(unix)]
    let number = Some(std::os::unix::fs::MetadataExt::ino(&folder));
    #[cfg(not(unix))]
    let number: Option<u64> = None;
    if created.is_none() && number.is_none() {
        return None;
    }
    let mut hash = Sha256::new();
    hash.update(number.unwrap_or_default().to_le_bytes());
    hash.update(created.unwrap_or_default().as_nanos().to_le_bytes());
    Some(URL_SAFE_NO_PAD.encode(hash.finalize()))
}

pub(crate) struct TrustStore {
    path: PathBuf,
}

impl TrustStore {
    pub(crate) fn at(path: PathBuf) -> Self {
        Self { path }
    }

    pub(super) fn key(repo_root: &Path, target_id: &str) -> String {
        let mut hash = Sha256::new();
        let root_bytes = repo_root.as_os_str().as_encoded_bytes();
        hash.update((root_bytes.len() as u64).to_le_bytes());
        hash.update(root_bytes);
        hash.update((target_id.len() as u64).to_le_bytes());
        hash.update(target_id.as_bytes());
        URL_SAFE_NO_PAD.encode(hash.finalize())
    }

    fn load(&self) -> TrustLedger {
        match fs::read_to_string(&self.path) {
            Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
            Err(err) if err.kind() == ErrorKind::NotFound => TrustLedger::default(),
            Err(_) => TrustLedger::default(),
        }
    }

    /// Whether the person approved this script in this folder, and not in another one that was at
    /// the same path.
    pub(crate) fn is_trusted(&self, repo_root: &Path, target_id: &str, fingerprint: &str) -> bool {
        let key = Self::key(repo_root, target_id);
        self.load().entries.get(&key).is_some_and(|entry| {
            entry.fingerprint == fingerprint
                && entry.folder.is_some()
                && entry.folder == folder_identity(repo_root)
        })
    }

    pub(crate) fn record_trust(
        &self,
        repo_root: &Path,
        target_id: &str,
        fingerprint: &str,
    ) -> AppResult<()> {
        let _ledgers = lock_ledgers();
        let mut ledger = self.load();
        ledger.version = 1;
        ledger.entries.insert(
            Self::key(repo_root, target_id),
            TrustedEntry {
                fingerprint: fingerprint.to_owned(),
                approved_at: Utc::now(),
                folder: folder_identity(repo_root),
            },
        );
        while ledger.entries.len() > MAX_ENTRIES {
            let oldest = ledger
                .entries
                .iter()
                .min_by_key(|(_, entry)| entry.approved_at)
                .map(|(k, _)| k.clone());
            let Some(oldest) = oldest else { break };
            ledger.entries.remove(&oldest);
        }
        write_ledger(&self.path, &ledger)
    }
}
