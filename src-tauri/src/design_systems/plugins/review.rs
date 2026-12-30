//! What the person reads before a plugin of a marketplace, or what they add by hand (`by_hand`), is installed or
//! updated, and what happens when they agree. What they agree to later runs on their computer, outside the approval of
//! the agent.
//!
//! The backend downloads the plugin and keeps it in memory with a token. The interface only sends the token back,
//! never an address or a content, so nothing can be approved that was not in the review. A review writes nothing:
//! what was approved before stays in use, and one that is abandoned leaves no files to clean.
//!
//! Nothing of a plugin is run here. What cannot be promised about it is in the review: a server or a hook can
//! download something that changes later, and who made a commit is not known, because GitHub also answers with the
//! commits of forks under the address of the original repository.

use super::active::ItemState;
use super::assemble::build;
use super::by_hand::{self, CustomInput, Refused};
use super::catalog::{self, is_reserved, Origin as Place};
use super::changes::{changed, gone, kept_keys, Changes, Removed};
use super::cited::{uses, Index};
use super::commands::{self, blocking, needs_key, resolve_scope, AgentSetup, SetupPackage};
use super::download::{self, failed, Hosts, GITHUB};
use super::format::fold;
use super::project::{is_same_origin, Found, MOVED};
use super::repository::reason;
use super::session::receives;
use super::store::{Approval, ByHand, Origin};
use super::{
    digest, invalid, pin, read_package, Content, Current, ItemKind, Package, PackageFile,
    PackageKind, PluginStore, Scope, Selected, SetupScope,
};
use crate::acp::protocol::{AcpHarnessConfig, AgentProvider};
use crate::acp::providers::display_name;
use crate::design_systems::marketplace::PluginList;
use crate::design_systems::{offers, DesignSystemStore};
use crate::error::AppResult;
use crate::ManagedAppState;
use parking_lot::Mutex;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::State;

/// Each one has up to 4 MiB in memory, and the screen only shows one.
const MAX_PENDING: usize = 4;
/// Each one is a request, and GitHub only answers 60 an hour.
const MAX_BRANCHES: usize = 10;
const BRANCH_AGE: Duration = Duration::from_secs(60 * 60);

/// Hooks and servers. Each one is compared with all the files, and the largest official plugin has 42.
const MAX_PROGRAMS: usize = 100;

const EXPIRED: &str = "Esta revisão não vale mais. Revise de novo.";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PackageReview {
    /// Installs this content once, in the scope of the review. Another review of the same plugin, another project,
    /// another Design System and another agent end it. After an error it is still good, unless the error asks for
    /// another review.
    token: String,
    package: SetupPackage,
    /// The other name that the plugin has in the marketplace.
    listed_as: Option<String>,
    /// `owner/name` of where the files come from, which may not be the marketplace, and their commit. Without them, what
    /// was asked for is a server, and its item says all of it.
    repository: Option<String>,
    commit: Option<String>,
    /// The plugin is already approved here, in this version or in another.
    update: bool,
    /// Ids of the items that come checked.
    on: Vec<String>,
    /// `None` in the first installation, and when the approved files were lost: then nobody can tell what changed.
    changes: Option<Changes>,
    /// Where the approved version came from, when it was another repository.
    previous_repository: Option<String>,
    /// What was on and does not exist anymore.
    removed: Vec<Removed>,
    agents: Vec<Receiver>,
    /// Hooks and servers that use a file of another item, and do not work without it.
    depends: Vec<Link>,
    /// Servers whose name is of another package that is on. Turning one of these on turns the other off.
    taken: Vec<Link>,
    /// Folders that did not come, because they are of other plugins of the marketplace.
    left_out: Vec<String>,
}

#[derive(Debug, Serialize)]
struct Receiver {
    name: &'static str,
    /// Ids of the items.
    receives: Vec<String>,
}

#[derive(Debug, Serialize)]
struct Link {
    id: String,
    /// The id of the other item, or the name of the other package.
    with: String,
}

/// What is ready to be installed, with where it was reviewed.
struct Pending {
    order: u64,
    /// Server id to the package that the person was told would lose it.
    owners: BTreeMap<String, String>,
    token: String,
    scope: SetupScope,
    current: Current,
    package: Package,
    files: Vec<PackageFile>,
    /// Without what is on.
    approval: Approval,
    /// Digest of what was approved then.
    before: Option<String>,
}

