//! What a project or a default has approved, and every change to it.
//!
//! A project that follows its default uses it together with what was approved only in the project. The first
//! change of an item customizes the project: it copies the approvals and writes a `Choice` in the repository,
//! which only names packages. From then on, the default no longer changes it.
//!
//! The repository is not trusted, so its list of what is off is only for show: turning an item off also takes
//! its approval back. Whatever the repository lists later, the item then needs another review.

use super::active::{resolve, Choice, ItemState, Known};
use super::changes::{changed, kept_keys};
use super::cited::Index;
use super::format::{clean, fold, quoted, read_package, shown};
use super::secrets::{check_value, keys_of, KeyRef, KeyScope, SavedKeys, CITES};
use super::store::{
    builtin_approvals, default_key, Approval, DefaultSet, PluginStore, ProjectState, Scope, SHADCN,
};
use super::{
    by_hand, invalid, pin, repository, Content, Item, ItemKind, McpSpec, Package, PackageFile, PackageKind, MAX_FILES,
};
use crate::acp::isolation::{asked_variables, takes_value};
use crate::design_systems::marketplace;
use crate::error::AppResult;
use crate::workspace::WorkspaceState;
use parking_lot::Mutex;
use serde::Deserialize;
use std::cell::Cell;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

const DEFAULT: &str = "no padrão do Design System";
const GONE: &str = "Este pacote não está mais na lista.";
const REVIEW: &str = "Revise o pacote de novo antes de mudar os itens dele.";
pub(super) const MOVED: &str = "O projeto ou o Design System mudou. Confira os itens e tente novamente.";
const DEFAULT_CHANGED: &str = "O padrão mudou. Confira os itens de novo.";

/// The open project and its active profile, so that the disk is read without holding the workspace.
#[derive(Clone)]
pub(crate) struct Current {
    pub repo: Option<PathBuf>,
    /// Id of the profile.
    pub profile: String,
    pub default_key: String,
    /// Name of the Design System that has the default.
    pub system: String,
    /// `None` follows the default.
    pub choice: Option<Choice>,
}

impl Current {
    pub fn of(ws: &WorkspaceState) -> Self {
        let ds = ws.active_ds();
        let default_key = default_key(ds);
        Self {
            repo: ws.target_repo_path.clone(),
            profile: ds.id.clone(),
            system: system_name(ws, &default_key),
            default_key,
            choice: ds.agent_toolkit.clone(),
        }
    }

    /// Something is only installed or changed in a project that already uses its default.
    pub fn require_connected(&self, store: &PluginStore, scope: &Scope) -> AppResult<()> {
        match scope {
            Scope::Project(repo) => self.check_connected(&store.project(repo)?),
            Scope::Default(_) => Ok(()),
        }
    }

    fn check_connected(&self, state: &ProjectState) -> AppResult<()> {
        if is_connected(self, state) {
            return Ok(());
        }
        Err(invalid(format!(
            "Use o padrão do {} para instalar.",
            self.system
        )))
    }

    /// The screen can still have the project or the profile that was open before. Two of them can share a
    /// default, and so what it shows does not tell them apart.
    pub(super) fn check_shown(&self, project: &str, profile: &str) -> AppResult<()> {
        let is_open = self.repo.as_ref().is_some_and(|repo| repo.to_string_lossy() == project);
        match is_open && self.profile == profile {
            true => Ok(()),
            false => Err(invalid(MOVED)),
        }
    }

    /// The approvals that count in `scope`, and how they are, for a review. Changes nothing, not even a damaged
    /// file.
    pub(super) fn found(&self, store: &PluginStore, scope: &Scope) -> AppResult<Vec<Found>> {
        match scope {
            Scope::Default(key) => Ok(read(store, true, None, &store.read_default(key)?.0.packages)),
            Scope::Project(repo) => {
                let default = store.read_default(&self.default_key)?.0;
                found(store, self, &store.project(repo)?, &default)
            }
        }
    }

    /// Whether `plugin` can have this name in `scope`, before the person reads its review.
    pub(super) fn check_origin(
        &self,
        store: &PluginStore,
        scope: &Scope,
        key: &str,
        plugin: &Approval,
    ) -> AppResult<()> {
        match scope {
            Scope::Default(default) => {
                check_origin([(DEFAULT, &store.read_default(default)?.0.packages)], key, plugin)
            }
            Scope::Project(repo) => {
                let default = store.read_default(&self.default_key)?.0.packages;
                store.project(repo)?.check_origin(self, &default, key, plugin)
            }
        }
    }

    /// Whether what counts here for `key` is the approval of the default, and not one of the project.
    pub(super) fn uses_default(&self, state: &ProjectState, key: &str) -> bool {
        !state.packages.get(&self.profile).is_some_and(|own| own.contains_key(key))
    }

    /// Where the approval that counts for `key` in this project is, and its keys with it.
    fn key_scope(&self, state: &ProjectState, key: &str) -> AppResult<KeyScope> {
        Ok(match self.uses_default(state, key) {
            true => KeyScope::Default(self.default_key.clone()),
            false => KeyScope::Project { repo: self.opened()?.into(), profile: self.profile.clone() },
        })
    }

    /// `Selected::keys` of a package of this project.
    pub(super) fn vault_ids(
        &self,
        tasks: &Path,
        state: &ProjectState,
        found: &Found,
    ) -> AppResult<BTreeMap<String, BTreeMap<String, String>>> {
        let scope = self.key_scope(state, &found.key)?;
        let mut ids: BTreeMap<_, BTreeMap<_, _>> = BTreeMap::new();
        for key in keys_of(&scope, found.approval.iter().map(|approval| (&found.key, approval))) {
            let id = key.id(tasks);
            ids.entry(key.server).or_default().insert(key.variable, id);
        }
        Ok(ids)
    }

    /// What the person agrees to when they connect.
    fn connection(&self) -> (String, String) {
        (self.profile.clone(), self.default_key.clone())
    }

    pub(super) fn opened(&self) -> AppResult<&Path> {
        self.repo
            .as_deref()
            .ok_or_else(|| invalid("Selecione um repositório."))
    }
}

/// The profiles that share a default do not share a name. The one of a profile can come from the repository.
pub(super) fn system_name(ws: &WorkspaceState, key: &str) -> String {
    if key == SHADCN {
        return "shadcn/ui".into();
    }
    let profiles = &ws.design_systems.profiles;
    let owner = profiles.iter().find(|ds| default_key(ds) == key);
    owner.map_or_else(String::new, |ds| shown(&ds.name))
}

/// A package that a scope names, with the state of its items.
pub(super) struct Found {
    pub key: String,
    /// `None` when only the repository names it.
    pub approval: Option<Approval>,
    /// Without the files it only has the names that are in the approval and in the choice.
    pub package: Package,
    /// `None` when they cannot be used as they were approved.
    pub files: Option<Vec<PackageFile>>,
    pub states: BTreeMap<String, ItemState>,
}

impl Found {
    pub fn state(&self, id: &str) -> ItemState {
        self.states.get(id).copied().unwrap_or(ItemState::Off)
    }

    /// Of the files that were approved. Empty when nobody approved it.
    pub fn digest(&self) -> &str {
        self.approval.as_ref().map_or("", |it| &it.digest)
    }

    /// The ids that a choice has to name for the package to stay as it is.
    fn off(&self) -> Vec<String> {
        let items = self.package.items.iter();
        let off = items.filter(|item| self.state(&item.id) == ItemState::Off);
        off.map(|item| item.id.clone()).collect()
    }
}

/// Reads the files by the digest of each approval, so an approval never applies to other content.
pub(super) fn read(
    store: &PluginStore,
    connected: bool,
    choice: Option<&Choice>,
    approvals: &BTreeMap<String, Approval>,
) -> Vec<Found> {
    let mut choice = choice.cloned();
    // What was approved and then left out of the choice, by another person for example, is off and not lost.
    let mut unlisted = BTreeSet::new();
    if let Some(choice) = &mut choice {
        for key in approvals.keys() {
            if !choice.packages.contains_key(key) {
                choice.packages.insert(key.clone(), Vec::new());
                unlisted.insert(key.clone());
            }
        }
    }
    let named = choice.iter().flat_map(|choice| choice.packages.keys());
    // The file of the repository has no limit of its own.
    let keys: BTreeSet<_> = approvals.keys().chain(named).take(MAX_FILES).collect();
    let (mut known, mut files) = (BTreeMap::new(), BTreeMap::new());
    for key in keys {
        let approval = approvals.get(key);
        let read = approval.and_then(|approval| load(store, key, approval));
        let intact = read.is_some();
        let package = match read {
            Some((package, read)) => {
                files.insert(key.clone(), read);
                package
            }
            None => {
                let on = approval.into_iter().flat_map(|it| &it.on);
                let off = choice.iter().filter_map(|it| it.packages.get(key));
                named_only(key, on.chain(off.flatten()))
            }
        };
        known.insert(key.clone(), Known { package, intact });
    }
    if let Some(choice) = &mut choice {
        for key in &unlisted {
            let items = known.get(key).into_iter().flat_map(|it| &it.package.items);
            let off = items.map(|item| item.id.clone()).collect();
            choice.packages.insert(key.clone(), off);
        }
    }
    let resolved = resolve(connected, choice.as_ref(), approvals, &known);
    let found = resolved.into_iter().filter_map(|it| {
        Some(Found {
            package: known.remove(&it.key)?.package,
            files: files.remove(&it.key),
            approval: approvals.get(&it.key).cloned(),
            states: it.items.into_iter().collect(),
            key: it.key,
        })
    });
    found.collect()
}

