//! The skills of a session by the name that the agent announces. `codex-acp` announces all the ones that Codex found,
//! also the ones that `config.toml` turns off, and says neither the path nor whether they are on.

use crate::design_systems::plugins::skill_identity;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Read;
use std::path::Path;

/// The header is at the start, and a large file would only delay the connection.
const HEADER_BYTES: u64 = 64 * 1024;

#[derive(Clone, Debug, Default)]
pub(crate) struct SkillNames {
    /// What Braid sent, with the description.
    sent: BTreeMap<String, String>,
    /// What Codex installs by itself, with the description.
    native: BTreeMap<String, String>,
    off: BTreeSet<String>,
}

impl SkillNames {
    /// `skills` has a folder for each one.
    pub fn send(&mut self, skills: &Path) {
        self.sent.extend(in_folder(skills));
    }

    pub fn add_native(&mut self, skills: &Path) {
        self.native.extend(in_folder(skills));
    }

    /// `file` is a `SKILL.md`.
    pub fn turn_off(&mut self, file: &Path) {
        self.off.extend(identity(file).map(|(name, _)| name));
    }

    pub fn is_sent(&self, name: &str) -> bool {
        self.sent.contains_key(name)
    }

    /// Codex puts the name of the plugin before the one of a skill when a folder above it is a plugin.
    pub fn is_off(&self, name: &str) -> bool {
        let own = name.rsplit_once(':').map_or(name, |(_, own)| own);
        self.off.contains(name) || self.off.contains(own)
    }

    /// The description of a skill that the session has.
    pub fn description(&self, name: &str) -> Option<&str> {
        self.sent.get(name).or_else(|| self.native.get(name)).map(String::as_str)
    }
}

fn in_folder(skills: &Path) -> impl Iterator<Item = (String, String)> {
    let folders = fs::read_dir(skills).into_iter().flatten().flatten();
    folders.filter_map(|folder| identity(&folder.path().join("SKILL.md")))
}

/// Without a name, or when the file cannot be read, Codex uses the name of the folder.
fn identity(file: &Path) -> Option<(String, String)> {
    let mut bytes = Vec::new();
    // Opening a pipe would wait for someone to write in it.
    if fs::metadata(file).is_ok_and(|found| found.is_file()) {
        if let Ok(file) = fs::File::open(file) {
            let _ = file.take(HEADER_BYTES).read_to_end(&mut bytes);
        }
    }
    let (name, description) = skill_identity(&String::from_utf8_lossy(&bytes));
    let folder = || Some(file.parent()?.file_name()?.to_string_lossy().into_owned());
    Some((name.or_else(folder)?, description))
}