impl Pending {
    fn is_of(&self, scope: &SetupScope, plugin: &Approval) -> bool {
        self.scope == *scope && is_same_origin(&self.approval, plugin)
    }
}

/// The reviews that wait for an answer, only in memory.
#[derive(Default)]
pub(crate) struct Reviews(Mutex<Held>);

#[derive(Default)]
struct Held {
    /// Grows with each `clear`, so that a download that was on its way is not kept.
    round: u64,
    started: u64,
    /// The oldest one first.
    pending: Vec<Arc<Pending>>,
    /// Last commit of the branches that plugins follow, by repository and branch.
    branches: HashMap<(String, Option<String>), (Instant, String)>,
}

impl Held {
    // Leaving a page does not cancel its download. Only a later request can replace a review.
    fn replace_older(&mut self, new: &Pending) -> bool {
        if self.pending.iter().any(|it| it.order > new.order && it.is_of(&new.scope, &new.approval)) {
            return false;
        }
        self.pending.retain(|it| !it.is_of(&new.scope, &new.approval));
        true
    }
}

impl Reviews {
    /// Another project, profile or agent is in use.
    pub fn clear(&self) {
        let mut held = self.0.lock();
        held.round += 1;
        held.pending.clear();
    }

    fn begin(&self) -> (u64, u64) {
        let mut held = self.0.lock();
        held.started += 1;
        (held.round, held.started)
    }

    fn keep(&self, round: u64, new: Pending) -> AppResult<()> {
        let mut held = self.0.lock();
        if held.round != round {
            return Err(invalid(MOVED));
        }
        if !held.replace_older(&new) {
            return Err(invalid(EXPIRED));
        }
        held.pending.push(Arc::new(new));
        let extra = held.pending.len().saturating_sub(MAX_PENDING);
        held.pending.drain(..extra);
        Ok(())
    }

    /// Nobody else can use it from here on. A token that is sent with another scope stays where it is.
    fn take(&self, token: &str, scope: &SetupScope) -> AppResult<(u64, Arc<Pending>)> {
        let mut held = self.0.lock();
        let found = held.pending.iter().position(|it| it.token == token && it.scope == *scope);
        let found = found.ok_or_else(|| invalid(EXPIRED))?;
        Ok((held.round, held.pending.remove(found)))
    }

    /// The approval failed, and the person can try again unless there is a newer review.
    fn put_back(&self, round: u64, old: Arc<Pending>) {
        let mut held = self.0.lock();
        if held.round == round && held.replace_older(&old) && held.pending.len() < MAX_PENDING {
            held.pending.insert(0, old);
        }
    }

    fn branch(&self, of: &(String, Option<String>)) -> Option<String> {
        let held = self.0.lock();
        let known = held.branches.get(of).filter(|(read, _)| read.elapsed() < BRANCH_AGE);
        known.map(|(_, commit)| commit.clone())
    }
}

/// Where a review is done, taken at once from the workspace.
struct Asked {
    current: Current,
    scope: Scope,
    config: AcpHarnessConfig,
    store: PluginStore,
}

impl Asked {
    fn new(state: &ManagedAppState, scope: &SetupScope) -> AppResult<Self> {
        let store = state.plugins()?;
        let ws = state.workspace.lock();
        Ok(Self {
            current: Current::of(&ws),
            scope: resolve_scope(&ws, scope.clone())?,
            config: ws.acp_config.clone(),
            store,
        })
    }

    fn list(&self, source: &str) -> AppResult<PluginList> {
        self.store.market()?.plugin_list(source).cloned().ok_or_else(failed)
    }
}

/// What was downloaded, before it is read.
struct Brought {
    kind: PackageKind,
    files: Vec<PackageFile>,
    /// What a marketplace says of it.
    entry: serde_json::Value,
    /// Without the digest. Its version is the one to show when the package has none.
    approval: Approval,
    /// Folders of other plugins that did not come.
    left_out: Vec<String>,
}

