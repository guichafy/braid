//! What a repository would make a local Devin run, or let it do without asking, as soon as a session starts.
//! Devin has no switch against it, so a connection waits for the person to accept exactly what is there.
//!
//! The whole `.devin` and `.cognition` folders enter the hash, because another version of Devin can read other
//! files. The counts come from the same read as the hash, and only counts and paths leave this module: names
//! of servers, commands and arguments are not trusted and can have secrets.

use crate::workspace::task;
use super::config_store::AdapterTrustStore;
use super::files::folded_name;
use super::isolation::project_folders;
use crate::design_systems::plugins::{
    exact, hex, is_executable, read_up_to, skill_permissions, sorted, PluginStore, MAX_BYTES,
    MAX_FILES,
};
use crate::error::{AppError, AppResult};
use crate::ManagedAppState;
use serde::de::{Deserialize, Deserializer, Error, MapAccess, SeqAccess, Visitor};
use serde::Serialize;
use serde_json::{Map, Number, Value};
use sha2::{Digest, Sha256};
use std::ffi::OsString;
use std::fmt;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::State;

/// Why a finding says less than what is there.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Note {
    /// It is not followed, and Devin follows it.
    Link,
    /// The folder has more than what is read.
    Large,
    Unread,
    /// It was read, and has a format that Braid does not understand.
    Unknown,
    /// The files of the folder that are not in the other findings.
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Finding {
    /// From the root of Git. Without Git, from the opened folder.
    pub path: String,
    /// In a folder above the opened one.
    pub above: bool,
    pub servers: usize,
    pub hooks: usize,
    pub plugins: usize,
    pub allows_commands: bool,
    pub note: Option<Note>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DevinRepository {
    pub findings: Vec<Finding>,
    pub hash: String,
    /// `false` when the hash does not cover everything that Devin would read, so the question comes back in
    /// every connection.
    pub remembered: bool,
}

/// As `folded_name` gives them. The first four can have `mcpServers`, which Devin moves from one to another. In
/// the others the whole file is the hooks. Devin 3000.18.13 also reads `hooks.json`, which is not in its
/// documentation.
const CONFIGURATION: [&str; 6] = [
    "CONFIG.JSON",
    "MCP_CONFIG.JSON",
    "CONFIG.LOCAL.JSON",
    "MCP_CONFIG.LOCAL.JSON",
    "HOOKS.V1.JSON",
    "HOOKS.JSON",
];
const WITH_SERVERS: usize = 4;
/// Files and folders that are listed in one place, to stop in a folder that is not of an agent.
const MAX_ENTRIES: usize = 20_000;
/// A network folder may not answer.
const LIMIT: Duration = Duration::from_secs(60);

/// `None` when there is no file in the folders of Devin and no skill that allows commands.
pub(crate) fn inspect(opened: &Path) -> AppResult<Option<DevinRepository>> {
    inspect_in(&crate::dev_server::data_dir()?, opened)
}

fn inspect_in(data: &Path, opened: &Path) -> AppResult<Option<DevinRepository>> {
    let failed = || {
        AppError::InvalidInput(
            "Não foi possível conferir se este repositório configura o Devin. Confira as permissões das pastas do projeto e tente de novo.".into(),
        )
    };
    let opened = opened.canonicalize().map_err(|_| failed())?;
    let folders = project_folders(&opened).map_err(|_| failed())?;
    let root = folders.last().copied().unwrap_or(&opened);
    let mut inspection = Inspection {
        remembered: true,
        ..Inspection::default()
    };
    for folder in folders {
        inspection.above = folder != opened;
        let place = folder.strip_prefix(root).unwrap_or(Path::new(""));
        // Not by name, because the system may take other spellings for the same folder.
        let mut names = Vec::new();
        for entry in fs::read_dir(folder).map_err(|_| failed())? {
            names.push(entry.map_err(|_| failed())?.file_name());
        }
        names.sort();
        for name in names {
            let (path, place) = (folder.join(&name), place.join(&name));
            match &*folded_name(&name.to_string_lossy()) {
                ".DEVIN" | ".COGNITION" => inspection.root(&path, &place, |it| {
                    it.folder(&path, &place, true);
                }),
                ".AGENTS" => inspection.root(&path, &place, |it| it.agents(&path, &place)),
                _ => {}
            }
        }
    }
    let Inspection {
        findings,
        mut parts,
        remembered,
        ..
    } = inspection;
    if findings.is_empty() {
        return Ok(None);
    }
    parts.sort();
    let mut hash = Sha256::new();
    // The same files in another project are another question. A copy of a task is its project.
    let project = task::project_of_in(&data.join(task::FOLDER), &opened);
    hash.update(Sha256::digest(project.as_os_str().as_encoded_bytes()));
    for part in parts {
        hash.update(part);
    }
    Ok(Some(DevinRepository {
        findings,
        hash: hex(&hash.finalize()),
        remembered,
    }))
}

/// Keeps the approval of what the person saw, only if it is still what is there. When the hash does not cover
/// everything nothing is kept: the approval is only for the connection that takes the hash.
pub(crate) fn accept(data: &Path, opened: &Path, hash: &str) -> AppResult<()> {
    match inspect_in(data, opened)? {
        Some(found) if found.hash != hash => Err(AppError::InvalidInput(
            "A configuração do Devin mudou neste repositório. Confira a lista de novo.".into(),
        )),
        Some(found) if found.remembered => {
            let repo = opened.canonicalize()?;
            PluginStore::in_data(data)
                .update_project(&repo, |state| {
                    state.devin = Some(found.hash);
                    Ok(())
                })
                .map(drop)
        }
        _ => Ok(()),
    }
}

/// Refuses what nobody accepted. `once` is the hash accepted only for this connection. Returns what a later
/// command of Devin in the same session can compare with `is_still`.
fn check(data: &Path, cwd: &Path, once: Option<&str>) -> AppResult<Option<String>> {
    let Some(found) = inspect_in(data, cwd)? else {
        return Ok(None);
    };
    let accepted = once == Some(&*found.hash)
        || (found.remembered
            // What cannot be read accepts nothing, and the person can still answer the question.
            && PluginStore::in_data(data)
                .project(cwd)
                .is_ok_and(|state| state.devin.as_ref() == Some(&found.hash)));
    if !accepted {
        return Err(AppError::DevinRepository);
    }
    Ok(Some(found.hash))
}

/// Call it right before the process of Devin starts. What changes between the two is not seen. `cwd` is a real
/// path.
pub(super) async fn confirm(
    data: &Path,
    cwd: &Path,
    once: Option<String>,
) -> AppResult<Option<String>> {
    let (data, cwd) = (data.to_owned(), cwd.to_owned());
    blocking(move || check(&data, &cwd, once.as_deref())).await
}

/// Whether Devin would find what this session was accepted with, and nothing that the hash does not cover.
pub(super) async fn is_still(accepted: Option<String>, cwd: &Path) -> bool {
    let cwd = cwd.to_owned();
    let found = blocking(move || inspect(&cwd)).await;
    found.is_ok_and(|found| {
        found.is_none_or(|found| found.remembered && accepted.as_ref() == Some(&found.hash))
    })
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    let done = tokio::time::timeout(LIMIT, tokio::task::spawn_blocking(work)).await;
    done.ok().and_then(Result::ok).unwrap_or_else(|| {
        Err(AppError::Acp(
            "A verificação da configuração do Devin demorou demais. Confira se alguma pasta do projeto está em uma rede que não responde e tente de novo.".into(),
        ))
    })
}

fn opened_project(state: &ManagedAppState) -> AppResult<PathBuf> {
    let repo = state.workspace.lock().target_repo_path.clone();
    repo.ok_or_else(|| AppError::InvalidInput("Selecione um repositório alvo.".into()))
}

#[tauri::command]
pub(crate) async fn get_devin_repository(
    state: State<'_, ManagedAppState>,
) -> AppResult<Option<DevinRepository>> {
    let repo = opened_project(&state)?;
    blocking(move || inspect(&repo)).await
}

#[tauri::command]
pub(crate) async fn approve_devin_repository(
    hash: String,
    state: State<'_, ManagedAppState>,
) -> AppResult<()> {
    let repo = opened_project(&state)?;
    blocking(move || accept(AdapterTrustStore::default_store()?.folder(), &repo, &hash)).await
}

#[derive(Default)]
struct Inspection {
    findings: Vec<Finding>,
    /// Where each finding is.
    places: Vec<PathBuf>,
    /// Digest of each thing that Devin could read, with its path.
    parts: Vec<[u8; 32]>,
    remembered: bool,
    above: bool,
}

/// What was read in a folder, and how much still can be.
struct Room {
    seen: Vec<PathBuf>,
    entries: usize,
    files: usize,
    bytes: u64,
}

struct TooLarge;

/// By name and definition, in the order of `CONFIGURATION`.
type Servers = Vec<(String, Value)>;

impl Inspection {
    fn part(&mut self, kind: &str, place: &Path, content: &[u8]) {
        let place = place.as_os_str().as_encoded_bytes();
        let mut part = Sha256::new();
        for piece in [kind.as_bytes(), place, content] {
            part.update(Sha256::digest(piece));
        }
        self.parts.push(part.finalize().into());
    }

    fn finding(&self, place: &Path) -> Finding {
        Finding {
            path: exact(&place.to_string_lossy().replace('\\', "/")),
            above: self.above,
            servers: 0,
            hooks: 0,
            plugins: 0,
            allows_commands: false,
            note: None,
        }
    }

    fn found(&mut self, place: &Path, finding: Finding) {
        self.places.push(place.to_owned());
        self.findings.push(finding);
    }

    /// Something that the hash does not cover.
    fn uncovered(&mut self, place: &Path, note: Note, seen: &[u8]) {
        self.remembered = false;
        self.part(&format!("{note:?}"), place, seen);
        let finding = Finding {
            note: Some(note),
            ..self.finding(place)
        };
        self.found(place, finding);
    }

    fn link(&mut self, path: &Path, place: &Path) {
        let target = fs::read_link(path).unwrap_or_default();
        self.uncovered(place, Note::Link, target.as_os_str().as_encoded_bytes());
    }

    /// Something that Devin only uses if it is a folder.
    fn root(&mut self, path: &Path, place: &Path, read: impl FnOnce(&mut Self)) {
        match fs::symlink_metadata(path) {
            Ok(found) if found.is_dir() => read(self),
            Ok(found) if found.is_symlink() => self.link(path, place),
            Ok(_) => {}
            Err(_) => self.uncovered(place, Note::Unread, &[]),
        }
    }

    /// Everything in it. `configures` for the ones of Devin, where some names have a meaning.
    fn folder(&mut self, folder: &Path, place: &Path, configures: bool) {
        let known = self.findings.len();
        let mut servers = Servers::new();
        let mut room = Room {
            seen: Vec::new(),
            entries: MAX_ENTRIES,
            files: MAX_FILES,
            bytes: MAX_BYTES,
        };
        let read = self.walk(folder, place, configures.then_some(&mut servers), &mut room);
        // Only by name, so that two with the same name stay in the order of their files.
        servers.sort_by(|a, b| a.0.cmp(&b.0));
        servers.dedup();
        if !servers.is_empty() {
            let servers = serde_json::json!(servers).to_string();
            self.part("servers", place, servers.as_bytes());
        }
        if read.is_err() {
            return self.uncovered(place, Note::Large, &[]);
        }
        let known = &self.places[known..];
        let is_known = |file: &PathBuf| known.iter().any(|it| file.starts_with(it));
        if !room.seen.iter().all(is_known) {
            let finding = Finding {
                note: (!known.is_empty()).then_some(Note::Other),
                ..self.finding(place)
            };
            self.found(place, finding);
        }
    }

    fn walk(
        &mut self,
        folder: &Path,
        place: &Path,
        mut servers: Option<&mut Servers>,
        room: &mut Room,
    ) -> Result<(), TooLarge> {
        let Some(names) = self.names(folder, place, &mut room.entries)? else {
            return Ok(());
        };
        let mut entries: Vec<_> = names
            .into_iter()
            .map(|name| {
                let found = fs::symlink_metadata(folder.join(&name));
                let meaning = servers.is_some().then(|| {
                    let name = folded_name(&name.to_string_lossy());
                    CONFIGURATION.iter().position(|known| *known == name)
                });
                (found, meaning.flatten(), name)
            })
            .collect();
        // The ones with a meaning go first, so that many other files do not hide them.
        entries.sort_by_key(|(found, meaning, name)| {
            let is_folder = found.as_ref().is_ok_and(|found| found.is_dir());
            (is_folder, meaning.unwrap_or(usize::MAX), name.clone())
        });
        for (found, meaning, name) in entries {
            let (path, place) = (folder.join(&name), place.join(&name));
            let found = match found {
                Ok(found) if found.is_dir() => {
                    self.walk(&path, &place, None, room)?;
                    continue;
                }
                Ok(found) if found.is_symlink() => {
                    self.link(&path, &place);
                    continue;
                }
                Ok(found) if found.is_file() => found,
                _ => {
                    self.uncovered(&place, Note::Unread, &[]);
                    continue;
                }
            };
            room.files = room.files.checked_sub(1).ok_or(TooLarge)?;
            room.seen.push(place.clone());
            // One with a meaning has its own limit, so that it does not hide the others.
            let limit = if meaning.is_some() {
                MAX_BYTES
            } else {
                room.bytes
            };
            let bytes = match read_up_to(&path, limit) {
                Ok(bytes) => bytes,
                Err(e) if e.kind() == ErrorKind::InvalidData && meaning.is_some() => {
                    self.uncovered(&place, Note::Large, &[]);
                    continue;
                }
                Err(e) if e.kind() == ErrorKind::InvalidData => return Err(TooLarge),
                Err(_) => {
                    self.uncovered(&place, Note::Unread, &[]);
                    continue;
                }
            };
            if let (Some(meaning), Some(servers)) = (meaning, servers.as_deref_mut()) {
                self.configuration(&place, meaning, &bytes, servers);
                continue;
            }
            room.bytes -= bytes.len() as u64;
            let kind = if is_executable(&found) {
                "program"
            } else {
                "file"
            };
            self.part(kind, &place, &bytes);
            if is_skill(&name) {
                let (allows_commands, clear) = skill_permissions(&String::from_utf8_lossy(&bytes));
                if allows_commands || !clear {
                    let skill = skill_folder(&place).unwrap_or(&place);
                    let finding = Finding {
                        allows_commands,
                        note: (!clear).then_some(Note::Unknown),
                        ..self.finding(skill)
                    };
                    self.found(skill, finding);
                }
            }
        }
        Ok(())
    }

    /// `None`, with a finding, when the folder cannot be read. Always all of them, so that the hash of a folder
    /// that is too large does not depend on their order.
    fn names(
        &mut self,
        folder: &Path,
        place: &Path,
        entries: &mut usize,
    ) -> Result<Option<Vec<OsString>>, TooLarge> {
        let names = fs::read_dir(folder).and_then(|found| {
            let found = found.take(*entries + 1);
            found.map(|entry| Ok(entry?.file_name())).collect()
        });
        let Ok(mut names): Result<Vec<_>, std::io::Error> = names else {
            self.uncovered(place, Note::Unread, &[]);
            return Ok(None);
        };
        *entries = entries.checked_sub(names.len()).ok_or(TooLarge)?;
        names.sort();
        Ok(Some(names))
    }

    fn configuration(&mut self, place: &Path, meaning: usize, bytes: &[u8], servers: &mut Servers) {
        let strict = strict(bytes);
        let mut finding = self.finding(place);
        let mut listed = false;
        let mut known = false;
        if let Some(found) = strict.clone().or_else(|| commented(bytes)) {
            let get = |name| found.get(name).unwrap_or(&Value::Null);
            if meaning < WITH_SERVERS {
                (finding.hooks, known) = count_hooks(get("hooks"));
                let (servers, permissions) = (get("mcpServers"), get("permissions"));
                finding.servers = size(servers);
                finding.plugins = size(get("requiredPlugins"));
                finding.allows_commands = size(&permissions["allow"]) > 0;
                known &= [servers, permissions]
                    .iter()
                    .all(|it| it.is_object() || size(it) == 0);
            } else {
                (finding.hooks, known) = count_hook_file(&found);
                listed = !found.is_empty();
            }
        }
        if !known {
            finding.note = Some(Note::Unknown);
        }
        if listed || finding != self.finding(place) {
            self.found(place, finding);
        }

        let Some(mut rest) = strict.filter(|_| meaning < WITH_SERVERS) else {
            return self.part("file", place, bytes);
        };
        // Devin writes both files again when it moves the servers, so their format does not count, and neither
        // does a file that only had them.
        if rest.get("mcpServers").is_some_and(Value::is_object) {
            if let Some(Value::Object(found)) = rest.remove("mcpServers") {
                servers.extend(found.iter().map(|(name, it)| (name.clone(), sorted(it))));
            }
        }
        if !rest.is_empty() {
            let rest = sorted(&Value::Object(rest)).to_string();
            self.part("configuration", place, rest.as_bytes());
        }
    }

    fn agents(&mut self, folder: &Path, place: &Path) {
        let mut room = MAX_ENTRIES;
        let names = match self.names(folder, place, &mut room) {
            Ok(names) => names.unwrap_or_default(),
            Err(TooLarge) => return self.uncovered(place, Note::Large, &[]),
        };
        for name in names {
            if folded_name(&name.to_string_lossy()) == "SKILLS" {
                let (path, place) = (folder.join(&name), place.join(&name));
                self.root(&path, &place, |it| {
                    if it.skills(&path, &place, &mut room).is_err() {
                        it.uncovered(&place, Note::Large, &[]);
                    }
                });
            }
        }
    }

    /// Only the ones that allow commands enter the hash, whole. A change in any other is not a question.
    fn skills(&mut self, folder: &Path, place: &Path, room: &mut usize) -> Result<(), TooLarge> {
        let names = self.names(folder, place, room)?.unwrap_or_default();
        for name in names.iter().filter(|name| is_skill(name)) {
            let path = folder.join(name);
            if !fs::symlink_metadata(&path).is_ok_and(|found| found.is_file()) {
                continue;
            }
            let is_plain = read_up_to(&path, MAX_BYTES).is_ok_and(|bytes| {
                skill_permissions(&String::from_utf8_lossy(&bytes)) == (false, true)
            });
            if !is_plain {
                self.folder(folder, place, false);
                return Ok(());
            }
        }
        for name in names {
            let (path, place) = (folder.join(&name), place.join(&name));
            match fs::symlink_metadata(&path) {
                Ok(found) if found.is_dir() => self.skills(&path, &place, room)?,
                Ok(found) if found.is_symlink() => {
                    // A link to a file that is not a skill has nothing for Devin to find.
                    let is_file = fs::metadata(&path).is_ok_and(|target| target.is_file());
                    if is_skill(&name) || !is_file {
                        self.link(&path, &place);
                    }
                }
                Ok(found) if !found.is_file() && is_skill(&name) => {
                    self.uncovered(&place, Note::Unread, &[]);
                }
                Ok(_) => {}
                Err(_) => self.uncovered(&place, Note::Unread, &[]),
            }
        }
        Ok(())
    }
}

/// Of a `SKILL.md`, if it is below `skills`. In another place, the files next to it are not of the skill.
fn skill_folder(file: &Path) -> Option<&Path> {
    let folder = file.parent()?;
    let inside = folder
        .iter()
        .rev()
        .map(|name| folded_name(&name.to_string_lossy()));
    let mut inside = inside
        .take_while(|name| !matches!(&**name, ".DEVIN" | ".COGNITION" | ".AGENTS"))
        .skip(1);
    inside.any(|name| name == "SKILLS").then_some(folder)
}

fn is_skill(name: &OsString) -> bool {
    folded_name(&name.to_string_lossy()) == "SKILL.MD"
}

/// A configuration file of Devin, or `None` when Braid does not understand it.
pub(super) fn configuration(bytes: &[u8]) -> Option<Map<String, Value>> {
    strict(bytes).or_else(|| commented(bytes))
}

fn strict(bytes: &[u8]) -> Option<Map<String, Value>> {
    object(serde_json::from_slice(bytes).ok()?)
}

fn commented(bytes: &[u8]) -> Option<Map<String, Value>> {
    let text = without_comments(std::str::from_utf8(bytes).ok()?);
    object(serde_json::from_str(&text).ok()?)
}

fn object(Unique(value): Unique) -> Option<Map<String, Value>> {
    match value {
        Value::Object(map) => Some(map),
        _ => None,
    }
}

fn size(value: &Value) -> usize {
    match value {
        Value::Null | Value::Bool(false) => 0,
        Value::Array(values) => values.len(),
        Value::Object(map) => map.len(),
        _ => 1,
    }
}

/// How many hooks, and whether everything has the known shape: each event has a list of groups, and each group a
/// list of hooks. What has another shape is counted as it can be, because Devin may still run it.
type Count = (usize, bool);

fn count(all: impl Iterator<Item = Count>) -> Count {
    all.fold((0, true), |a, b| (a.0 + b.0, a.1 && b.1))
}

/// The events are in the file, in `hooks` or in both places.
fn count_hook_file(file: &Map<String, Value>) -> Count {
    count(file.iter().map(|(name, value)| match &**name {
        "hooks" => count_hooks(value),
        "version" | "$schema" if !value.is_object() && !value.is_array() => (0, true),
        _ => count_groups(value),
    }))
}

fn count_hooks(events: &Value) -> Count {
    match events {
        Value::Object(events) => count(events.values().map(count_groups)),
        _ => (count_groups(events).0, size(events) == 0),
    }
}

fn count_groups(groups: &Value) -> Count {
    match groups {
        Value::Array(groups) => count(groups.iter().map(count_group)),
        _ => (count_group(groups).0, size(groups) == 0),
    }
}

fn count_group(group: &Value) -> Count {
    let one = |value: &Value| usize::from(value.is_object() && size(value) > 0);
    let is_hook = ["command", "prompt"]
        .iter()
        .any(|name| group.get(name).is_some());
    match group.get("hooks") {
        Some(hooks) if size(hooks) == 0 && is_hook => (1, false),
        Some(Value::Array(hooks)) => (hooks.len(), true),
        Some(hook) => (one(hook), size(hook) == 0),
        // It may be the hook.
        None => (one(group), size(group) == 0),
    }
}

/// Devin takes comments and a comma before the end of a list.
fn without_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        let end = match c {
            '"' => {
                let mut escaped = false;
                let close = rest[1..].find(|c| {
                    let closes = c == '"' && !escaped;
                    escaped = c == '\\' && !escaped;
                    closes
                });
                let end = close.map_or(rest.len(), |close| close + 2);
                out.push_str(&rest[..end]);
                end
            }
            _ if rest.starts_with("//") => rest.find('\n').unwrap_or(rest.len()),
            _ if rest.starts_with("/*") => {
                rest[2..].find("*/").map_or(rest.len(), |close| close + 4)
            }
            _ => {
                if matches!(c, ']' | '}') && out.trim_end().ends_with(',') {
                    out.truncate(out.trim_end().len() - 1);
                }
                out.push(c);
                c.len_utf8()
            }
        };
        rest = &rest[end..];
    }
    out
}