/// `None` when the files changed, or when this version of the app would not approve them.
fn load(
    store: &PluginStore,
    key: &str,
    approval: &Approval,
) -> Option<(Package, Vec<PackageFile>)> {
    let mut files = store.load_files(&approval.digest).ok()?;
    let package = read_package(kind(key)?, &mut files, None).ok()?;
    let accepted = package.key() == key
        && match (&approval.by_hand, package.kind) {
            (Some(_), _) => by_hand::accepts(approval, &package),
            (None, PackageKind::Plugin) => true,
            (None, _) => marketplace::accepts(approval, &package),
        };
    accepted.then_some((package, files))
}

fn kind(key: &str) -> Option<PackageKind> {
    match key.split_once(':')?.0 {
        "plugin" => Some(PackageKind::Plugin),
        "skill" => Some(PackageKind::Skill),
        "mcp" => Some(PackageKind::Mcp),
        _ => None,
    }
}

/// What the names alone tell about a package. They may come from the repository.
fn named_only<'a>(key: &'a str, ids: impl Iterator<Item = &'a String>) -> Package {
    let kind = kind(key);
    // A loose package has one item, with the same id.
    let own = matches!(kind, Some(PackageKind::Skill | PackageKind::Mcp)).then_some(key);
    let ids: BTreeSet<_> = ids.map(String::as_str).chain(own).collect();
    let items = ids.into_iter().take(MAX_FILES).filter_map(|id| {
        let (prefix, name) = id.split_once(':')?;
        let kind = match prefix {
            "skill" => ItemKind::Skill,
            "mcp" => ItemKind::Mcp,
            "command" => ItemKind::Command,
            "agent" => ItemKind::Agent,
            "hook" => ItemKind::Hook,
            _ => return None,
        };
        (!name.is_empty() && clean(name, 200) == name).then(|| Item {
            id: id.into(),
            kind,
            name: quoted(name, 200),
            summary: String::new(),
            warnings: Vec::new(),
            content: Content::Folder(PathBuf::new()),
        })
    });
    let name = key.split_once(':').map_or(key, |(_, name)| name);
    Package {
        kind: kind.unwrap_or(PackageKind::Plugin),
        name: quoted(name, 120),
        summary: String::new(),
        version: None,
        items: items.collect(),
        unsupported: Vec::new(),
    }
}

/// The choice that counts. A customized project whose choice is gone from the repository does not follow the
/// default again: it uses what is approved in it, and the rest needs a review.
pub(super) fn choice(current: &Current, state: &ProjectState) -> Option<Choice> {
    let lost = || {
        let own = state.packages.get(&current.profile).into_iter().flatten();
        let packages = own.map(|(key, _)| (key.clone(), Vec::new())).collect();
        is_customized(current, state).then_some(Choice { packages })
    };
    current.choice.clone().or_else(lost)
}

fn is_customized(current: &Current, state: &ProjectState) -> bool {
    state.customized.contains(&current.profile)
}

/// The approvals that count in a project. `default` is only asked for when they include the ones of the default.
pub(super) fn approvals(
    current: &Current,
    state: &ProjectState,
    default: impl FnOnce() -> AppResult<DefaultSet>,
) -> AppResult<BTreeMap<String, Approval>> {
    let own = state.packages.get(&current.profile);
    let own = own.cloned().unwrap_or_default();
    if current.choice.is_some() || is_customized(current, state) {
        return Ok(own);
    }
    let mut all = default()?.packages;
    all.extend(own);
    Ok(all)
}

/// How a project is with this state and this default.
pub(super) fn found(
    store: &PluginStore,
    current: &Current,
    state: &ProjectState,
    default: &DefaultSet,
) -> AppResult<Vec<Found>> {
    let approved = approvals(current, state, || Ok(default.clone()))?;
    let connected = is_connected(current, state);
    Ok(read(store, connected, choice(current, state).as_ref(), &approved))
}

/// What is on in `next` and is not in `now`. The same item of other files counts.
pub(super) fn turned_on<'a>(now: &[Found], next: &'a [Found]) -> Vec<(&'a Found, &'a Item)> {
    let new = next.iter().flat_map(|it| {
        let before = now.iter().find(|old| old.key == it.key && old.digest() == it.digest());
        let is_on = |of: &Found, item: &Item| of.state(&item.id) == ItemState::On;
        let items = it.package.items.iter().filter(move |item| is_on(it, item));
        let items = items.filter(move |item| !before.is_some_and(|old| is_on(old, item)));
        items.map(move |item| (it, item))
    });
    new.collect()
}

/// The default can change after the screen was read, and the person only agreed to what was there.
fn check_seen(now: &[Found], next: &[Found], seen: &[Seen]) -> AppResult<()> {
    let was_seen = |(it, item): &(&Found, &Item)| {
        let id = format!("{}/{}", it.key, item.id);
        seen.iter().any(|seen| seen.id == id && seen.digest == it.digest())
    };
    match turned_on(now, next).iter().all(was_seen) {
        true => Ok(()),
        false => Err(invalid(DEFAULT_CHANGED)),
    }
}

pub(super) fn is_connected(current: &Current, state: &ProjectState) -> bool {
    state.connected.contains(&current.connection())
}

/// An item that the screen said would be on, with the content that the person saw.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct Seen {
    /// `<package>/<item>`.
    pub id: String,
    pub digest: String,
}

/// The variable of a server that the person saw on the screen.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct AskedKey {
    /// `Package::key`.
    pub package: String,
    /// Of the files of the package.
    pub digest: String,
    /// Item id.
    pub server: String,
    pub variable: String,
}

type ReadDefault<'a> = &'a dyn Fn() -> AppResult<DefaultSet>;

/// The workspace and the app data, for a change that may touch both.
#[derive(Clone, Copy)]
pub(crate) struct Place<'a> {
    pub workspace: &'a Mutex<WorkspaceState>,
    pub store: &'a PluginStore,
    /// The project and the profile that the person saw.
    pub current: &'a Current,
}