/// `name` is the one of the list of `source`, which has to be on. The agent can be working meanwhile.
async fn review(
    state: &ManagedAppState,
    hosts: &Hosts<'_>,
    scope: SetupScope,
    source: String,
    name: String,
) -> AppResult<PackageReview> {
    let (round, order) = state.reviews.begin();
    let asked = Asked::new(state, &scope)?;
    let from = source.clone();
    let (asked, list) = blocking(move || {
        asked.current.require_connected(&asked.store, &asked.scope)?;
        let list = asked.list(&from)?;
        Ok((asked, list))
    })
    .await?;
    let client = download::client()?;
    let entries = list.entries(&client, hosts).await?;
    let listed = entries.iter().find(|it| it.name == name).ok_or_else(failed)?;
    // Always from the source: what is saved already has an entry, and its servers have a version.
    let mut found = catalog::resolve(&client, hosts, &entries, listed).await?;
    let mut entry = listed.entry.clone();
    pin::pin(&client, hosts, &mut found.files, &mut entry).await?;
    let (review, pending) = blocking(move || {
        // It may have been turned off or removed meanwhile.
        asked.list(&source)?;
        let origin = Origin {
            entry: name,
            repository: found.repository,
            path: found.path,
            commit: found.commit.clone(),
            content: found.content,
        };
        let approval = Approval { source, version: found.commit, listed: Some(origin), ..Default::default() };
        let left_out = found.left_out;
        draft(asked, scope, order, Brought { kind: PackageKind::Plugin, files: found.files, entry, approval, left_out })
    })
    .await?;
    state.reviews.keep(round, pending)?;
    Ok(review)
}

/// The same review for what the person typed, and not a marketplace.
pub(super) async fn review_by_hand(
    state: &ManagedAppState,
    hosts: &Hosts<'_>,
    scope: SetupScope,
    input: CustomInput,
) -> Result<PackageReview, Refused> {
    let (round, order) = state.reviews.begin();
    let wanted = by_hand::check(input)?;
    let asked = Asked::new(state, &scope)?;
    let asked = blocking(move || {
        asked.current.require_connected(&asked.store, &asked.scope)?;
        Ok(asked)
    })
    .await?;
    let client = download::client()?;
    let mut found = by_hand::find(&client, hosts, wanted).await?;
    let mut entry = serde_json::json!({});
    if found.kind == PackageKind::Plugin {
        pin::pin(&client, hosts, &mut found.files, &mut entry).await?;
    }
    if found.kind != PackageKind::Mcp {
        // Apart from the other reasons, because only this one is about the folder.
        read_package(found.kind, &mut found.files.clone(), Some(&entry)).map_err(|error| by_hand::unread(found.kind, error))?;
    }
    let (review, pending) = blocking(move || {
        let by_hand::Found { kind, files, approval } = found;
        draft(asked, scope, order, Brought { kind, files, entry, approval, left_out: Vec::new() })
    })
    .await?;
    state.reviews.keep(round, pending)?;
    Ok(review)
}

