//! The keys that the person gives to MCP servers, in the vault of the system. The app data only has the names of the
//! variables that have one (`Approval::keys`), and no screen reads a value: that is only for the servers that are on,
//! when an agent connects.
//!
//! A key is of one server, of one content of a package, approved in one place. Another version, project or profile
//! only gets it when it is copied, with the approval. The vault can open a dialog of the system, so nobody calls it
//! with the workspace or plugin store locked, nor when no name is saved.
//!
//! No error here has a value, nor the text of the vault, which can have it.

use super::session::missing;
use super::store::{Approval, PluginStore, ProjectState};
use super::{invalid, NamedServer};
#[cfg(not(test))]
use crate::acp::config_store::APP_DATA_DIR;
use crate::acp::protocol::AcpHarnessConfig;
use crate::error::{AppError, AppResult};
use crate::workspace::task;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

/// Windows takes 2560 bytes, in UTF-16. The same everywhere, so that a key that works does not depend on the system.
const MAX_UNITS: usize = 1280;

pub(crate) trait Vault: Send + Sync {
    /// `None` when there is nothing with this id. Anything else that prevents the reading is an error.
    fn get(&self, id: &str) -> AppResult<Option<String>>;
    fn set(&self, id: &str, value: &str) -> AppResult<()>;
    /// What is not there is already removed.
    fn remove(&self, id: &str) -> AppResult<()>;
}

/// Only production can open entries in the system vault.
#[cfg(not(test))]
pub(super) struct SystemVault;

// The mock keeps the value on the entry itself, so reuse it across operations.
#[cfg(test)]
struct SystemVault {
    id: &'static str,
    entry: keyring::Entry,
}

impl SystemVault {
    fn with<T>(
        &self,
        id: &str,
        work: impl FnOnce(&keyring::Entry) -> keyring::Result<T>,
    ) -> AppResult<Option<T>> {
        #[cfg(not(test))]
        {
            // A build with a separate app data folder also uses a separate service.
            found(keyring::Entry::new(APP_DATA_DIR, id).and_then(|entry| work(&entry)))
        }
        #[cfg(test)]
        {
            assert_eq!(id, self.id);
            found(work(&self.entry))
        }
    }
}

impl Vault for SystemVault {
    fn get(&self, id: &str) -> AppResult<Option<String>> {
        self.with(id, keyring::Entry::get_password)
    }

    fn set(&self, id: &str, value: &str) -> AppResult<()> {
        self.with(id, |entry| entry.set_password(value))?
            .ok_or_else(|| invalid(LOCKED))
    }

    fn remove(&self, id: &str) -> AppResult<()> {
        self.with(id, keyring::Entry::delete_credential).map(drop)
    }
}

/// For a store that has no keys.
pub(super) struct NoVault;

impl Vault for NoVault {
    fn get(&self, _: &str) -> AppResult<Option<String>> {
        Err(invalid(LOCKED))
    }

    fn set(&self, _: &str, _: &str) -> AppResult<()> {
        Err(invalid(LOCKED))
    }

    fn remove(&self, _: &str) -> AppResult<()> {
        Err(invalid(LOCKED))
    }
}

const LOCKED: &str = "O cofre de senhas do sistema não está disponível, está bloqueado ou negou o acesso. Desbloqueie-o, permita o acesso do Braid e tente de novo.";

/// Never uses the text of the error: `BadEncoding` has the value, and the others can have what the system wrote. The
/// macOS tells a refusal of the person as a failure of the platform.
fn found<T>(result: keyring::Result<T>) -> AppResult<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(keyring::Error::BadEncoding(_)) => {
            Err(invalid("A chave guardada no cofre do sistema não pode ser lida. Informe-a de novo."))
        }
        Err(keyring::Error::TooLong(..)) => Err(too_long()),
        Err(_) => Err(invalid(LOCKED)),
    }
}

fn too_long() -> AppError {
    invalid(format!("O valor passa do limite de {MAX_UNITS} caracteres do cofre do sistema."))
}

/// Refuses what no server could receive. It is saved as it is: nobody knows whether a space is a part of it.
pub(super) fn check_value(value: &str) -> AppResult<()> {
    if value.trim().is_empty() {
        return Err(invalid("Informe um valor que não seja só de espaços."));
    }
    if value.chars().any(|it| it.is_control() || matches!(it, '\u{2028}' | '\u{2029}')) {
        return Err(invalid("O valor não pode ter quebras de linha nem caracteres de controle."));
    }
    // The agents replace it with their own variables.
    if value.contains("${") {
        return Err(invalid(CITES));
    }
    match value.encode_utf16().count() > MAX_UNITS {
        true => Err(too_long()),
        false => Ok(()),
    }
}