impl Place<'_> {
    /// The choice goes to the repository inside the change of the state, so that a failure in one of them keeps
    /// both as they were. `change` also gets how to read the default, and a damaged one that it needed starts
    /// again.
    fn change(
        &self,
        change: impl FnOnce(&mut ProjectState, &mut Option<Choice>, ReadDefault) -> AppResult<()>,
    ) -> AppResult<()> {
        let (repo, mut saved) = (self.current.opened()?, false);
        let (key, lost) = (&self.current.default_key, Cell::new(false));
        let change = |state: &mut ProjectState| {
            let mut choice = self.current.choice.clone();
            change(state, &mut choice, &|| {
                let (set, is_damaged) = self.store.read_default(key)?;
                lost.set(is_damaged);
                Ok(set)
            })?;
            Ok(choice)
        };
        let done = self.store.update_project_from(repo, Some(key), change, |choice| {
            if choice != self.current.choice {
                self.save_choice(&self.current.choice, choice)?;
                saved = true;
            }
            if lost.get() {
                self.store.restart_default(key, &self.store.read_default(key)?.0)?;
            }
            Ok(())
        });
        if done.is_err() && saved {
            // Without it, the items only need another review.
            let now = Current::of(&self.workspace.lock()).choice;
            let _ = self.save_choice(&now, self.current.choice.clone());
        }
        done.map(drop)
    }

    fn save_choice(&self, before: &Option<Choice>, choice: Option<Choice>) -> AppResult<()> {
        let mut ws = self.workspace.lock();
        let now = Current::of(&ws);
        let current = self.current;
        if now.repo != current.repo || now.profile != current.profile || now.choice != *before {
            return Err(invalid(MOVED));
        }
        let mut next = ws.design_systems.clone();
        next.active_mut().agent_toolkit = choice;
        crate::commit_design_systems(&mut ws, next)
    }

    /// The approvals of the default, to compare a source with them. A project that does not follow the default
    /// leaves a damaged one as it is: the person did not see that it was damaged.
    fn offered(
        &self,
        state: &ProjectState,
        choice: &Option<Choice>,
        default: ReadDefault,
    ) -> AppResult<BTreeMap<String, Approval>> {
        let set = if choice.is_some() || is_customized(self.current, state) {
            self.store.read_default(&self.current.default_key)?.0
        } else {
            default()?
        };
        Ok(set.packages)
    }

    /// The choice of a project that is about to change an item, with what it uses until now.
    fn customize<'c>(
        &self,
        state: &mut ProjectState,
        choice: &'c mut Option<Choice>,
        default: ReadDefault,
    ) -> AppResult<&'c mut Choice> {
        let current = self.current;
        if choice.is_none() {
            let mut all = approvals(current, state, default)?;
            let known = self::choice(current, state);
            let found = read(self.store, true, known.as_ref(), &all);
            let packages: BTreeMap<_, _> = found.iter().map(|it| (it.key.clone(), it.off())).collect();
            for (key, approval) in &mut all {
                approval.on.retain(|id| !packages.get(key).is_some_and(|off| off.contains(id)));
            }
            state.packages.insert(current.profile.clone(), all);
            if known.is_none() {
                state.see(current, &default()?);
            }
            *choice = Some(Choice { packages });
        }
        state.customized.insert(current.profile.clone());
        self.see_connected(state);
        Ok(choice.get_or_insert_default())
    }

    /// A customized profile leaves every default that it is connected to, and not only the one that it uses now:
    /// from here on, a change of any of them is an update to answer. No change needs the ones that were not seen
    /// yet, so a damaged one stays as it is.
    fn see_connected(&self, state: &mut ProjectState) {
        let profile = &self.current.profile;
        if !is_customized(self.current, state) {
            return;
        }
        let seen = state.seen_defaults.entry(profile.clone()).or_default();
        for (_, key) in state.connected.iter().filter(|(of, _)| of == profile) {
            if seen.contains_key(key) {
                continue;
            }
            if let Ok((set, false)) = self.store.read_default(key) {
                seen.insert(key.clone(), set.digest());
            }
        }
    }

    /// Follows the default from now on, or keeps the choice that came with the repository and approves only what
    /// the default already has. Refuses to turn on anything that is not in `seen`.
    pub fn connect(&self, seen: &[Seen]) -> AppResult<()> {
        self.keep_default()?;
        self.change(|state, _, default| {
            let default = default()?;
            let now = found(self.store, self.current, state, &default)?;
            state.accept(self.current, &default);
            self.see_connected(state);
            check_seen(&now, &found(self.store, self.current, state, &default)?, seen)
        })
    }

    /// The person does not want the offer of this default in this project. They can still connect it.
    pub fn dismiss(&self) -> AppResult<()> {
        self.change(|state, _, _| {
            state.dismissed.insert(self.current.default_key.clone());
            Ok(())
        })
    }

    /// Goes back to the default and forgets what was approved only for the active profile. Refuses to turn on
    /// anything that is not in `seen`, which is `None` when there is no screen.
    pub fn follow(&self, seen: Option<&[Seen]>) -> AppResult<()> {
        self.keep_default()?;
        self.change(|state, choice, default| {
            let default = default()?;
            let now = found(self.store, self.current, state, &default)?;
            state.follow(self.current, &default);
            *choice = None;
            let Some(seen) = seen else {
                return Ok(());
            };
            let next = Current { choice: None, ..self.current.clone() };
            check_seen(&now, &found(self.store, &next, state, &default)?, seen)
        })
    }

    /// The default changed after the person customized the project: they follow it, or keep what they have until
    /// it changes again. `digest` is the one of the default that they saw. Without an update to answer, nothing
    /// changes.
    pub fn answer_update(&self, digest: &str, accept: bool) -> AppResult<()> {
        let check = |set: &DefaultSet| match set.digest() == digest {
            true => Ok(()),
            false => Err(invalid(DEFAULT_CHANGED)),
        };
        if accept {
            // As in `keep_default`, but a refusal leaves a damaged one as it is.
            self.store.update_default(&self.current.default_key, |set| check(set))?;
        }
        self.change(|state, choice, default| {
            let default = default()?;
            check(&default)?;
            if !state.has_update(self.current, &default) {
                return Ok(());
            }
            if accept {
                state.follow(self.current, &default);
                *choice = None;
            } else {
                state.see(self.current, &default);
            }
            Ok(())
        })
    }

    /// Approves, in the default of `scope`, the version of `key` that this app brings. Only what was on stays
    /// on: the person did not see what the new version adds.
    pub fn accept_builtin(&self, scope: &Scope, key: &str) -> AppResult<()> {
        let default = match scope {
            Scope::Default(default) => default,
            Scope::Project(_) => &self.current.default_key,
        };
        let change = |set: &mut DefaultSet| {
            let new = builtin_approvals(default)?.remove(key);
            let mut new = new.ok_or_else(|| invalid(GONE))?;
            let known = set.packages.get(key);
            check_source(known, &new)?;
            new.on.retain(|id| known.is_some_and(|it| it.on.contains(id)));
            new.keys = self.carried(key, known, &new);
            set.packages.insert(key.into(), new);
            Ok(())
        };
        self.store.update_default(default, change).map(drop)
    }

    /// Saved because another version of the app can bring another one, which nobody approved.
    fn keep_default(&self) -> AppResult<()> {
        let key = &self.current.default_key;
        self.store.update_default(key, |_| Ok(())).map(drop)
    }

    /// Turns only `ids` on or off: another item that waits for a review still does. `digest` is the one of the
    /// content that the person saw.
    pub fn set_items(
        &self,
        scope: &Scope,
        key: &str,
        digest: &str,
        ids: &[String],
        is_on: bool,
    ) -> AppResult<()> {
        // The items that are on after it, and the ones that wait.
        let next = |found: &[Found]| {
            let it = found.iter().find(|it| it.key == key);
            let it = it.ok_or_else(|| invalid(GONE))?;
            if it.files.is_none() {
                return Err(invalid(REVIEW));
            }
            if it.digest() != digest || !ids.iter().all(|id| it.states.contains_key(id)) {
                return Err(invalid("Este pacote mudou. Confira o conteúdo de novo."));
            }
            let in_state = |state: ItemState| {
                let items = it.states.iter().filter(move |(_, it)| **it == state);
                items.map(|(id, _)| id).filter(|id| !ids.contains(id)).cloned()
            };
            let mut on: BTreeSet<_> = in_state(ItemState::On).collect();
            if is_on {
                on.extend(ids.iter().cloned());
            }
            Ok((on, in_state(ItemState::Review).collect::<BTreeSet<_>>()))
        };
        match scope {
            Scope::Default(default) => {
                let change = |set: &mut DefaultSet| {
                    let found = read(self.store, true, None, &set.packages);
                    let (on, _) = next(&found)?;
                    let taken = turn_on(&found, key, &on)?;
                    for (key, id) in taken {
                        if let Some(other) = set.packages.get_mut(&key) {
                            other.on.remove(&id);
                        }
                    }
                    if let Some(approval) = set.packages.get_mut(key) {
                        approval.on = on;
                    }
                    Ok(())
                };
                self.store.update_default(default, change).map(drop)
            }
            Scope::Project(_) => self.change(|state, choice, default| {
                self.current.check_connected(state)?;
                let choice = self.customize(state, choice, default)?;
                let own = state.packages.entry(self.current.profile.clone());
                let own = own.or_default();
                let found = read(self.store, true, Some(choice), own);
                let (on, waiting) = next(&found)?;
                use_only(&found, choice, own, key, on, &waiting)
            }),
        }
    }

    pub fn remove(&self, scope: &Scope, key: &str) -> AppResult<()> {
        let missing = || invalid(GONE);
        match scope {
            Scope::Default(default) => {
                let change = |set: &mut DefaultSet| {
                    if set.packages.get(key).is_some_and(is_builtin) {
                        // Nothing else offers it, so it could not come back.
                        return Err(invalid(
                            "Este plugin acompanha o Braid. Para não usá-lo, desligue os itens dele.",
                        ));
                    }
                    set.packages.remove(key).map(drop).ok_or_else(missing)
                };
                self.store.update_default(default, change).map(drop)
            }
            Scope::Project(_) => self.change(|state, choice, default| {
                self.current.check_connected(state)?;
                let choice = self.customize(state, choice, default)?;
                let own = state.packages.get_mut(&self.current.profile);
                let approval = own.and_then(|own| own.remove(key));
                let named = choice.packages.remove(key);
                (approval.is_some() || named.is_some())
                    .then_some(())
                    .ok_or_else(missing)
            }),
        }
    }

    /// The person reviewed `key`, whose files are saved, and `approval.on` is what they turned on. The same
    /// content keeps what was already on. A project also uses it from now on, in the same change, so that a
    /// failure does not leave approved what the person saw refused.
    pub fn approve(&self, scope: &Scope, key: &str, mut approval: Approval) -> AppResult<()> {
        if let Scope::Default(default) = scope {
            let change = |set: &mut DefaultSet| {
                let known = set.packages.get(key);
                check_source(known, &approval)?;
                approval.keys = self.carried(key, known, &approval);
                put(&mut set.packages, key.into(), approval);
                Ok(())
            };
            return self.store.update_default(default, change).map(drop);
        }
        self.change(|state, choice, default| {
            let current = self.current;
            current.check_connected(state)?;
            let offered = self.offered(state, choice, default)?;
            state.check_source(&offered, key, &approval)?;
            let choice = self.customize(state, choice, default)?;
            let own = state.packages.entry(current.profile.clone()).or_default();
            let mut before = BTreeMap::new();
            if own.get(key).is_some_and(|it| it.digest == approval.digest) {
                let found = read(self.store, true, Some(choice), own);
                before = found.into_iter().find(|it| it.key == key).map(|it| it.states).unwrap_or_default();
                let on = before.iter().filter(|(_, state)| **state == ItemState::On);
                approval.on.extend(on.map(|(id, _)| id.clone()));
            }
            let on = approval.on.clone();
            approval.keys = self.carried(key, own.get(key), &approval);
            own.insert(key.into(), approval);
            // Not on yet, so it takes the name of a server from the others, as when the person turns it on.
            let named = choice.packages.remove(key);
            let found = read(self.store, true, Some(choice), own);
            // What the choice wants and the person left out still waits. A new package has nothing to wait for.
            let items = found.iter().filter(|it| it.key == key).flat_map(|it| &it.package.items);
            let waiting = items.map(|item| item.id.clone()).filter(|id| {
                let is_wanted = named.as_ref().is_some_and(|off| !off.contains(id));
                is_wanted && before.get(id) != Some(&ItemState::Off)
            });
            let waiting = waiting.collect();
            use_only(&found, choice, own, key, on, &waiting)
        })
    }

    /// The keys of `old` that `new`, whose files are saved, can have in its place. Read from what is approved now, and
    /// not from the review, because a key can be given while the person reads it.
    fn carried(&self, key: &str, old: Option<&Approval>, new: &Approval) -> SavedKeys {
        let Some(old) = old.filter(|old| !old.keys.is_empty()) else {
            return SavedKeys::new();
        };
        let load = |approval| load(self.store, key, approval).filter(|_| old.digest != new.digest);
        let changes = load(new).zip(load(old)).map(|(new, before)| {
            let changes = changed((&new.0, &Index::new(&new.1)), (&before.0, &Index::new(&before.1)), &old.on);
            (new.0, changes)
        });
        kept_keys(old, &new.digest, changes.as_ref().map(|(new, changes)| (new, changes)))
    }

    /// The person reviewed the package `key`, and `plugin.on` is everything that they left on: the rest is off,
    /// even if it was on before. `before` is the digest that was approved here when the review was done, because
    /// what it says that changed is only true for that one.
    pub fn install(
        &self,
        scope: &Scope,
        key: &str,
        mut plugin: Approval,
        files: &[PackageFile],
        before: Option<&str>,
    ) -> AppResult<()> {
        let check_before = |known: Option<&Approval>| match known.map(|it| &*it.digest) == before {
            true => Ok(()),
            false => Err(invalid("O que estava aprovado mudou depois desta revisão. Revise de novo.")),
        };
        // Copying keys may release the writer lock before the approval is saved.
        let _hold = self.store.hold(std::iter::once(plugin.digest.as_str()))?;
        let (on, digest) = (plugin.on.clone(), plugin.digest.clone());
        // Only now, so that a review that nobody approved leaves nothing behind.
        let save = || match self.store.save_files(files)? == digest {
            true => Ok(()),
            false => Err(invalid(REVIEW)),
        };
        // Nothing is on until the names of its servers are taken from the others.
        let off = |plugin: &Approval| Approval { on: BTreeSet::new(), ..plugin.clone() };
        if let Scope::Default(default) = scope {
            let change = |set: &mut DefaultSet| {
                check_origin([(DEFAULT, &set.packages)], key, &plugin)?;
                check_before(set.packages.get(key))?;
                save()?;
                plugin.keys = self.carried(key, set.packages.get(key), &plugin);
                set.packages.insert(key.into(), off(&plugin));
                let found = read(self.store, true, None, &set.packages);
                for (key, id) in turn_on(&found, key, &on)? {
                    if let Some(other) = set.packages.get_mut(&key) {
                        other.on.remove(&id);
                    }
                }
                set.packages.insert(key.into(), plugin);
                Ok(())
            };
            return self.store.update_default(default, change).map(drop);
        }
        self.change(|state, choice, default| {
            let current = self.current;
            current.check_connected(state)?;
            let offered = self.offered(state, choice, default)?;
            state.check_origin(current, &offered, key, &plugin)?;
            let approved = approvals(current, state, default)?;
            check_before(approved.get(key))?;
            save()?;
            plugin.keys = self.carried(key, approved.get(key), &plugin);
            let choice = self.customize(state, choice, default)?;
            let own = state.packages.entry(current.profile.clone()).or_default();
            own.insert(key.into(), off(&plugin));
            choice.packages.remove(key);
            let found = read(self.store, true, Some(choice), own);
            use_only(&found, choice, own, key, on, &BTreeSet::new())
        })
    }

    /// Saves the key of a server in the vault, or removes it with an empty `value`. It belongs to the approval of
    /// `scope`: a project never writes a key of its default, which would also reach the other projects.
    pub fn set_key(&self, scope: &Scope, asked: &AskedKey, value: &str) -> AppResult<()> {
        if asked.package == "repository" {
            let changed = || invalid("O MCP do repositório mudou ou não está incluído. Confira o conteúdo de novo.");
            let Scope::Project(repo) = scope else { return Err(changed()) };
            let state = self.store.project(repo)?;
            if state.repository.get(&asked.server) != Some(&asked.digest) {
                return Err(changed());
            }
            let profile = &self.current.profile;
            let names = state.repository_keys.get(profile).and_then(|items| items.get(&asked.server));
            let scope = KeyScope::Project { repo: repo.clone(), profile: profile.clone() };
            return self.save_key(scope, asked, names, value, || {
                let spec = repository::reviewed_server(repo, &asked.server, &asked.digest).ok_or_else(changed)?;
                if let Some(reason) = pin::repository_key_refusal(&spec) {
                    return Err(invalid(reason));
                }
                Ok(spec)
            });
        }
        let (scope, approval) = match scope {
            Scope::Default(default) => {
                let approval = self.store.default_set(default)?.packages.remove(&asked.package);
                (KeyScope::Default(default.clone()), approval)
            }
            Scope::Project(repo) => {
                let state = self.store.project(repo)?;
                self.current.check_connected(&state)?;
                let default = || self.store.default_set(&self.current.default_key);
                let approval = approvals(self.current, &state, default)?.remove(&asked.package);
                let of = self.current.key_scope(&state, &asked.package)?;
                if approval.is_some() && matches!(of, KeyScope::Default(_)) {
                    return Err(invalid(format!(
                        "Este pacote vem do padrão do {}. Informe a chave em Configurações: ela vale para os projetos que usam esse padrão.",
                        self.current.system
                    )));
                }
                (of, approval)
            }
        };
        let approval = approval.ok_or_else(|| invalid(GONE))?;
        if approval.digest != asked.digest {
            return Err(invalid("Este pacote mudou. Confira o conteúdo de novo."));
        }
        let names = approval.keys.get(&asked.server);
        self.save_key(scope, asked, names, value, || {
            let (package, _) = load(self.store, &asked.package, &approval).ok_or_else(|| invalid(REVIEW))?;
            match package.items.into_iter().find(|item| item.id == asked.server).map(|item| item.content) {
                Some(Content::Mcp(spec)) => Ok(spec),
                _ => Err(invalid("Este item não é um MCP do pacote.")),
            }
        })
    }

    fn save_key(
        &self,
        scope: KeyScope,
        asked: &AskedKey,
        names: Option<&BTreeSet<String>>,
        value: &str,
        server: impl FnOnce() -> AppResult<McpSpec>,
    ) -> AppResult<()> {
        let is_saved = names.is_some_and(|names| names.contains(&asked.variable));
        let key = KeyRef {
            scope,
            package: asked.package.clone(),
            digest: asked.digest.clone(),
            server: asked.server.clone(),
            variable: asked.variable.clone(),
        };
        let vault = self.store.vault();
        if value.is_empty() {
            // Also when the files of the package were lost. The vault goes first: a key that it did not remove
            // still has its name here, and the person can try again.
            if is_saved {
                vault.remove(&key.id(&self.store.tasks()))?;
                // The one of macOS does not tell when it could not.
                if vault.get(&key.id(&self.store.tasks()))?.is_some() {
                    return Err(invalid("O cofre de senhas do sistema não removeu a chave. Tente de novo."));
                }
                self.store.note_key(&key, false)?;
            }
            return Ok(());
        }
        check_value(value)?;
        let spec = &server()?;
        if !asked_variables(spec).contains(&*asked.variable) {
            return Err(invalid("Este MCP não pede essa variável."));
        }
        if let Some(reason) = pin::key_refusal(spec) {
            return Err(invalid(reason));
        }
        if !takes_value(spec, &asked.variable, value) {
            return Err(invalid(CITES));
        }
        vault.set(&key.id(&self.store.tasks()), value)?;
        // Also when it had a name, because the package can be gone by now. Then nobody would find the value later.
        self.store.note_key(&key, true).inspect_err(|_| self.store.remove_unnamed(&key))
    }

    pub fn set_braid(&self, scope: &Scope, enabled: bool) -> AppResult<()> {
        match scope {
            Scope::Default(key) => {
                let change = |set: &mut DefaultSet| {
                    set.braid = enabled;
                    Ok(())
                };
                self.store.update_default(key, change).map(drop)
            }
            Scope::Project(_) => self.change(|state, _, _| {
                state.braid = Some(enabled);
                Ok(())
            }),
        }
    }

    /// `hash` is the one that the person saw.
    pub fn set_repository_item(&self, id: &str, hash: &str, include: bool) -> AppResult<()> {
        let items = repository::scan(self.current.opened()?);
        let item = items.iter().find(|item| item.id == id);
        if !include {
            return self.change(|state, _, _| {
                state.repository.remove(id);
                if let Some(copy) = item.and_then(|item| item.copy.as_ref()) {
                    state.repository.remove(copy);
                }
                Ok(())
            });
        }
        let changed = "Este item mudou no repositório. Confira o conteúdo de novo.";
        let item = item.ok_or_else(|| invalid(changed))?;
        if let Some(reason) = &item.blocked {
            return Err(invalid(format!("Este item não pode ser incluído. {reason}")));
        }
        if item.hash != hash {
            return Err(invalid(changed));
        }
        // Two folders can have different skills with one name, and an agent would get only one of them.
        let others = items.iter().filter(|other| {
            other.kind == item.kind && other.kind == repository::Found::Skill && other.id != item.id
        });
        let others = others.filter(|other| fold(&other.name) == fold(&item.name));
        let mut replaced: Vec<_> = others.map(|other| other.id.clone()).collect();
        replaced.extend(item.copy.clone());
        self.change(|state, _, _| {
            for id in replaced {
                state.repository.remove(&id);
            }
            state.repository.insert(item.id.clone(), item.hash.clone());
            Ok(())
        })
    }
}