fn draft(
    asked: Asked,
    scope: SetupScope,
    order: u64,
    brought: Brought,
) -> AppResult<(PackageReview, Pending)> {
    let Brought { kind, mut files, entry, mut approval, left_out } = brought;
    let mut package = read_package(kind, &mut files, Some(&entry))?;
    if is_reserved(&package.name) || (kind == PackageKind::Skill && offers::is_reserved(&fold(&package.name), false)) {
        let start = kind.told("A skill", "O {}");
        return Err(invalid(format!("{start} “{}” usa um nome reservado pelo Braid.", package.name)));
    }
    let runs = |item: &&super::Item| matches!(item.kind, ItemKind::Hook | ItemKind::Mcp);
    if package.items.iter().filter(runs).count() > MAX_PROGRAMS {
        return Err(invalid("O plugin tem hooks e servidores demais para o Braid conferir."));
    }
    for file in &mut files {
        // As it will be saved.
        file.executable &= cfg!(unix);
    }
    // What a session reads later has no entry apart from the files.
    if read_package(kind, &mut files, None)? != package {
        return Err(failed());
    }
    let key = package.key();
    if let Some(version) = package.version.clone().filter(|version| !version.is_empty()) {
        approval.version = version;
    }
    approval.digest = digest(&files);
    asked.current.check_origin(&asked.store, &asked.scope, &key, &approval)?;
    let mut others = asked.current.found(&asked.store, &asked.scope)?;
    // The name of a server is of the person, or of its package.
    let renamed = others.iter().filter(|_| kind != PackageKind::Mcp).find(|it| {
        it.key != key && it.approval.as_ref().is_some_and(|known| is_same_origin(known, &approval))
    });
    if let Some(known) = renamed {
        let (now, then) = (&package.name, &known.package.name);
        return Err(invalid(kind.told(
            &format!("Esta skill agora se chama “{now}”, e está instalada como “{then}”. Remova-a antes de instalar de novo."),
            &format!("Este plugin agora se chama “{now}”, e está instalado como “{then}”. Remova-o antes de instalar de novo."),
        )));
    }
    let old = others.iter().position(|it| it.key == key).map(|at| others.remove(at));

    let built = build_with(&asked.store, &package, &files, package.items.iter().map(|it| it.id.clone()))?;
    let kept = built.files_of(&package.name);
    let mut depends = Vec::new();
    let reviewed = package.clone();
    let index = Index::new(&files);
    for item in &mut package.items {
        let uses = uses(&item.content, &reviewed, &index, &kept, &left_out);
        depends.extend(uses.depends.into_iter().map(|with| Link { id: item.id.clone(), with }));
        item.warnings.extend(uses.warnings);
    }
    let mut owners = BTreeMap::new();
    let mut taken = Vec::new();
    for (id, owner) in server_owners(&package, &others) {
        owners.insert(id.to_owned(), owner.key.clone());
        taken.push(Link { id: id.to_owned(), with: owner.package.name.clone() });
    }

    let off = off(&asked.current, &asked.scope, &package, old.as_ref());
    let approved = old.as_ref().and_then(|it| Some((it, it.approval.as_ref()?)));
    let mut changes = approved.and_then(|(old, approval)| {
        let files = Index::new(old.files.as_ref()?);
        Some(changed((&reviewed, &index), (&old.package, &files), &approval.on))
    });
    // The ones that the installation keeps, by the same rule.
    let new = changes.as_ref().map(|changes| (&reviewed, changes));
    let keys = approved.map(|(_, old)| kept_keys(old, &approval.digest, new)).unwrap_or_default();
    let asks_key = |id: &str| {
        package.items.iter().any(|it| it.id == id && needs_key(it, &asked.config, keys.get(id)))
    };
    // Where it asks for a key and can have none, it would never be sent.
    let is_stuck = |id: &str| {
        let refuses = |item: &super::Item| matches!(&item.content, Content::Mcp(spec) if pin::key_refusal(spec).is_some());
        asks_key(id) && package.items.iter().any(|it| it.id == id && refuses(it))
    };
    let is_on = |id: &String| {
        !off.contains(id) && !is_stuck(id) && !owners.contains_key(id)
    };
    let on: Vec<_> = package.items.iter().map(|item| item.id.clone()).filter(is_on).collect();
    let previous = approved.and_then(|(_, approval)| approval.listed.as_ref()).map(|it| it.repository.clone());
    let listed_as = approval.listed.as_ref().map(|it| it.entry.clone());
    let origin = match (&approval.listed, &approval.by_hand) {
        (Some(origin), _) | (_, Some(ByHand::Repository(origin))) => Some(origin.clone()),
        _ => None,
    };
    let (repository, commit) = origin.map(|it| (it.repository, it.commit)).unzip();
    let token = uuid::Uuid::new_v4().to_string();
    let review = PackageReview {
        token: token.clone(),
        listed_as: listed_as.filter(|name| *name != package.name),
        previous_repository: previous.filter(|previous| Some(previous) != repository.as_ref()),
        repository,
        commit,
        update: approved.is_some(),
        removed: match (&mut changes, approved) {
            (Some(changes), _) => std::mem::take(&mut changes.removed),
            (None, Some((old, approval))) => gone(&reviewed, &old.package, &approval.on),
            (None, None) => Vec::new(),
        },
        agents: agents(&package),
        package: commands::package(
            Found {
                key,
                approval: Some(Approval { keys: keys.clone(), ..approval.clone() }),
                states: package.items.iter().map(|item| {
                    // Whoever shows it says that it needs a key, checked or not.
                    let is_on = on.contains(&item.id) || asks_key(&item.id);
                    (item.id.clone(), if is_on { ItemState::On } else { ItemState::Off })
                }).collect(),
                package,
                files: Some(Vec::new()),
            },
            &asked.config,
            matches!(asked.scope, Scope::Default(_)),
            true,
            changes.as_ref(),
        ),
        changes,
        on,
        depends,
        taken,
        left_out,
    };
    let before = approved.map(|(old, _)| old.digest().to_owned());
    let pending = Pending { order, owners, token, scope, current: asked.current, package: reviewed, files, approval, before };
    Ok((review, pending))
}