pub(super) const CITES: &str = "O valor não pode formar “${”, porque o agente trocaria essa parte por uma variável dele.";

/// Item id of a server → names of its variables that have a key in the vault.
pub(crate) type SavedKeys = BTreeMap<String, BTreeSet<String>>;

/// Where the package of a key was approved, which can be another place than the one on the screen.
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum KeyScope {
    Project { repo: PathBuf, profile: String },
    /// A `default_key`.
    Default(String),
}

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct KeyRef {
    pub scope: KeyScope,
    /// `Package::key`.
    pub package: String,
    pub digest: String,
    /// Item id.
    pub server: String,
    pub variable: String,
}

impl KeyRef {
    /// `tasks` is `PluginStore::tasks`.
    pub fn id(&self, tasks: &Path) -> String {
        key_id(tasks, &self.scope, &self.package, &self.digest, &self.server, &self.variable)
    }
}

/// Every key that these approvals name.
pub(super) fn keys_of<'a>(
    scope: &KeyScope,
    packages: impl IntoIterator<Item = (&'a String, &'a Approval)>,
) -> BTreeSet<KeyRef> {
    let keys = packages.into_iter().flat_map(|(package, approval)| {
        let names = approval.keys.iter().flat_map(|(server, names)| names.iter().map(move |name| (server, name)));
        names.map(move |(server, variable)| KeyRef {
            scope: scope.clone(),
            package: package.clone(),
            digest: approval.digest.clone(),
            server: server.clone(),
            variable: variable.clone(),
        })
    });
    keys.collect()
}

pub(super) fn keys_of_project(repo: &Path, state: &ProjectState) -> BTreeSet<KeyRef> {
    let profiles = state.packages.iter().flat_map(|(profile, packages)| {
        keys_of(&KeyScope::Project { repo: repo.into(), profile: profile.clone() }, packages)
    });
    let mut keys: BTreeSet<_> = profiles.collect();
    for (profile, saved) in &state.repository_keys {
        let scope = KeyScope::Project { repo: repo.into(), profile: profile.clone() };
        for (server, names) in saved {
            let Some(digest) = state.repository.get(server) else { continue };
            keys.extend(names.iter().map(|variable| KeyRef {
                scope: scope.clone(),
                package: "repository".into(),
                digest: digest.clone(),
                server: server.clone(),
                variable: variable.clone(),
            }));
        }
    }
    keys
}

/// Reads the keys of the servers that go to the agent, for `server_json`. It can wait for the person to answer the
/// system. The ones that stay out for another reason are not read.
pub(crate) fn read_keys(
    store: &PluginStore,
    servers: &mut [NamedServer],
    config: &AcpHarnessConfig,
    npx: Option<&Path>,
) {
    for server in servers {
        // Only the agent tells whether it takes remote servers, and it was not asked yet.
        if server.keys.is_empty() || missing(server, config, None, npx).is_some() {
            continue;
        }
        for key in server.keys.values_mut() {
            let Key::Saved(id) = &*key else {
                continue;
            };
            *key = match store.vault().get(id) {
                Ok(Some(value)) => Key::Value(value),
                Ok(None) => Key::Lost,
                Err(_) => Key::Unavailable,
            };
        }
    }
}

/// A list in JSON, because no text in it can take the place of another. The hash hides the path of the project.
pub(super) fn key_id(tasks: &Path, scope: &KeyScope, package: &str, digest: &str, server: &str, variable: &str) -> String {
    let scope = match scope {
        KeyScope::Project { repo, profile } => {
            // A path may not be text. The same bytes that name the state of the project.
            let repo = task::project_of_in(tasks, repo);
            let repo = super::hex(repo.as_os_str().as_encoded_bytes());
            serde_json::json!(["project", repo, profile])
        }
        KeyScope::Default(key) => serde_json::json!(["default", key]),
    };
    let id = serde_json::json!([scope, package, digest, server, variable]);
    super::hex(&Sha256::digest(id.to_string().as_bytes()))
}

/// A key of a server that is on. Has no `Debug`, because of the value.
pub(crate) enum Key {
    /// Its id in the vault. Nobody read it yet.
    Saved(String),
    Value(String),
    /// The vault does not have it anymore.
    Lost,
    /// The vault did not let it be read.
    Unavailable,
}

#[cfg(test)]
pub(super) mod tests;