/// Checks what the person turned on in a package. Answers the servers of the others that give their name to it.
fn turn_on(found: &[Found], key: &str, on: &BTreeSet<String>) -> AppResult<Vec<(String, String)>> {
    let package = found.iter().find(|it| it.key == key);
    let package = package.ok_or_else(|| invalid(GONE))?;
    let items = &package.package.items;
    let new = items.iter().filter(|item| {
        item.kind == ItemKind::Mcp && on.contains(&item.id) && package.state(&item.id) != ItemState::On
    });
    let new: BTreeSet<_> = new.map(|item| &item.name).collect();
    let others = found.iter().filter(|it| it.key != key);
    let same = others.flat_map(|it| {
        let items = it.package.items.iter();
        let items = items.filter(|item| item.kind == ItemKind::Mcp && new.contains(&item.name));
        items.map(|item| (it.key.clone(), item.id.clone()))
    });
    Ok(same.collect())
}

/// Leaves only `on` of a package on, in the choice and in the approval. The choice names the others as off,
/// except the ones in `waiting`.
fn use_only(
    found: &[Found],
    choice: &mut Choice,
    own: &mut BTreeMap<String, Approval>,
    key: &str,
    on: BTreeSet<String>,
    waiting: &BTreeSet<String>,
) -> AppResult<()> {
    for (key, id) in turn_on(found, key, &on)? {
        if let Some(other) = own.get_mut(&key) {
            other.on.remove(&id);
        }
        // A package that the choice does not name is already off.
        if let Some(off) = choice.packages.get_mut(&key).filter(|off| !off.contains(&id)) {
            off.push(id);
        }
    }
    let items = found.iter().find(|it| it.key == key);
    let items = items.into_iter().flat_map(|it| &it.package.items);
    let off = items.filter(|item| !on.contains(&item.id) && !waiting.contains(&item.id));
    let off = off.map(|item| item.id.clone()).collect();
    choice.packages.insert(key.into(), off);
    if let Some(approval) = own.get_mut(key) {
        approval.on = on;
    }
    Ok(())
}