fn server_owners<'a>(package: &'a Package, found: &'a [Found]) -> impl Iterator<Item = (&'a str, &'a Found)> {
    let key = package.key();
    package.items.iter().filter(|item| item.kind == ItemKind::Mcp).filter_map(move |item| {
        let owner = found.iter().find(|other| {
            other.key != key && other.package.items.iter().any(|it| {
                it.kind == ItemKind::Mcp && it.name == item.name && other.state(&it.id) == ItemState::On
            })
        })?;
        Some((item.id.as_str(), owner))
    })
}

/// Checks what a session would do with these items on, in memory.
fn build_with(
    store: &PluginStore,
    package: &Package,
    files: &[PackageFile],
    on: impl Iterator<Item = String>,
) -> AppResult<super::assemble::Built> {
    build(store, &[&Selected { package: package.clone(), files: files.to_vec(), on: on.collect(), keys: BTreeMap::new() }])
}

/// What the person or the choice of the project already has off. What is new comes on, except a hook that takes
/// the place of one that was off: its id is its content, so an edited hook looks like another one.
fn off(current: &Current, scope: &Scope, new: &Package, old: Option<&Found>) -> BTreeSet<String> {
    let ids = |wanted: &dyn Fn(&str) -> bool| {
        let ids = new.items.iter().map(|item| item.id.clone());
        ids.filter(|id| wanted(id)).collect::<BTreeSet<_>>()
    };
    let Some(old) = old else {
        return BTreeSet::new();
    };
    let Some(approval) = &old.approval else {
        // Only the choice that came with the repository names it.
        let choice = current.choice.as_ref().filter(|_| matches!(scope, Scope::Project(_)));
        let off = choice.and_then(|choice| choice.packages.get(&old.key));
        return ids(&|id| off.is_some_and(|off| off.iter().any(|it| it == id)));
    };
    if old.files.is_none() {
        // Nobody can tell the items that were off from the ones that did not exist.
        return ids(&|id| !approval.on.contains(id));
    }
    let event = |package: &Package, id: &str| {
        package.items.iter().find(|item| item.id == id).and_then(|item| match &item.content {
            Content::Hook { event, .. } => Some(event.clone()),
            _ => None,
        })
    };
    let has = |package: &Package, id: &str| package.items.iter().any(|item| item.id == id);
    let gone = old.package.items.iter().filter(|it| old.state(&it.id) == ItemState::Off && !has(new, &it.id));
    let gone: BTreeSet<_> = gone.filter_map(|item| event(&old.package, &item.id)).collect();
    ids(&|id| match has(&old.package, id) {
        true => old.state(id) == ItemState::Off,
        false => event(new, id).is_some_and(|event| gone.contains(&event)),
    })
}

fn agents(package: &Package) -> Vec<Receiver> {
    let all = [AgentProvider::ClaudeCode, AgentProvider::Codex, AgentProvider::Devin, AgentProvider::Custom];
    let all = all.into_iter().map(|provider| {
        let items = package.items.iter().filter(|item| receives(provider, item.kind));
        Receiver { name: display_name(provider), receives: items.map(|item| item.id.clone()).collect() }
    });
    all.collect()
}

