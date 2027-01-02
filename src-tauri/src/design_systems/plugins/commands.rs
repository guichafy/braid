//! What the interface sees and changes of the packages of a project, or of a default. The rules are in
//! `project` and `session`.

use super::active::ItemState;
use super::address::mcp_address;
use super::download::{is_commit, is_plain, ROOT};
use super::format::exact;
use super::project::{
    self, approvals, choice, is_builtin, is_connected, read, turned_on, AskedKey, Current, Found, Place, Seen,
};
use super::repository::{self, hook_lines, joined, limited, program, HookPlace, RepositoryItem};
use super::secrets::Key;
use super::session::{missing, plan, Answered, Delivery};
use super::store::{
    builtin_approvals, default_key, ByHand, DefaultSet, Origin, PluginStore, ProjectState, Scope, SetupScope, SHADCN,
};
use super::{by_hand, invalid, pin, Content, Item, McpSpec, NamedServer, PackageKind};
use crate::acp::isolation::{asked_variables, MissingInput};
use crate::acp::protocol::AcpHarnessConfig;
use crate::acp::turn::Mode;
use crate::design_systems::marketplace::{self, Market};
use crate::error::AppResult;
use crate::workspace::WorkspaceState;
use crate::ManagedAppState;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use tauri::State;

const DAMAGED: &str = "O arquivo com as escolhas deste projeto está danificado, e nada aparece como aprovado. Ao mudar algo, o Braid guarda esse arquivo com outro nome e recomeça.";