fn without(mut approval: Approval, off: &[String]) -> Approval {
    approval.on.retain(|id| !off.contains(id));
    approval
}

/// The same content keeps on what was on in it.
fn put(packages: &mut BTreeMap<String, Approval>, key: String, mut approval: Approval) {
    if let Some(known) = packages.get(&key).filter(|it| it.digest == approval.digest) {
        approval.on.extend(known.on.iter().cloned());
    }
    packages.insert(key, approval);
}

fn check_source<'a>(
    known: impl IntoIterator<Item = &'a Approval>,
    approval: &Approval,
) -> AppResult<()> {
    let is_other = |it: &Approval| it.source != approval.source || it.by_hand.is_some() != approval.by_hand.is_some();
    if known.into_iter().any(is_other) {
        return Err(invalid("Já existe um recurso com este nome aprovado por outra fonte."));
    }
    Ok(())
}

/// Skills call their plugin by its name, so in one place it has to be of one plugin. `place` completes the message.
fn check_origin<'a>(
    places: impl IntoIterator<Item = (&'a str, &'a BTreeMap<String, Approval>)>,
    key: &str,
    plugin: &Approval,
) -> AppResult<()> {
    for (place, known) in places {
        // macOS takes names that differ only in case for the same one.
        let same = known.iter().find(|(known, _)| fold(known) == fold(key));
        let Some((known, approval)) = same else {
            continue;
        };
        if known != key || !is_same_origin(approval, plugin) {
            let name = shown(known.split_once(':').map_or(&**known, |(_, name)| name));
            let kind = kind(key).unwrap_or(PackageKind::Plugin);
            let start = kind.told("uma skill", "um {}");
            let end = kind.told("Remova-a antes de instalar esta.", "Remova-o antes de instalar este.");
            return Err(invalid(format!("Já existe {start} “{name}” de outra origem {place}. {end}")));
        }
    }
    Ok(())
}

/// The same entry of the same marketplace, or the same thing added by hand.
pub(super) fn is_same_origin(one: &Approval, other: &Approval) -> bool {
    let entry = |it: &Approval| it.listed.as_ref().map(|listed| listed.entry.clone());
    by_hand::is_same(one, other) || (one.source == other.source && entry(one).is_some() && entry(one) == entry(other))
}

/// A project that the app has just created follows its default, whatever was approved for another one that had
/// the same path. A failure must not lose the project: it can still be connected later.
pub(crate) fn connect_created(store: &PluginStore, workspace: WorkspaceState) -> WorkspaceState {
    let current = Current::of(&workspace);
    let workspace = Mutex::new(workspace);
    let place = Place {
        workspace: &workspace,
        store,
        current: &current,
    };
    let _ = place.follow(None);
    workspace.into_inner()
}

/// Before the first connection, so that the default does not change the project after it.
pub(crate) fn keep_braid(store: &PluginStore, current: &Current) -> AppResult<()> {
    let repo = current.opened()?;
    if store.project(repo)?.braid.is_some() {
        return Ok(());
    }
    let braid = store.default_set(&current.default_key)?.braid;
    let change = |state: &mut ProjectState| {
        state.braid.get_or_insert(braid);
        Ok(())
    };
    store.update_project(repo, change).map(drop)
}

/// It came with the app, in this version or in an earlier one.
pub(super) fn is_builtin(approval: &Approval) -> bool {
    approval.source == super::store::BUILTIN
}

impl ProjectState {
    fn start(&mut self, current: &Current, default: &DefaultSet) {
        self.connected.insert(current.connection());
        self.braid.get_or_insert(default.braid);
    }

    /// What connecting does here. The screen also uses it, to list what would be turned on before the person
    /// agrees.
    pub(super) fn accept(&mut self, current: &Current, default: &DefaultSet) {
        if is_customized(current, self) && self.seen(current).is_none() {
            // It was customized with the default of another Design System. What was refused in this one stays.
            self.see(current, default);
        }
        self.start(current, default);
        let is_new = !is_customized(current, self);
        let Some(choice) = current.choice.as_ref().filter(|_| is_new) else {
            return;
        };
        let own = self.packages.entry(current.profile.clone()).or_default();
        for (key, approval) in default.packages.clone() {
            if let Some(off) = choice.packages.get(&key) {
                own.entry(key).or_insert(without(approval, off));
            }
        }
        self.see(current, default);
        self.customized.insert(current.profile.clone());
    }

    /// The person customized this profile, and its default is no longer the one that they saw.
    pub(super) fn has_update(&self, current: &Current, default: &DefaultSet) -> bool {
        is_connected(current, self)
            && is_customized(current, self)
            && self.seen(current).is_some_and(|seen| *seen != default.digest())
    }

    /// Goes back to the default in the active profile, which is then customized in none of its defaults.
    fn follow(&mut self, current: &Current, default: &DefaultSet) {
        self.start(current, default);
        self.packages.remove(&current.profile);
        self.seen_defaults.remove(&current.profile);
        self.customized.remove(&current.profile);
    }

    /// A name means one thing in the whole project, and not only in this profile.
    fn check_source(
        &self,
        default: &BTreeMap<String, Approval>,
        key: &str,
        approval: &Approval,
    ) -> AppResult<()> {
        let all = std::iter::once(default).chain(self.packages.values());
        check_source(all.filter_map(|it| it.get(key)), approval)
    }

    /// As `check_source`, for a plugin.
    fn check_origin(
        &self,
        current: &Current,
        default: &BTreeMap<String, Approval>,
        key: &str,
        plugin: &Approval,
    ) -> AppResult<()> {
        let own = self.packages.iter().map(|(profile, packages)| match *profile == current.profile {
            true => ("neste projeto", packages),
            false => ("em outro Design System deste projeto", packages),
        });
        check_origin(own.chain([(DEFAULT, default)]), key, plugin)
    }

    fn seen(&self, current: &Current) -> Option<&String> {
        self.seen_defaults.get(&current.profile)?.get(&current.default_key)
    }

    fn see(&mut self, current: &Current, default: &DefaultSet) {
        let seen = self.seen_defaults.entry(current.profile.clone()).or_default();
        seen.insert(current.default_key.clone(), default.digest());
    }
}

#[cfg(test)]
mod tests {
    use super::super::commands::tests::*;
    use super::*;
    use crate::acp::client::SENT_BRAID;
    use crate::acp::turn::Mode;
    use crate::design_systems::{DesignSystemStore, PROFILES_FILE};
    use serde_json::{json, Value};

    #[tokio::test]
    async fn another_copy_cannot_overwrite_a_newer_project_choice() {
        let screen = Screen::new();
        screen.connect().await;
        screen.in_project(TEAM, &plugin("team", &["lint"], json!({})), &["skill:lint"]);
        let mut newer = screen.state.workspace.lock().design_systems.clone();
        for profile in ["shadcn-ui", "shadcn-base-ui"] {
            newer.set_active(profile).unwrap();
            newer.active_mut().agent_toolkit = Some(Choice::default());
            newer.save_to_path(&screen.repo).unwrap();
            assert!(screen.set(TEAM, &["skill:lint"]).await.is_err(), "{profile}");
            let saved = DesignSystemStore::load_from_path(&screen.repo).unwrap().unwrap();
            assert_eq!(saved.active().agent_toolkit, Some(Choice::default()));
            newer.active_mut().agent_toolkit = None;
        }
    }