/// Installs what the token stands for, with only `on` on.
pub(super) async fn approve(
    state: &ManagedAppState,
    scope: SetupScope,
    token: String,
    on: Vec<String>,
) -> AppResult<AgentSetup> {
    let (round, pending) = state.reviews.take(&token, &scope)?;
    let reviewed = pending.clone();
    let done = commands::change(state, scope, move |place, scope| {
        let (now, then) = (place.current, &reviewed.current);
        let is_same = now.repo == then.repo && now.profile == then.profile && now.default_key == then.default_key;
        if matches!(scope, Scope::Project(_)) && !is_same {
            return Err(invalid(MOVED));
        }
        if reviewed.package.items.is_empty() {
            let start = reviewed.package.kind.told("Esta skill", "Este {}");
            return Err(invalid(format!("{start} não tem nada que o Braid possa usar.")));
        }
        let on: BTreeSet<_> = on.into_iter().collect();
        if on.iter().any(|id| !reviewed.package.items.iter().any(|item| item.id == *id)) {
            return Err(invalid("Um dos itens escolhidos não está nesta revisão. Confira os itens e tente de novo."));
        }
        if let Scope::Project(repo) = scope {
            // A pull can precede the workspace update. Do not overwrite choices we have not read.
            let disk = DesignSystemStore::load_from_path(repo)
                .map_err(|_| invalid("Não foi possível conferir as escolhas de plugins no disco. Reabra o projeto e revise de novo."))?;
            let profile = disk.as_ref().and_then(|ds| ds.profiles.iter().find(|it| it.id == now.profile));
            if profile.and_then(|it| it.agent_toolkit.as_ref()) != now.choice.as_ref() {
                return Err(invalid("As escolhas de plugins mudaram no disco. Reabra o projeto e revise de novo."));
            }
        }
        let found = now.found(place.store, scope)?;
        for (id, owner) in server_owners(&reviewed.package, &found) {
            if on.contains(id) && reviewed.owners.get(id) != Some(&owner.key) {
                return Err(invalid("Outro item passou a usar o nome deste MCP. Revise de novo."));
            }
        }
        build_with(place.store, &reviewed.package, &reviewed.files, on.iter().cloned())?;
        let plugin = Approval { on, ..reviewed.approval.clone() };
        place.install(scope, &reviewed.package.key(), plugin, &reviewed.files, reviewed.before.as_deref())
    });
    let done = done.await;
    if done.is_err() {
        state.reviews.put_back(round, pending);
    }
    done
}

#[derive(Debug, Default, Serialize)]
pub(crate) struct PackageUpdates {
    updates: Vec<PackageUpdate>,
    /// The ones that nobody could check now. Without them, no update would seem to be the truth.
    unchecked: Vec<Unchecked>,
}

#[derive(Debug, Serialize)]
struct PackageUpdate {
    key: String,
    /// The one that the marketplace says, or the commit.
    version: String,
}

#[derive(Debug, Serialize)]
struct Unchecked {
    key: String,
    reason: String,
}

/// Compares what is approved in `scope` with what each marketplace offers. A list that was read in the last hour is
/// used again. For the others there is one request for each marketplace, and one for each branch that a plugin
/// follows, because GitHub only answers a few.
pub(super) async fn updates(state: &ManagedAppState, hosts: &Hosts<'_>, scope: SetupScope) -> AppResult<PackageUpdates> {
    let asked = Asked::new(state, &scope)?;
    let client = download::client()?;
    let mut sources = BTreeMap::<String, Vec<(String, Approval, Origin)>>::new();
    // It reads every file of each one.
    let (store, found) = blocking(move || {
        let found = asked.current.found(&asked.store, &asked.scope)?;
        Ok((asked.store, found))
    })
    .await?;
    for found in found {
        let Some(approval) = found.approval else {
            continue;
        };
        if let Some(listed) = approval.listed.clone() {
            sources.entry(approval.source.clone()).or_default().push((found.key, approval, listed));
        }
    }
    let (mut answer, mut requests) = (PackageUpdates::default(), 0);
    for (source, plugins) in sources {
        let read = async {
            let list = recent(&store, &client, hosts, &source).await?;
            let entries = list.entries(&client, hosts).await?;
            Ok((list, entries))
        };
        let (list, entries) = match read.await {
            Ok(read) => read,
            Err(error) => {
                let reason = reason::<()>(Err(error));
                let all = plugins.into_iter().map(|(key, ..)| Unchecked { key, reason: reason.clone() });
                answer.unchecked.extend(all);
                continue;
            }
        };
        for (key, approval, known) in plugins {
            let checked = async {
                let listed = entries.iter().find(|it| it.name == known.entry);
                let listed = listed.ok_or_else(|| invalid("A fonte não oferece mais este plugin."))?;
                let (commit, files) = match &listed.origin {
                    Place::Folder { .. } => (list.commit.clone(), list.files(&listed.name)),
                    Place::Repository { source, reference, .. } => {
                        let of = (source.clone(), reference.clone());
                        (branch(&state.reviews, &client, hosts, of, &mut requests).await?, None)
                    }
                    Place::Incompatible(reason) => {
                        return Err(invalid(format!("A versão atual não é compatível: {reason}.")))
                    }
                };
                let is_new = listed.content(&commit, files) != known.content;
                let version = listed.version.clone().filter(|new| is_newer(new, &approval.version));
                Ok(is_new.then(|| version.unwrap_or(commit)))
            };
            match checked.await {
                Ok(Some(version)) => answer.updates.push(PackageUpdate { key, version }),
                Ok(None) => {}
                Err(error) => answer.unchecked.push(Unchecked { key, reason: reason::<()>(Err(error)) }),
            }
        }
    }
    Ok(answer)
}