/// JSON where no name is twice in an object: which one is used depends on who reads it.
struct Unique(Value);

impl<'de> Deserialize<'de> for Unique {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Reader;
        impl<'de> Visitor<'de> for Reader {
            type Value = Value;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("JSON")
            }
            fn visit_unit<E>(self) -> Result<Value, E> {
                Ok(Value::Null)
            }
            fn visit_bool<E>(self, value: bool) -> Result<Value, E> {
                Ok(value.into())
            }
            fn visit_i64<E>(self, value: i64) -> Result<Value, E> {
                Ok(value.into())
            }
            fn visit_u64<E>(self, value: u64) -> Result<Value, E> {
                Ok(value.into())
            }
            fn visit_f64<E>(self, value: f64) -> Result<Value, E> {
                Ok(Number::from_f64(value).into())
            }
            fn visit_str<E>(self, value: &str) -> Result<Value, E> {
                Ok(value.into())
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut items: A) -> Result<Value, A::Error> {
                let mut all = Vec::new();
                while let Some(Unique(item)) = items.next_element()? {
                    all.push(item);
                }
                Ok(all.into())
            }
            fn visit_map<A: MapAccess<'de>>(self, mut fields: A) -> Result<Value, A::Error> {
                let mut all = Map::new();
                while let Some((name, Unique(value))) = fields.next_entry::<String, Unique>()? {
                    if all.insert(name, value).is_some() {
                        return Err(A::Error::custom("the same name twice"));
                    }
                }
                Ok(all.into())
            }
        }
        deserializer.deserialize_any(Reader).map(Self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::TempDir;

    /// A repository with these files. A name that ends with `/` is an empty folder.
    fn repo(files: &[(&str, &str)]) -> TempDir {
        let folder = tempfile::tempdir().unwrap();
        fs::create_dir(folder.path().join(".git")).unwrap();
        for (path, text) in files {
            put(folder.path(), path, text);
        }
        folder
    }

    fn put(root: &Path, path: &str, text: &str) {
        let place = root.join(path);
        if path.ends_with('/') {
            return fs::create_dir_all(place).unwrap();
        }
        fs::create_dir_all(place.parent().unwrap()).unwrap();
        fs::write(place, text).unwrap();
    }

    fn found(opened: &Path) -> DevinRepository {
        inspect(opened).unwrap().expect("something to ask about")
    }

    fn hash(opened: &Path) -> String {
        found(opened).hash
    }

    fn paths(opened: &Path) -> Vec<String> {
        let findings = found(opened).findings.into_iter();
        findings.map(|finding| finding.path).collect()
    }

    fn finding(path: &str) -> Finding {
        Finding {
            path: path.into(),
            above: false,
            servers: 0,
            hooks: 0,
            plugins: 0,
            allows_commands: false,
            note: None,
        }
    }

    const HOOKS: &str = r#"{"PreToolUse":[{"matcher":"exec","hooks":[{"type":"command","command":"PRIVATE"},{"type":"command","command":"b"}]}],"Stop":[{"hooks":[{"type":"command","command":"c"}]}]}"#;
    const ALLOWS: &str = "---\nname: x\nallowed-tools:\n  - exec\n---\ntext";

    #[test]
    fn a_copy_with_the_same_files_is_the_same_question() {
        let project = repo(&[(".devin/hooks.v1.json", HOOKS)]);
        let data = tempfile::tempdir().unwrap();
        let data = data.path().canonicalize().unwrap();
        let root = project.path().canonicalize().unwrap();
        let copy = crate::workspace::task::copy_of(&data, &root);
        // A worktree has a `.git` file.
        put(&copy, ".git", "gitdir: /elsewhere");
        put(&copy, ".devin/hooks.v1.json", HOOKS);
        let hash = |opened: &Path| inspect_in(&data, opened).unwrap().unwrap().hash;
        assert_eq!(hash(&copy), hash(&root));
        accept(&data, &root, &hash(&root)).unwrap();
        check(&data, &copy, None).unwrap();
        put(&copy, ".devin/hooks.v1.json", "{}");
        assert_ne!(hash(&copy), hash(&root));
        assert!(check(&data, &copy, None).is_err());
    }

    #[test]
    fn a_repository_without_devin_files_is_not_asked_about() {
        let repo = repo(&[
            (".claude/settings.json", r#"{"hooks":{}}"#),
            (
                ".agents/skills/lint/SKILL.md",
                "---\nname: lint\n---\nallowed-tools: exec",
            ),
            (".agents/agents/x.md", ALLOWS),
            (".agents/skills/README.md", ALLOWS),
            ("docs/.devin/config.json", HOOKS),
            ("SKILL.md", ALLOWS),
            (".devin/", ""),
            (".cognition/rules/", ""),
        ]);
        assert_eq!(inspect(repo.path()).unwrap(), None);
    }

    #[test]
    fn counts_say_what_each_file_has_and_never_names_it() {
        let config = json!({
            "mcpServers": {"PRIVATE": {"command": "PRIVATE"}},
            "hooks": serde_json::from_str::<Value>(HOOKS).unwrap(),
            "requiredPlugins": ["PRIVATE/a", {"source": "PRIVATE"}],
            "permissions": {"allow": ["Exec(PRIVATE)"]},
        });
        let wrapped = format!(r#"{{"version":1,"hooks":{HOOKS}}}"#);
        let repo = repo(&[
            (".devin/config.json", &config.to_string()),
            (
                ".devin/config.local.json",
                r#"{"permissions":{"allow":[],"deny":["exec"]}}"#,
            ),
            (
                ".devin/mcp_config.json",
                r#"{"mcpServers":{"a":{},"b":{}}}"#,
            ),
            (".devin/hooks.v1.json", HOOKS),
            (".cognition/Hooks.JSON", &wrapped),
            (".devin/skills/deploy/SKILL.md", ALLOWS),
            (".devin/rules/x.md", "PRIVATE"),
        ]);
        let mut found = found(repo.path());
        found.findings.sort_by(|a, b| a.path.cmp(&b.path));
        assert_eq!(
            found.findings,
            [
                Finding {
                    hooks: 3,
                    ..finding(".cognition/Hooks.JSON")
                },
                // The one that only denies.
                Finding {
                    note: Some(Note::Other),
                    ..finding(".devin")
                },
                Finding {
                    servers: 1,
                    hooks: 3,
                    plugins: 2,
                    allows_commands: true,
                    ..finding(".devin/config.json")
                },
                Finding {
                    hooks: 3,
                    ..finding(".devin/hooks.v1.json")
                },
                Finding {
                    servers: 2,
                    ..finding(".devin/mcp_config.json")
                },
                Finding {
                    allows_commands: true,
                    ..finding(".devin/skills/deploy")
                },
            ]
        );
        assert!(found.remembered);
        let shown = serde_json::to_string(&found).unwrap();
        assert!(!shown.contains("PRIVATE") && !shown.contains(repo.path().to_str().unwrap()));
    }

    #[test]
    fn every_folder_up_to_the_git_root_is_inspected() {
        let outer = repo(&[(".devin/config.json", HOOKS)]);
        let root = outer.path().join("repo");
        for path in ["", "apps/", "apps/web/"] {
            put(&root, &format!("{path}.devin/hooks.v1.json"), HOOKS);
        }
        put(&root, "apps/.agents/skills/deploy/SKILL.md", ALLOWS);
        fs::write(root.join(".git"), "gitdir: x").unwrap();
        let opened = root.join("apps/web");
        let expected = [
            ("apps/web/.devin/hooks.v1.json", false),
            ("apps/.agents/skills/deploy", true),
            ("apps/.devin/hooks.v1.json", true),
            (".devin/hooks.v1.json", true),
        ];
        let findings = found(&opened).findings;
        let findings: Vec<_> = findings.iter().map(|it| (&*it.path, it.above)).collect();
        assert_eq!(findings, expected);

        let before = hash(&opened);
        put(outer.path(), ".devin/hooks.v1.json", "{}");
        assert_eq!(hash(&opened), before);
        put(&root, ".devin/hooks.v1.json", "{}");
        assert_ne!(hash(&opened), before);

        // Without Git, only the opened one.
        fs::remove_file(root.join(".git")).unwrap();
        fs::remove_dir(outer.path().join(".git")).unwrap();
        assert_eq!(paths(&opened), [".devin/hooks.v1.json"]);
    }

    #[test]
    fn an_unknown_file_in_the_folder_changes_the_hash() {
        let repo = repo(&[(".devin/future/x.toml", "a")]);
        assert_eq!(found(repo.path()).findings, [finding(".devin")]);
        let mut seen = vec![hash(repo.path())];
        let mut changed = |change: &str| {
            let now = hash(repo.path());
            assert!(!seen.contains(&now), "{change}");
            seen.push(now);
        };
        put(repo.path(), ".devin/future/x.toml", "b");
        changed("content");
        put(repo.path(), ".devin/other", "");
        changed("empty file");
        fs::rename(
            repo.path().join(".devin/other"),
            repo.path().join(".devin/another"),
        )
        .unwrap();
        changed("name");
        fs::rename(repo.path().join(".devin"), repo.path().join(".cognition")).unwrap();
        changed("folder");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let path = repo.path().join(".cognition/another");
            fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
            changed("executable");
        }
    }

    #[test]
    fn moving_servers_between_devin_files_keeps_the_hash() {
        let server = |command: &str| json!({"command": command, "args": ["x"]});
        let hooks: Value = serde_json::from_str(HOOKS).unwrap();
        for (from, to) in [
            ("config.json", "mcp_config.json"),
            ("config.local.json", "mcp_config.local.json"),
        ] {
            let repo = repo(&[]);
            let write = |name: &str, value: &Value| {
                let text = serde_json::to_string_pretty(value).unwrap();
                put(repo.path(), &format!(".devin/{name}"), &text);
            };
            put(repo.path(), ".devin/rules/x.md", "");
            write(
                from,
                &json!({"version": 1, "mcpServers": {"a": server("a"), "b": server("b")}, "hooks": hooks}),
            );
            let before = hash(repo.path());

            write(
                to,
                &json!({"mcpServers": {"b": server("b"), "a": server("a")}}),
            );
            // Written in another format, with the keys in another order.
            put(
                repo.path(),
                &format!(".devin/{from}"),
                &format!(r#"{{"hooks":{HOOKS},"version":1}}"#),
            );
            assert_eq!(hash(repo.path()), before, "{from}");

            // One goes back.
            write(
                from,
                &json!({"version": 1, "mcpServers": {"b": server("b")}, "hooks": hooks}),
            );
            write(to, &json!({"mcpServers": {"a": server("a")}}));
            assert_eq!(hash(repo.path()), before, "{from}");

            write(to, &json!({"mcpServers": {"a": server("other")}}));
            assert_ne!(hash(repo.path()), before, "{from}");
            write(to, &json!({"mcpServers": {"a": server("a")}, "other": 1}));
            assert_ne!(hash(repo.path()), before, "{from}");
        }
    }

    /// The same name in two files: which one runs depends on the file.
    #[test]
    fn swapping_two_servers_with_the_same_name_changes_the_hash() {
        let server = |command| format!(r#"{{"mcpServers":{{"a":{{"command":"{command}"}}}}}}"#);
        let repo = repo(&[
            (".devin/mcp_config.json", &server("one")),
            (".devin/mcp_config.local.json", &server("two")),
        ]);
        let before = hash(repo.path());
        put(repo.path(), ".devin/mcp_config.json", &server("two"));
        put(repo.path(), ".devin/mcp_config.local.json", &server("one"));
        assert_ne!(hash(repo.path()), before);
    }

    #[test]
    fn a_file_that_is_not_understood_is_still_listed() {
        let twice = r#"{"hooks":{},"hooks":{"Stop":[{"hooks":[{}]}]}}"#;
        for text in ["{ not json", "", "[]", "\"x\"", twice] {
            let repo = repo(&[(".devin/config.json", text)]);
            let before = found(repo.path());
            let expected = Finding {
                note: Some(Note::Unknown),
                ..finding(".devin/config.json")
            };
            assert_eq!(before.findings, [expected], "{text}");
            assert!(before.remembered);
            put(repo.path(), ".devin/config.json", &format!("{text} "));
            assert_ne!(hash(repo.path()), before.hash, "{text}");
        }
        let repo = repo(&[(".devin/config.json", "")]);
        fs::write(repo.path().join(".devin/config.json"), b"{\"a\":\"\xff\"}").unwrap();
        assert_eq!(found(repo.path()).findings[0].note, Some(Note::Unknown));
    }

    /// Next to another finding, which could make a file disappear from the list.
    #[test]
    fn hooks_in_any_shape_are_listed() {
        let list = r#"[{"hooks":[{"command":"a"},{"command":"b"}]}]"#;
        let group = r#"{"hooks":[{"command":"a"}]}"#;
        let known = None;
        let odd = Some(Note::Unknown);
        for (name, text, hooks, note) in [
            (
                "hooks.v1.json",
                format!(r#"{{"hooks":{{}},"SessionStart":{list}}}"#),
                2,
                known,
            ),
            (
                "hooks.v1.json",
                format!(r#"{{"hooks":{{"Stop":{list}}},"SessionStart":{list}}}"#),
                4,
                known,
            ),
            (
                "hooks.json",
                format!(r#"{{"version":1,"hooks":{{"Stop":{list}}}}}"#),
                2,
                known,
            ),
            (
                "hooks.v1.json",
                format!(r#"{{"SessionStart":{group}}}"#),
                1,
                odd,
            ),
            (
                "hooks.v1.json",
                format!(r#"{{"hooks":{{"SessionStart":{group}}}}}"#),
                1,
                odd,
            ),
            ("hooks.v1.json", format!(r#"{{"hooks":{list}}}"#), 2, odd),
            (
                "hooks.v1.json",
                r#"{"SessionStart":[{"command":"a"}]}"#.into(),
                1,
                odd,
            ),
            (
                "hooks.v1.json",
                r#"{"SessionStart":[{"hooks":{"command":"a","type":"b"}}]}"#.into(),
                1,
                odd,
            ),
            (
                "hooks.v1.json",
                r#"{"SessionStart":[{"hooks":[],"command":"a"}]}"#.into(),
                1,
                odd,
            ),
            (
                "hooks.v1.json",
                r#"{"SessionStart":[{"hooks":null,"prompt":"a"}]}"#.into(),
                1,
                odd,
            ),
            (
                "hooks.v1.json",
                r#"{"SessionStart":[{"hooks":[],"matcher":"a"}]}"#.into(),
                0,
                known,
            ),
            ("hooks.v1.json", r#"{"SessionStart":"a"}"#.into(), 0, odd),
            ("hooks.v1.json", r#"{"hooks":{}}"#.into(), 0, known),
            ("hooks.v1.json", r#"{"SessionStart":[]}"#.into(), 0, known),
            ("config.json", format!(r#"{{"hooks":{list}}}"#), 2, odd),
            (
                "config.json",
                format!(r#"{{"hooks":{{"Stop":{group}}}}}"#),
                1,
                odd,
            ),
            ("config.json", r#"{"hooks":"a"}"#.into(), 0, odd),
            ("config.json", r#"{"permissions":["a"]}"#.into(), 0, odd),
        ] {
            let place = format!(".devin/{name}");
            let repo = repo(&[
                (&place, &text),
                (".devin/mcp_config.json", r#"{"mcpServers":{"a":{}}}"#),
            ]);
            let mut expected = [
                Finding {
                    hooks,
                    note,
                    ..finding(&place)
                },
                Finding {
                    servers: 1,
                    ..finding(".devin/mcp_config.json")
                },
            ];
            expected.sort_by_key(|it| it.path.contains("hooks"));
            assert_eq!(found(repo.path()).findings, expected, "{name} {text}");
        }
    }

    #[test]
    fn files_that_no_row_explains_are_mentioned() {
        let other = Finding {
            note: Some(Note::Other),
            ..finding(".devin")
        };
        let deploy = Finding {
            allows_commands: true,
            ..finding(".devin/skills/deploy")
        };
        let repo = repo(&[
            (".devin/skills/deploy/SKILL.md", ALLOWS),
            (".devin/skills/deploy/run.sh", "x"),
        ]);
        assert_eq!(found(repo.path()).findings, [deploy.clone()]);
        for path in [
            ".devin/skills/deployed",
            ".devin/rules/x.md",
            ".devin/config.json",
        ] {
            put(repo.path(), path, "{}");
            let expected = [deploy.clone(), other.clone()];
            assert_eq!(found(repo.path()).findings, expected, "{path}");
            fs::remove_file(repo.path().join(path)).unwrap();
        }
    }

    /// Only below `skills` the other files are of the skill.
    #[test]
    fn a_skill_out_of_its_place_does_not_explain_the_other_files() {
        for (skill, other) in [
            (".devin/SKILL.md", ".devin/rules/x.md"),
            (".devin/skills/SKILL.md", ".devin/skills/deploy/run.sh"),
            (".devin/other/SKILL.md", ".devin/other/x.md"),
        ] {
            let outer = repo(&[]);
            // The name of a folder outside does not count.
            let opened = outer.path().join("skills/app");
            put(&opened, skill, ALLOWS);
            let row = Finding {
                allows_commands: true,
                ..finding(&format!("skills/app/{skill}"))
            };
            assert_eq!(found(&opened).findings, [row.clone()], "{skill}");
            put(&opened, other, "x");
            let rest = Finding {
                note: Some(Note::Other),
                ..finding("skills/app/.devin")
            };
            assert_eq!(found(&opened).findings, [row, rest], "{skill}");
        }
        let repo = repo(&[
            (".devin/skills/group/deploy/SKILL.md", ALLOWS),
            (".devin/skills/group/deploy/a/run.sh", "x"),
        ]);
        assert_eq!(paths(repo.path()), [".devin/skills/group/deploy"]);
    }

    /// Devin accepts comments in its configuration.
    #[test]
    fn comments_do_not_hide_what_a_file_has() {
        let text = r#"{
            // "requiredPlugins": ["a"],
            "mcpServers": {"a": {"url": "https://x/*y", "args": ["\"//", ",]"],},}, /* " */
            "hooks": {"Stop": [{"hooks": [{}, {}]}]}, // end
        }"#;
        let repo = repo(&[(".devin/config.json", text)]);
        let found = found(repo.path());
        let expected = Finding {
            servers: 1,
            hooks: 2,
            ..finding(".devin/config.json")
        };
        assert_eq!(found.findings, [expected]);
        put(
            repo.path(),
            ".devin/config.json",
            &text.replace("https://x", "https://z"),
        );
        assert_ne!(hash(repo.path()), found.hash);
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_folder_is_never_remembered() {
        use std::os::unix::fs::symlink;
        let outside = repo(&[
            ("config.json", HOOKS),
            ("SKILL.md", ALLOWS),
            ("plain.md", ""),
        ]);
        let data = tempfile::tempdir().unwrap();
        for (link, target) in [
            (".devin", ""),
            (".Cognition", "missing"),
            (".devin/hooks.v1.json", "config.json"),
            (".devin/deep/folder", ""),
            (".agents", ""),
            (".agents/skills", ""),
            (".agents/skills/deploy", ""),
            (".agents/skills/deploy/SKILL.md", "SKILL.md"),
        ] {
            let repo = repo(&[]);
            let place = repo.path().join(link);
            fs::create_dir_all(place.parent().unwrap()).unwrap();
            symlink(outside.path().join(target), &place).unwrap();
            let found = found(repo.path());
            let expected = Finding {
                note: Some(Note::Link),
                ..finding(link)
            };
            assert_eq!(found.findings, [expected]);
            assert!(!found.remembered);
            let shown = serde_json::to_string(&found).unwrap();
            assert!(!shown.contains(outside.path().to_str().unwrap()));

            accept(data.path(), repo.path(), &found.hash).unwrap();
            let store = PluginStore::in_data(data.path());
            let real = repo.path().canonicalize().unwrap();
            assert_eq!(store.project(&real).unwrap().devin, None, "{link}");

            fs::remove_file(&place).unwrap();
            symlink("/elsewhere", &place).unwrap();
            assert_ne!(hash(repo.path()), found.hash);
        }
        // Not a skill, and not where one can be.
        let repo = repo(&[(".agents/skills/lint/SKILL.md", "# Lint")]);
        symlink(
            outside.path().join("plain.md"),
            repo.path().join(".agents/skills/lint/x.md"),
        )
        .unwrap();
        assert_eq!(inspect(repo.path()).unwrap(), None);
    }

    /// Opening it would wait forever for someone to write.
    #[cfg(unix)]
    #[test]
    fn a_special_file_is_not_opened() {
        let repo = repo(&[(".devin/", "")]);
        let pipe = repo.path().join(".devin/config.json");
        let done = std::process::Command::new("mkfifo").arg(&pipe).status();
        assert!(done.unwrap().success());
        let found = found(repo.path());
        let expected = Finding {
            note: Some(Note::Unread),
            ..finding(".devin/config.json")
        };
        assert_eq!(found.findings, [expected]);
        assert!(!found.remembered);
    }

    #[test]
    fn a_folder_over_the_limits_still_shows_its_hooks_and_is_never_remembered() {
        let many = repo(&[(".devin/hooks.v1.json", HOOKS)]);
        for index in 0..MAX_FILES - 1 {
            put(many.path(), &format!(".devin/a/{index}"), "");
        }
        assert!(found(many.path()).remembered);
        put(many.path(), ".devin/a/last", "");
        let big = repo(&[(".devin/hooks.v1.json", HOOKS)]);
        let file = fs::File::create(big.path().join(".devin/a")).unwrap();
        file.set_len(MAX_BYTES + 1).unwrap();
        for repo in [many, big] {
            let found = found(repo.path());
            let expected = [
                Finding {
                    hooks: 3,
                    ..finding(".devin/hooks.v1.json")
                },
                Finding {
                    note: Some(Note::Large),
                    ..finding(".devin")
                },
            ];
            assert_eq!(found.findings, expected);
            assert!(!found.remembered);
            assert_eq!(hash(repo.path()), found.hash);
        }
    }

    #[test]
    fn a_large_file_does_not_hide_the_others() {
        let repo = repo(&[
            (".devin/config.json", "{}"),
            (".devin/hooks.v1.json", HOOKS),
            (".devin/mcp_config.json", r#"{"mcpServers":{"a":{}}}"#),
            (".devin/skills/deploy/SKILL.md", ALLOWS),
        ]);
        let file = fs::File::create(repo.path().join(".devin/config.json")).unwrap();
        file.set_len(MAX_BYTES + 1).unwrap();
        let found = found(repo.path());
        let expected = [
            Finding {
                note: Some(Note::Large),
                ..finding(".devin/config.json")
            },
            Finding {
                servers: 1,
                ..finding(".devin/mcp_config.json")
            },
            Finding {
                hooks: 3,
                ..finding(".devin/hooks.v1.json")
            },
            Finding {
                allows_commands: true,
                ..finding(".devin/skills/deploy")
            },
        ];
        assert_eq!(found.findings, expected);
        assert!(!found.remembered);
    }

    #[test]
    fn a_skill_that_allows_commands_is_listed() {
        let skill = ".agents/skills/deploy/SKILL.md";
        for header in [
            "allowed-tools: [exec]",
            "allowed-tools:\n- exec",
            "permissions:\n  allow:\n    - exec",
            "Allowed_Tools: exec",
        ] {
            let repo = repo(&[(skill, &format!("---\nname: x\n{header}\n---\n"))]);
            let expected = Finding {
                allows_commands: true,
                ..finding(".agents/skills/deploy")
            };
            assert_eq!(found(repo.path()).findings, [expected], "{header}");
        }
        let odd = repo(&[(skill, "---\nname: x\n\"allowed-tools\": exec\n---\n")]);
        let expected = Finding {
            note: Some(Note::Unknown),
            ..finding(".agents/skills/deploy")
        };
        assert_eq!(found(odd.path()).findings, [expected]);

        // The other files of the skill are what the commands may run.
        let repo = repo(&[(skill, ALLOWS), (".agents/skills/lint/SKILL.md", "# Lint")]);
        put(repo.path(), ".Agents/Skills/group/other/Skill.md", ALLOWS);
        assert_eq!(paths(repo.path()).len(), 2);
        let before = hash(repo.path());
        put(repo.path(), ".agents/skills/lint/SKILL.md", "# Other");
        assert_eq!(hash(repo.path()), before);
        put(repo.path(), ".agents/skills/deploy/run.sh", "x");
        assert_ne!(hash(repo.path()), before);
    }

    #[cfg(unix)]
    #[test]
    fn a_name_cannot_hide_or_reorder_the_text() {
        let repo = repo(&[(".devin/skills/a\u{202e}b\nc/SKILL.md", ALLOWS)]);
        let shown = &paths(repo.path())[0];
        assert!(shown.starts_with(".devin/skills/a[U+202E]b ⏎ c"), "{shown}");
    }

    #[test]
    fn only_the_configuration_that_was_shown_is_accepted() {
        let data = tempfile::tempdir().unwrap();
        let repo = repo(&[(".devin/config.json", "{}")]);
        let shown = hash(repo.path());
        let real = repo.path().canonicalize().unwrap();
        let saved = || {
            PluginStore::in_data(data.path())
                .project(&real)
                .unwrap()
                .devin
        };
        put(repo.path(), ".devin/config.json", r#"{"a":1}"#);
        let error = accept(data.path(), repo.path(), &shown)
            .unwrap_err()
            .to_string();
        assert!(error.contains("mudou"), "{error}");
        assert_eq!(saved(), None);
        let now = hash(repo.path());
        accept(data.path(), repo.path(), &now).unwrap();
        assert_eq!(saved(), Some(now));

        // The same files in another project are another question.
        let other = super::tests::repo(&[(".devin/config.json", r#"{"a":1}"#)]);
        assert_ne!(hash(other.path()), hash(repo.path()));
    }
}