    /// The file is replaced as a whole, so a profile that this copy never read would be lost.
    #[tokio::test]
    async fn another_copy_never_loses_what_it_did_with_the_profiles() {
        type Change = fn(&mut DesignSystemStore);
        let changes: [(&str, Change); 3] = [
            ("created", |store| {
                let mut third = store.profiles[1].clone();
                (third.id, third.name, third.is_builtin, third.agent_toolkit) = ("third".into(), "Third".into(), false, None);
                store.profiles.push(third);
            }),
            ("edited", |store| store.profiles[1].description = "Newer".into()),
            ("deleted", |store| drop(store.profiles.pop())),
        ];
        for (case, change) in changes {
            let screen = Screen::new();
            screen.connect().await;
            screen.in_project(TEAM, &plugin("team", &["lint"], json!({})), &["skill:lint"]);
            screen.set(TEAM, &[]).await.unwrap();
            let file = screen.repo.join(PROFILES_FILE);
            let mut newer = screen.state.workspace.lock().design_systems.clone();
            change(&mut newer);
            newer.save_to_path(&screen.repo).unwrap();
            let before = (std::fs::read(&file).unwrap(), json!(screen.saved()), screen.choice());
            let refused = screen.set(TEAM, &["skill:lint"]).await.unwrap_err();
            assert!(refused.contains("mudaram no disco"), "{case}: {refused}");
            let after = (std::fs::read(&file).unwrap(), json!(screen.saved()), screen.choice());
            assert!(before == after, "{case}");
        }
    }

    #[tokio::test]
    async fn an_approval_never_turns_on_items_of_another_version() {
        let screen = Screen::new();
        screen.connect().await;
        // What was approved is `lint`. The files of the approval also have another skill.
        screen.in_project(TEAM, &plugin("team", &["lint", "added"], json!({})), &["skill:lint"]);
        let setup = screen.get().await;
        assert_eq!(state_of(&setup, "plugin:team/skill:added"), "off");
        // The repository does not list it as off, which is not an approval.
        screen.set(TEAM, &["skill:lint"]).await.unwrap();
        list_nothing_off(&screen);
        let setup = screen.get().await;
        assert_eq!(state_of(&setup, "plugin:team/skill:lint"), "on");
        assert_eq!(state_of(&setup, "plugin:team/skill:added"), "review");
        assert_eq!(screen.left().await["plugin:team/skill:added"], "Precisa de revisão");
        let sent = without_digits(&screen.sent().await);
        assert!(sent.contains(&"plugin:team/skill:lint".into()) && !sent.contains(&"plugin:team/skill:added".into()));
    }

    /// Nobody can approve what they did not see, even with the same names.
    #[tokio::test]
    async fn a_change_is_only_for_the_content_that_was_seen() {
        let screen = Screen::new();
        let version = |text: &str| {
            let mut files = plugin("team", &["lint", "test"], json!({}));
            files.push(file("scripts/check.sh", text));
            files
        };
        let digest = |setup: &Value| text(&package(setup, TEAM)["digest"]);
        screen.in_default(TEAM, &version("one"), &["skill:lint"]);
        let seen = |setup: &Value| -> Vec<Seen> { serde_json::from_value(setup["connects"].clone()).unwrap() };
        let one = seen(&screen.get().await);
        // Another project approved other files, with the same items.
        screen.in_default(TEAM, &version("two"), &["skill:lint"]);
        let old = one.clone();
        let refused = screen.change(move |place, _| place.connect(&old)).await.unwrap_err();
        assert!(refused.contains("mudou"), "{refused}");
        assert!(screen.saved().connected.is_empty());
        // Or turned another one on.
        let two = seen(&screen.get().await);
        screen.in_default(TEAM, &version("two"), &["skill:lint", "skill:test"]);
        assert!(screen.change(move |place, _| place.connect(&two)).await.is_err());
        // Less than what was seen is not a surprise.
        let all = seen(&screen.get().await);
        screen.in_default(TEAM, &version("two"), &["skill:lint"]);
        let setup = screen.change(move |place, _| place.connect(&all)).await.unwrap();
        assert_eq!(state_of(&setup, "plugin:team/skill:test"), "off");

        let old = digest(&setup);
        screen.in_default(TEAM, &version("three"), &["skill:lint"]);
        let before = (json!(screen.saved()), tree(&screen.repo));
        let ids = || ["skill:test".to_owned()];
        let late = old.clone();
        let refused = screen.change(move |place, scope| place.set_items(scope, TEAM, &late, &ids(), true)).await.unwrap_err();
        assert!(refused.contains("Este pacote mudou"), "{refused}");
        assert!(before == (json!(screen.saved()), tree(&screen.repo)));
        let default = Scope::Default("shadcn".into());
        assert!(screen.change(move |place, _| place.set_items(&default, TEAM, &old, &ids(), true)).await.is_err());
        let setup = screen.turn(TEAM, &["skill:test"], true).await.unwrap();
        assert_eq!(state_of(&setup, "plugin:team/skill:test"), "on");

        // Going back turns on what the default has now, and that is what the person has to see.
        let seen = screen.default_on().await;
        screen.in_default(TEAM, &version("four"), &["skill:lint"]);
        let refused = screen.follow_as("shadcn-ui".into(), seen).await.unwrap_err();
        assert!(refused.contains("mudou"), "{refused}");
        assert!(screen.choice().is_some());
        assert_eq!(screen.follow().await.unwrap()["customized"], false);
    }

    /// The team reads the choice too, and an item that nobody looked at is not a decision.
    #[tokio::test]
    async fn a_change_leaves_what_waits_for_a_review_as_it_is() {
        let screen = Screen::new();
        let files = plugin("team", &["lint", "test", "ship"], json!({ "docs": { "command": "docs" } }));
        let all = ["mcp:docs", "skill:lint", "skill:ship", "skill:test"];
        screen.connect().await;
        screen.in_project(TEAM, &files, &["skill:lint", "mcp:docs"]);
        let off = |ids: &[&str]| ids.iter().map(|id| id.to_string()).collect::<Vec<_>>();
        let named = |screen: &Screen| screen.choice().unwrap().packages[TEAM].clone();
        let approved = |screen: &Screen| screen.saved().packages["shadcn-ui"][TEAM].on.clone();
        screen.turn(TEAM, &["skill:ship"], false).await.unwrap();
        assert_eq!(named(&screen), off(&["skill:ship", "skill:test"]));
        // The team wants `test`.
        let team = |ids: &[&str]| {
            let list = off(ids);
            edit(&screen, |choice| drop(choice.as_mut().unwrap().packages.insert(TEAM.into(), list)));
        };
        team(&["skill:ship"]);
        for (item, on, listed) in [("skill:lint", false, &["skill:lint", "skill:ship"][..]), ("skill:lint", true, &["skill:ship"])] {
            let setup = screen.turn(TEAM, &[item], on).await.unwrap();
            assert_eq!(state_of(&setup, "plugin:team/skill:test"), "review");
            assert_eq!(named(&screen), off(listed));
            assert!(!approved(&screen).contains("skill:test"));
        }
        let saved = DesignSystemStore::load_from_path(&screen.repo).unwrap().unwrap();
        assert_eq!(saved.active().agent_toolkit.as_ref().unwrap().packages[TEAM], off(&["skill:ship"]));
        // Declining it is a decision only about it.
        let setup = screen.turn(TEAM, &["skill:test"], false).await.unwrap();
        assert_eq!(state_of(&setup, "plugin:team/skill:test"), "off");
        assert_eq!(state_of(&setup, "plugin:team/skill:lint"), "on");
        assert_eq!(named(&screen), off(&["skill:ship", "skill:test"]));
        team(&["skill:ship"]);

        // Another server takes the name. That one is off, because only one can have it.
        screen.in_project("plugin:other", &plugin("other", &[], json!({ "docs": { "command": "docs" } })), &[]);
        let setup = screen.turn("plugin:other", &["mcp:docs"], true).await.unwrap();
        assert_eq!(named(&screen), off(&["skill:ship", "mcp:docs"]));
        assert!(approved(&screen) == ids(&["skill:lint"]));
        assert_eq!(state_of(&setup, "plugin:team/skill:test"), "review");

        // The same content approved again, with one more item.
        let approval = screen.approval(&files, &["skill:ship"]);
        let setup = screen.change(|place, scope| place.approve(scope, TEAM, approval)).await.unwrap();
        assert_eq!(state_of(&setup, "plugin:team/skill:test"), "review");
        assert_eq!(named(&screen), off(&["mcp:docs"]));
        assert!(approved(&screen) == ids(&["skill:lint", "skill:ship"]));

        // Without the choice, what is not approved waits, and still does after the next change.
        edit(&screen, |choice| *choice = None);
        let setup = screen.turn(TEAM, &["skill:lint"], false).await.unwrap();
        assert_eq!(named(&screen), off(&["skill:lint"]));
        for id in ["mcp:docs", "skill:test"] {
            assert_eq!(state_of(&setup, &format!("{TEAM}/{id}")), "review");
        }
        // The switch of the whole plugin is about every item.
        screen.turn(TEAM, &all, false).await.unwrap();
        assert_eq!(BTreeSet::from_iter(named(&screen)), ids(&all));
        assert!(approved(&screen).is_empty());
        team(&["skill:ship"]);
        screen.turn(TEAM, &all, true).await.unwrap();
        assert!(named(&screen).is_empty() && approved(&screen) == ids(&all));
    }