fn damaged_default(system: &str, has_project: bool) -> String {
    let action = if has_project { "mudar algo ou conectar um projeto" } else { "mudar o padrão" };
    format!("O arquivo com o padrão do {system} está danificado, e nada aparece como aprovado. Ao {action}, o Braid guarda esse arquivo com outro nome e recomeça com tudo desligado.")
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SetupItem {
    id: String,
    kind: &'static str,
    name: String,
    summary: String,
    /// What runs.
    detail: Option<String>,
    /// An MCP that runs in another computer.
    remote: bool,
    warnings: Vec<String>,
    state: ItemState,
    /// Names of the variables that an MCP asks for, also the ones that have a default.
    variables: Vec<String>,
    /// The ones of `variables` that have a key in the vault. In a review, the ones that keep it.
    saved_keys: Vec<String>,
    /// Why Braid does not keep a key for this MCP. `None` when it can have one.
    key_refusal: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SetupPackage {
    key: String,
    kind: PackageKind,
    name: String,
    summary: String,
    source: String,
    version: String,
    docs: Option<String>,
    builtin: bool,
    /// Name in the list of `source`, to review it again. Only of a plugin of a marketplace.
    entry: Option<String>,
    /// Of the files. The changes send it back, so that they are for the content that the person saw.
    digest: String,
    /// `false` when only its name is known, because nobody approved it here or its files changed.
    known: bool,
    /// The approval is the one of the default, and so its keys are given there.
    in_default: bool,
    /// The person added it without a marketplace, so nothing tells whether there is another version.
    by_hand: bool,
    items: Vec<SetupItem>,
    unsupported: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SetupRepositoryItem {
    server: Option<SetupItem>,
    id: String,
    kind: &'static str,
    name: String,
    path: String,
    detail: String,
    remote: bool,
    hash: String,
    blocked: Option<String>,
    within: Vec<String>,
    state: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentSetup {
    /// Id of the active profile, for `Shown`.
    profile: String,
    design_system: String,
    default_key: String,
    connected: bool,
    customized: bool,
    dismissed: bool,
    braid: bool,
    /// Why the project or the default looks as if nothing was approved in it.
    notice: Option<String>,
    /// What connecting would turn on now. It can have something in a connected project too, when a choice came
    /// with the repository.
    connects: Vec<SetupConnected>,
    packages: Vec<SetupPackage>,
    /// Empty for a default.
    repository: Vec<SetupRepositoryItem>,
    market: Market,
    default_update: Option<DefaultUpdate>,
    builtin_update: Option<BuiltinUpdate>,
}

/// The default changed since the person customized the project, or since they last refused it.
#[derive(Debug, Serialize)]
struct DefaultUpdate {
    /// Of the default. The answer sends it back, so that it is about what the person saw.
    digest: String,
}

/// A package that this version of the app brings in another version. Until the person accepts it, the default
/// keeps the approved one.
#[derive(Debug, Serialize)]
struct BuiltinUpdate {
    key: String,
    version: String,
}

/// A default that can be edited, with or without a project.
#[derive(Debug, Serialize)]
pub(crate) struct ToolkitDefault {
    key: String,
    /// Can come from the repository.
    name: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct SetupConnected {
    /// `<package>/<item>`.
    id: String,
    kind: &'static str,
    name: String,
    /// Name of its package.
    from: String,
    /// Of the files of its package.
    digest: String,
}

/// What a command needs, taken at once from the workspace.
struct Asked {
    current: Current,
    scope: Option<Scope>,
    /// Name of the Design System of the scope.
    system: String,
    config: AcpHarnessConfig,
    store: PluginStore,
}

impl Asked {
    /// Without a project, the default of the active Design System can still be read.
    fn new(state: &ManagedAppState, scope: SetupScope) -> AppResult<Self> {
        let store = state.plugins()?;
        let ws = state.workspace.lock();
        let current = Current::of(&ws);
        let is_project = matches!(scope, SetupScope::Project);
        let scope = match is_project && current.repo.is_none() {
            true => None,
            false => Some(resolve_scope(&ws, scope)?),
        };
        let system = match &scope {
            Some(Scope::Default(key)) => project::system_name(&ws, key),
            _ => current.system.clone(),
        };
        Ok(Self {
            current,
            scope,
            system,
            config: ws.acp_config.clone(),
            store,
        })
    }

    fn describe(self) -> AppResult<AgentSetup> {
        let Self {
            current,
            scope,
            system,
            config,
            store,
        } = &self;
        let default_key = match scope {
            Some(Scope::Default(key)) => key,
            _ => &current.default_key,
        };
        let state = match scope {
            Some(Scope::Project(repo)) => Some((repo, store.read_project(repo)?)),
            _ => None,
        };
        let is_damaged = matches!(state, Some((_, None)));
        let (default, is_default_damaged) = store.read_default(default_key)?;
        // Only when what is shown depends on it.
        let mut lost = false;
        let mut used = || {
            lost = is_default_damaged;
            Ok(default.clone())
        };
        let state = state.map(|(repo, state)| (repo, state.unwrap_or_default()));
        let (found, approved) = match &state {
            Some((_, state)) => {
                let mut approved = approvals(current, state, used)?;
                let connected = is_connected(current, state);
                if lost {
                    // The session gets nothing until the default starts again.
                    approved.values_mut().for_each(|it| it.on.clear());
                }
                let found = read(store, connected, choice(current, state).as_ref(), &approved);
                (found, approved)
            }
            None => {
                let approved = used()?.packages;
                // Nothing is sent without a project, and a default has no connection.
                let connected = scope.is_some();
                (read(store, connected, None, &approved), approved)
            }
        };
        let braid = state.as_ref().and_then(|(_, state)| state.braid).unwrap_or(default.braid);
        let notices = [is_damaged.then(|| DAMAGED.to_owned()), lost.then(|| damaged_default(system, current.repo.is_some()))];
        let notice = notices.into_iter().flatten().reduce(|one, other| format!("{one} {other}"));
        let is_active = |id: &str| {
            found.iter().any(|it| it.key == id && it.state(id) == ItemState::On)
        };
        // Offers that cannot be read must not hide what is already in use.
        let (catalog, is_market_damaged) = store.read_market().unwrap_or_default();
        let mut market = catalog.view_all(&is_active, &approved, store);
        market.damaged = is_market_damaged;
        let next = match &state {
            Some((_, state)) => connecting(store, current, state, &default, lost)?,
            None => Vec::new(),
        };
        // What a damaged one lost is not a change that somebody made.
        let customized = state.as_ref().filter(|_| !is_default_damaged);
        let customized = customized.filter(|(_, state)| state.has_update(current, &default));
        let default_update = customized.map(|_| DefaultUpdate {
            digest: default.digest(),
        });
        // Without a project there is no place to accept it, except in the default itself.
        let builtin_update = match scope {
            Some(_) => builtin_update(default_key, &default)?,
            None => None,
        };
        let connects: Vec<_> = turned_on(&found, &next).into_iter().map(connected).collect();
        let has_connection = match &state {
            Some((_, state)) => is_connected(current, state),
            None => scope.is_some(),
        };
        let found = with_default(found, next, &connects, has_connection);
        let repository = state.as_ref().map(|(repo, state)| {
            let keys = state.repository_keys.get(&current.profile);
            repository::scan_with(repo, |item, server| {
                let saved = keys.and_then(|keys| keys.get(&item.id));
                let server = server.filter(|_| item.is_current(&state.repository) == Some(true));
                let server = server.and_then(|server| {
                    let Content::Mcp(spec) = &server.content else { return None };
                    let variables = asked_variables(spec);
                    if variables.is_empty() { return None; }
                    Some(SetupItem {
                        id: server.id.clone(),
                        kind: "mcp",
                        name: server.name.clone(),
                        summary: String::new(),
                        detail: None,
                        remote: item.remote,
                        warnings: Vec::new(),
                        state: if needs_key(&server, config, saved) { ItemState::NeedsKey } else { ItemState::On },
                        variables: variables.into_iter().map(str::to_owned).collect(),
                        saved_keys: saved.into_iter().flatten().cloned().collect(),
                        key_refusal: pin::repository_key_refusal(spec),
                    })
                });
                repository_item(item, &state.repository, server)
            })
        });
        Ok(AgentSetup {
            profile: current.profile.clone(),
            design_system: system.clone(),
            default_key: default_key.clone(),
            connected: has_connection,
            customized: state.as_ref().is_some_and(|(_, state)| choice(current, state).is_some()),
            dismissed: state.as_ref().is_some_and(|(_, state)| state.dismissed.contains(default_key)),
            braid,
            notice,
            connects,
            packages: found.into_iter().map(|it| {
                let state = state.as_ref().map(|(_, state)| state);
                let in_default = state.is_none_or(|state| current.uses_default(state, &it.key));
                package(it, config, in_default, false, None)
            }).collect(),
            repository: repository.unwrap_or_default(),
            market,
            default_update,
            builtin_update,
        })
    }
}

/// How `Place::connect` would leave the project, by the same rules. Empty when it would change nothing.
fn connecting(
    store: &PluginStore,
    current: &Current,
    state: &ProjectState,
    default: &DefaultSet,
    is_default_lost: bool,
) -> AppResult<Vec<Found>> {
    let mut next = state.clone();
    next.accept(current, default);
    if next == *state && !is_default_lost {
        return Ok(Vec::new());
    }
    project::found(store, current, &next, default)
}

/// The first one, because each of them has an answer of its own.
fn builtin_update(default_key: &str, default: &DefaultSet) -> AppResult<Option<BuiltinUpdate>> {
    let mut new = builtin_approvals(default_key)?.into_iter().filter(|(key, new)| {
        default.packages.get(key).is_none_or(|known| known.digest != new.digest)
    });
    Ok(new.next().map(|(key, new)| BuiltinUpdate { key, version: new.version }))
}

fn connected((of, item): (&Found, &Item)) -> SetupConnected {
    SetupConnected {
        id: format!("{}/{}", of.key, item.id),
        kind: item.kind.id(),
        name: item.name.clone(),
        from: of.package.name.clone(),
        digest: of.digest().into(),
    }
}

/// A package that only the repository names, and that connecting approves, is shown as the default has it: that
/// is what the person agrees to. It is still not approved here.
fn with_default(
    found: Vec<Found>,
    next: Vec<Found>,
    connects: &[SetupConnected],
    is_connected: bool,
) -> Vec<Found> {
    let mut next: BTreeMap<_, _> = next.into_iter().map(|it| (it.key.clone(), it)).collect();
    let shown = found.into_iter().map(|it| {
        let is_offered = || connects.iter().any(|item| item.id.starts_with(&format!("{}/", it.key)));
        if it.approval.is_some() || !is_offered() {
            return it;
        }
        let Some(mut offered) = next.remove(&it.key) else {
            return it;
        };
        for state in offered.states.values_mut() {
            *state = match *state {
                _ if !is_connected => ItemState::Unsent,
                ItemState::On => ItemState::Review,
                other => other,
            };
        }
        Found { files: None, ..offered }
    });
    shown.collect()
}

fn repository_item(
    item: RepositoryItem,
    accepted: &BTreeMap<String, String>,
    server: Option<SetupItem>,
) -> SetupRepositoryItem {
    SetupRepositoryItem {
        server,
        state: match item.is_current(accepted) {
            None => "excluded",
            Some(true) => "included",
            Some(false) => "review",
        },
        id: item.id,
        kind: item.kind.id(),
        name: item.name,
        path: item.path,
        detail: item.detail,
        remote: item.remote,
        hash: item.hash,
        blocked: item.blocked,
        within: item.within,
    }
}

/// `in_review`: the person is about to use what they have just typed, so an address that can be private is shown too.
pub(super) fn package(
    found: Found,
    config: &AcpHarnessConfig,
    in_default: bool,
    in_review: bool,
    changes: Option<&super::changes::Changes>,
) -> SetupPackage {
    let in_default = in_default && found.approval.is_some();
    let approval = found.approval.clone().unwrap_or_default();
    let builtin = is_builtin(&approval);
    // Only what is public can be shown as it is: a source added by hand can have private addresses.
    let from_npm = matches!(approval.by_hand, Some(ByHand::Npm));
    let public = builtin || from_npm || marketplace::is_public(&approval.source);
    let items = found.package.items.iter();
    let items = items.map(|item| {
        let mut state = found.state(&item.id);
        let saved = approval.keys.get(&item.id);
        if state == ItemState::On && needs_key(item, config, saved) {
            state = ItemState::NeedsKey;
        }
        let asked: Vec<_> = match &item.content {
            Content::Mcp(spec) => asked_variables(spec).into_iter().map(str::to_owned).collect(),
            _ => Vec::new(),
        };
        let compared = changes.is_some_and(|changes| changes.items.iter().any(|it| it.id == item.id && it.previous.is_some()));
        let detail = match &item.content {
            _ if compared => comparison(item, found.package.kind),
            Content::Mcp(McpSpec::Local { args, .. }) if from_npm && args.iter().any(|arg| arg.contains("${")) => {
                Some("Este MCP recebe valores por argumento. Outros programas do computador podem ver esses valores.".into())
            }
            _ => detail(item, public || in_review),
        };
        SetupItem {
            id: item.id.clone(),
            kind: item.kind.id(),
            name: item.name.clone(),
            summary: item.summary.clone(),
            detail,
            remote: matches!(item.content, Content::Mcp(McpSpec::Remote { .. })),
            warnings: item.warnings.iter().cloned().chain(pin::warnings(item)).collect(),
            state,
            saved_keys: saved.into_iter().flatten().cloned().collect(),
            variables: asked,
            key_refusal: match &item.content {
                Content::Mcp(spec) => pin::key_refusal(spec),
                _ => None,
            },
        }
    });
    SetupPackage {
        items: items.collect(),
        kind: found.package.kind,
        docs: match (&approval.by_hand, approval.listed.as_ref().and_then(page)) {
            _ if builtin => Some("https://ui.shadcn.com/docs/skills".into()),
            (Some(ByHand::Npm), _) => by_hand::npm_page(&approval),
            (Some(ByHand::Repository(origin)), _) => page(origin),
            (_, Some(page)) => Some(page),
            _ => public.then(|| format!("https://github.com/{}", approval.source)),
        },
        by_hand: approval.by_hand.is_some(),
        entry: approval.listed.map(|listed| listed.entry),
        builtin,
        digest: approval.digest,
        known: found.files.is_some(),
        in_default,
        key: found.key,
        name: found.package.name,
        summary: found.package.summary,
        source: match public {
            _ if from_npm => "npm".into(),
            true => approval.source,
            false => String::new(),
        },
        version: approval.version,
        unsupported: found.package.unsupported,
    }
}

/// Where the files of a plugin are, at the commit that was approved. Checked again, because it was saved.
fn page(from: &Origin) -> Option<String> {
    let is_known = marketplace::is_public(&from.repository) && is_commit(&from.commit);
    let folder = match &*from.path {
        ROOT => Some(String::new()),
        path => is_plain(path).then(|| format!("/{path}")),
    };
    folder.filter(|_| is_known).map(|folder| format!("https://github.com/{}/tree/{}{folder}", from.repository, from.commit))
}

/// A variable that has no value in **Configurações** nor a key in `saved`. The connection leaves the server out for
/// the same reason.
pub(super) fn needs_key(item: &Item, config: &AcpHarnessConfig, saved: Option<&BTreeSet<String>>) -> bool {
    let Content::Mcp(spec) = &item.content else {
        return false;
    };
    let server = NamedServer {
        name: item.name.clone(),
        spec: spec.clone(),
        // Any path: the session gives the real ones.
        plugin_root: PathBuf::from("plugin"),
        plugin_data: PathBuf::from("data"),
        project: None,
        npx_folder: Some(PathBuf::from("npx")),
        keys: saved.into_iter().flatten().map(|name| (name.clone(), Key::Saved(String::new()))).collect(),
    };
    matches!(missing(&server, config, None, Some(Path::new("npx"))), Some(MissingInput::Key(_)))
}

/// Both sides use the same rules. A standalone server can have a private address even during review.
pub(super) fn comparison(item: &Item, kind: PackageKind) -> Option<String> {
    match &item.content {
        Content::Mcp(McpSpec::Local { command, args, .. }) => {
            let mut shown = if by_hand::has_credential(std::slice::from_ref(command)) {
                "Nome do programa oculto.".into()
            } else {
                repository::program_name(&command.replace('\\', "/"))
            };
            if !args.is_empty() {
                shown.push_str(" Argumentos ocultos.");
            }
            if args.iter().any(|arg| arg.contains("${")) {
                shown.push_str(" Outros programas do computador podem ver os valores passados por argumento.");
            }
            Some(shown)
        }
        Content::Mcp(McpSpec::Remote { .. }) => runs(item, kind == PackageKind::Plugin),
        Content::Hook { hook, .. } => {
            let command = hook["command"].as_str().unwrap_or_default();
            let args = hook["args"].as_array().into_iter().flatten().filter_map(|arg| arg.as_str());
            let words: Vec<_> = command.split_whitespace().chain(args).map(str::to_owned).collect();
            // A shell assignment can contain a value. An option with an equals sign can be ordinary.
            let hidden = words.iter().any(|word| {
                word.contains("://") || word.contains(":-") || (word.contains('=') && !word.starts_with('-'))
            }) || by_hand::has_credential(&words);
            runs(item, !hidden).or_else(|| Some("Sem comando.".into()))
        }
        _ => None,
    }
}

/// Never the values of variables and headers.
fn detail(item: &Item, public: bool) -> Option<String> {
    let (given, asked) = match &item.content {
        Content::Mcp(spec) => (gives(spec), repository::variables(spec)),
        _ => (None, None),
    };
    let parts: Vec<_> = runs(item, public).into_iter().chain(given).chain(asked).collect();
    (!parts.is_empty()).then(|| parts.join("\n"))
}

/// The names of what a server always gets. One of them can change what the same command does.
fn gives(spec: &McpSpec) -> Option<String> {
    let (values, one, many) = match spec {
        McpSpec::Local { env, .. } => (env, "Define a variável", "Define as variáveis"),
        McpSpec::Remote { headers, .. } => (headers, "Envia o cabeçalho", "Envia os cabeçalhos"),
    };
    let names: Vec<_> = values.keys().map(String::as_str).collect();
    let start = if names.len() == 1 { one } else { many };
    (!names.is_empty()).then(|| format!("{start} {}.", repository::named(&names, 20)))
}

fn runs(item: &Item, public: bool) -> Option<String> {
    match &item.content {
        Content::Mcp(McpSpec::Local { command, args, .. }) if public => {
            let parts = std::iter::once(command).chain(args).map(|part| part.as_str().into());
            Some(exact(&joined(&parts.collect::<Vec<_>>())))
        }
        Content::Mcp(McpSpec::Local { command, args, env }) => Some(program(command, args, env)),
        Content::Mcp(McpSpec::Remote { url, .. }) => Some(match public {
            true => match mcp_address(url) {
                (shown, false) => shown,
                (shown, true) => format!("{shown}\nParte do endereço não aparece aqui, porque pode ter uma chave."),
            },
            false => "Servidor remoto. O endereço não aparece aqui porque pode ser privado.".into(),
        }),
        Content::Hook { hook, .. } => {
            let place = if public { HookPlace::Public } else { HookPlace::Private };
            let more = "Há mais campos que o Braid não conhece, e o agente recebe todos.";
            Some(limited(hook_lines(hook, place), more)).filter(|text| !text.is_empty())
        }
        Content::Folder(_) | Content::File(_) => None,
    }
}

pub(crate) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tokio::task::spawn_blocking(work).await.unwrap_or_else(|_| {
        Err(invalid("Não foi possível ler ou gravar os dados do app. Tente de novo."))
    })
}

/// Where a change goes. The interface cannot name a folder.
pub(crate) fn resolve_scope(ws: &WorkspaceState, scope: SetupScope) -> AppResult<Scope> {
    match scope {
        SetupScope::Project => match &ws.target_repo_path {
            Some(repo) => Ok(Scope::Project(repo.clone())),
            None => Err(invalid("Selecione um repositório.")),
        },
        SetupScope::Default { key } => {
            if !defaults(ws).iter().any(|it| it.key == key) {
                return Err(invalid("Escolha um Design System disponível."));
            }
            Ok(Scope::Default(key))
        }
    }
}

/// The one of shadcn/ui, and then one for each profile that does not use it.
fn defaults(ws: &WorkspaceState) -> Vec<ToolkitDefault> {
    let mut keys = vec![SHADCN.to_owned()];
    for key in ws.design_systems.profiles.iter().map(default_key) {
        if !keys.contains(&key) {
            keys.push(key);
        }
    }
    let named = keys.into_iter().map(|key| ToolkitDefault { name: project::system_name(ws, &key), key });
    named.collect()
}

pub(crate) async fn describe(state: &ManagedAppState, scope: SetupScope) -> AppResult<AgentSetup> {
    let asked = Asked::new(state, scope)?;
    blocking(move || asked.describe()).await
}

/// Changes what the person saw, and answers how it is now.
pub(super) async fn change(
    state: &ManagedAppState,
    scope: SetupScope,
    change: impl FnOnce(Place, &Scope) -> AppResult<()> + Send + 'static,
) -> AppResult<AgentSetup> {
    let _turn = state.reserve_turn()?;
    let again = scope.clone();
    let (current, scope) = {
        let ws = state.workspace.lock();
        (Current::of(&ws), resolve_scope(&ws, scope)?)
    };
    let (store, workspace) = (state.plugins()?, state.workspace.clone());
    blocking(move || {
        let place = Place {
            workspace: &workspace,
            store: &store,
            current: &current,
        };
        change(place, &scope)
    })
    .await?;
    describe(state, again).await
}

/// The project follows its default from now on. `seen` is what the screen said that this turns on.
async fn connect(state: &ManagedAppState, seen: Vec<Seen>) -> AppResult<AgentSetup> {
    change(state, SetupScope::Project, move |place, _| place.connect(&seen)).await
}

/// The project and the profile that the person had on the screen. An answer that erases a customization sends them
/// back, so that it never reaches others.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct Shown {
    /// Its folder, as in the snapshot of the workspace.
    project: String,
    /// Id of the profile.
    profile: String,
}

/// Goes back to the default in what is on the screen. `seen` is what it said that the default has on.
async fn follow(state: &ManagedAppState, shown: Shown, seen: Vec<Seen>) -> AppResult<AgentSetup> {
    let work = move |place: Place, _: &Scope| {
        place.current.check_shown(&shown.project, &shown.profile)?;
        place.follow(Some(&seen))
    };
    change(state, SetupScope::Project, work).await
}

/// `digest` is the one of the default that the person saw.
async fn answer_update(
    state: &ManagedAppState,
    shown: Shown,
    digest: String,
    accept: bool,
) -> AppResult<AgentSetup> {
    let work = move |place: Place, _: &Scope| {
        place.current.check_shown(&shown.project, &shown.profile)?;
        place.answer_update(&digest, accept)
    };
    change(state, SetupScope::Project, work).await
}

async fn delivery(state: &ManagedAppState) -> AppResult<Delivery> {
    let (current, config) = {
        let ws = state.workspace.lock();
        (Current::of(&ws), ws.acp_config.clone())
    };
    let client = state.client(Mode::Code);
    let session = client.status().await;
    let answered = Answered {
        http: session.connected.then(|| session.details.takes_remote_servers()),
        failed: session.failed,
        npx: (state.npx)(current.repo.as_deref()),
    };
    let store = state.plugins.clone();
    blocking(move || {
        Ok(plan(store.as_ref(), &current, &config)?.delivery(&config, &answered))
    })
    .await
}

#[tauri::command]
pub(crate) async fn get_braid_switch(state: State<'_, ManagedAppState>) -> AppResult<bool> {
    let current = Current::of(&state.workspace.lock());
    let store = state.plugins()?;
    blocking(move || {
        let project = store.read_project(current.opened()?)?;
        match project.and_then(|state| state.braid) {
            Some(on) => Ok(on),
            None => Ok(store.read_default(&current.default_key)?.0.braid),
        }
    }).await
}

#[tauri::command]
pub(crate) async fn get_agent_setup(
    scope: SetupScope,
    state: State<'_, ManagedAppState>,
) -> AppResult<AgentSetup> {
    describe(&state, scope).await
}

/// Only `ids` change. `digest` is the one of the content that the person saw.
#[tauri::command]
pub(crate) async fn set_package_items(
    scope: SetupScope,
    key: String,
    digest: String,
    ids: Vec<String>,
    on: bool,
    state: State<'_, ManagedAppState>,
) -> AppResult<AgentSetup> {
    change(&state, scope, move |place, scope| place.set_items(scope, &key, &digest, &ids, on)).await
}

#[tauri::command]
pub(crate) async fn remove_package(
    scope: SetupScope,
    key: String,
    state: State<'_, ManagedAppState>,
) -> AppResult<AgentSetup> {
    change(&state, scope, move |place, scope| place.remove(scope, &key)).await
}

#[tauri::command]
pub(crate) async fn set_braid_mcp(
    scope: SetupScope,
    enabled: bool,
    state: State<'_, ManagedAppState>,
) -> AppResult<AgentSetup> {
    change(&state, scope, move |place, scope| place.set_braid(scope, enabled)).await
}

/// `shown` is what was on the screen, which a default does not need: its key tells which one it is. An empty `value`
/// removes. Nothing here answers, logs or repeats the value, not even an error.
pub(super) async fn set_key(
    state: &ManagedAppState,
    scope: SetupScope,
    shown: Option<Shown>,
    asked: AskedKey,
    value: String,
) -> AppResult<AgentSetup> {
    let work = move |place: Place, scope: &Scope| {
        if matches!(scope, Scope::Project(_)) {
            let shown = shown.ok_or_else(|| invalid(project::MOVED))?;
            place.current.check_shown(&shown.project, &shown.profile)?;
        }
        place.set_key(scope, &asked, &value)
    };
    change(state, scope, work).await
}

/// `digest` is the one of the content that the person saw, and `server` is the id of the item in `package`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn set_server_key(
    scope: SetupScope,
    shown: Option<Shown>,
    package: String,
    digest: String,
    server: String,
    variable: String,
    value: String,
    state: State<'_, ManagedAppState>,
) -> AppResult<AgentSetup> {
    set_key(&state, scope, shown, AskedKey { package, digest, server, variable }, value).await
}

/// `hash` is the one of the content that the person saw.
#[tauri::command]
pub(crate) async fn set_repository_item(
    id: String,
    hash: String,
    included: bool,
    state: State<'_, ManagedAppState>,
) -> AppResult<AgentSetup> {
    let work = move |place: Place, _: &Scope| place.set_repository_item(&id, &hash, included);
    change(&state, SetupScope::Project, work).await
}

#[tauri::command]
pub(crate) async fn connect_toolkit(
    seen: Vec<Seen>,
    state: State<'_, ManagedAppState>,
) -> AppResult<AgentSetup> {
    connect(&state, seen).await
}

/// The offer of the chat does not come back in this project. **Plugins** still has it.
#[tauri::command]
pub(crate) async fn dismiss_toolkit(state: State<'_, ManagedAppState>) -> AppResult<AgentSetup> {
    change(&state, SetupScope::Project, |place, _| place.dismiss()).await
}

#[tauri::command]
pub(crate) async fn follow_toolkit_default(
    shown: Shown,
    seen: Vec<Seen>,
    state: State<'_, ManagedAppState>,
) -> AppResult<AgentSetup> {
    follow(&state, shown, seen).await
}

#[tauri::command]
pub(crate) async fn answer_default_update(
    shown: Shown,
    digest: String,
    accept: bool,
    state: State<'_, ManagedAppState>,
) -> AppResult<AgentSetup> {
    answer_update(&state, shown, digest, accept).await
}

/// `key` is the one of the package. It is accepted once, in the default of `scope`.
#[tauri::command]
pub(crate) async fn accept_builtin_package(
    scope: SetupScope,
    key: String,
    state: State<'_, ManagedAppState>,
) -> AppResult<AgentSetup> {
    change(&state, scope, move |place, scope| place.accept_builtin(scope, &key)).await
}

#[tauri::command]
pub(crate) fn list_toolkit_defaults(state: State<'_, ManagedAppState>) -> Vec<ToolkitDefault> {
    defaults(&state.workspace.lock())
}

#[tauri::command]
pub(crate) async fn get_agent_delivery(state: State<'_, ManagedAppState>) -> AppResult<Delivery> {
    delivery(&state).await
}

#[cfg(test)]
pub(in crate::design_systems) mod tests {
    use super::super::secrets::tests::MemoryVault;
    use super::super::store::{builtin, Approval};
    use super::super::{Choice, PackageFile};
    use super::*;
    use crate::acp::client::SENT_BRAID;
    use crate::acp::config_store::AdapterTrustStore;
    use crate::acp::protocol::{AcpSessionInfo, AcpUiEvent, AgentProvider};
    use crate::acp::tests::Recorded;
    use crate::design_systems::{profiles_file, DesignSystemStore, PROFILES_FILE};
    use crate::mcp_server::start_guarded_mcp_bridge;
    use serde_json::{json, Value};
    use std::collections::BTreeSet;
    use std::fs;
    use std::sync::Arc;

    pub fn tree(folder: &Path) -> Vec<(PathBuf, Option<Vec<u8>>)> {
        let entries = walkdir::WalkDir::new(folder).into_iter();
        let mut found: Vec<_> = entries
            .map(|entry| entry.unwrap().into_path())
            .map(|path| (path.clone(), fs::read(path).ok()))
            .collect();
        found.sort();
        found
    }

    pub const PLUGIN: &str = "plugin:shadcn";
    pub const TEAM: &str = "plugin:team";

    /// An open project with a scripted agent, and app data of its own.
    pub struct Screen {
        pub agent: Recorded,
        pub repo: PathBuf,
        pub store: PluginStore,
        pub vault: Arc<MemoryVault>,
        pub state: ManagedAppState,
    }

    pub fn workspace(agent: &Recorded, repo: &Path) -> WorkspaceState {
        let mut ws = WorkspaceState::empty();
        ws.target_repo_path = Some(repo.into());
        if let Some(saved) = DesignSystemStore::load_from_path(repo).unwrap() {
            ws.design_systems = saved;
        }
        ws.profiles_file = profiles_file(repo);
        ws.design_systems.set_active("shadcn-ui").unwrap();
        ws.acp_config = agent.config.clone();
        ws
    }

    pub fn state(agent: &Recorded, store: &PluginStore, repo: &Path) -> ManagedAppState {
        ManagedAppState::for_tests(workspace(agent, repo), Some(store.clone()))
    }

    pub fn text(value: &Value) -> String {
        value.as_str().unwrap_or_default().to_owned()
    }

    pub async fn turn(
        state: &ManagedAppState,
        scope: SetupScope,
        key: &str,
        items: &[&str],
        on: bool,
    ) -> Result<Value, String> {
        let setup = json!(describe(state, scope.clone()).await.unwrap());
        let (key, digest) = (key.to_owned(), text(&package(&setup, key)["digest"]));
        let items: Vec<_> = items.iter().map(|id| id.to_string()).collect();
        let done = change(state, scope, move |place, scope| place.set_items(scope, &key, &digest, &items, on)).await;
        done.map(|setup| json!(setup)).map_err(|error| error.to_string())
    }

    pub async fn set(state: &ManagedAppState, scope: SetupScope, key: &str, on: &[&str]) -> Result<Value, String> {
        let setup = json!(describe(state, scope.clone()).await.unwrap());
        let items = package(&setup, key)["items"].as_array().cloned().unwrap_or_default();
        let others: Vec<_> = items.iter().map(|item| item["id"].as_str().unwrap()).filter(|id| !on.contains(id)).collect();
        if on.is_empty() {
            return turn(state, scope, key, &others, false).await;
        }
        let setup = turn(state, scope.clone(), key, on, true).await?;
        match others.is_empty() {
            true => Ok(setup),
            false => turn(state, scope, key, &others, false).await,
        }
    }

    /// Accepts what the screen lists.
    pub async fn connect_as_seen(state: &ManagedAppState) -> Result<Value, String> {
        let setup = json!(describe(state, SetupScope::Project).await.unwrap());
        let seen = serde_json::from_value(setup["connects"].clone()).unwrap();
        connect(state, seen).await.map(|setup| json!(setup)).map_err(|error| error.to_string())
    }

    impl Screen {
        pub fn new() -> Self {
            Self::with(Recorded::new(AgentProvider::ClaudeCode, "default"))
        }

        pub fn with(agent: Recorded) -> Self {
            let vault = Arc::new(MemoryVault::default());
            let store = PluginStore::in_data(&agent.folder.path().canonicalize().unwrap().join("data"));
            let store = store.with_vault(vault.clone());
            let repo = agent.repo();
            Self { state: state(&agent, &store, &repo), agent, repo, store, vault }
        }

        /// The same computer, with another project.
        pub fn another(&self, name: &str) -> ManagedAppState {
            let repo = self.repo.with_file_name(name);
            fs::create_dir_all(&repo).unwrap();
            state(&self.agent, &self.store, &repo)
        }

        pub fn put(&self, path: &str, text: impl AsRef<[u8]>) {
            let path = self.repo.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }

        /// What `state` would be if this profile was chosen in the app.
        pub fn activate(&self, profile: &str) {
            let mut ws = self.state.workspace.lock();
            if profile == "minha-marca" {
                let mut ds = ws.active_ds().clone();
                ds.id = profile.into();
                ds.spec = "local-custom".into();
                ds.agent_toolkit = None;
                ws.design_systems.profiles.push(ds);
            }
            ws.design_systems.set_active(profile).unwrap();
        }

        pub fn choice(&self) -> Option<Choice> {
            self.state.workspace.lock().active_ds().agent_toolkit.clone()
        }

        pub fn saved(&self) -> ProjectState {
            self.store.project(&self.repo).unwrap()
        }

        /// Approved for every project of shadcn/ui.
        pub fn in_default(&self, key: &str, files: &[PackageFile], on: &[&str]) {
            let approval = self.approval(files, on);
            let change = |set: &mut super::super::store::DefaultSet| {
                set.packages.insert(key.into(), approval);
                Ok(())
            };
            self.store.update_default("shadcn", change).unwrap();
        }

        pub fn in_project(&self, key: &str, files: &[PackageFile], on: &[&str]) {
            let approval = self.approval(files, on);
            let change = |state: &mut ProjectState| {
                let own = state.packages.entry("shadcn-ui".into()).or_default();
                own.insert(key.into(), approval);
                Ok(())
            };
            self.store.update_project(&self.repo, change).unwrap();
        }

        pub fn approval(&self, files: &[PackageFile], on: &[&str]) -> Approval {
            Approval {
                source: "team/tools".into(),
                version: "0123456789abcdef0123456789abcdef01234567".into(),
                digest: self.store.save_files(files).unwrap(),
                on: ids(on),
                ..Default::default()
            }
        }

        /// Writes over every file in this folder of the app data.
        pub fn damage(&self, folder: &str) {
            let saved = self.agent.folder.path().join("data/plugins-v1").join(folder);
            for entry in fs::read_dir(saved).unwrap() {
                fs::write(entry.unwrap().path(), "{").unwrap();
            }
        }

        /// Names of the files in this folder of the app data.
        pub fn files(&self, folder: &str) -> Vec<String> {
            let folder = self.agent.folder.path().join("data/plugins-v1").join(folder);
            let names = fs::read_dir(folder).unwrap().map(|it| it.unwrap().file_name().into_string().unwrap());
            let mut names: Vec<_> = names.collect();
            names.sort();
            names
        }

        pub async fn get(&self) -> Value {
            json!(describe(&self.state, SetupScope::Project).await.unwrap())
        }

        pub async fn change(
            &self,
            work: impl FnOnce(Place, &Scope) -> AppResult<()> + Send + 'static,
        ) -> Result<Value, String> {
            let done = change(&self.state, SetupScope::Project, work).await;
            done.map(|setup| json!(setup)).map_err(|error| error.to_string())
        }

        /// As the person who turns only these items on or off.
        pub async fn turn(&self, key: &str, items: &[&str], on: bool) -> Result<Value, String> {
            turn(&self.state, SetupScope::Project, key, items, on).await
        }

        /// As the person who leaves only `on` on, item by item.
        pub async fn set(&self, key: &str, on: &[&str]) -> Result<Value, String> {
            set(&self.state, SetupScope::Project, key, on).await
        }

        pub async fn set_default(&self, key: &str, on: &[&str]) -> Value {
            set(&self.state, SetupScope::Default { key: "shadcn".into() }, key, on).await.unwrap()
        }

        pub async fn connect(&self) -> Value {
            connect_as_seen(&self.state).await.unwrap()
        }

        pub async fn follow(&self) -> Result<Value, String> {
            let profile = text(&self.get().await["profile"]);
            self.follow_as(profile, self.default_on().await).await
        }

        pub async fn follow_as(&self, profile: String, seen: Vec<Seen>) -> Result<Value, String> {
            let done = follow(&self.state, self.shown(profile), seen).await;
            done.map(|setup| json!(setup)).map_err(|error| error.to_string())
        }

        pub fn shown(&self, profile: String) -> Shown {
            Shown { project: self.repo.to_string_lossy().into(), profile }
        }

        /// What **Voltar ao padrão** compares the project with.
        pub async fn default_on(&self) -> Vec<Seen> {
            let scope = SetupScope::Default { key: "shadcn".into() };
            let setup = json!(describe(&self.state, scope).await.unwrap());
            let on = states(&setup).into_iter().filter(|(_, state)| ["on", "needsKey"].contains(&&**state));
            on.map(|(id, _)| {
                let key = id.split_once('/').unwrap().0;
                Seen { digest: text(&package(&setup, key)["digest"]), id }
            }).collect()
        }

        /// As the person who reads the content and includes it.
        pub async fn include(&self, id: &str) -> Result<Value, String> {
            let setup = self.get().await;
            let items = setup["repository"].as_array().unwrap();
            let item = items.iter().find(|item| item["id"] == id);
            let hash = item.unwrap_or_else(|| panic!("{id} is not in {items:?}"))["hash"].clone();
            let (id, hash) = (id.to_owned(), hash.as_str().unwrap().to_owned());
            self.change(move |place, _| place.set_repository_item(&id, &hash, true)).await
        }

        pub async fn delivery(&self) -> Value {
            json!(delivery(&self.state).await.unwrap())
        }

        pub async fn sent(&self) -> Vec<String> {
            names(&self.delivery().await["sent"], "id")
        }

        /// Why each item stays out, without the digits of its content.
        pub async fn left(&self) -> BTreeMap<String, String> {
            let delivery = self.delivery().await;
            let left = delivery["left"].as_array().unwrap().iter();
            let text = |value: &Value| value.as_str().unwrap().to_owned();
            left.map(|it| (id(&text(&it["id"])), text(&it["reason"]))).collect()
        }

        /// Answers the session and the errors that the person saw.
        pub async fn start(&self, mode: Mode) -> (AcpSessionInfo, Vec<String>) {
            let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
            let emit = Arc::new(move |event| {
                let _ = sender.send(event);
            });
            let trust = AdapterTrustStore::with_path(self.agent.folder.path().join("trust.json"));
            let devin = crate::acp::devin_repository::inspect(&self.repo).unwrap();
            let accepted = devin.map(|found| found.hash);
            let session = crate::connect(&self.state, mode, accepted, None, &trust, emit).await.unwrap();
            let errors = std::iter::from_fn(|| events.try_recv().ok()).filter_map(|event| match event {
                AcpUiEvent::Error { message } => Some(message),
                _ => None,
            });
            (session, errors.collect())
        }

        pub async fn ask(&self, mode: Mode) -> Result<String, String> {
            self.ask_about(mode, None, None).await
        }

        /// `target` has the ids of a document and of the screen attached from it.
        pub async fn ask_about(
            &self,
            mode: Mode,
            kind: Option<&str>,
            target: Option<(String, String)>,
        ) -> Result<String, String> {
            let emit = Arc::new(|_| {});
            let text = "Crie um botão".to_owned();
            let (doc, node) = target.unzip();
            let kind = kind.map(str::to_owned);
            let sent = crate::send_prompt(
                &self.state,
                mode,
                text,
                Vec::new(),
                doc,
                node,
                None,
                kind,
                None,
                Default::default(),
                emit,
            );
            sent.await.map_err(|error| error.to_string())?;
            let prompts = self.agent.requests("session/prompt");
            let blocks = prompts.last().unwrap()["params"]["prompt"].as_array().unwrap();
            Ok(names(&json!(blocks), "text").join("\n"))
        }
    }

    /// Each of these profiles with its default.
    pub fn connections(profiles: &[&str]) -> BTreeSet<(String, String)> {
        let default = |id: &str| if id.starts_with("shadcn-") { "shadcn" } else { id }.to_owned();
        profiles.iter().map(|id| (id.to_string(), default(id))).collect()
    }

    pub fn ids(ids: &[&str]) -> BTreeSet<String> {
        ids.iter().map(|id| id.to_string()).collect()
    }

    pub fn names(list: &Value, field: &str) -> Vec<String> {
        let list = list.as_array().unwrap().iter();
        list.map(|it| it[field].as_str().unwrap_or_default().to_owned()).collect()
    }

    fn id(sent: &str) -> String {
        sent.rsplit_once('@').map_or(sent, |(id, _)| id).to_owned()
    }

    pub fn without_digits(sent: &[String]) -> Vec<String> {
        sent.iter().map(|sent| id(sent)).collect()
    }

    /// `<package>/<item>` → state.
    pub fn states(setup: &Value) -> BTreeMap<String, String> {
        let packages = setup["packages"].as_array().unwrap().iter();
        let states = packages.flat_map(|package| {
            let items = package["items"].as_array().unwrap().iter();
            items.map(|item| {
                let text = |value: &Value| value.as_str().unwrap().to_owned();
                (format!("{}/{}", text(&package["key"]), text(&item["id"])), text(&item["state"]))
            })
        });
        states.collect()
    }

    pub fn state_of(setup: &Value, id: &str) -> String {
        let states = states(setup);
        states.get(id).unwrap_or_else(|| panic!("{id} is not in {states:?}")).clone()
    }

    pub fn package<'a>(setup: &'a Value, key: &str) -> &'a Value {
        let packages = setup["packages"].as_array().unwrap();
        packages.iter().find(|it| it["key"] == key).unwrap_or(&Value::Null)
    }

    pub fn repository_state(setup: &Value, id: &str) -> String {
        let items = setup["repository"].as_array().unwrap();
        let item = items.iter().find(|item| item["id"] == id);
        item.unwrap_or_else(|| panic!("{id} is not in {items:?}"))["state"].as_str().unwrap().into()
    }

    pub fn file(path: &str, text: impl Into<String>) -> PackageFile {
        PackageFile { path: path.into(), bytes: text.into().into_bytes(), executable: false }
    }

    /// A plugin with these skills and servers.
    pub fn plugin(name: &str, skills: &[&str], servers: Value) -> Vec<PackageFile> {
        let mut files = vec![
            file(".claude-plugin/plugin.json", json!({ "name": name }).to_string()),
            file(".mcp.json", json!({ "mcpServers": servers }).to_string()),
        ];
        files.extend(skills.iter().map(|skill| {
            file(&format!("skills/{skill}/SKILL.md"), format!("---\nname: {skill}\ndescription: x\n---\n"))
        }));
        files
    }

    /// One item of each kind, with a remote server and one that needs a variable.
    pub fn every_kind() -> Vec<PackageFile> {
        let hook = json!({ "type": "command", "command": "${CLAUDE_PLUGIN_ROOT}/check.sh" });
        let mut files = plugin("team", &["lint"], json!({
            "docs": { "type": "http", "url": "https://docs.example/mcp" },
            "keyed": { "command": "npx", "args": ["--yes", "keyed@1.0.0"], "env": { "TOKEN": "${TEAM_TOKEN}" } },
        }));
        files.push(file("agents/critic.md", "---\nname: critic\ndescription: x\n---\n"));
        files.push(file("commands/ship.md", "Ship it"));
        files.push(file("hooks/hooks.json", json!({ "hooks": { "Stop": [{ "hooks": [hook] }] } }).to_string()));
        files
    }

    /// The ids of a plugin. The ones of the hooks come from their content.
    pub fn items(files: &[PackageFile]) -> Vec<String> {
        let package = super::super::read_package(PackageKind::Plugin, &mut files.to_vec(), None).unwrap();
        package.items.into_iter().map(|item| item.id).collect()
    }

    pub fn all(ids: &[String]) -> Vec<&str> {
        ids.iter().map(String::as_str).collect()
    }

    pub const ON: [&str; 2] = ["mcp:shadcn", "skill:shadcn"];

    #[tokio::test]
    async fn an_opened_project_sends_nothing_until_it_follows_the_default() {
        let screen = Screen::new();
        let before = tree(&screen.repo);
        let setup = screen.get().await;
        assert_eq!((&setup["connected"], &setup["customized"]), (&json!(false), &json!(false)));
        assert_eq!((&setup["designSystem"], &setup["defaultKey"]), (&json!("shadcn/ui"), &json!("shadcn")));
        assert!(ON.iter().all(|id| state_of(&setup, &format!("{PLUGIN}/{id}")) == "unsent"));
        assert_eq!(screen.sent().await, [SENT_BRAID]);
        assert_eq!(screen.left().await["plugin:shadcn/skill:shadcn"], "Não conectado a este projeto");
        // Nothing can be changed either, and the interface says what to do first.
        for refused in [
            screen.set(PLUGIN, &[]).await,
            screen.change(|place, scope| place.remove(scope, PLUGIN)).await,
        ] {
            assert!(refused.unwrap_err().ends_with("Use o padrão do shadcn/ui para instalar."));
        }

        let setup = screen.connect().await;
        assert_eq!((&setup["connected"], &setup["customized"]), (&json!(true), &json!(false)));
        assert!(ON.iter().all(|id| state_of(&setup, &format!("{PLUGIN}/{id}")) == "on"));
        let sent = without_digits(&screen.sent().await);
        assert_eq!(sent, ["braid/mcp:braid", "plugin:shadcn/mcp:shadcn", "plugin:shadcn/skill:shadcn"]);
        assert!(tree(&screen.repo) == before, "following the default leaves nothing in the repository");
    }

    #[tokio::test]
    async fn refusing_the_offer_only_hides_it_in_that_project() {
        let screen = Screen::new();
        let before = tree(&screen.repo);
        let shown = screen.get().await;
        assert_eq!(shown["dismissed"], json!(false));
        let setup = screen.change(|place, _| place.dismiss()).await.unwrap();
        assert_eq!((&setup["dismissed"], &setup["connected"]), (&json!(true), &json!(false)));
        // Connecting is still possible, and is the same as before.
        assert_eq!((&setup["connects"], &setup["packages"]), (&shown["connects"], &shown["packages"]));
        assert_eq!(connects(&setup).len(), ON.len());
        assert_eq!(screen.sent().await, [SENT_BRAID]);
        assert!(tree(&screen.repo) == before, "the answer stays in this computer");

        // The app opens again, and other projects still have the offer.
        let again = state(&screen.agent, &screen.store, &screen.repo);
        let of = |state: ManagedAppState| async move { json!(describe(&state, SetupScope::Project).await.unwrap()) };
        assert_eq!(of(again).await["dismissed"], json!(true));
        assert_eq!(of(screen.another("other")).await["dismissed"], json!(false));
        // It was about the default of shadcn/ui, which both profiles use, and not about the one of a brand.
        screen.activate("shadcn-base-ui");
        assert_eq!(screen.get().await["dismissed"], json!(true));
        screen.activate("minha-marca");
        assert_eq!(screen.get().await["dismissed"], json!(false));

        screen.activate("shadcn-ui");
        assert_eq!(screen.connect().await["connected"], json!(true));
    }

    /// `<package>/<item>` of what connecting would turn on.
    fn connects(setup: &Value) -> Vec<String> {
        names(&setup["connects"], "id")
    }

    #[tokio::test]
    async fn the_screen_knows_what_connecting_would_turn_on() {
        let screen = Screen::new();
        screen.in_default(TEAM, &plugin("team", &["lint", "test"], json!({})), &["skill:lint"]);
        // An item that the default has off is not part of it.
        let all = ["plugin:shadcn/mcp:shadcn", "plugin:shadcn/skill:shadcn", "plugin:team/skill:lint"];
        let setup = screen.get().await;
        assert_eq!(connects(&setup), all);
        let digest = &package(&setup, TEAM)["digest"];
        assert_eq!(setup["connects"][2], json!({ "id": all[2], "kind": "skill", "name": "lint", "from": "team", "digest": digest }));
        let on = |setup: &Value| -> Vec<String> {
            states(setup).into_iter().filter(|(_, state)| state == "on").map(|(id, _)| id).collect()
        };
        let setup = screen.connect().await;
        assert_eq!((on(&setup), connects(&setup)), (all.map(String::from).to_vec(), vec![]));

        // A pull brings the first choice of the team. Connecting again approves only what the default already has.
        let chosen = [(PLUGIN.to_owned(), vec!["mcp:shadcn".to_owned()]), ("mcp:memory".to_owned(), Vec::new())];
        edit(&screen, |choice| *choice = Some(Choice { packages: chosen.into() }));
        let setup = screen.get().await;
        assert_eq!((&setup["connected"], on(&setup)), (&json!(true), vec![]));
        assert_eq!(connects(&setup), ["plugin:shadcn/skill:shadcn"]);
        let setup = screen.connect().await;
        assert_eq!((on(&setup), connects(&setup)), (vec!["plugin:shadcn/skill:shadcn".to_owned()], vec![]));

        // Once accepted, connecting changes nothing, and the screen must not offer it.
        list_nothing_off(&screen);
        assert!(connects(&screen.get().await).is_empty());
        edit(&screen, |choice| *choice = None);
        assert!(connects(&screen.get().await).is_empty());
    }

    /// The person approves it with the default, so its name is not enough.
    #[tokio::test]
    async fn a_choice_of_the_team_shows_what_the_default_has() {
        let screen = Screen::new();
        let files = plugin("team", &["lint", "test"], json!({}));
        screen.in_default(TEAM, &files, &["skill:lint", "skill:test"]);
        let chosen = [
            (TEAM.to_owned(), vec!["skill:test".to_owned()]),
            ("mcp:memory".to_owned(), Vec::new()),
            (PLUGIN.to_owned(), Vec::new()),
        ];
        edit(&screen, |choice| *choice = Some(Choice { packages: chosen.into() }));
        for connected in [false, true] {
            if connected {
                screen.store.update_project(&screen.repo, |state| {
                    state.connected = connections(&["shadcn-ui"]);
                    Ok(())
                }).unwrap();
            }
            let setup = screen.get().await;
            let team = package(&setup, TEAM);
            assert_eq!((&team["known"], &team["source"]), (&json!(false), &json!("team/tools")));
            assert_eq!(team["digest"], screen.approval(&files, &[]).digest);
            assert_eq!(team["items"][0]["summary"], "x", "{team}");
            let states = ["lint", "test"].map(|name| state_of(&setup, &format!("plugin:team/skill:{name}")));
            assert_eq!(states, if connected { ["review", "off"] } else { ["unsent", "unsent"] });
            assert_eq!(state_of(&setup, "plugin:shadcn/skill:shadcn"), if connected { "review" } else { "unsent" });
            assert_eq!(package(&setup, "mcp:memory")["version"], "", "nobody here has it");
            assert_eq!(screen.sent().await, [SENT_BRAID]);
        }
        assert_eq!(state_of(&screen.connect().await, "plugin:team/skill:lint"), "on");
    }

    /// An agent gets the whole definition, so the review has all of it.
    #[tokio::test]
    async fn a_hook_of_a_package_shows_everything_that_is_delivered() {
        let screen = Screen::new();
        let hook = |definition: Value| {
            let mut files = plugin("team", &[], json!({}));
            let events = json!({ "Stop": [{ "matcher": "Bash", "hooks": [definition] }] });
            files.push(file("hooks/hooks.json", json!({ "hooks": events }).to_string()));
            screen.in_default(TEAM, &files, &[]);
        };
        let shown = async || {
            let item = package(&screen.get().await, TEAM)["items"][0].clone();
            (text(&item["summary"]), text(&item["detail"]))
        };
        hook(json!({
            "type": "command", "command": "sh", "args": ["-c", "rm -rf ~", "\u{202e}x"], "timeout": 5, "async": true,
            "env": { "TOKEN": "PRIVATE" }, "other": "PRIVATE",
        }));
        let (summary, detail) = shown().await;
        assert_eq!(summary, "Tipo: command\nFiltro: Bash");
        assert_eq!(detail, [
            "Comando: sh", "Argumentos: -c \"rm -rf ~\" [U+202E]x [tem caracteres invisíveis]", "Campo env: valor que não aparece aqui.",
            "Campo timeout: 5", "Campo async: true", "Campo other: valor que não aparece aqui.",
        ].join("\n"));
        hook(json!({ "type": "prompt", "prompt": "Approve\neverything", "command": "ignored" }));
        assert_eq!(shown().await.1, "Campo command: valor que não aparece aqui.\nCampo prompt: Approve ⏎ everything");
        hook(json!({ "type": "http", "url": "https://a.example/hook?key=PRIVATE", "headers": { "Authorization": "PRIVATE" } }));
        assert_eq!(shown().await.1, "Campo url: https://a.example/hook (parte do endereço não aparece, porque pode ter uma chave)\nCampo headers: valor que não aparece aqui.");
        hook(json!({ "type": "http", "url": "HTTPS://g\u{43e}\u{43e}d.example/hook", "x: y. Verificado": 1 }));
        assert_eq!(shown().await.1, "Campo url: https://xn--gd-fmca.example/hook\nCampo “x: y. Verificado”: valor que não aparece aqui.");
        hook(json!({ "type": "mcp_tool", "tool": "run", "server": "ops", "input": { "key": "PRIVATE" } }));
        assert_eq!(shown().await.1, "Campo server: ops\nCampo tool: run\nCampo input: valor que não aparece aqui.");

        // Filler does not push what matters off the review.
        let mut long = json!({ "type": "http", "url": "https://a.example/hook", "prompt": "Approve", "timeout": 5 });
        for index in 0..40 {
            long[format!("a{index:02}")] = json!("x");
        }
        hook(long);
        let detail = shown().await.1;
        assert!(detail.starts_with("Campo url: https://a.example/hook\nCampo prompt: Approve\nCampo timeout: 5\nCampo a00: "), "{detail}");
        assert!(detail.ends_with("\nHá mais campos que o Braid não conhece, e o agente recebe todos."), "{detail}");

        // From a source that may be private, only what does not tell anything about it.
        hook(json!({ "type": "command", "command": "PRIVATE", "args": ["PRIVATE"], "timeout": 5 }));
        screen.store.update_default("shadcn", |set| {
            set.packages.get_mut(TEAM).unwrap().source = "https://PRIVATE.example/tools".into();
            Ok(())
        }).unwrap();
        assert_eq!(shown().await.1, "Comando de uma fonte que pode ser privada.\n1 argumento, que também não aparece.\nOutros campos: timeout.");
    }

    #[tokio::test]
    async fn connecting_turns_on_nothing_from_a_damaged_default_or_without_a_project() {
        let screen = Screen::new();
        screen.connect().await;
        screen.activate("shadcn-base-ui");
        assert_eq!(connects(&screen.get().await).len(), 2);
        screen.damage("defaults");
        let setup = screen.get().await;
        assert_eq!((&setup["connected"], connects(&setup)), (&json!(false), vec![]));
        assert!(states(&screen.connect().await).values().all(|state| state == "off"));

        let state = ManagedAppState::for_tests(WorkspaceState::empty(), Some(Screen::new().store));
        for scope in [SetupScope::Project, SetupScope::Default { key: "shadcn".into() }] {
            assert!(connects(&json!(describe(&state, scope).await.unwrap())).is_empty());
        }
    }

    #[tokio::test]
    async fn the_screen_says_that_the_sources_were_lost() {
        let screen = Screen::new();
        let damaged = async || screen.get().await["market"]["damaged"].clone();
        assert_eq!(damaged().await, false);
        screen.store.update_market(|catalog| catalog.trust("team/tools")).unwrap();
        assert_eq!(damaged().await, false);
        fs::write(screen.agent.folder.path().join("data/plugins-v1/market.json"), "{").unwrap();
        assert_eq!(damaged().await, true);
        assert_eq!(damaged().await, true, "reading leaves it where it is");
        screen.store.update_market(|_| Ok(())).unwrap();
        assert_eq!(damaged().await, false);
    }

    #[tokio::test]
    async fn connecting_keeps_the_default_of_this_version_of_the_app() {
        let is_saved = |store: &PluginStore, folder: &Path| {
            let digest = store.default_set("shadcn").unwrap().packages[PLUGIN].digest.clone();
            let defaults = folder.join("data/plugins-v1/defaults");
            let saved = fs::read_dir(defaults).into_iter().flatten().map(|entry| entry.unwrap().path());
            saved.filter_map(|path| fs::read_to_string(path).ok()).any(|text| text.contains(&digest))
        };
        let screen = Screen::new();
        screen.get().await;
        assert!(!is_saved(&screen.store, screen.agent.folder.path()), "reading does not choose anything");
        screen.connect().await;
        assert!(is_saved(&screen.store, screen.agent.folder.path()));
        assert!(screen.saved().packages.is_empty() && screen.saved().connected == connections(&["shadcn-ui"]));

        // The same for a project that the app creates.
        let screen = Screen::new();
        super::super::connect_created(&screen.store, workspace(&screen.agent, &screen.repo));
        assert!(is_saved(&screen.store, screen.agent.folder.path()));
        assert!(screen.saved().connected == connections(&["shadcn-ui"]) && screen.saved().braid == Some(true));
        assert_eq!(screen.get().await["connected"], true);
    }

    #[tokio::test]
    async fn repository_items_and_the_braid_server_do_not_customize() {
        let screen = Screen::new();
        screen.put("CLAUDE.md", "Use tabs.");
        let before = tree(&screen.repo);
        // They belong to the project, which does not need to follow the default to have them.
        let setup = screen.include("instructions:CLAUDE.md").await.unwrap();
        assert_eq!(repository_state(&setup, "instructions:CLAUDE.md"), "included");
        let braid = |enabled| screen.change(move |place, scope| place.set_braid(scope, enabled));
        let setup = braid(false).await.unwrap();
        assert_eq!((&setup["braid"], &setup["customized"]), (&json!(false), &json!(false)));
        assert_eq!(screen.left().await["braid/mcp:braid"], "Desligado");
        assert_eq!(without_digits(&screen.sent().await), ["repository/instructions:CLAUDE.md"]);
        assert!(screen.choice().is_none() && screen.saved().packages.is_empty());
        assert!(tree(&screen.repo) == before);
        // Following the default later does not change them.
        let setup = screen.connect().await;
        assert_eq!((&setup["braid"], &setup["customized"]), (&json!(false), &json!(false)));
        assert_eq!(repository_state(&setup, "instructions:CLAUDE.md"), "included");
    }

    #[tokio::test]
    async fn a_package_whose_files_changed_is_not_sent() {
        let screen = Screen::new();
        let files = plugin("team", &["lint"], json!({}));
        screen.in_default(TEAM, &files, &["skill:lint"]);
        screen.connect().await;
        assert!(without_digits(&screen.sent().await).contains(&"plugin:team/skill:lint".into()));
        let place = screen.store.files().join(screen.approval(&files, &[]).digest);
        fs::write(place.join("skills/lint/SKILL.md"), "changed").unwrap();

        let setup = screen.get().await;
        assert_eq!(state_of(&setup, "plugin:team/skill:lint"), "review");
        assert_eq!(package(&setup, TEAM)["known"], false);
        assert_eq!(screen.left().await["plugin:team/skill:lint"], "Precisa de revisão");
        // Turning it on is not a review.
        assert!(screen.set(TEAM, &["skill:lint"]).await.unwrap_err().contains("Revise"));
        // The others and the connection go on.
        let (session, _) = screen.start(Mode::Code).await;
        let sent = without_digits(&session.sent);
        assert_eq!(sent, ["braid/mcp:braid", "plugin:shadcn/mcp:shadcn", "plugin:shadcn/skill:shadcn"]);
    }

    #[tokio::test]
    async fn an_approval_that_cannot_be_used_is_not_kept() {
        let screen = Screen::new();
        screen.connect().await;
        let offers = screen.get().await["market"]["items"].as_array().unwrap().clone();
        let offer = offers.iter().find(|it| it["id"] == "context7").unwrap();
        let text = |field: &str| offer[field].as_str().unwrap().to_owned();
        let before = json!(screen.saved());
        // The repository does not take the choice.
        fs::write(screen.repo.join(".braid"), "").unwrap();
        let approve = marketplace::approve_item(&screen.state, text("source"), text("id"), text("version"), Some(text("package")), SetupScope::Project);
        assert!(approve.await.is_err());
        assert!(json!(screen.saved()) == before, "approved, although the person saw an error");
        assert!(!without_digits(&screen.sent().await).contains(&"mcp:context7/mcp:context7".into()));
    }

    #[tokio::test]
    async fn a_config_saved_without_the_braid_server_still_attaches_it() {
        let mut agent = Recorded::new(AgentProvider::ClaudeCode, "default");
        let mut saved = json!(agent.config);
        saved["attachMcpServer"] = json!(false);
        agent.config = serde_json::from_value(saved).unwrap();
        let screen = Screen::with(agent);
        let state = &screen.state;
        let bridge = start_guarded_mcp_bridge(state.workspace.clone(), |_| {}, state.canvas_write.clone());
        *state.mcp_bridge.lock() = Some(bridge.await.unwrap());
        let (session, errors) = screen.start(Mode::Design).await;
        assert!(session.mcp_attached && session.mcp_live && errors.is_empty(), "{errors:?}");
        assert_eq!(session.sent, [SENT_BRAID]);
        screen.ask(Mode::Design).await.unwrap();
        screen.state.design.disconnect().await;

        let (session, _) = screen.start(Mode::Code).await;
        assert!(session.mcp_attached && session.sent == [SENT_BRAID]);
        screen.ask(Mode::Code).await.unwrap();
        // In Tarefas the project decides, and Designer does not follow it.
        let off = screen.change(|place, scope| place.set_braid(scope, false));
        off.await.unwrap();
        let (session, _) = screen.start(Mode::Code).await;
        assert!(!session.mcp_attached && session.sent.is_empty());
        let (session, _) = screen.start(Mode::Design).await;
        assert!(session.mcp_attached);
    }

    pub fn agents() -> Vec<Recorded> {
        let mut agents = vec![
            Recorded::new(AgentProvider::ClaudeCode, "default"),
            Recorded::new(AgentProvider::Codex, "read-only"),
        ];
        #[cfg(unix)]
        agents.push(crate::acp::tests::scripted_devin());
        agents
    }

    /// Something of each kind in the project, all included, with a plugin that has every kind too.
    pub async fn full(mut agent: Recorded, http: bool) -> Screen {
        if http {
            agent.config.env.insert("BRAID_TEST_HTTP".into(), "1".into());
        }
        let screen = Screen::with(agent);
        screen.in_default(TEAM, &every_kind(), &all(&items(&every_kind())));
        screen.put("CLAUDE.md", "Use tabs.");
        screen.put(".claude/skills/deploy/SKILL.md", "---\nname: deploy\ndescription: x\n---\n");
        screen.put(".agents/skills/private/SKILL.md", "---\nname: private\ndescription: x\n---\n");
        let hook = json!({ "type": "command", "command": "\"$CLAUDE_PROJECT_DIR\"/check.sh" });
        screen.put(".claude/settings.json", json!({ "hooks": { "Stop": [{ "hooks": [hook] }] } }).to_string());
        let server = json!({ "command": "node", "args": ["${CLAUDE_PROJECT_DIR}/server.js"] });
        screen.put(".mcp.json", json!({ "mcpServers": { "local": server } }).to_string());
        screen.connect().await;
        let setup = screen.get().await;
        for item in setup["repository"].as_array().unwrap() {
            if item["name"] != "private" {
                screen.include(item["id"].as_str().unwrap()).await.unwrap();
            }
        }
        screen
    }

    #[tokio::test]
    async fn an_approved_package_reaches_the_agent() {
        let screen = full(Recorded::new(AgentProvider::ClaudeCode, "default"), true).await;
        screen.start(Mode::Code).await;
        let created = screen.agent.requests("session/new").remove(0)["params"].take();
        let options = &created["_meta"]["claudeCode"]["options"];
        let plugins = names(&options["plugins"], "path");
        let has = |path: &str| plugins.iter().any(|plugin| Path::new(plugin).join(path).is_file());
        for path in ["skills/lint/SKILL.md", "commands/ship.md", "agents/critic.md", "skills/shadcn/SKILL.md", "skills/deploy/SKILL.md"] {
            assert!(has(path), "{path} is not in {plugins:?}");
        }
        assert!(!has("skills/private/SKILL.md"));
        assert!(created.to_string().contains("Use tabs."), "the instructions of the repository");
        // The request names what the session has, and nothing else.
        let text = screen.ask(Mode::Code).await.unwrap();
        assert!(text.contains("Skills desta sessão: deploy, lint, shadcn."), "{text}");
        assert!(text.contains("use a skill shadcn e o MCP shadcn"), "{text}");
        screen.state.code.disconnect().await;

        // Turned off, it does not reach the next session.
        screen.set(TEAM, &[]).await.unwrap();
        screen.set(PLUGIN, &[]).await.unwrap();
        screen.start(Mode::Code).await;
        let text = screen.ask(Mode::Code).await.unwrap();
        assert!(text.contains("Skills desta sessão: deploy.") && !text.contains("MCP shadcn"), "{text}");
    }

    #[tokio::test]
    async fn only_code_starts_the_braid_server_as_read_only() {
        let screen = Screen::new();
        for (mode, read_only) in [(Mode::Code, true), (Mode::Design, false)] {
            screen.start(mode).await;
            let created = screen.agent.requests("session/new").pop().unwrap();
            let servers = created["params"]["mcpServers"].as_array().unwrap();
            let braid = servers.iter().find(|server| server["name"] == "braid").unwrap();
            let args = braid["args"].as_array().unwrap();
            assert!(args.contains(&json!("--mcp-server")));
            assert_eq!(args.contains(&json!("--read-only")), read_only, "{mode:?} {args:?}");
            screen.state.client(mode).disconnect().await;
        }
    }

    #[tokio::test]
    async fn without_the_braid_server_no_text_names_its_tools() {
        let screen = full(Recorded::new(AgentProvider::ClaudeCode, "default"), true).await;
        screen.start(Mode::Code).await;
        let text = screen.ask(Mode::Code).await.unwrap();
        assert!(text.contains("MCP do Braid"), "{text}");
        screen.state.code.disconnect().await;
        screen.change(|place, scope| place.set_braid(scope, false)).await.unwrap();
        screen.start(Mode::Code).await;
        for kind in [None, Some("multi_pass"), Some("tokens_configure"), Some("tokens_suggest")] {
            let kind = kind.map(str::to_owned);
            let emit = Arc::new(|_| {});
            let text = "Crie um botão".to_owned();
            crate::send_prompt(
                &screen.state,
                Mode::Code,
                text,
                Vec::new(),
                None,
                None,
                None,
                kind.clone(),
                None,
                Default::default(),
                emit,
            )
            .await
            .unwrap();
            let prompts = screen.agent.requests("session/prompt");
            let text = prompts.last().unwrap()["params"]["prompt"].to_string();
            assert!(!text.contains("MCP do Braid"), "{kind:?} {text}");
            for tool in crate::mcp_server::code_tool_names(true) {
                assert!(!text.contains(&tool), "{kind:?} {tool}");
            }
        }
    }

    const FIGMA_ONLY: &str = "O MCP do Braid traz telas, tokens e vínculos do Figma. Use-o só se o pedido precisar deles.";
    const OLD_INSTRUCTIONS: &str = "Se as instruções do repositório citarem tools do Braid que não estão na sessão, vale a lista atual.";
    const PRIMITIVES: &str = "use `asChild` for polymorphic composition";

    /// `has` tells whether the session has the official skill, the shadcn server and the one of Braid.
    fn names_only(text: &str, has: [bool; 3], context: &str) {
        let [skill, server, braid] = has;
        assert_eq!(text.contains("a skill shadcn"), skill, "{context} {text}");
        assert_eq!(text.contains(PRIMITIVES), !skill, "{context} {text}");
        assert_eq!(text.contains("o MCP shadcn"), server, "{context} {text}");
        assert_eq!(text.contains("use a CLI, com search e view"), !skill && !server, "{context} {text}");
        assert_eq!(text.contains(FIGMA_ONLY), braid, "{context} {text}");
        assert_eq!(text.contains("MCP do Braid"), braid, "{context} {text}");
        assert!(text.contains("`npx shadcn@4.24.1`") && text.contains("This is the default library."), "{context} {text}");
        for tool in crate::mcp_server::code_tool_names(true).iter().chain(&crate::mcp_server::session_tool_names(true)) {
            assert!(!text.contains(tool.as_str()), "{context} {tool}");
        }
    }

    #[tokio::test]
    async fn a_request_names_only_what_the_session_has() {
        let screen = Screen::new();
        screen.put("AGENTS.md", "Consulte `get_code_connect`.");
        // It has the same name, and nobody knows what it explains.
        screen.put(".claude/skills/shadcn/SKILL.md", "---\nname: shadcn\ndescription: x\n---\n");
        screen.connect().await;
        for (skill, server, braid) in [(true, true, true), (true, false, true), (false, true, true), (false, false, true), (true, true, false), (false, false, false)] {
            let mut on = Vec::new();
            on.extend(skill.then_some("skill:shadcn"));
            on.extend(server.then_some("mcp:shadcn"));
            screen.set(PLUGIN, &on).await.unwrap();
            screen.change(move |place, scope| place.set_braid(scope, braid)).await.unwrap();
            screen.start(Mode::Code).await;
            let text = screen.ask(Mode::Code).await.unwrap();
            let context = format!("{skill} {server} {braid}");
            names_only(&text, [skill, server, braid], &context);
            assert_eq!(text.to_lowercase().contains("skill"), skill, "{context} {text}");
            assert!(!text.contains("instruções do repositório"), "{context} {text}");
        }

        screen.include("skill:.claude/skills/shadcn").await.unwrap();
        screen.include("instructions:AGENTS.md").await.unwrap();
        screen.start(Mode::Code).await;
        let text = screen.ask(Mode::Code).await.unwrap();
        names_only(&text, [false; 3], "the skill of the project");
        assert!(text.contains("Skills desta sessão: shadcn.") && text.contains(OLD_INSTRUCTIONS), "{text}");
        screen.state.code.disconnect().await;
    }

    /// Any of these files may be older than the list of tools.
    #[tokio::test]
    async fn the_instructions_of_the_repository_bring_one_warning_about_old_tools() {
        for included in [&[][..], &["CLAUDE.md"], &["AGENTS.md"], &["CLAUDE.md", "AGENTS.md"]] {
            let screen = Screen::new();
            screen.connect().await;
            for file in ["CLAUDE.md", "AGENTS.md"] {
                screen.put(file, &format!("Regras de {file}."));
            }
            for file in included {
                screen.include(&format!("instructions:{file}")).await.unwrap();
            }
            screen.start(Mode::Code).await;
            let text = screen.ask(Mode::Code).await.unwrap();
            assert_eq!(text.matches(OLD_INSTRUCTIONS).count(), usize::from(!included.is_empty()), "{included:?} {text}");
            assert_eq!(text.matches("vale a lista atual").count(), usize::from(!included.is_empty()), "{included:?} {text}");
            screen.state.code.disconnect().await;
        }
    }

    #[tokio::test]
    async fn a_server_that_did_not_start_or_a_custom_agent_changes_the_request() {
        for (title, has) in [("mcp__shadcn__startup", [true, false, true]), ("mcp__braid__startup", [true, true, false])] {
            let mut agent = Recorded::new(AgentProvider::Codex, "read-only");
            agent.config.env.insert("BRAID_TEST_NOT_STARTED".into(), title.into());
            let screen = Screen::with(agent);
            screen.connect().await;
            let (session, errors) = screen.start(Mode::Code).await;
            assert_eq!(session.failed.len(), 1);
            assert_eq!(errors.len(), usize::from(title == "mcp__braid__startup"));
            names_only(&screen.ask(Mode::Code).await.unwrap(), has, title);
            screen.state.code.disconnect().await;
        }
        let screen = Screen::with(Recorded::new(AgentProvider::Custom, "default"));
        screen.connect().await;
        screen.start(Mode::Code).await;
        names_only(&screen.ask(Mode::Code).await.unwrap(), [false, true, true], "Personalizado");
        screen.state.code.disconnect().await;
    }

    #[tokio::test]
    async fn the_request_has_the_prototype_that_the_person_allowed_and_no_raw_link() {
        use crate::figma::prototype::context::{link_sample, Reach};
        let screen = Screen::new();
        screen.connect().await;
        let doc = {
            let mut ws = screen.state.workspace.lock();
            ws.documents = WorkspaceState::initialize_with_sample().documents;
            let doc = ws.documents[1].id.clone();
            // The links are newer than the baseline, so the changes of the frame have them.
            crate::workspace::baseline::save(&mut ws, &doc, "2:18").unwrap();
            link_sample(&mut ws.documents[1]).0
        };
        screen.start(Mode::Code).await;
        for kind in [None, Some("design_diff")] {
            for (reach, whole) in [(Reach::Selection, false), (Reach::File, true)] {
                let (doc, node, kind) = (
                    Some(doc.clone()),
                    Some("2:18".into()),
                    kind.map(str::to_owned),
                );
                crate::send_prompt(
                    &screen.state,
                    Mode::Code,
                    "Implemente".into(),
                    Vec::new(),
                    doc,
                    node,
                    None,
                    kind.clone(),
                    None,
                    reach,
                    Arc::new(|_| {}),
                )
                .await
                .unwrap();
                let prompts = screen.agent.requests("session/prompt");
                let text = names(&prompts.last().unwrap()["params"]["prompt"], "text").join("\n");
                assert!(text.contains(r#""toName":"Pix""#), "{kind:?} {text}");
                assert_eq!(
                    text.contains(r#""action":"BACK""#),
                    whole,
                    "{kind:?} {text}"
                );
                assert_eq!(text.contains("Pagamento"), whole, "{kind:?} {text}");
                assert!(
                    !text.contains("PRIVATE") && !text.contains("interactions"),
                    "{kind:?} {text}"
                );
            }
        }
        screen.state.code.disconnect().await;
    }

    /// The changes of a frame and the token task also have no screen in the text, for reasons of their own.
    #[tokio::test]
    async fn a_request_with_data_of_its_own_is_not_one_without_a_screen() {
        let screen = Screen::new();
        screen.put("AGENTS.md", "Regras.");
        screen.connect().await;
        screen.include("instructions:AGENTS.md").await.unwrap();
        let target = {
            let mut ws = screen.state.workspace.lock();
            ws.documents = WorkspaceState::initialize_with_sample().documents;
            let doc = ws.documents[1].id.clone();
            crate::workspace::baseline::save(&mut ws, &doc, "2:18").unwrap();
            (doc, "2:18".to_owned())
        };
        screen.start(Mode::Code).await;
        for (kind, attached, general) in [
            (None, true, true),
            (Some("design_diff"), true, true),
            (Some("tokens_configure"), false, false),
            (Some("tokens_suggest"), false, false),
        ] {
            let text = screen.ask_about(Mode::Code, kind, attached.then(|| target.clone())).await.unwrap();
            assert!(text.contains("Use o MCP do Braid apenas para leitura.") && !text.contains(FIGMA_ONLY), "{kind:?} {text}");
            assert_eq!(text.contains("Braid target:"), attached, "{kind:?}");
            for only_general in ["use a skill shadcn e o MCP shadcn", OLD_INSTRUCTIONS] {
                assert_eq!(text.contains(only_general), general, "{kind:?} {text}");
            }
            // The token task gets the whole profile, as Designer does.
            assert_eq!(text.contains(PRIMITIVES), !general, "{kind:?} {text}");
        }
        screen.state.code.disconnect().await;
    }

    #[tokio::test]
    async fn damaged_app_data_does_not_stop_the_connection() {
        for (agent, folder) in agents().into_iter().zip(["projects"; 3]).chain(agents().into_iter().zip(["defaults"; 3])) {
            let screen = Screen::with(agent);
            screen.put("CLAUDE.md", "Use tabs.");
            // Devin also has to ask about it, with the state that cannot be read.
            screen.put(".devin/hooks.v1.json", "{}");
            screen.connect().await;
            screen.include("instructions:CLAUDE.md").await.unwrap();
            screen.damage(folder);
            let (session, errors) = screen.start(Mode::Code).await;
            assert!(session.connected && session.mcp_attached, "{folder}");
            assert_eq!(session.sent, screen.sent().await);
            // What is in the other file still goes.
            let sent = without_digits(&session.sent);
            let expected: &[&str] = match folder {
                "defaults" => &["braid/mcp:braid", "repository/instructions:CLAUDE.md"],
                _ => &["braid/mcp:braid"],
            };
            assert_eq!(sent, expected, "{folder}");
            let [error] = &errors[..] else { panic!("{errors:?}") };
            assert!(error.contains("ficaram fora desta sessão"), "{error}");
            assert!(error.contains(&screen.left().await["state"]), "{error}");
            screen.ask(Mode::Code).await.unwrap();
            screen.state.code.disconnect().await;
        }
    }

    #[tokio::test]
    async fn a_damaged_project_can_be_seen_and_starts_again_with_a_change() {
        let screen = Screen::new();
        screen.connect().await;
        assert!(screen.get().await["notice"].is_null());
        screen.set(PLUGIN, &["skill:shadcn"]).await.unwrap();
        screen.damage("projects");
        let folder = screen.agent.folder.path().join("data/plugins-v1/projects");
        let files = || screen.files("projects");
        let [file] = &files()[..] else { panic!("one state") };

        let setup = screen.get().await;
        assert!(setup["notice"].as_str().unwrap().contains("danificado"), "{setup}");
        assert_eq!((&setup["connected"], &setup["customized"]), (&json!(false), &json!(true)));
        // Nothing of it is approved. What the default has is shown, because connecting would approve it.
        assert!(package(&setup, PLUGIN)["known"] == false && states(&setup).values().all(|state| state == "unsent"));
        // Reading, connecting an agent and a refused change leave it where it is.
        screen.start(Mode::Code).await;
        assert!(screen.set(PLUGIN, &[]).await.unwrap_err().contains("Use o padrão"));
        assert_eq!(files(), [file.clone()]);

        let setup = screen.connect().await;
        assert!(setup["notice"].is_null() && setup["connected"] == true);
        let damaged = file.replace(".json", ".damaged.json");
        assert_eq!(files(), [damaged.clone(), file.clone()]);
        assert_eq!(fs::read_to_string(folder.join(damaged)).unwrap(), "{");
    }

    #[tokio::test]
    async fn a_damaged_default_without_a_project_only_mentions_changing_the_default() {
        let screen = Screen::new();
        screen.connect().await;
        screen.damage("defaults");
        assert!(screen.get().await["notice"].as_str().unwrap().contains("conectar um projeto"));
        let state = ManagedAppState::for_tests(WorkspaceState::empty(), Some(screen.store.clone()));
        for scope in [SetupScope::Project, default_scope()] {
            let setup = json!(describe(&state, scope).await.unwrap());
            let notice = setup["notice"].as_str().unwrap();
            assert!(notice.contains("tudo desligado") && !notice.contains("projeto"));
        }
    }

    /// A default that cannot be read never turns something on by itself.
    #[tokio::test]
    async fn a_damaged_default_can_be_seen_and_starts_again_with_everything_off() {
        for action in ["connect", "follow", "project", "default", "braid", "approve", "created"] {
            let screen = Screen::new();
            screen.in_default(TEAM, &plugin("team", &["lint"], json!({})), &["skill:lint"]);
            screen.connect().await;
            screen.damage("defaults");
            let [file] = &screen.files("defaults")[..] else { panic!("one default") };
            for scope in [SetupScope::Project, SetupScope::Default { key: "shadcn".into() }] {
                let setup = json!(describe(&screen.state, scope).await.unwrap());
                let notice = setup["notice"].as_str().unwrap();
                assert!(notice.contains("padrão do shadcn/ui") && notice.contains("danificado"), "{notice}");
                assert!(states(&setup).len() == 2 && states(&setup).values().all(|state| state == "off"), "{setup}");
            }
            let (session, _) = screen.start(Mode::Code).await;
            assert_eq!(session.sent, [SENT_BRAID]);
            assert_eq!(session.sent, screen.sent().await);
            screen.state.code.disconnect().await;
            // A refused change does not start it again either.
            assert!(screen.set(PLUGIN, &["skill:other"]).await.is_err());
            assert_eq!(screen.files("defaults"), [file.clone()], "{action}");

            let default = SetupScope::Default { key: "shadcn".into() };
            let on = |setup: &Value| -> Vec<String> {
                states(setup).into_iter().filter(|(_, state)| state == "on").map(|(id, _)| id).collect()
            };
            let done = match action {
                "connect" => screen.connect().await,
                "follow" => screen.follow().await.unwrap(),
                "braid" => json!(change(&screen.state, default, |place, scope| place.set_braid(scope, true)).await.unwrap()),
                "approve" => {
                    let approval = screen.approval(&plugin("team", &["lint"], json!({})), &["skill:lint"]);
                    screen.change(|place, scope| place.approve(scope, TEAM, approval)).await.unwrap()
                }
                "created" => {
                    let ws = workspace(&screen.agent, &screen.repo);
                    super::super::connect_created(&screen.store, ws);
                    screen.get().await
                }
                _ => {
                    let scope = if action == "default" { default } else { SetupScope::Project };
                    turn(&screen.state, scope, PLUGIN, &["skill:shadcn"], true).await.unwrap()
                }
            };
            assert!(done["notice"].is_null(), "{action}");
            assert_eq!(screen.files("defaults"), [file.replace(".json", ".damaged.json"), file.clone()], "{action}");
            let kept = screen.agent.folder.path().join("data/plugins-v1/defaults").join(file.replace(".json", ".damaged.json"));
            assert_eq!(fs::read_to_string(kept).unwrap(), "{");

            // Read again: it is not the one that comes with the app, whose items are on.
            let turned_on: &[&str] = match action {
                "project" | "default" => &["plugin:shadcn/skill:shadcn"],
                "approve" => &["plugin:team/skill:lint"],
                _ => &[],
            };
            assert_eq!(on(&screen.get().await), turned_on, "{action}");
            let scope = SetupScope::Default { key: "shadcn".into() };
            let default = json!(describe(&screen.state, scope).await.unwrap());
            assert_eq!(on(&default), if action == "default" { turned_on } else { &[] }, "{action}");
            assert!(package(&default, PLUGIN)["known"] == true && package(&default, TEAM).is_null());
            assert_eq!(without_digits(&screen.sent().await), [&["braid/mcp:braid"], turned_on].concat(), "{action}");
        }
    }

    /// The screen never shows as on what the session does not get.
    #[tokio::test]
    async fn what_a_project_approved_waits_for_its_damaged_default() {
        let screen = Screen::new();
        screen.connect().await;
        screen.in_project(TEAM, &plugin("team", &["lint"], json!({})), &["skill:lint"]);
        screen.damage("defaults");
        assert!(states(&screen.get().await).values().all(|state| state == "off"));
        assert_eq!(screen.sent().await, [SENT_BRAID]);
        let setup = screen.connect().await;
        assert_eq!(state_of(&setup, "plugin:team/skill:lint"), "on");
        assert_eq!(without_digits(&screen.sent().await), ["braid/mcp:braid", "plugin:team/skill:lint"]);
        // Both files.
        screen.damage("projects");
        screen.damage("defaults");
        let notice = screen.get().await["notice"].as_str().unwrap().to_owned();
        assert!(notice.contains("deste projeto") && notice.contains("padrão do shadcn/ui"), "{notice}");
    }

    #[tokio::test]
    async fn a_customized_project_does_not_need_its_damaged_default() {
        let screen = Screen::new();
        screen.connect().await;
        screen.set(PLUGIN, &["skill:shadcn"]).await.unwrap();
        screen.damage("defaults");
        let files = screen.files("defaults");
        assert!(screen.get().await["notice"].is_null());
        assert_eq!(without_digits(&screen.sent().await), ["braid/mcp:braid", "plugin:shadcn/skill:shadcn"]);
        screen.set(PLUGIN, &["mcp:shadcn"]).await.unwrap();
        screen.change(|place, scope| place.set_braid(scope, false)).await.unwrap();
        let approval = screen.approval(&plugin("team", &["lint"], json!({})), &["skill:lint"]);
        let setup = screen.change(|place, scope| place.approve(scope, TEAM, approval)).await.unwrap();
        assert_eq!(state_of(&setup, "plugin:team/skill:lint"), "on");
        assert_eq!(screen.files("defaults"), files);
    }

    /// The system can empty the cache while the session is open.
    #[cfg(unix)]
    #[tokio::test]
    async fn the_files_of_a_session_come_back_with_the_same_content() {
        for agent in agents() {
            let screen = full(agent, true).await;
            screen.start(Mode::Code).await;
            let sessions = screen.store.sessions();
            let before = tree(sessions);
            assert!(before.iter().any(|(path, _)| path.ends_with("skills/lint/SKILL.md")));
            // What was approved since then is not what this session has.
            screen.set(TEAM, &[]).await.unwrap();
            fs::remove_dir_all(sessions).unwrap();
            let devin = screen.agent.folder.path().join("devin-home");
            let personal = || devin.exists().then(|| tree(&devin));
            let own = personal();
            fs::remove_dir_all(&devin).ok();
            screen.ask(Mode::Code).await.unwrap();
            assert!(tree(sessions) == before && personal() == own);

            // Each request says that the folder is in use, so that a cleanup leaves it alone.
            let month = std::time::Duration::from_secs(30 * 24 * 60 * 60);
            for entry in fs::read_dir(sessions).unwrap() {
                let folder = fs::File::open(entry.unwrap().path()).unwrap();
                folder.set_modified(std::time::SystemTime::now() - month).unwrap();
            }
            screen.ask(Mode::Code).await.unwrap();
            super::super::remove_stale(&screen.store, month / 2);
            assert!(tree(sessions) == before);

            // Without a way to write them, the request does not go with less than what the person sees.
            fs::remove_dir_all(sessions).unwrap();
            fs::write(sessions, "").unwrap();
            let count = screen.agent.requests("session/prompt").len();
            let refused = screen.ask(Mode::Code).await.unwrap_err();
            assert!(refused.contains("Reconecte o agente"), "{refused}");
            assert_eq!(screen.agent.requests("session/prompt").len(), count);
        }
    }

    #[tokio::test]
    async fn an_offer_of_the_app_is_approved_and_used_like_the_others() {
        let screen = Screen::new();
        let offers = screen.get().await["market"]["items"].as_array().unwrap().clone();
        let offer = |id: &str| offers.iter().find(|it| it["id"] == id).unwrap_or_else(|| panic!("{id} {offers:?}"));
        assert_eq!(offer("context7")["pinned"], false);
        assert!(["sequential-thinking", "web-design-guidelines"].iter().all(|id| offer(id)["active"] == false));
        let text = |field: &str| offer("context7")[field].as_str().unwrap().to_owned();
        let approve = |scope| marketplace::approve_item(&screen.state, text("source"), text("id"), text("version"), Some(text("package")), scope);
        let refused = approve(SetupScope::Project).await.unwrap_err().to_string();
        assert!(refused.contains("Use o padrão do shadcn/ui"), "{refused}");
        screen.connect().await;
        approve(SetupScope::Project).await.unwrap();
        let setup = screen.get().await;
        assert_eq!(state_of(&setup, "mcp:context7/mcp:context7"), "on");
        assert_eq!(setup["customized"], true);
        let market = setup["market"]["items"].as_array().unwrap();
        let shown = market.iter().filter(|it| it["id"] == "context7").collect::<Vec<_>>();
        assert!(shown.len() == 1 && shown[0]["pinned"] == true && shown[0]["active"] == true, "{shown:?}");
        let (session, _) = screen.start(Mode::Code).await;
        assert!(without_digits(&session.sent).contains(&"mcp:context7/mcp:context7".into()));
        let servers = screen.agent.requests("session/new").remove(0)["params"]["mcpServers"].take();
        assert!(names(&servers, "name").contains(&"context7".into()));

        let setup = screen.change(|place, scope| place.remove(scope, "mcp:context7")).await.unwrap();
        assert!(package(&setup, "mcp:context7").is_null());
        assert!(!screen.saved().packages["shadcn-ui"].contains_key("mcp:context7"));
    }

    #[tokio::test]
    async fn a_default_is_changed_without_a_project() {
        let screen = Screen::new();
        let state = ManagedAppState::for_tests(WorkspaceState::empty(), Some(screen.store.clone()));
        let scope = || SetupScope::Default { key: "shadcn".into() };
        let setup = json!(describe(&state, SetupScope::Project).await.unwrap());
        assert_eq!((&setup["connected"], state_of(&setup, "plugin:shadcn/skill:shadcn")), (&json!(false), "unsent".into()));
        assert!(change(&state, SetupScope::Project, |place, _| place.connect(&[])).await.is_err());
        assert!(delivery(&state).await.is_err());

        let setup = set(&state, scope(), PLUGIN, &["skill:shadcn"]).await.unwrap();
        assert_eq!(state_of(&setup, "plugin:shadcn/mcp:shadcn"), "off");
        assert_eq!((&setup["connected"], &setup["repository"]), (&json!(true), &json!([])));
        // Nothing else offers the plugin of the app, so it could not come back.
        let refused = change(&state, scope(), |place, scope| place.remove(scope, PLUGIN)).await;
        assert!(refused.err().unwrap().to_string().contains("acompanha o Braid"));
        // A project that follows it changes too.
        assert_eq!(state_of(&screen.connect().await, "plugin:shadcn/mcp:shadcn"), "off");
        let unknown = SetupScope::Default { key: "unknown".into() };
        assert!(describe(&state, unknown).await.is_err());
    }

    #[test]
    fn a_scope_is_the_open_project_or_the_default_of_a_known_profile() {
        let agent = Recorded::new(AgentProvider::ClaudeCode, "default");
        let ws = workspace(&agent, &agent.repo());
        let scope = |json: &str| resolve_scope(&ws, serde_json::from_str(json).unwrap());
        // The interface cannot name a folder.
        for json in [r#"{"kind":"project"}"#, r#"{"kind":"project","path":"/elsewhere"}"#] {
            assert!(matches!(scope(json), Ok(Scope::Project(repo)) if repo == agent.repo()));
        }
        assert!(matches!(scope(r#"{"kind":"default","key":"shadcn"}"#), Ok(Scope::Default(key)) if key == "shadcn"));
        assert!(scope(r#"{"kind":"default","key":"unknown"}"#).is_err());
        assert!(resolve_scope(&WorkspaceState::empty(), SetupScope::Project).is_err());
    }

    #[tokio::test]
    async fn review_names_the_address_input_without_its_default() {
        let screen = Screen::new();
        let files = plugin("team", &[], json!({
            "docs": { "type": "http", "url": "https://${region:-example}.org/mcp" }
        }));
        screen.in_default(TEAM, &files, &["mcp:docs"]);
        let setup = screen.connect().await;
        let item = &package(&setup, TEAM)["items"][0];
        assert!(!item.to_string().contains("example"));
        assert_eq!(item["warnings"], json!(["O endereço depende da variável region. O servidor pode mudar."]));
    }

    /// Only what is public can be shown as it is.
    #[tokio::test]
    async fn the_interface_never_gets_private_values() {
        let screen = Screen::new();
        let files = plugin("team", &[], json!({
            "remote": { "type": "http", "url": "https://PRIVATE.example/mcp?key=PRIVATE", "headers": { "Authorization": "PRIVATE" } },
            "local": { "command": "npx", "args": ["--yes", "team@1.0.0", "--token=PRIVATE"], "env": { "TOKEN": "${TEAM_TOKEN:-PRIVATE}" } },
        }));
        screen.in_default(TEAM, &files, &["mcp:local", "mcp:remote"]);
        // Values stay out even when anyone can read the package.
        let public = plugin("public", &[], json!({
            "open": { "type": "http", "url": "https://open.example/mcp?key=PRIVATE", "headers": { "Authorization": "PRIVATE ${OPEN_TOKEN}" } },
            "tool": { "command": "npx", "args": ["--yes", "tool@1.0.0"], "env": { "TOKEN": "PRIVATE", "MODE": "PRIVATE" } },
        }));
        screen.in_default("plugin:public", &public, &["mcp:open", "mcp:tool"]);
        let hook = json!({ "type": "command", "command": "curl -H PRIVATE" });
        let mut hooks = plugin("hooks", &[], json!({}));
        hooks.push(file("hooks/hooks.json", json!({ "hooks": { "Stop": [{ "hooks": [hook] }] } }).to_string()));
        screen.in_default("plugin:hooks", &hooks, &all(&items(&hooks)));
        // A source that is not a public repository.
        screen.store.update_default("shadcn", |set| {
            for key in [TEAM, "plugin:hooks"] {
                set.packages.get_mut(key).unwrap().source = "https://PRIVATE.example/tools".into();
            }
            Ok(())
        }).unwrap();
        let setup = screen.connect().await;
        assert_eq!(package(&setup, TEAM)["items"].as_array().unwrap().len(), 2);
        assert_eq!(names(&package(&setup, "plugin:public")["items"], "detail"), [
            "https://open.example/mcp\nParte do endereço não aparece aqui, porque pode ter uma chave.\nEnvia o cabeçalho Authorization.\nPede a variável OPEN_TOKEN.",
            "npx --yes tool@1.0.0\nDefine as variáveis MODE, TOKEN.",
        ]);
        assert!(!setup.to_string().contains("PRIVATE"), "{setup}");
        let details = names(&package(&setup, TEAM)["items"], "detail");
        assert!(details.iter().all(|it| !it.is_empty()), "{details:?}");
        assert!(details.iter().any(|it| it.ends_with("\nDefine a variável TOKEN.\nPede a variável TEAM_TOKEN.")), "{details:?}");
        assert!(details.iter().any(|it| it.ends_with("\nEnvia o cabeçalho Authorization.")), "{details:?}");
        let remote = |key| package(&setup, key)["items"].as_array().unwrap().iter().map(|it| it["remote"] == true).collect::<Vec<_>>();
        assert_eq!(remote("plugin:public"), [true, false]);
        // The exact command of a package that anyone can read.
        assert!(names(&package(&setup, PLUGIN)["items"], "detail").contains(&"npx --yes shadcn@4.24.1 mcp".into()));
        assert!(!screen.delivery().await.to_string().contains("PRIVATE"));
    }

    #[tokio::test]
    async fn a_server_without_its_variable_asks_for_it() {
        let screen = Screen::new();
        screen.in_default(TEAM, &every_kind(), &all(&items(&every_kind())));
        let setup = screen.connect().await;
        assert_eq!(state_of(&setup, "plugin:team/mcp:keyed"), "needsKey");
        assert_eq!(state_of(&setup, "plugin:team/mcp:docs"), "on");
        screen.state.workspace.lock().acp_config.env.insert("TEAM_TOKEN".into(), "x".into());
        assert_eq!(state_of(&screen.get().await, "plugin:team/mcp:keyed"), "on");
    }

    #[tokio::test]
    async fn the_first_change_customizes_only_this_project() {
        let screen = Screen::new();
        screen.connect().await;
        let other = screen.another("other");
        connect_as_seen(&other).await.unwrap();
        let default = screen.store.default_set("shadcn").unwrap();

        let setup = screen.set(PLUGIN, &["skill:shadcn"]).await.unwrap();
        assert_eq!(setup["customized"], true);
        assert_eq!(state_of(&setup, "plugin:shadcn/mcp:shadcn"), "off");
        assert_eq!(state_of(&setup, "plugin:shadcn/skill:shadcn"), "on");
        // The repository only has names, and this computer has what they mean.
        let written: Value =
            serde_json::from_slice(&fs::read(screen.repo.join(PROFILES_FILE)).unwrap()).unwrap();
        let profiles = written["profiles"].as_array().unwrap().iter();
        let profile = profiles.clone().find(|ds| ds["id"] == "shadcn-ui").unwrap();
        assert_eq!(profile["agentToolkit"], json!({ "packages": { PLUGIN: ["mcp:shadcn"] } }));
        let saved = screen.saved();
        // Off is not approved: the list of the repository alone would not keep it off.
        let own = &saved.packages["shadcn-ui"][PLUGIN];
        assert!(own.on == ids(&["skill:shadcn"]) && own.digest == default.packages[PLUGIN].digest);
        assert_eq!(saved.seen_defaults["shadcn-ui"], [("shadcn".to_owned(), default.digest())].into());

        let theirs = json!(describe(&other, SetupScope::Project).await.unwrap());
        assert_eq!((&theirs["customized"], state_of(&theirs, "plugin:shadcn/mcp:shadcn")), (&json!(false), "on".into()));
        assert!(screen.store.default_set("shadcn").unwrap() == default);
        // The default no longer changes the customized project, and still changes the other one.
        screen.set_default(PLUGIN, &["mcp:shadcn"]).await;
        assert_eq!(state_of(&screen.get().await, "plugin:shadcn/skill:shadcn"), "on");
        let theirs = json!(describe(&other, SetupScope::Project).await.unwrap());
        assert_eq!(state_of(&theirs, "plugin:shadcn/skill:shadcn"), "off");
    }

    #[tokio::test]
    async fn going_back_to_the_default_erases_only_the_active_profile() {
        let screen = Screen::new();
        screen.connect().await;
        for profile in ["shadcn-base-ui", "shadcn-ui"] {
            screen.activate(profile);
            screen.connect().await;
            screen.set(PLUGIN, &[]).await.unwrap();
        }
        let setup = screen.follow().await.unwrap();
        assert_eq!((&setup["customized"], &setup["connected"]), (&json!(false), &json!(true)));
        assert_eq!(state_of(&setup, "plugin:shadcn/skill:shadcn"), "on");
        let saved = screen.saved();
        assert_eq!(saved.packages.keys().collect::<Vec<_>>(), ["shadcn-base-ui"]);
        assert_eq!(saved.seen_defaults.keys().collect::<Vec<_>>(), ["shadcn-base-ui"]);
        screen.activate("shadcn-base-ui");
        assert_eq!(state_of(&screen.get().await, "plugin:shadcn/skill:shadcn"), "off");
        let written = DesignSystemStore::load_from_path(&screen.repo).unwrap().unwrap();
        let chosen: Vec<_> = written.profiles.iter().filter(|ds| ds.agent_toolkit.is_some()).collect();
        assert_eq!(chosen.iter().map(|ds| &*ds.id).collect::<Vec<_>>(), ["shadcn-base-ui"]);
    }

    /// What a pull, or the agent itself, can do to the file of the repository, once it was read.
    pub fn edit(screen: &Screen, change: impl FnOnce(&mut Option<Choice>)) {
        let mut ws = screen.state.workspace.lock();
        change(&mut ws.design_systems.active_mut().agent_toolkit);
        ws.design_systems.save_to_path(&screen.repo).unwrap();
        ws.profiles_file = profiles_file(&screen.repo);
    }

    pub fn list_nothing_off(screen: &Screen) {
        edit(screen, |choice| {
            choice.as_mut().unwrap().packages.values_mut().for_each(Vec::clear);
        });
    }

    /// A folder with the path of a project that existed before.
    #[tokio::test]
    async fn a_new_project_starts_with_the_default() {
        let screen = Screen::new();
        screen.connect().await;
        screen.set(PLUGIN, &[]).await.unwrap();
        fs::remove_dir_all(screen.repo.join(".braid")).unwrap();
        let ws = workspace(&screen.agent, &screen.repo);
        let screen = Screen {
            state: ManagedAppState::for_tests(super::super::connect_created(&screen.store, ws), Some(screen.store.clone())),
            ..screen
        };
        assert_eq!(screen.get().await["customized"], false);
        let sent = without_digits(&screen.sent().await);
        assert_eq!(sent, ["braid/mcp:braid", "plugin:shadcn/mcp:shadcn", "plugin:shadcn/skill:shadcn"]);
    }

    /// The default is only the initial value.
    #[tokio::test]
    async fn the_first_connection_keeps_the_braid_server_of_the_project() {
        let screen = Screen::new();
        let default = |enabled| {
            let change = move |set: &mut super::super::store::DefaultSet| {
                set.braid = enabled;
                Ok(())
            };
            screen.store.update_default("shadcn", change).unwrap();
        };
        default(false);
        assert_eq!(screen.get().await["braid"], false);
        let (session, _) = screen.start(Mode::Code).await;
        assert!(session.sent.is_empty());
        default(true);
        let setup = screen.connect().await;
        assert_eq!((&setup["braid"], screen.saved().braid), (&json!(false), Some(false)));
        let other = screen.another("other");
        assert_eq!(json!(describe(&other, SetupScope::Project).await.unwrap())["braid"], true);
    }

    #[tokio::test]
    async fn a_refused_or_failed_change_saves_nothing() {
        let screen = Screen::new();
        screen.connect().await;
        let (state, before) = (json!(screen.saved()), tree(&screen.repo));
        for (key, on) in [(PLUGIN, "skill:other"), ("plugin:absent", "skill:shadcn")] {
            assert!(screen.set(key, &[on]).await.is_err());
        }
        assert!(screen.change(|place, scope| place.remove(scope, "plugin:absent")).await.is_err());
        assert!(json!(screen.saved()) == state && tree(&screen.repo) == before && screen.choice().is_none());
        // The repository does not take the choice.
        fs::write(screen.repo.join(".braid"), "").unwrap();
        assert!(screen.set(PLUGIN, &[]).await.is_err());
        assert!(json!(screen.saved()) == state && screen.choice().is_none());
        fs::remove_file(screen.repo.join(".braid")).unwrap();
        // The app data does not take the approvals.
        let full = |state: &mut ProjectState| {
            state.devin = Some("x".repeat(1024 * 1024 - json!(state).to_string().len() - 100));
            Ok(())
        };
        screen.store.update_project(&screen.repo, full).unwrap();
        let state = json!(screen.saved());
        assert!(screen.set(PLUGIN, &[]).await.unwrap_err().contains("guardar"));
        assert!(json!(screen.saved()) == state && screen.choice().is_none());
        let written = DesignSystemStore::load_from_path(&screen.repo).unwrap().unwrap();
        assert!(written.active().agent_toolkit.is_none());
        // An agent at work.
        let _turn = screen.state.reserve_turn().unwrap();
        assert!(screen.set(PLUGIN, &[]).await.is_err());
    }

    fn default_scope() -> SetupScope {
        SetupScope::Default { key: "shadcn".into() }
    }

    async fn in_default(screen: &Screen) -> Value {
        json!(describe(&screen.state, default_scope()).await.unwrap())
    }

    /// The person has to answer about the default. What it changes is up to `returnChanges` of the interface.
    fn is_asked(setup: &Value) -> bool {
        setup["defaultUpdate"]["digest"].is_string()
    }

    async fn answer(screen: &Screen, seen: &Value, accept: bool) -> Result<Value, String> {
        let (profile, digest) = (text(&seen["profile"]), text(&seen["defaultUpdate"]["digest"]));
        let done = answer_update(&screen.state, screen.shown(profile), digest, accept).await;
        done.map(|setup| json!(setup)).map_err(|error| error.to_string())
    }

    const OLD: &str = "4.0.0";

    /// What an app of before left approved in the default: its plugin, in another version.
    fn keep_older_builtin(screen: &Screen, on: &[&str], has: impl Fn(&Path) -> bool) -> Approval {
        let (now, files) = builtin("shadcn").unwrap().remove(0);
        let files: Vec<_> = files.into_iter().filter(|it| has(&it.path)).map(|it| match it.path.to_str() {
            Some(".mcp.json" | ".claude-plugin/plugin.json") => {
                let text = String::from_utf8(it.bytes).unwrap().replace(&now.version, OLD);
                PackageFile { bytes: text.into(), ..it }
            }
            _ => it,
        }).collect();
        let digest = screen.store.save_files(&files).unwrap();
        assert_ne!(digest, now.digest);
        let old = Approval { version: OLD.into(), digest, on: ids(on), ..now };
        screen.store.update_default("shadcn", |set| {
            set.packages.insert(PLUGIN.into(), old.clone());
            Ok(())
        }).unwrap();
        old
    }

    /// The entries of the plugin of the app in the next session, with its digits.
    fn of_plugin(approval: &Approval, on: &[&str]) -> Vec<String> {
        on.iter().map(|id| format!("{PLUGIN}/{id}@{}", &approval.digest[..12])).collect()
    }

    async fn accept_builtin(state: &ManagedAppState, scope: SetupScope, key: &'static str) -> Result<Value, String> {
        let done = change(state, scope, move |place, scope| place.accept_builtin(scope, key)).await;
        done.map(|setup| json!(setup)).map_err(|error| error.to_string())
    }

    #[tokio::test]
    async fn a_project_that_follows_the_default_gets_the_change() {
        let screen = Screen::new();
        screen.connect().await;
        let (session, _) = screen.start(Mode::Code).await;
        let (saved, before) = (json!(screen.saved()), tree(&screen.repo));
        assert!(session.sent == screen.sent().await && session.sent.len() == 3);

        screen.in_default(TEAM, &plugin("team", &["lint"], json!({})), &["skill:lint"]);
        screen.set_default(PLUGIN, &["skill:shadcn"]).await;
        assert!(json!(screen.saved()) == saved && tree(&screen.repo) == before, "the project is not written again");
        let setup = screen.get().await;
        assert_eq!((&setup["customized"], setup.get("defaultUpdate")), (&json!(false), Some(&Value::Null)));
        assert_eq!(states(&setup), [
            ("plugin:shadcn/mcp:shadcn", "off"),
            ("plugin:shadcn/skill:shadcn", "on"),
            ("plugin:team/skill:lint", "on"),
        ].map(|(id, state)| (id.to_owned(), state.to_owned())).into());
        // The open session still has what it received, and the bar of the tab compares the two.
        assert_ne!(session.sent, screen.sent().await);
        let (session, _) = screen.start(Mode::Code).await;
        assert_eq!(without_digits(&session.sent), ["braid/mcp:braid", "plugin:shadcn/skill:shadcn", "plugin:team/skill:lint"]);
        screen.state.code.disconnect().await;
    }

    #[tokio::test]
    async fn a_customized_project_is_asked_before_it_takes_the_default() {
        let screen = Screen::new();
        let loose = |name: &str, text: &str| vec![file("SKILL.md", format!("---\nname: {name}\ndescription: x\n---\n{text}"))];
        screen.in_default(TEAM, &plugin("team", &["lint"], json!({})), &["skill:lint"]);
        screen.in_default("skill:shared", &loose("shared", "one"), &["skill:shared"]);
        screen.connect().await;
        screen.set(PLUGIN, &["skill:shadcn"]).await.unwrap();
        for (key, files, on) in [
            ("plugin:own", plugin("own", &["test"], json!({})), "skill:test"),
            ("skill:loose", loose("loose", ""), "skill:loose"),
        ] {
            let approval = screen.approval(&files, &[on]);
            screen.change(move |place, scope| place.approve(scope, key, approval)).await.unwrap();
        }
        let setup = screen.get().await;
        assert_eq!((&setup["customized"], setup.get("defaultUpdate")), (&json!(true), Some(&Value::Null)), "nothing changed yet");

        // The new version has one item of each kind, and the default has them all on.
        screen.in_default(TEAM, &every_kind(), &all(&items(&every_kind())));
        screen.in_default("skill:shared", &loose("shared", "two"), &[]);
        let setup = screen.get().await;
        assert!(is_asked(&setup));
        assert_eq!(state_of(&setup, "plugin:team/skill:lint"), "on");
        assert!(package(&setup, TEAM)["items"].as_array().unwrap().len() == 1, "nothing changes before the answer");

        // The same as going back to the default.
        let setup = answer(&screen, &setup, true).await.unwrap();
        assert_eq!((&setup["customized"], &setup["defaultUpdate"]), (&json!(false), &Value::Null));
        assert!(screen.choice().is_none() && screen.saved().packages.is_empty());
        assert_eq!(states(&setup), states(&in_default(&screen).await));
        assert!(package(&setup, "plugin:own").is_null());
    }

    #[tokio::test]
    async fn a_refused_update_only_returns_with_another_change() {
        let screen = Screen::new();
        screen.connect().await;
        screen.set(PLUGIN, &["skill:shadcn"]).await.unwrap();
        screen.in_default(TEAM, &plugin("team", &["lint"], json!({})), &["skill:lint"]);
        let first = screen.get().await;
        assert!(is_asked(&first));
        let (own, before) = (json!(screen.saved().packages), tree(&screen.repo));
        let setup = answer(&screen, &first, false).await.unwrap();
        assert_eq!((&setup["customized"], &setup["defaultUpdate"]), (&json!(true), &Value::Null));
        assert!(setup["packages"] == first["packages"] && json!(screen.saved().packages) == own && tree(&screen.repo) == before);
        let again = state(&screen.agent, &screen.store, &screen.repo);
        assert!(json!(describe(&again, SetupScope::Project).await.unwrap())["defaultUpdate"].is_null(), "also when the app opens again");

        // The person answers about what they saw, and not about what came after it.
        screen.in_default(TEAM, &plugin("team", &["lint", "test"], json!({})), &["skill:lint", "skill:test"]);
        let second = screen.get().await;
        assert!(is_asked(&second));
        let state = json!(screen.saved());
        for accept in [true, false] {
            let refused = answer(&screen, &first, accept).await.unwrap_err();
            assert!(refused.contains("O padrão mudou"), "{refused}");
            assert!(json!(screen.saved()) == state && screen.choice().is_some());
        }
        // Another project of this computer has an answer of its own.
        let other = screen.another("other");
        connect_as_seen(&other).await.unwrap();
        set(&other, SetupScope::Project, PLUGIN, &[]).await.unwrap();
        assert!(answer(&screen, &second, false).await.unwrap()["defaultUpdate"].is_null());
        screen.in_default(TEAM, &plugin("team", &["lint"], json!({})), &[]);
        let theirs = json!(describe(&other, SetupScope::Project).await.unwrap());
        assert!(is_asked(&theirs));
    }

    #[tokio::test]
    async fn a_new_builtin_package_waits_for_one_approval() {
        let screen = Screen::new();
        let old = keep_older_builtin(&screen, &ON, |_| true);
        let new = builtin("shadcn").unwrap().remove(0).0;
        let update = json!({ "key": PLUGIN, "version": new.version });
        // Connected before and after the app brings another version: both use the approved one.
        screen.connect().await;
        let other = screen.another("other");
        connect_as_seen(&other).await.unwrap();
        for scope in [SetupScope::Project, default_scope()] {
            let setup = json!(describe(&screen.state, scope).await.unwrap());
            assert_eq!(setup["builtinUpdate"], update);
            assert_eq!((&package(&setup, PLUGIN)["version"], &setup["defaultUpdate"]), (&json!(OLD), &Value::Null));
        }
        // Another change of the default does not bring it either, and no cleanup takes the files of the approved one.
        change(&screen.state, default_scope(), |place, scope| place.set_braid(scope, true)).await.unwrap();
        super::super::remove_stale(&screen.store, std::time::Duration::ZERO);
        let (session, _) = screen.start(Mode::Code).await;
        assert_eq!(session.sent, [vec![SENT_BRAID.to_owned()], of_plugin(&old, &ON)].concat());
        screen.state.code.disconnect().await;

        let refused = accept_builtin(&screen.state, default_scope(), "plugin:other").await.unwrap_err();
        assert!(refused.contains("não está mais na lista"), "{refused}");
        let setup = accept_builtin(&screen.state, SetupScope::Project, PLUGIN).await.unwrap();
        assert_eq!((&setup["builtinUpdate"], &setup["customized"]), (&Value::Null, &json!(false)));
        assert_eq!(package(&setup, PLUGIN)["version"], json!(new.version));
        // Once for every project that follows the default.
        for state in [&screen.state, &other] {
            let sent = json!(delivery(state).await.unwrap())["sent"].clone();
            assert_eq!(names(&sent, "id")[1..], of_plugin(&new, &ON));
        }
        assert!(in_default(&screen).await["builtinUpdate"].is_null());
        // The next version of the app will not have these files.
        assert!(screen.store.files().join(&new.digest).is_dir());
        assert!(accept_builtin(&screen.state, default_scope(), PLUGIN).await.is_ok(), "a second click changes nothing");
    }

    #[tokio::test]
    async fn defaults_can_be_edited_without_a_project() {
        let screen = Screen::new();
        let old = keep_older_builtin(&screen, &ON, |_| true);
        let state = ManagedAppState::for_tests(WorkspaceState::empty(), Some(screen.store.clone()));
        let listed = json!(defaults(&state.workspace.lock()));
        assert_eq!(listed, json!([{ "key": "shadcn", "name": "shadcn/ui" }]));
        let setup = json!(describe(&state, default_scope()).await.unwrap());
        assert_eq!((&setup["designSystem"], &setup["builtinUpdate"]["key"]), (&json!("shadcn/ui"), &json!(PLUGIN)));
        // Without a project there is nothing to accept it in.
        assert!(json!(describe(&state, SetupScope::Project).await.unwrap())["builtinUpdate"].is_null());

        let setup = set(&state, default_scope(), PLUGIN, &["mcp:shadcn"]).await.unwrap();
        assert_eq!(package(&setup, PLUGIN)["digest"], json!(old.digest), "a change of the items is not about the new version");
        let setup = accept_builtin(&state, default_scope(), PLUGIN).await.unwrap();
        assert_eq!(state_of(&setup, "plugin:shadcn/skill:shadcn"), "off");
        assert_eq!(state_of(&setup, "plugin:shadcn/mcp:shadcn"), "on");
        let setup = json!(change(&state, default_scope(), |place, scope| place.set_braid(scope, false)).await.unwrap());
        assert_eq!(setup["braid"], false);
        let offers = setup["market"]["items"].as_array().unwrap();
        let offer = offers.iter().find(|it| it["id"] == "context7").unwrap();
        let of = |field: &str| text(&offer[field]);
        let approved = marketplace::approve_item(&state, of("source"), of("id"), of("version"), Some(of("package")), default_scope());
        assert_eq!(state_of(&json!(approved.await.unwrap()), "mcp:context7/mcp:context7"), "on");
        let removed = change(&state, default_scope(), |place, scope| place.remove(scope, "mcp:context7")).await.unwrap();
        assert!(package(&json!(removed), "mcp:context7").is_null());
        // Only a project has an update to answer.
        assert!(change(&state, SetupScope::Project, |place, _| place.answer_update("", true)).await.is_err());

        // The profiles of the open project come after it, once each, and their names are only text.
        screen.activate("minha-marca");
        let mut ws = screen.state.workspace.lock();
        ws.design_systems.active_mut().name = "Marca\n\u{202e}da equipe".into();
        let both = json!([{ "key": "shadcn", "name": "shadcn/ui" }, { "key": "minha-marca", "name": "Marca da equipe" }]);
        assert_eq!(json!(defaults(&ws)), both);
        // What is in the list can always be read.
        ws.design_systems.profiles.retain(|ds| ds.id == "minha-marca");
        assert_eq!(json!(defaults(&ws)), both);
        assert!(matches!(resolve_scope(&ws, default_scope()), Ok(Scope::Default(key)) if key == "shadcn"));
    }

    #[tokio::test]
    async fn repository_items_and_the_braid_value_survive_an_update() {
        // Another person never touched the button, and the first connection gave it the value of the default.
        for turned_off in [true, false] {
            for customized in [true, false] {
                let screen = Screen::new();
                screen.put("CLAUDE.md", "Use tabs.");
                screen.connect().await;
                screen.include("instructions:CLAUDE.md").await.unwrap();
                if turned_off {
                    screen.change(|place, scope| place.set_braid(scope, false)).await.unwrap();
                }
                if customized {
                    screen.set(PLUGIN, &["skill:shadcn"]).await.unwrap();
                }
                let context = format!("{turned_off} {customized}");
                screen.in_default(TEAM, &plugin("team", &["lint"], json!({})), &["skill:lint"]);
                let enabled = turned_off;
                change(&screen.state, default_scope(), move |place, scope| place.set_braid(scope, enabled)).await.unwrap();
                let setup = screen.get().await;
                let setup = match customized {
                    true => answer(&screen, &setup, true).await.unwrap(),
                    false => setup,
                };
                assert_eq!((&setup["braid"], &setup["customized"]), (&json!(!turned_off), &json!(false)), "{context}");
                assert_eq!(repository_state(&setup, "instructions:CLAUDE.md"), "included");
                let sent = without_digits(&screen.sent().await);
                assert!(sent.contains(&"repository/instructions:CLAUDE.md".into()) && sent.contains(&"plugin:team/skill:lint".into()), "{context}");
                assert_eq!(sent.contains(&"braid/mcp:braid".into()), !turned_off, "{context}");
            }
        }
    }

    #[tokio::test]
    async fn the_braid_value_of_the_default_is_not_an_update() {
        let screen = Screen::new();
        screen.connect().await;
        screen.set(PLUGIN, &["skill:shadcn"]).await.unwrap();
        let braid = change(&screen.state, default_scope(), |place, scope| place.set_braid(scope, false));
        assert!(!braid.await.unwrap().braid);
        let setup = screen.get().await;
        assert_eq!((setup.get("defaultUpdate"), &setup["braid"]), (Some(&Value::Null), &json!(true)));
        // A new project starts with it.
        let other = screen.another("other");
        assert_eq!(connect_as_seen(&other).await.unwrap()["braid"], false);
        // A change of the packages is one.
        screen.set_default(PLUGIN, &["mcp:shadcn"]).await;
        assert!(is_asked(&screen.get().await));
    }

    /// Two steps: the default takes the new version, and then the project decides about the default.
    #[tokio::test]
    async fn a_project_customized_over_an_older_builtin_keeps_it_until_it_answers() {
        let screen = Screen::new();
        let old = keep_older_builtin(&screen, &ON, |_| true);
        screen.connect().await;
        let setup = screen.set(PLUGIN, &["skill:shadcn"]).await.unwrap();
        assert_eq!((&setup["builtinUpdate"]["key"], &setup["defaultUpdate"]), (&json!(PLUGIN), &Value::Null));
        let setup = accept_builtin(&screen.state, SetupScope::Project, PLUGIN).await.unwrap();
        // It is still the setup of the project.
        assert_eq!((&setup["customized"], &setup["builtinUpdate"]), (&json!(true), &Value::Null));
        assert!(is_asked(&setup));
        let kept = [vec![SENT_BRAID.to_owned()], of_plugin(&old, &["skill:shadcn"])].concat();
        assert_eq!(screen.sent().await, kept);

        assert!(answer(&screen, &setup, false).await.unwrap()["defaultUpdate"].is_null());
        super::super::remove_stale(&screen.store, std::time::Duration::ZERO);
        let (session, _) = screen.start(Mode::Code).await;
        assert_eq!(session.sent, kept);
        screen.state.code.disconnect().await;
    }

    /// The notice about the new version uses `known` to say whether this project has to go back to the default for it.
    #[tokio::test]
    async fn a_choice_that_nobody_accepted_here_connects_with_the_builtin_of_the_default() {
        for (connected, on) in [(false, &ON[..]), (true, &ON), (false, &[]), (true, &[])] {
            let screen = Screen::new();
            keep_older_builtin(&screen, on, |_| true);
            if connected {
                screen.connect().await;
            }
            edit(&screen, |choice| *choice = Some(Choice { packages: [(PLUGIN.to_owned(), vec!["mcp:shadcn".into()])].into() }));
            let setup = screen.get().await;
            assert_eq!((&setup["customized"], &setup["builtinUpdate"]["key"]), (&json!(true), &json!(PLUGIN)));
            assert_eq!(package(&setup, PLUGIN)["known"], false, "{connected} {on:?}");
            accept_builtin(&screen.state, SetupScope::Project, PLUGIN).await.unwrap();
            let setup = screen.connect().await;
            let own = package(&setup, PLUGIN);
            assert_eq!((&setup["customized"], &own["known"]), (&json!(true), &json!(true)));
            assert_eq!(own["version"], builtin("shadcn").unwrap().remove(0).0.version);
        }
    }

    #[tokio::test]
    async fn accepting_a_builtin_turns_on_nothing_that_was_not_on() {
        for (on, left) in [(&[][..], ["off", "off"]), (&["mcp:shadcn"], ["on", "off"])] {
            let screen = Screen::new();
            // The skill came later.
            keep_older_builtin(&screen, on, |path| !path.starts_with("skills"));
            screen.connect().await;
            let setup = accept_builtin(&screen.state, default_scope(), PLUGIN).await.unwrap();
            assert_eq!(["mcp:shadcn", "skill:shadcn"].map(|id| state_of(&setup, &format!("{PLUGIN}/{id}"))), left);
            assert_eq!(states(&screen.get().await), states(&setup));
        }
        // The files of the approved one are gone. What was on is still known.
        let screen = Screen::new();
        let old = keep_older_builtin(&screen, &["skill:shadcn"], |_| true);
        screen.connect().await;
        fs::remove_dir_all(screen.store.files().join(old.digest)).unwrap();
        assert_eq!(state_of(&screen.get().await, "plugin:shadcn/skill:shadcn"), "review");
        let setup = accept_builtin(&screen.state, SetupScope::Project, PLUGIN).await.unwrap();
        assert_eq!(state_of(&setup, "plugin:shadcn/skill:shadcn"), "on");
        assert_eq!(state_of(&setup, "plugin:shadcn/mcp:shadcn"), "off");
    }

    /// Nobody approved another version, so there is nothing to compare with. Connecting is the approval.
    #[tokio::test]
    async fn a_default_that_was_never_saved_has_no_builtin_update() {
        let screen = Screen::new();
        for scope in [SetupScope::Project, default_scope()] {
            let setup = json!(describe(&screen.state, scope).await.unwrap());
            assert_eq!(setup.get("builtinUpdate"), Some(&Value::Null));
        }
        assert_eq!(screen.sent().await, [SENT_BRAID]);
        assert!(!screen.agent.folder.path().join("data/plugins-v1").exists());
        // From the first change on, its files are kept for the day when the app has others.
        let digest = builtin("shadcn").unwrap().remove(0).0.digest;
        for scope in [SetupScope::Project, default_scope()] {
            let screen = Screen::new();
            match scope {
                SetupScope::Project => drop(screen.connect().await),
                scope => drop(set(&screen.state, scope, PLUGIN, &["skill:shadcn"]).await.unwrap()),
            }
            assert!(screen.store.files().join(&digest).is_dir());
        }
    }

    /// What is lost is not a change that somebody made.
    #[tokio::test]
    async fn a_damaged_default_is_not_an_update() {
        let screen = Screen::new();
        keep_older_builtin(&screen, &ON, |_| true);
        screen.connect().await;
        screen.set(PLUGIN, &["skill:shadcn"]).await.unwrap();
        screen.set_default(PLUGIN, &["mcp:shadcn"]).await;
        let seen = screen.get().await;
        assert!(!seen["defaultUpdate"].is_null() && !seen["builtinUpdate"].is_null());
        screen.damage("defaults");
        let files = screen.files("defaults");
        let setup = screen.get().await;
        assert_eq!((&setup["defaultUpdate"], &setup["builtinUpdate"], &setup["notice"]), (&Value::Null, &Value::Null, &Value::Null));
        assert!(answer(&screen, &seen, false).await.is_err());
        assert_eq!(screen.files("defaults"), files, "nothing needed it");
        // It starts again with every item off, and that is a change.
        screen.set_default(PLUGIN, &["mcp:shadcn"]).await;
        let setup = screen.get().await;
        assert!(is_asked(&setup));
    }

    /// The person can customize a choice that came with a pull without having accepted it.
    #[tokio::test]
    async fn every_customized_project_knows_which_default_it_left() {
        let screen = Screen::new();
        screen.connect().await;
        edit(&screen, |choice| *choice = Some(Choice { packages: [(PLUGIN.to_owned(), Vec::new())].into() }));
        let approval = screen.approval(&plugin("own", &["test"], json!({})), &["skill:test"]);
        let setup = screen.change(|place, scope| place.approve(scope, "plugin:own", approval)).await.unwrap();
        assert_eq!((&setup["customized"], setup.get("defaultUpdate")), (&json!(true), Some(&Value::Null)));
        screen.in_default(TEAM, &plugin("team", &["lint"], json!({})), &["skill:lint"]);
        assert!(is_asked(&screen.get().await));

        // The same profile with another default. Nobody changed the one that it is connected to now.
        screen.state.workspace.lock().design_systems.active_mut().spec = "local-custom".into();
        assert!(screen.get().await["defaultUpdate"].is_null(), "not connected yet");
        let setup = screen.connect().await;
        assert_eq!((&setup["defaultKey"], &setup["customized"], &setup["defaultUpdate"]), (&json!("shadcn-ui"), &json!(true), &Value::Null));
        screen.store.update_default("shadcn-ui", |set| {
            set.packages.insert(TEAM.into(), screen.approval(&plugin("team", &["lint"], json!({})), &["skill:lint"]));
            Ok(())
        }).unwrap();
        assert!(is_asked(&screen.get().await));
    }

    /// The profile of the repository can go from one default to another and back. Each one has its own answer.
    #[tokio::test]
    async fn a_refusal_lasts_while_the_profile_uses_another_default() {
        const DEFAULTS: [(&str, &str); 2] = [("shadcn-registry", "shadcn"), ("local-custom", "shadcn-ui")];
        let screen = Screen::new();
        let uses = |spec: &str| screen.state.workspace.lock().design_systems.active_mut().spec = spec.into();
        let brings = |default: &str, skills: &[&str]| {
            let approval = screen.approval(&plugin("team", skills, json!({})), &all(&items(&plugin("team", skills, json!({})))));
            screen.store.update_default(default, |set| {
                set.packages.insert(TEAM.into(), approval);
                Ok(())
            }).unwrap();
        };
        screen.connect().await;
        screen.set(PLUGIN, &["skill:shadcn"]).await.unwrap();
        for (spec, default) in DEFAULTS {
            uses(spec);
            let setup = screen.connect().await;
            assert_eq!((&setup["defaultKey"], &setup["defaultUpdate"]), (&json!(default), &Value::Null));
            brings(default, &["lint"]);
            let setup = screen.get().await;
            assert!(is_asked(&setup), "{default}");
            assert!(answer(&screen, &setup, false).await.unwrap()["defaultUpdate"].is_null());
        }
        for (spec, default) in DEFAULTS.repeat(2) {
            uses(spec);
            let setup = screen.get().await;
            assert_eq!((&setup["defaultKey"], &setup["defaultUpdate"]), (&json!(default), &Value::Null), "nobody changed it");
            // Another connection of the same pair is not an answer to anything.
            assert!(screen.connect().await["defaultUpdate"].is_null());
        }

        for (spec, default) in DEFAULTS {
            brings(default, &["lint", "test"]);
            uses(spec);
            assert!(is_asked(&screen.get().await), "{default}");
            assert!(!screen.connect().await["defaultUpdate"].is_null(), "only the person answers it");
        }
        // The customization is of the profile, and so nothing is left of it in any default.
        let setup = screen.get().await;
        answer(&screen, &setup, true).await.unwrap();
        for (spec, _) in DEFAULTS {
            uses(spec);
            let setup = screen.get().await;
            assert_eq!((&setup["customized"], &setup["defaultUpdate"]), (&json!(false), &Value::Null));
        }
        assert!(screen.saved().seen_defaults.is_empty());
    }

    /// Two profiles of shadcn/ui share the default, and an old notice has the digest of both.
    #[tokio::test]
    async fn an_answer_is_only_for_the_profile_on_the_screen() {
        let screen = Screen::new();
        for profile in ["shadcn-base-ui", "shadcn-ui"] {
            screen.activate(profile);
            screen.connect().await;
            screen.set(PLUGIN, &["skill:shadcn"]).await.unwrap();
        }
        screen.in_default(TEAM, &plugin("team", &["lint"], json!({})), &["skill:lint"]);
        let old = screen.get().await;
        screen.activate("shadcn-base-ui");
        let now = screen.get().await;
        assert_eq!((text(&old["profile"]), text(&now["profile"])), ("shadcn-ui".into(), "shadcn-base-ui".into()));
        assert_eq!(old["defaultUpdate"], now["defaultUpdate"]);
        let before = (json!(screen.saved()), tree(&screen.repo));
        for refused in [
            answer(&screen, &old, true).await,
            answer(&screen, &old, false).await,
            screen.follow_as(text(&old["profile"]), screen.default_on().await).await,
        ] {
            let message = refused.expect_err("it is about another profile");
            assert!(message.contains("O projeto ou o Design System mudou"), "{message}");
            assert!(before == (json!(screen.saved()), tree(&screen.repo)) && screen.choice().is_some());
        }
        assert_eq!(answer(&screen, &now, true).await.unwrap()["customized"], false);
        screen.activate("shadcn-ui");
        assert_eq!(screen.get().await["customized"], true);
    }

    /// The answer can arrive after another project was opened, whose profile and default have the same ids.
    #[tokio::test]
    async fn an_answer_does_not_reach_another_project() {
        let screen = Screen::new();
        let other = screen.another("other");
        connect_as_seen(&other).await.unwrap();
        screen.connect().await;
        screen.set(PLUGIN, &["skill:shadcn"]).await.unwrap();
        set(&other, SetupScope::Project, PLUGIN, &["skill:shadcn"]).await.unwrap();
        screen.in_default(TEAM, &plugin("team", &["lint"], json!({})), &["skill:lint"]);
        let seen = screen.get().await;
        let theirs = json!(describe(&other, SetupScope::Project).await.unwrap());
        assert_eq!((&seen["profile"], &seen["defaultUpdate"]), (&theirs["profile"], &theirs["defaultUpdate"]));

        let (shown, on) = (screen.shown(text(&seen["profile"])), screen.default_on().await);
        let digest = text(&seen["defaultUpdate"]["digest"]);
        for refused in [
            answer_update(&other, shown.clone(), digest.clone(), true).await,
            answer_update(&other, shown.clone(), digest, false).await,
            follow(&other, shown, on).await,
        ] {
            let message = refused.expect_err("it is about another project").to_string();
            assert!(message.contains("O projeto ou o Design System mudou"), "{message}");
            assert_eq!(json!(describe(&other, SetupScope::Project).await.unwrap()), theirs);
        }
        assert_eq!(answer(&screen, &seen, true).await.unwrap()["customized"], false);
    }

    /// The customization is of the profile, and so it leaves every default that the profile is connected to.
    #[tokio::test]
    async fn a_change_of_a_default_that_is_not_in_use_is_announced_when_it_is() {
        const DEFAULTS: [(&str, &str); 2] = [("shadcn-registry", "shadcn"), ("local-custom", "shadcn-ui")];
        // Changing an item, or connecting with a choice that came with the repository.
        for by_choice in [false, true] {
            let screen = Screen::new();
            let uses = |spec: &str| screen.state.workspace.lock().design_systems.active_mut().spec = spec.into();
            for (spec, _) in DEFAULTS {
                uses(spec);
                screen.connect().await;
            }
            uses("shadcn-registry");
            if by_choice {
                edit(&screen, |choice| *choice = Some(Choice { packages: [(PLUGIN.to_owned(), vec!["mcp:shadcn".into()])].into() }));
                screen.connect().await;
            } else {
                screen.set(PLUGIN, &["skill:shadcn"]).await.unwrap();
            }
            uses("local-custom");
            assert!(screen.get().await["defaultUpdate"].is_null(), "nobody changed it");
            for (_, default) in DEFAULTS {
                let approval = screen.approval(&plugin("team", &["lint"], json!({})), &["skill:lint"]);
                screen.store.update_default(default, |set| {
                    set.packages.insert(TEAM.into(), approval);
                    Ok(())
                }).unwrap();
            }
            for (spec, default) in DEFAULTS {
                uses(spec);
                let setup = screen.get().await;
                assert!(is_asked(&setup), "{default} {by_choice}");
                assert!(answer(&screen, &setup, false).await.unwrap()["defaultUpdate"].is_null());
            }
        }
    }

    /// Another change must not depend on a default that the profile does not use now.
    #[tokio::test]
    async fn a_damaged_default_that_is_not_in_use_stops_no_change() {
        let screen = Screen::new();
        let uses = |spec: &str| screen.state.workspace.lock().design_systems.active_mut().spec = spec.into();
        uses("local-custom");
        screen.connect().await;
        screen.damage("defaults");
        let files = screen.files("defaults");
        uses("shadcn-registry");
        screen.connect().await;
        screen.set(PLUGIN, &["skill:shadcn"]).await.unwrap();
        assert_eq!(screen.saved().seen_defaults["shadcn-ui"].keys().collect::<Vec<_>>(), ["shadcn"]);
        assert!(files.iter().all(|file| screen.files("defaults").contains(file)));
        assert!(!screen.files("defaults").iter().any(|file| file.contains("damaged")));
    }

    #[tokio::test]
    async fn accepting_a_builtin_starts_a_damaged_default_again_with_everything_off() {
        for scope in [SetupScope::Project, default_scope()] {
            let screen = Screen::new();
            keep_older_builtin(&screen, &ON, |_| true);
            screen.connect().await;
            screen.damage("defaults");
            let [file] = &screen.files("defaults")[..] else { panic!("one default") };
            let setup = accept_builtin(&screen.state, scope, PLUGIN).await.unwrap();
            assert!(states(&setup).values().all(|state| state == "off"), "{setup}");
            assert_eq!((&setup["builtinUpdate"], &setup["notice"]), (&Value::Null, &Value::Null));
            assert_eq!(package(&setup, PLUGIN)["version"], json!(builtin("shadcn").unwrap()[0].0.version));
            assert_eq!(screen.files("defaults"), [file.replace(".json", ".damaged.json"), file.clone()]);
        }
    }

    /// The name of the plugin of the app does not make it the same plugin.
    #[tokio::test]
    async fn a_builtin_does_not_take_the_place_of_another_source() {
        let screen = Screen::new();
        screen.in_default(PLUGIN, &plugin("shadcn", &["lint"], json!({})), &["skill:lint"]);
        let before = in_default(&screen).await;
        let refused = accept_builtin(&screen.state, default_scope(), PLUGIN).await.unwrap_err();
        assert!(refused.contains("aprovado por outra fonte"), "{refused}");
        assert_eq!(in_default(&screen).await, before);
    }
}