/// Authors forget to change the version, and the one of the manifest can be another.
fn is_newer(new: &str, old: &str) -> bool {
    let read = |version: &str| node_semver::Version::parse(version).ok();
    read(new).zip(read(old)).is_some_and(|(new, old)| new > old)
}

/// The list of a source, read again when it is old. It is saved, so that the review shows the same version.
async fn recent(
    store: &PluginStore,
    client: &reqwest::Client,
    hosts: &Hosts<'_>,
    source: &str,
) -> AppResult<PluginList> {
    let (own, name) = (store.clone(), source.to_owned());
    let (known, is_damaged) = blocking(move || {
        let (market, is_damaged) = own.read_market()?;
        if !market.enabled(&name) {
            return Err(invalid("A fonte deste plugin está desligada ou foi removida."));
        }
        Ok((market.plugin_list(&name).filter(|list| list.is_recent()).cloned(), is_damaged))
    })
    .await?;
    if let Some(list) = known {
        return Ok(list);
    }
    let tree = download::tree_from(client, hosts, source, "HEAD").await?;
    let list = PluginList::fetch(client, hosts, source, &tree).await?;
    let list = list.ok_or_else(|| invalid("A fonte não tem mais uma lista de plugins."))?;
    // Saving starts a damaged file again, without the sources of the person. That waits for a change of theirs.
    if !is_damaged {
        let (own, kept) = (store.clone(), list.clone());
        blocking(move || {
            own.update_market(|catalog| {
                catalog.keep_plugins(kept);
                Ok(())
            })
        })
        .await?;
    }
    Ok(list)
}

/// The commit of a branch. One that is already a commit asks nothing.
async fn branch(
    reviews: &Reviews,
    client: &reqwest::Client,
    hosts: &Hosts<'_>,
    of: (String, Option<String>),
    requests: &mut usize,
) -> AppResult<String> {
    let is_fixed = of.1.as_deref().is_some_and(download::is_commit);
    if let Some(commit) = reviews.branch(&of).filter(|_| !is_fixed) {
        return Ok(commit);
    }
    if !is_fixed {
        if *requests >= MAX_BRANCHES {
            return Err(invalid("São muitos plugins para conferir de uma vez. Confira de novo daqui a pouco."));
        }
        *requests += 1;
    }
    let commit = download::commit_from(client, hosts, &of.0, of.1.as_deref()).await?;
    if !is_fixed {
        reviews.0.lock().branches.insert(of, (Instant::now(), commit.clone()));
    }
    Ok(commit)
}

/// Downloads a plugin and describes it. Nothing is saved.
#[tauri::command]
pub(crate) async fn review_package(
    scope: SetupScope,
    source: String,
    name: String,
    state: State<'_, ManagedAppState>,
) -> Result<PackageReview, Refused> {
    review(&state, &GITHUB, scope, source, name).await.map_err(Refused::from)
}

/// The same for a server, a skill or a plugin that is of no source. The error says which field has to change.
#[tauri::command]
pub(crate) async fn review_custom_package(
    scope: SetupScope,
    input: CustomInput,
    state: State<'_, ManagedAppState>,
) -> Result<PackageReview, Refused> {
    review_by_hand(&state, &GITHUB, scope, input).await
}

/// `on` has every item that the person left on. The others are off.
#[tauri::command]
pub(crate) async fn approve_package(
    scope: SetupScope,
    token: String,
    on: Vec<String>,
    state: State<'_, ManagedAppState>,
) -> AppResult<AgentSetup> {
    approve(&state, scope, token, on).await
}

#[tauri::command]
pub(crate) async fn check_package_updates(
    scope: SetupScope,
    state: State<'_, ManagedAppState>,
) -> AppResult<PackageUpdates> {
    updates(&state, &GITHUB, scope).await
}

#[cfg(test)]
pub(super) mod tests;