    /// A package that the choice names for the first time here, or in another version.
    #[tokio::test]
    async fn approving_keeps_what_the_choice_has_off_and_reviews_the_rest() {
        let screen = Screen::new();
        screen.connect().await;
        let files = plugin("team", &["lint", "test", "ship"], json!({}));
        let approval = |on: &[&str]| screen.approval(&files, on);
        // Nobody chose anything yet, so what was left out is off.
        let first = approval(&["skill:lint"]);
        let setup = screen.change(|place, scope| place.approve(scope, TEAM, first)).await.unwrap();
        assert_eq!(state_of(&setup, "plugin:team/skill:test"), "off");
        screen.change(|place, scope| place.remove(scope, TEAM)).await.unwrap();
        edit(&screen, |choice| drop(choice.as_mut().unwrap().packages.insert(TEAM.into(), vec!["skill:ship".into()])));
        let second = approval(&["skill:lint"]);
        let setup = screen.change(|place, scope| place.approve(scope, TEAM, second)).await.unwrap();
        let states = ["lint", "ship", "test"].map(|name| state_of(&setup, &format!("plugin:team/skill:{name}")));
        assert_eq!(states, ["on", "off", "review"]);
    }

    /// Approvals without a choice count together with the ones of the default.
    #[tokio::test]
    async fn the_first_change_loses_no_approval_of_the_project() {
        let screen = Screen::new();
        screen.connect().await;
        screen.in_project(TEAM, &plugin("team", &["lint", "test"], json!({})), &["skill:lint"]);
        assert_eq!(state_of(&screen.get().await, "plugin:team/skill:lint"), "on");
        screen.set(PLUGIN, &[]).await.unwrap();
        let setup = screen.get().await;
        assert_eq!(setup["customized"], true);
        assert_eq!(state_of(&setup, "plugin:team/skill:lint"), "on");
        assert_eq!(state_of(&setup, "plugin:team/skill:test"), "off");
        // Another person takes it out of the choice: it is off, and still there.
        edit(&screen, |choice| {
            choice.as_mut().unwrap().packages.remove(TEAM).unwrap();
        });
        assert_eq!(state_of(&screen.get().await, "plugin:team/skill:lint"), "off");
        let setup = screen.set(TEAM, &["skill:lint"]).await.unwrap();
        assert_eq!(state_of(&setup, "plugin:team/skill:lint"), "on");
    }

    #[tokio::test]
    async fn another_design_system_starts_unsent_in_a_connected_project() {
        let screen = Screen::new();
        screen.connect().await;
        screen.activate("minha-marca");
        let change = |set: &mut super::super::store::DefaultSet| {
            set.packages.insert(TEAM.into(), screen.approval(&plugin("team", &["lint"], json!({})), &["skill:lint"]));
            Ok(())
        };
        screen.store.update_default("minha-marca", change).unwrap();
        let setup = screen.get().await;
        assert_eq!((&setup["connected"], &setup["defaultKey"]), (&json!(false), &json!("minha-marca")));
        assert_eq!(states(&setup), [("plugin:team/skill:lint".to_owned(), "unsent".to_owned())].into());
        assert_eq!(screen.sent().await, [SENT_BRAID]);
        let setup = screen.connect().await;
        assert_eq!(state_of(&setup, "plugin:team/skill:lint"), "on");
        assert_eq!(screen.saved().connected, connections(&["minha-marca", "shadcn-ui"]));
        // Its name comes from the repository.
        screen.state.workspace.lock().design_systems.active_mut().name = "Marca\n\u{202e}da equipe".into();
        assert_eq!(screen.get().await["designSystem"], "Marca da equipe");
    }

    /// The id of the active profile and what its default is come from the repository.
    #[tokio::test]
    async fn a_pull_cannot_connect_a_profile_that_nobody_connected() {
        type Pull = fn(&mut DesignSystemStore);
        let pulls: [(&str, Pull); 4] = [
            ("renamed", |all| {
                let ds = all.active_mut();
                (ds.id, ds.agent_toolkit) = ("renamed".into(), None);
                all.active_id = "renamed".into();
            }),
            ("another profile with the same default", |all| {
                all.set_active("shadcn-base-ui").unwrap();
            }),
            ("another default", |all| all.active_mut().spec = "local-custom".into()),
            // Both the profile and the default are connected, but not one to the other.
            ("the default of another profile", |all| {
                all.set_active("minha-marca").unwrap();
                all.active_mut().spec = "shadcn-registry".into();
            }),
        ];
        for (name, pull) in pulls {
            let screen = Screen::new();
            screen.activate("minha-marca");
            screen.connect().await;
            screen.activate("shadcn-ui");
            screen.connect().await;
            screen.set(PLUGIN, &["skill:shadcn"]).await.unwrap();
            let before = screen.state.workspace.lock().design_systems.clone();
            pull(&mut screen.state.workspace.lock().design_systems);
            let setup = screen.get().await;
            assert_eq!(setup["connected"], false, "{name}");
            assert!(states(&setup).values().all(|state| state == "unsent"), "{name} {setup}");
            let (session, _) = screen.start(Mode::Code).await;
            assert_eq!(session.sent, [SENT_BRAID], "{name}");
            assert_eq!(session.sent, screen.sent().await, "{name}");
            screen.state.code.disconnect().await;
            assert!(screen.set(PLUGIN, &[]).await.unwrap_err().contains("Use o padrão"), "{name}");

            // What was connected still is.
            screen.state.workspace.lock().design_systems = before;
            assert_eq!(screen.get().await["connected"], true, "{name}");
            let sent = without_digits(&screen.sent().await);
            assert_eq!(sent, ["braid/mcp:braid", "plugin:shadcn/skill:shadcn"], "{name}");
        }
    }

    #[tokio::test]
    async fn a_clone_only_gets_what_this_computer_approved() {
        let screen = Screen::new();
        let chosen = [
            (PLUGIN.to_owned(), vec!["mcp:shadcn".to_owned()]),
            (TEAM.to_owned(), vec!["skill:old".to_owned()]),
            ("mcp:memory".to_owned(), Vec::new()),
        ];
        let choice = Choice { packages: chosen.into() };
        screen.state.workspace.lock().design_systems.active_mut().agent_toolkit = Some(choice.clone());
        assert_eq!(screen.sent().await, [SENT_BRAID]);

        let setup = screen.connect().await;
        assert_eq!((&setup["connected"], &setup["customized"]), (&json!(true), &json!(true)));
        assert!(screen.choice() == Some(choice), "the choice of the team stays");
        assert_eq!(states(&setup), [
            ("mcp:memory/mcp:memory", "review"),
            ("plugin:shadcn/mcp:shadcn", "off"),
            ("plugin:shadcn/skill:shadcn", "on"),
            ("plugin:team/skill:old", "review"),
        ].map(|(id, state)| (id.to_owned(), state.to_owned())).into());
        assert_eq!(package(&setup, TEAM)["known"], false);
        assert_eq!(without_digits(&screen.sent().await), ["braid/mcp:braid", "plugin:shadcn/skill:shadcn"]);
        assert_eq!(screen.saved().packages["shadcn-ui"].keys().collect::<Vec<_>>(), [PLUGIN]);
    }

    #[tokio::test]
    async fn a_clone_does_not_approve_what_its_choice_leaves_out() {
        let screen = Screen::new();
        screen.in_default(TEAM, &plugin("team", &["lint"], json!({})), &["skill:lint"]);
        let choice = Choice { packages: [(PLUGIN.to_owned(), Vec::new())].into() };
        screen.state.workspace.lock().design_systems.active_mut().agent_toolkit = Some(choice);
        screen.connect().await;
        assert_eq!(screen.saved().packages["shadcn-ui"].keys().collect::<Vec<_>>(), [PLUGIN]);
    }

    #[tokio::test]
    async fn the_repository_cannot_turn_on_what_the_person_turned_off() {
        let screen = Screen::new();
        let files = every_kind();
        let hook = items(&files).into_iter().find(|id| id.starts_with("hook:")).unwrap();
        screen.in_default(TEAM, &files, &all(&items(&files)));
        screen.connect().await;
        let without: Vec<_> = items(&files).into_iter().filter(|id| *id != hook).collect();
        screen.set(TEAM, &all(&without)).await.unwrap();
        screen.set(PLUGIN, &[]).await.unwrap();
        let hook = format!("{TEAM}/{hook}");
        assert_eq!(state_of(&screen.get().await, &hook), "off");

        for erased in [false, true] {
            match erased {
                false => list_nothing_off(&screen),
                true => edit(&screen, |choice| *choice = None),
            }
            let setup = screen.get().await;
            for id in [&*hook, "plugin:shadcn/mcp:shadcn", "plugin:shadcn/skill:shadcn"] {
                assert_eq!(state_of(&setup, id), "review", "{erased} {id}");
                assert_eq!(screen.left().await[id], "Precisa de revisão");
            }
            assert_eq!(setup["customized"], true, "it does not follow the default again");
            let (session, _) = screen.start(Mode::Code).await;
            assert_eq!(session.sent, screen.sent().await);
            let sent = without_digits(&session.sent);
            assert!(sent.contains(&"plugin:team/skill:lint".into()), "{sent:?}");
            assert!(!sent.iter().any(|id| *id == hook || id.starts_with(PLUGIN)), "{erased} {sent:?}");
            screen.state.code.disconnect().await;
        }
        // The next change of the person writes a choice again, and does not approve the rest.
        let setup = screen.set(PLUGIN, &["skill:shadcn"]).await.unwrap();
        assert_eq!(state_of(&setup, "plugin:shadcn/skill:shadcn"), "on");
        assert_eq!(state_of(&setup, "plugin:shadcn/mcp:shadcn"), "off");
        assert_eq!(state_of(&setup, &hook), "review");
        assert!(screen.choice().is_some());
        // Only the person goes back to the default.
        let setup = screen.follow().await.unwrap();
        assert_eq!((&setup["customized"], state_of(&setup, &hook)), (&json!(false), "on".into()));
    }

    #[tokio::test]
    async fn a_removed_package_does_not_come_back_with_the_default() {
        let screen = Screen::new();
        screen.in_default(TEAM, &plugin("team", &["lint"], json!({})), &["skill:lint"]);
        screen.connect().await;
        screen.change(|place, scope| place.remove(scope, TEAM)).await.unwrap();
        edit(&screen, |choice| *choice = None);
        assert!(package(&screen.get().await, TEAM).is_null());
        let sent = without_digits(&screen.sent().await);
        assert!(sent.contains(&"plugin:shadcn/skill:shadcn".into()) && !sent.contains(&"plugin:team/skill:lint".into()));
        // Named again, it is still not approved. Connecting again does not approve it either.
        edit(&screen, |choice| *choice = Some(Choice { packages: [(TEAM.to_owned(), Vec::new())].into() }));
        screen.connect().await;
        assert!(!without_digits(&screen.sent().await).contains(&"plugin:team/skill:lint".into()));
    }

    #[tokio::test]
    async fn a_server_replaced_by_its_namesake_needs_a_review() {
        let screen = Screen::new();
        let named = |name: &str| json!({ name: { "command": "docs" } });
        for (key, server) in [("one", "docs"), ("two", "docs"), ("three", "context7")] {
            screen.in_default(&format!("plugin:{key}"), &plugin(key, &[], named(server)), &[&format!("mcp:{server}")]);
        }
        screen.connect().await;
        let approved = |key: &str| screen.saved().packages["shadcn-ui"][key].on.clone();
        // The first change already records which of the two is off.
        screen.set(PLUGIN, &[]).await.unwrap();
        assert!(approved("plugin:two").is_empty() && !approved("plugin:one").is_empty());
        screen.set("plugin:two", &["mcp:docs"]).await.unwrap();
        assert!(approved("plugin:one").is_empty() && !approved("plugin:two").is_empty());
        // The same when an installed server takes the name.
        let offers = screen.get().await["market"]["items"].as_array().unwrap().clone();
        let offer = offers.iter().find(|it| it["id"] == "context7").unwrap();
        let text = |field: &str| offer[field].as_str().unwrap().to_owned();
        marketplace::approve_item(&screen.state, text("source"), text("id"), text("version"), Some(text("package")), super::super::SetupScope::Project).await.unwrap();
        assert!(approved("plugin:three").is_empty());

        list_nothing_off(&screen);
        let setup = screen.get().await;
        for id in ["plugin:one/mcp:docs", "plugin:three/mcp:context7", "plugin:shadcn/mcp:shadcn"] {
            assert_eq!(state_of(&setup, id), "review", "{id}");
        }
        let sent = without_digits(&screen.sent().await);
        assert_eq!(sent, ["braid/mcp:braid", "mcp:context7/mcp:context7", "plugin:two/mcp:docs"]);
    }

    #[tokio::test]
    async fn what_a_clone_has_off_is_not_approved_by_connecting() {
        let screen = Screen::new();
        let off = Choice { packages: [(PLUGIN.to_owned(), vec!["mcp:shadcn".to_owned()])].into() };
        edit(&screen, |choice| *choice = Some(off));
        screen.connect().await;
        for erased in [false, true] {
            if erased {
                edit(&screen, |choice| *choice = None);
            } else {
                list_nothing_off(&screen);
            }
            assert_eq!(state_of(&screen.get().await, "plugin:shadcn/mcp:shadcn"), "review", "{erased}");
            let sent = without_digits(&screen.sent().await);
            assert_eq!(sent, ["braid/mcp:braid", "plugin:shadcn/skill:shadcn"], "{erased}");
        }
    }

    #[tokio::test]
    async fn an_older_choice_without_packages_follows_the_default() {
        let screen = Screen::new();
        let mut profiles = json!(screen.state.workspace.lock().design_systems);
        for ds in profiles["profiles"].as_array_mut().unwrap() {
            ds["agentToolkit"] = json!({ "skills": ["shadcn"], "servers": ["context7"] });
        }
        screen.put(PROFILES_FILE, profiles.to_string());
        let state = state(&screen.agent, &screen.store, &screen.repo);
        let screen = Screen { state, ..screen };
        assert!(screen.choice().is_none());
        let setup = screen.connect().await;
        assert_eq!(setup["customized"], false);
        assert_eq!(states(&setup).len(), 2);
        assert!(ON.iter().all(|id| state_of(&setup, &format!("{PLUGIN}/{id}")) == "on"));
    }

    #[tokio::test]
    async fn including_a_file_that_changed_meanwhile_is_refused() {
        let screen = Screen::new();
        let id = "skill:.claude/skills/deploy";
        let skill = |text: &str| format!("---\nname: deploy\ndescription: x\n---\n{text}");
        screen.put(".claude/skills/deploy/SKILL.md", skill("one"));
        let seen = screen.get().await["repository"][0]["hash"].as_str().unwrap().to_owned();
        screen.put(".claude/skills/deploy/SKILL.md", skill("two"));
        let include = move |place: Place, _: &Scope| place.set_repository_item(id, &seen, true);
        assert!(screen.change(include).await.unwrap_err().contains("mudou"));
        assert!(screen.saved().repository.is_empty());
        screen.include(id).await.unwrap();
        assert_eq!(without_digits(&screen.sent().await), ["braid/mcp:braid", "repository/skill:.claude/skills/deploy"]);

        // It stops being sent when it changes later, and says so.
        screen.put(".claude/skills/deploy/SKILL.md", skill("three"));
        assert_eq!(repository_state(&screen.get().await, id), "review");
        assert_eq!(screen.sent().await, [SENT_BRAID]);
        assert!(!screen.left().await["repository/skill:.claude/skills/deploy"].is_empty());

        // The other folder has another skill with this name, and an agent would only get one of them.
        let other = "skill:.agents/skills/deploy";
        screen.put(".agents/skills/deploy/SKILL.md", skill("four"));
        screen.include(id).await.unwrap();
        let setup = screen.include(other).await.unwrap();
        assert_eq!((repository_state(&setup, id), repository_state(&setup, other)), ("excluded".into(), "included".into()));
        let setup = screen.change(move |place, _| place.set_repository_item(other, "", false)).await.unwrap();
        assert_eq!(repository_state(&setup, other), "excluded");
        assert!(screen.saved().repository.is_empty());

        // What cannot be shown whole cannot be included.
        screen.put(".mcp.json", "{");
        let setup = screen.get().await;
        let blocked = setup["repository"].as_array().unwrap().iter().find(|it| !it["blocked"].is_null()).unwrap();
        let blocked = blocked["id"].as_str().unwrap().to_owned();
        let refused = screen.include(&blocked).await.unwrap_err();
        assert!(refused.contains("não pode ser incluído"), "{refused}");
    }

    #[tokio::test]
    async fn turning_off_a_skill_forgets_its_copy_too() {
        let screen = Screen::new();
        for folder in [".claude", ".agents"] {
            screen.put(&format!("{folder}/skills/deploy/SKILL.md"), "---\nname: deploy\ndescription: x\n---\n");
        }
        let setup = screen.get().await;
        let [item] = &setup["repository"].as_array().unwrap()[..] else { panic!("one item for both folders") };
        let (id, hash) = (item["id"].as_str().unwrap().to_owned(), item["hash"].as_str().unwrap().to_owned());
        // Accepted when each folder had an item of its own.
        let accepted = [".claude", ".agents"].map(|it| (format!("skill:{it}/skills/deploy"), hash.clone()));
        screen.store.update_project(&screen.repo, |state| {
            state.repository = accepted.into();
            Ok(())
        }).unwrap();
        let off = id.clone();
        let setup = screen.change(move |place, _| place.set_repository_item(&off, "", false)).await.unwrap();
        assert_eq!(repository_state(&setup, &id), "excluded");
        assert!(screen.saved().repository.is_empty());
    }

    #[tokio::test]
    async fn turning_a_server_on_turns_off_its_namesake() {
        let screen = Screen::new();
        let server = json!({ "docs": { "command": "docs" } });
        for name in ["one", "two"] {
            screen.in_default(&format!("plugin:{name}"), &plugin(name, &[], server.clone()), &["mcp:docs"]);
        }
        screen.connect().await;
        let both = |setup: &Value| ["one", "two"].map(|name| state_of(setup, &format!("plugin:{name}/mcp:docs")));
        // Only one can have the name.
        assert_eq!(both(&screen.get().await), ["on", "off"]);
        let setup = screen.set("plugin:two", &["mcp:docs"]).await.unwrap();
        assert_eq!(both(&setup), ["off", "on"]);
        let setup = screen.set("plugin:one", &["mcp:docs"]).await.unwrap();
        assert_eq!(both(&setup), ["on", "off"]);
        // The same in the default.
        let setup = screen.set_default("plugin:two", &["mcp:docs"]).await;
        assert_eq!(both(&setup), ["off", "on"]);
    }
}
