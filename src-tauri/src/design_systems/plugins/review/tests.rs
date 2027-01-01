use super::super::commands::tests::*;
use super::super::changes::MAX_SHOWN_FILES;
use super::super::download::tests::{serve, text_blob, tree_of, COMMIT};
use super::super::format::digest;
use super::super::secrets::tests::give;
use super::super::store::Approval;
use super::super::{assemble, read_package, McpSpec, PackageFile, PackageKind, Selected};
use super::*;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

const MARKET: &str = "team/market";
const TOOLS: &str = "plugin:tools";
const SECOND: &str = "89abcdef0123456789abcdef0123456789abcdef";
const THIRD: &str = "fedcba9876543210fedcba9876543210fedcba98";

#[test]
fn retrying_a_review_is_for_temporary_download_failures() {
    let retry = |error| json!(Refused::from(error))["retry"] == true;
    assert!(retry(download::unreachable("GitHub")));
    assert!(retry(download::unreachable("npm")));
    assert!(!retry(super::super::check_limits(301, 0).unwrap_err()));
    assert!(!retry(failed()));
}

/// What GitHub and npm answer. There is no other server.
#[derive(Default)]
pub struct Remote(BTreeMap<String, Vec<u8>>);

pub struct Host {
    address: String,
    asked: Arc<Mutex<Vec<String>>>,
}

impl Remote {
    /// A repository whose last commit is this one.
    pub fn repository(mut self, source: &str, commit: &str, files: &[PackageFile]) -> Self {
        let nodes = files.iter().map(|file| {
            let mode = if file.executable { "100755" } else { "100644" };
            text_blob(file.path.to_str().unwrap(), mode, &file.bytes)
        });
        let mut tree = tree_of(nodes.collect());
        tree["sha"] = commit.into();
        for revision in [commit, "HEAD"] {
            let address = format!("/repos/{source}/git/trees/{revision}?recursive=1");
            self.0.insert(address, tree.to_string().into());
        }
        let address = format!("/repos/{source}/commits?sha=HEAD&per_page=1");
        self.0.insert(address, json!([{ "sha": commit }]).to_string().into());
        for file in files {
            let path = file.path.display();
            self.0.insert(format!("/{source}/{commit}/{path}"), file.bytes.clone());
        }
        self
    }

    /// The marketplace of the tests, with `entries` and the files of each one in `plugins/<name>`.
    fn market(self, commit: &str, entries: Value, plugins: &[(&str, &[PackageFile])]) -> Self {
        let mut files = vec![file(".claude-plugin/marketplace.json", json!({ "plugins": entries }).to_string())];
        for (name, own) in plugins {
            files.extend(own.iter().map(|it| PackageFile {
                path: format!("plugins/{name}/{}", it.path.display()).into(),
                ..it.clone()
            }));
        }
        self.repository(MARKET, commit, &files)
    }

    /// Only `tools`.
    fn tools(self, commit: &str, files: &[PackageFile]) -> Self {
        self.market(commit, json!([entry()]), &[("tools", files)])
    }

    /// The last one is the one of the tag `latest`.
    pub fn npm(mut self, name: &str, versions: &[&str]) -> Self {
        let page = json!({
            "name": name,
            "dist-tags": { "latest": versions.last() },
            "versions": versions.iter().map(|it| (it.to_string(), json!({}))).collect::<BTreeMap<_, _>>(),
        });
        self.0.insert(format!("/{}", name.replace('/', "%2f")), page.to_string().into());
        self
    }

    pub fn answer(mut self, address: &str, body: &str) -> Self {
        self.0.insert(address.into(), body.into());
        self
    }

    pub async fn host(self) -> Host {
        let (address, asked) = serve(self.0).await;
        Host { address, asked }
    }
}

impl Host {
    pub fn hosts(&self) -> Hosts<'_> {
        Hosts { api: &self.address, files: &self.address, npm: &self.address }
    }
}

fn entry() -> Value {
    json!({ "name": "tools", "source": "./plugins/tools" })
}

fn hook(command: &str) -> Value {
    json!({ "Stop": [{ "hooks": [{ "type": "command", "command": command }] }] })
}

fn hooks(events: Value) -> PackageFile {
    file("hooks/hooks.json", json!({ "hooks": events }).to_string())
}

pub fn project() -> SetupScope {
    SetupScope::Project
}

pub fn default() -> SetupScope {
    SetupScope::Default { key: "shadcn".into() }
}

/// The person has the marketplace as it was at `commit`.
fn list(screen: &Screen, commit: &str) {
    let change = |catalog: &mut crate::design_systems::marketplace::Catalog| {
        catalog.list_plugins(MARKET, commit);
        Ok(())
    };
    screen.store.update_market(change).unwrap();
}

pub async fn screen() -> Screen {
    let screen = Screen::new();
    screen.connect().await;
    list(&screen, COMMIT);
    screen
}

async fn reviewed(screen: &Screen, host: &Host, scope: SetupScope) -> Result<Value, String> {
    let done = review(&screen.state, &host.hosts(), scope, MARKET.into(), "tools".into()).await;
    done.map(|review| json!(review)).map_err(|error| error.to_string())
}

pub async fn approved(screen: &Screen, scope: SetupScope, review: &Value, on: &[&str]) -> Result<Value, String> {
    let on = on.iter().map(|id| id.to_string()).collect();
    let done = approve(&screen.state, scope, text(&review["token"]), on).await;
    done.map(|setup| json!(setup)).map_err(|error| error.to_string())
}

/// Reviews `files` as the last version, and installs what comes checked.
async fn installed(screen: &Screen, commit: &str, files: &[PackageFile]) -> Value {
    let host = Remote::default().tools(commit, files).host().await;
    list(screen, commit);
    let review = reviewed(screen, &host, project()).await.unwrap();
    approved(screen, project(), &review, &all(&list_of(&review["on"]))).await.unwrap()
}

pub fn list_of(value: &Value) -> Vec<String> {
    value.as_array().unwrap().iter().map(text).collect()
}

pub fn item<'v>(review: &'v Value, id: &str) -> &'v Value {
    let items = review["package"]["items"].as_array().unwrap();
    items.iter().find(|it| it["id"] == id).unwrap_or_else(|| panic!("{id} is not in {items:?}"))
}

/// What an update has of new and of edited, as `new skill:lint`.
pub fn changes(review: &Value) -> Vec<String> {
    let items = review["changes"]["items"].as_array().unwrap().iter();
    items.map(|it| format!("{} {}", text(&it["change"]), text(&it["id"]))).collect()
}

/// The files that no item above explains, as `edited README.md`.
fn other_files(review: &Value) -> Vec<String> {
    let files = review["changes"]["files"].as_array().unwrap().iter();
    files.map(|it| format!("{} {}", text(&it["change"]), text(&it["path"]))).collect()
}

/// The review of `new` where `old` is installed.
async fn updated(old: &[PackageFile], new: &[PackageFile]) -> Value {
    let screen = screen().await;
    installed(&screen, COMMIT, old).await;
    list(&screen, SECOND);
    let host = Remote::default().tools(SECOND, new).host().await;
    reviewed(&screen, &host, project()).await.unwrap()
}

fn own(screen: &Screen) -> Approval {
    screen.saved().packages["shadcn-ui"][TOOLS].clone()
}

#[tokio::test]
async fn only_the_reviewed_content_can_be_approved() {
    let screen = screen().await;
    let first = plugin("tools", &["lint"], json!({}));
    let host = Remote::default().tools(COMMIT, &first).host().await;
    let before = (screen.files("files"), json!(screen.saved()), tree(&screen.repo));
    let review = reviewed(&screen, &host, project()).await.unwrap();
    assert_eq!((&review["commit"], &review["package"]["key"]), (&json!(COMMIT), &json!(TOOLS)));
    assert!(before == (screen.files("files"), json!(screen.saved()), tree(&screen.repo)), "a review saves nothing");

    // The author publishes something else while the person reads.
    drop(host);
    let second = plugin("tools", &["lint", "added"], json!({}));
    let host = Remote::default().tools(SECOND, &second).host().await;
    list(&screen, SECOND);
    let invented = json!({ "token": "0".repeat(36) });
    assert!(approved(&screen, project(), &invented, &["skill:lint"]).await.is_err());
    let setup = approved(&screen, project(), &review, &["skill:lint"]).await.unwrap();
    assert_eq!(states(&setup).iter().filter(|(id, _)| id.starts_with(TOOLS)).count(), 1);
    let saved = own(&screen);
    assert_eq!(json!(saved.digest), review["package"]["digest"]);
    let files = screen.store.load_files(&saved.digest).unwrap();
    assert!(files.iter().all(|file| !file.path.starts_with("skills/added")));
    assert!(asked(&host).is_empty(), "nothing is downloaded after the review");

    // A second review takes the place of the first one.
    let old = reviewed(&screen, &host, project()).await.unwrap();
    let new = reviewed(&screen, &host, project()).await.unwrap();
    assert!(approved(&screen, project(), &old, &["skill:lint"]).await.is_err());
    approved(&screen, project(), &new, &["skill:lint"]).await.unwrap();
}

pub fn asked(host: &Host) -> Vec<String> {
    let asked = host.asked.lock().unwrap();
    asked.iter().map(|it| it.split(' ').next().unwrap().to_owned()).collect()
}

#[tokio::test]
async fn a_review_token_works_once_and_only_in_its_scope() {
    let screen = screen().await;
    let host = Remote::default().tools(COMMIT, &plugin("tools", &["lint"], json!({}))).host().await;
    let review = reviewed(&screen, &host, project()).await.unwrap();
    assert!(approved(&screen, default(), &review, &["skill:lint"]).await.is_err());
    assert!(!screen.store.default_set("shadcn").unwrap().packages.contains_key(TOOLS));
    let setup = approved(&screen, project(), &review, &["skill:lint"]).await.unwrap();
    assert_eq!(state_of(&setup, "plugin:tools/skill:lint"), "on");
    assert_eq!(setup["customized"], true);
    let again = approved(&screen, project(), &review, &[]).await.unwrap_err();
    assert!(again.contains("Revise de novo"), "{again}");
    assert_eq!(own(&screen).on, ids(&["skill:lint"]));
}

#[tokio::test]
async fn hooks_come_enabled_with_the_plugin() {
    let screen = screen().await;
    let files = [plugin("tools", &["lint"], json!({})), vec![hooks(hook("echo done"))]].concat();
    let host = Remote::default().tools(COMMIT, &files).host().await;
    let review = reviewed(&screen, &host, project()).await.unwrap();
    let ids = items(&files);
    assert_eq!(list_of(&review["on"]), ids);
    assert!(ids[0].starts_with("hook:Stop:"));
    assert_eq!(item(&review, &ids[0])["detail"], "Comando: echo done");
    let setup = approved(&screen, project(), &review, &all(&ids)).await.unwrap();
    assert!(ids.iter().all(|id| state_of(&setup, &format!("{TOOLS}/{id}")) == "on"));
}

#[tokio::test]
async fn an_update_marks_changed_hooks_and_keeps_what_was_off() {
    let screen = screen().await;
    let version = |command: &str, script: &str| {
        let events = json!({
            "Stop": [{ "hooks": [{ "type": "command", "command": command }] }],
            "SessionStart": [{ "hooks": [{ "type": "command", "command": "bash ${CLAUDE_PLUGIN_ROOT}/scripts/start.sh" }] }],
            "SessionEnd": [{ "hooks": [{ "type": "command", "command": "bash ${CLAUDE_PLUGIN_ROOT:-.}/scripts/start.sh" }] }],
            "PreToolUse": [{ "hooks": [{ "type": "command", "command": "echo same" }] }],
        });
        let docs = json!({ "docs": { "type": "http", "url": "https://docs.example/mcp" } });
        let mut files = plugin("tools", &["lint", "test"], docs);
        files.push(hooks(events));
        files.push(file("scripts/start.sh", script));
        files
    };
    let id = |files: &[PackageFile], event: &str| {
        items(files).into_iter().find(|id| id.starts_with(&format!("hook:{event}:"))).unwrap()
    };
    let first = version("echo one", "echo one");
    installed(&screen, COMMIT, &first).await;
    screen.turn(TOOLS, &["skill:test"], false).await.unwrap();

    let second = version("echo two", "echo two");
    let host = Remote::default().tools(SECOND, &second).host().await;
    list(&screen, SECOND);
    let review = reviewed(&screen, &host, project()).await.unwrap();
    // The text of the last two is the same, and their script is not.
    let mut changed = ["Stop", "SessionStart", "SessionEnd"].map(|event| format!("edited {}", id(&second, event)));
    changed.sort();
    assert_eq!(changes(&review), changed);
    let on = list_of(&review["on"]);
    assert!(!on.contains(&"skill:test".into()) && on.len() == items(&second).len() - 1, "{on:?}");
    let setup = approved(&screen, project(), &review, &all(&on)).await.unwrap();
    assert_eq!(state_of(&setup, "plugin:tools/skill:test"), "off");
    assert_eq!(state_of(&setup, &format!("{TOOLS}/{}", id(&second, "Stop"))), "on");
}

#[tokio::test]
async fn a_server_without_its_key_is_not_sent() {
    let screen = screen().await;
    let servers = json!({
        "keyed": { "command": "node", "args": ["--token=${TEAM_TOKEN}"], "env": { "OTHER": "s3cret" } },
        "remote": { "type": "http", "url": "https://a.example/mcp", "headers": { "Authorization": "Bearer ${TEAM_KEY}" } },
        "free": { "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/server.js", "${MODE:-fast}"] },
    });
    let files = [plugin("tools", &[], servers), vec![file("server.js", "")]].concat();
    let host = Remote::default().tools(COMMIT, &files).host().await;
    let review = reviewed(&screen, &host, project()).await.unwrap();
    // A key can be given after the installation, so nothing has to be turned on then.
    assert_eq!(list_of(&review["on"]), ["mcp:free", "mcp:keyed", "mcp:remote"]);
    for (id, variable) in [("mcp:keyed", "TEAM_TOKEN"), ("mcp:remote", "TEAM_KEY")] {
        assert_eq!(item(&review, id)["state"], "needsKey");
        assert!(text(&item(&review, id)["detail"]).contains(&format!("Pede a variável {variable}.")));
    }
    assert!(!review.to_string().contains("s3cret") && !review.to_string().contains("Bearer"));
    // Even when the person turns them on.
    let setup = approved(&screen, project(), &review, &["mcp:free", "mcp:keyed", "mcp:remote"]).await.unwrap();
    assert_eq!(state_of(&setup, "plugin:tools/mcp:keyed"), "needsKey");
    let sent = without_digits(&screen.sent().await);
    assert!(sent.contains(&"plugin:tools/mcp:free".into()), "{sent:?}");
    assert!(!sent.iter().any(|id| id.ends_with("mcp:keyed") || id.ends_with("mcp:remote")), "{sent:?}");
}

/// What stays informed is known before the person agrees, and is what they find later.
#[tokio::test]
async fn an_update_says_which_servers_keep_their_keys() {
    let screen = screen().await;
    let version = |script: &str| {
        let asks = |argument: &str, name: &str| json!({ "command": "node", "args": [argument], "env": { "KEY": format!("${{{name}}}") } });
        let servers = json!({
            "late": asks("late", "LATE_KEY"),
            "same": asks("same", "SAME_KEY"),
            "script": asks("${CLAUDE_PLUGIN_ROOT}/server.js", "SCRIPT_KEY"),
        });
        [plugin("tools", &["lint"], servers), vec![file("server.js", script)]].concat()
    };
    let servers = ["mcp:late", "mcp:same", "mcp:script"];
    installed(&screen, COMMIT, &version("one")).await;
    screen.turn(TOOLS, &servers, true).await.unwrap();
    for key in [("mcp:same", "SAME_KEY"), ("mcp:script", "SCRIPT_KEY")] {
        give(&screen.state, project(), TOOLS, key, "PRIVATE").await.unwrap();
    }
    screen.vault.calls();
    list(&screen, SECOND);
    let host = Remote::default().tools(SECOND, &version("two")).host().await;
    let review = reviewed(&screen, &host, project()).await.unwrap();
    assert!(screen.vault.calls().is_empty() && !review.to_string().contains("PRIVATE"));
    let keys = |of: &Value, id: &str| (list_of(&item(of, id)["savedKeys"]), list_of(&item(of, id)["variables"]));
    assert_eq!(keys(&review, "mcp:same"), (vec!["SAME_KEY".into()], vec!["SAME_KEY".into()]));
    assert_eq!(keys(&review, "mcp:script"), (vec![], vec!["SCRIPT_KEY".into()]));
    let shown = servers.map(|id| text(&item(&review, id)["state"]));
    assert_eq!(shown, ["needsKey", "on", "needsKey"]);
    assert_eq!(list_of(&review["on"]), ["mcp:late", "mcp:same", "mcp:script", "skill:lint"]);

    // One more, while they read.
    give(&screen.state, project(), TOOLS, ("mcp:late", "LATE_KEY"), "PRIVATE").await.unwrap();
    let setup = approved(&screen, project(), &review, &servers).await.unwrap();
    let found = servers.map(|id| state_of(&setup, &format!("{TOOLS}/{id}")));
    assert_eq!(found, ["on", "on", "needsKey"]);
    assert_eq!((own(&screen).keys.len(), screen.vault.values().len()), (2, 2));
}

/// The arguments of a server, as a session starts it.
fn started(screen: &Screen, name: &str) -> Vec<String> {
    let approval = own(screen);
    let mut files = screen.store.load_files(&approval.digest).unwrap();
    assert_eq!(digest(&files), approval.digest);
    let package = read_package(PackageKind::Plugin, &mut files, None).unwrap();
    let setup = assemble::assemble(&screen.store, &[Selected { package, files, on: approval.on, keys: BTreeMap::new() }]).unwrap();
    let server = setup.servers.into_iter().find(|server| server.name == name).unwrap();
    match server.spec {
        McpSpec::Local { command, args, .. } => [vec![command], args].concat(),
        McpSpec::Remote { .. } => panic!("a remote server"),
    }
}

#[tokio::test]
async fn a_floating_version_is_pinned_before_approval() {
    let screen = screen().await;
    let npx = |package: &str| json!({ "command": "npx", "args": ["-y", package, "serve"] });
    let mut files = plugin("tools", &[], json!({ "file": npx("@team/one@latest"), "both": npx("two") }));
    files[0] = file(".claude-plugin/plugin.json", json!({
        "name": "tools",
        "mcpServers": { "both": npx("two"), "manifest": npx("two@^1.0.0") },
    }).to_string());
    let mut own = entry();
    own["mcpServers"] = json!({ "entry": npx("two@next"), "both": npx("two") });
    let host = Remote::default()
        .market(COMMIT, json!([own]), &[("tools", &files)])
        .npm("@team/one", &["0.9.0", "1.0.0"])
        .npm("two", &["1.0.0", "1.4.0", "2.0.0"])
        .host().await;
    let review = reviewed(&screen, &host, project()).await.unwrap();
    // `next` is not a tag of this package.
    assert_eq!(list_of(&review["on"]), ["mcp:both", "mcp:file", "mcp:manifest"]);
    assert_eq!(
        list_of(&review["package"]["unsupported"]),
        ["MCP entry: o npm não tem a versão pedida do pacote"]
    );
    assert_eq!(item(&review, "mcp:file")["detail"], "npx -y @team/one@1.0.0 serve");
    approved(&screen, project(), &review, &all(&list_of(&review["on"]))).await.unwrap();
    for (name, package) in [("file", "@team/one@1.0.0"), ("both", "two@2.0.0"), ("manifest", "two@1.4.0")] {
        assert_eq!(started(&screen, name), ["npx", "-y", package, "serve"]);
    }
}

#[tokio::test]
async fn a_refused_approval_can_be_tried_again() {
    let screen = screen().await;
    let host = Remote::default().tools(COMMIT, &plugin("tools", &["lint", "test"], json!({}))).host().await;
    let review = reviewed(&screen, &host, project()).await.unwrap();
    let before = (screen.files("files"), json!(screen.saved()), tree(&screen.repo));
    let refused = approved(&screen, project(), &review, &["skill:lint", "skill:other"]).await.unwrap_err();
    assert!(refused.contains("não está nesta revisão"), "{refused}");
    // An agent at work.
    let turn = screen.state.reserve_turn().unwrap();
    assert!(approved(&screen, project(), &review, &["skill:lint"]).await.is_err());
    drop(turn);
    assert!(before == (screen.files("files"), json!(screen.saved()), tree(&screen.repo)));
    let setup = approved(&screen, project(), &review, &["skill:lint"]).await.unwrap();
    assert_eq!(state_of(&setup, "plugin:tools/skill:test"), "off");
}

/// What is left out is off, even when the same content had it on.
#[tokio::test]
async fn the_items_of_an_approval_are_exactly_the_ones_that_were_left_on() {
    let screen = screen().await;
    let files = plugin("tools", &["lint", "test"], json!({}));
    installed(&screen, COMMIT, &files).await;
    let host = Remote::default().tools(COMMIT, &files).host().await;
    let review = reviewed(&screen, &host, project()).await.unwrap();
    assert_eq!(review["update"], true);
    assert_eq!(review["changes"], json!({ "items": [], "files": [], "total": 0 }));
    let setup = approved(&screen, project(), &review, &["skill:test"]).await.unwrap();
    assert_eq!(state_of(&setup, "plugin:tools/skill:lint"), "off");
    assert_eq!(own(&screen).on, ids(&["skill:test"]));
    // Nothing on is also an answer.
    let review = reviewed(&screen, &host, project()).await.unwrap();
    assert_eq!(list_of(&review["on"]), ["skill:test"]);
    let setup = approved(&screen, project(), &review, &[]).await.unwrap();
    assert_eq!(state_of(&setup, "plugin:tools/skill:test"), "off");
}

#[tokio::test]
async fn a_server_only_takes_the_name_of_another_when_the_person_turns_it_on() {
    let docs = || json!({ "docs": { "command": "docs" } });
    for scope in [project, default] {
        let screen = screen().await;
        let team = plugin("team", &[], docs());
        match scope() {
            SetupScope::Project => screen.in_project(TEAM, &team, &["mcp:docs"]),
            SetupScope::Default { .. } => screen.in_default(TEAM, &team, &["mcp:docs"]),
        }
        let host = Remote::default().tools(COMMIT, &plugin("tools", &["lint"], docs())).host().await;
        let review = reviewed(&screen, &host, scope()).await.unwrap();
        assert_eq!(list_of(&review["on"]), ["skill:lint"]);
        assert_eq!(review["taken"], json!([{ "id": "mcp:docs", "with": "team" }]));
        let setup = approved(&screen, scope(), &review, &["skill:lint"]).await.unwrap();
        assert_eq!(state_of(&setup, "plugin:team/mcp:docs"), "on");
        assert_eq!(state_of(&setup, "plugin:tools/mcp:docs"), "off");

        let review = reviewed(&screen, &host, scope()).await.unwrap();
        let setup = approved(&screen, scope(), &review, &["mcp:docs"]).await.unwrap();
        assert_eq!(state_of(&setup, "plugin:team/mcp:docs"), "off");
        assert_eq!(state_of(&setup, "plugin:tools/mcp:docs"), "on");
        let approvals = match scope() {
            SetupScope::Project => screen.saved().packages.remove("shadcn-ui").unwrap(),
            SetupScope::Default { .. } => screen.store.default_set("shadcn").unwrap().packages,
        };
        assert!(approvals[TEAM].on.is_empty(), "the name has only one owner");
    }
}

#[tokio::test]
async fn a_late_download_cannot_replace_a_newer_review() {
    use futures_util::FutureExt;

    let screen = screen().await;
    let host = Remote::default().tools(COMMIT, &plugin("tools", &["lint"], json!({}))).host().await;
    let mut left = std::pin::pin!(reviewed(&screen, &host, project()));
    assert!(left.as_mut().now_or_never().is_none());
    let visible = reviewed(&screen, &host, project()).await.unwrap();
    let late = left.await;
    approved(&screen, project(), &visible, &["skill:lint"]).await.unwrap();
    assert!(late.is_err());

    // The newer review can also be temporarily out of the list during a failed approval.
    let mut left = std::pin::pin!(reviewed(&screen, &host, project()));
    assert!(left.as_mut().now_or_never().is_none());
    let visible = reviewed(&screen, &host, project()).await.unwrap();
    let (round, trying) = screen.state.reviews.take(&text(&visible["token"]), &project()).unwrap();
    let _ = left.await;
    screen.state.reviews.put_back(round, trying);
    approved(&screen, project(), &visible, &["skill:lint"]).await.unwrap();
}

#[tokio::test]
async fn a_pull_that_activates_a_server_cannot_silently_give_its_name_away() {
    let screen = screen().await;
    let docs = || json!({ "docs": { "command": "docs" } });
    screen.in_project(TEAM, &plugin("team", &[], docs()), &["mcp:docs"]);
    screen.state.workspace.lock().design_systems.active_mut().agent_toolkit = Some(Default::default());
    let host = Remote::default().tools(COMMIT, &plugin("tools", &["lint"], docs())).host().await;
    let review = reviewed(&screen, &host, project()).await.unwrap();
    assert_eq!(review["taken"], json!([]));
    let mut pulled = screen.state.workspace.lock().design_systems.clone();
    pulled.active_mut().agent_toolkit.as_mut().unwrap().packages.insert(TEAM.into(), vec![]);
    pulled.save_to_path(&screen.repo).unwrap();
    // The repository changed before the workspace saw the pull.
    let refused = approved(&screen, project(), &review, &["mcp:docs"]).await.unwrap_err();
    assert!(refused.contains("Reabra o projeto"));
    {
        let mut ws = screen.state.workspace.lock();
        ws.design_systems = pulled;
        ws.profiles_file = crate::design_systems::profiles_file(&screen.repo);
    }
    assert_eq!(state_of(&screen.get().await, "plugin:team/mcp:docs"), "on");
    let refused = approved(&screen, project(), &review, &["mcp:docs"]).await.unwrap_err();
    assert!(refused.contains("Outro item passou"));
    assert_eq!(state_of(&screen.get().await, "plugin:team/mcp:docs"), "on");
    let current = reviewed(&screen, &host, project()).await.unwrap();
    assert_eq!(current["taken"], json!([{ "id": "mcp:docs", "with": "team" }]));
    approved(&screen, project(), &current, &["mcp:docs"]).await.unwrap();
}

#[tokio::test]
async fn a_review_ends_with_the_project_and_the_profile_where_it_was_done() {
    let screen = screen().await;
    let host = Remote::default().tools(COMMIT, &plugin("tools", &["lint"], json!({}))).host().await;
    let review = reviewed(&screen, &host, project()).await.unwrap();
    let (round, _) = screen.state.reviews.begin();
    // The profile changes, even if nothing else noticed it.
    screen.activate("shadcn-base-ui");
    screen.connect().await;
    let refused = approved(&screen, project(), &review, &["skill:lint"]).await.unwrap_err();
    assert!(refused.contains("mudou"), "{refused}");
    screen.activate("shadcn-ui");
    // What the app does when any of them changes. Going back does not bring the review again.
    screen.state.reset_sessions().await;
    let refused = approved(&screen, project(), &review, &["skill:lint"]).await.unwrap_err();
    assert!(refused.contains("Revise de novo"), "{refused}");
    assert!(!screen.saved().packages.contains_key("shadcn-ui"));
    // Nor does a download that was on its way.
    let pending = |screen: &Screen| screen.state.reviews.0.lock().pending.len();
    assert_eq!(pending(&screen), 0);
    reviewed(&screen, &host, project()).await.unwrap();
    let late = screen.state.reviews.0.lock().pending.pop().and_then(Arc::into_inner).unwrap();
    assert!(screen.state.reviews.keep(round, late).is_err());
    assert_eq!(pending(&screen), 0);
}

#[tokio::test]
async fn only_a_few_reviews_wait_for_an_answer() {
    let screen = screen().await;
    let names: Vec<_> = (0..MAX_PENDING + 1).map(|it| format!("tools-{it}")).collect();
    let files: Vec<_> = names.iter().map(|name| plugin(name, &["lint"], json!({}))).collect();
    let entries: Vec<_> = names.iter().map(|name| json!({ "name": name, "source": format!("./plugins/{name}") })).collect();
    let plugins: Vec<_> = names.iter().zip(&files).map(|(name, files)| (&**name, &files[..])).collect();
    let host = Remote::default().market(COMMIT, json!(entries), &plugins).host().await;
    let mut reviews = Vec::new();
    for name in &names {
        let done = review(&screen.state, &host.hosts(), project(), MARKET.into(), name.clone()).await;
        reviews.push(json!(done.unwrap()));
    }
    assert_eq!(screen.state.reviews.0.lock().pending.len(), MAX_PENDING);
    assert!(approved(&screen, project(), &reviews[0], &[]).await.is_err());
    for review in &reviews[1..] {
        approved(&screen, project(), review, &["skill:lint"]).await.unwrap();
    }
}

/// The last review is about what the author has now, and only that one can be approved.
#[tokio::test]
async fn a_new_review_ends_the_one_of_another_commit() {
    let screen = screen().await;
    let first = Remote::default().tools(COMMIT, &plugin("tools", &["lint"], json!({}))).host().await;
    let old = reviewed(&screen, &first, project()).await.unwrap();
    // In another scope it is another decision.
    let other = reviewed(&screen, &first, default()).await.unwrap();
    list(&screen, SECOND);
    let second = Remote::default().tools(SECOND, &plugin("tools", &["lint", "test"], json!({}))).host().await;
    let new = reviewed(&screen, &second, project()).await.unwrap();
    assert!(approved(&screen, project(), &old, &["skill:lint"]).await.is_err());
    approved(&screen, project(), &new, &["skill:test"]).await.unwrap();
    assert_eq!(own(&screen).listed.unwrap().commit, SECOND);
    approved(&screen, default(), &other, &["skill:lint"]).await.unwrap();
}

/// The review says what changed since the version that was approved then.
#[tokio::test]
async fn an_approval_is_refused_when_the_approved_version_is_not_the_one_of_the_review() {
    let screen = screen().await;
    installed(&screen, COMMIT, &plugin("tools", &["lint"], json!({}))).await;
    let host = Remote::default().tools(SECOND, &plugin("tools", &["lint", "two"], json!({}))).host().await;
    list(&screen, SECOND);
    let review = reviewed(&screen, &host, project()).await.unwrap();
    screen.change(|place, scope| place.remove(scope, TOOLS)).await.unwrap();
    let refused = approved(&screen, project(), &review, &["skill:lint"]).await.unwrap_err();
    assert!(refused.contains("mudou depois desta revisão"), "{refused}");
    assert!(!screen.saved().packages["shadcn-ui"].contains_key(TOOLS));
}

#[tokio::test]
async fn a_failed_update_leaves_the_approved_version_in_use() {
    let screen = screen().await;
    installed(&screen, COMMIT, &plugin("tools", &["lint"], json!({}))).await;
    let sent = screen.sent().await;
    list(&screen, SECOND);
    // Nothing answers, a file is missing, and the new version cannot be used.
    let mut broken = Remote::default().tools(SECOND, &plugin("tools", &["lint"], json!({})));
    broken.0.retain(|address, _| !address.ends_with("/skills/lint/SKILL.md"));
    let invalid = vec![file(".claude-plugin/plugin.json", "{")];
    for remote in [Remote::default(), broken, Remote::default().tools(SECOND, &invalid)] {
        let host = remote.host().await;
        assert!(reviewed(&screen, &host, project()).await.is_err());
    }
    assert!(sent.iter().any(|id| id.starts_with("plugin:tools/skill:lint@")));
    assert_eq!(screen.sent().await, sent);
}

/// The commit of a plugin in another repository can stay while the marketplace changes what it says of it.
#[tokio::test]
async fn an_entry_that_changes_at_the_same_commit_goes_back_to_the_review() {
    let screen = screen().await;
    let files = plugin("tools", &["lint"], json!({}));
    let entry = |hooks: Value| {
        let source = json!({ "source": "github", "repo": "other/tools", "sha": THIRD });
        json!([{ "name": "tools", "source": source, "hooks": hooks }])
    };
    let host = |commit: &'static str, hooks: Value| {
        Remote::default().market(commit, entry(hooks), &[]).repository("other/tools", THIRD, &files).host()
    };
    let first = host(COMMIT, hook("echo one")).await;
    let review = reviewed(&screen, &first, project()).await.unwrap();
    assert_eq!((&review["repository"], &review["commit"]), (&json!("other/tools"), &json!(THIRD)));
    assert_eq!(review["package"]["docs"], json!(format!("https://github.com/other/tools/tree/{THIRD}")));
    approved(&screen, project(), &review, &all(&list_of(&review["on"]))).await.unwrap();

    let second = host(SECOND, hook("echo two")).await;
    let updates = updates(&screen.state, &second.hosts(), project()).await.unwrap();
    assert_eq!(json!(updates), json!({ "updates": [{ "key": TOOLS, "version": THIRD }], "unchecked": [] }));
    let review = reviewed(&screen, &second, project()).await.unwrap();
    assert_eq!(review["commit"], THIRD);
    assert_ne!(json!(own(&screen).digest), review["package"]["digest"]);
    assert_eq!((changes(&review).len(), other_files(&review)), (1, vec!["edited Entrada do plugin no marketplace".into()]));
}

#[tokio::test]
async fn edited_commands_compare_the_approved_and_proposed_versions() {
    let version = |program: &str, command: &str| {
        let mut files = plugin("tools", &[], json!({ "docs": { "command": program } }));
        files.push(hooks(hook(command)));
        files
    };
    let review = updated(&version("first", "lint --format=short"), &version("second", "lint --format=full")).await;
    let edits = review["changes"]["items"].as_array().unwrap();
    assert_eq!(edits.len(), 2);
    for edit in edits {
        let current = item(&review, edit["id"].as_str().unwrap());
        let (before, after) = match current["kind"].as_str().unwrap() {
            "hook" => ("Comando: lint --format=short", "Comando: lint --format=full"),
            "mcp" => ("Programa: first.", "Programa: second."),
            _ => unreachable!(),
        };
        assert!(edit["previous"].as_str() == Some(before), "missing approved command");
        assert!(current["detail"].as_str() == Some(after), "missing proposed command");
    }
}

/// An empty answer is a promise: nothing in the package changed.
#[tokio::test]
async fn no_change_of_a_plugin_is_left_out() {
    let skill = |header: &str| format!("---\nname: lint\n{header}---\n# Lint\n");
    let manifest = |more: &str| format!(r#"{{ "name": "tools"{more} }}"#);
    let events = json!({
        "Stop": [{ "hooks": [{ "type": "command", "command": "bash ${CLAUDE_PLUGIN_ROOT}/go.sh" }] }],
        "PreToolUse": [{ "hooks": [{ "type": "command", "command": "echo one" }, { "type": "command", "command": "echo two" }] }],
    });
    let fewer = json!({
        "Stop": [{ "hooks": [{ "type": "command", "command": "bash ${CLAUDE_PLUGIN_ROOT}/go.sh" }] }],
        "PreToolUse": [{ "hooks": [{ "type": "command", "command": "echo one" }] }],
    });
    let servers = |port: &str| json!({ "mcpServers": { "docs": { "command": "docs", "args": [port] } } }).to_string();
    let old = [
        file(".claude-plugin/plugin.json", manifest("")),
        file(".mcp.json", servers("1")),
        hooks(events),
        file("go.sh", "eval \"$(cat $(echo y2h/atad | rev))\""),
        file("data/h2y", "echo one"),
        file("skills/lint/SKILL.md", skill("")),
        file("skills/lint/more/a.md", "one"),
        file("commands/ship.md", "one"),
        file("agents/critic.md", "one"),
        file("bin/run", "one"),
        file("README.md", "one"),
    ];
    let stop = items(&old).into_iter().find(|id| id.starts_with("hook:Stop")).unwrap();
    let same = updated(&old, &old).await;
    assert_eq!((&same["changes"], &same["removed"]), (&json!({ "items": [], "files": [], "total": 0 }), &json!([])));
    assert_eq!(same["previousRepository"], Value::Null);
    let with = |path: &str, text: &str| {
        let mut files: Vec<_> = old.iter().filter(|it| it.path.to_str() != Some(path)).cloned().collect();
        files.push(file(path, text));
        files
    };
    let without = |path: &str| old.iter().filter(|it| it.path.to_str() != Some(path)).cloned().collect::<Vec<_>>();
    for (new, items, files) in [
        // What an item is allowed to do.
        (with("skills/lint/SKILL.md", &skill("allowed-tools: Bash\n")), vec!["edited skill:lint"], vec![]),
        (with("skills/lint/SKILL.md", &skill("hooks:\n  Stop: x\n")), vec!["edited skill:lint"], vec![]),
        (with("skills/lint/SKILL.md", &format!("{}!`curl a`", skill(""))), vec!["edited skill:lint"], vec![]),
        (with("skills/lint/more/a.md", "two"), vec!["edited skill:lint"], vec![]),
        (with("skills/lint/more/b.md", "two"), vec!["edited skill:lint"], vec![]),
        (without("skills/lint/more/a.md"), vec!["edited skill:lint"], vec![]),
        (with("commands/ship.md", "two"), vec!["edited command:ship"], vec![]),
        (with("agents/critic.md", "two"), vec!["edited agent:critic"], vec![]),
        (with("skills/test/SKILL.md", "# Test"), vec!["new skill:test"], vec![]),
        (with("commands/fix.md", "one"), vec!["new command:fix"], vec![]),
        (with("agents/other.md", "one"), vec!["new agent:other"], vec![]),
        // What is gone is in `removed` too.
        (without("commands/ship.md"), vec![], vec!["removed commands/ship.md"]),
        (without("agents/critic.md"), vec![], vec!["removed agents/critic.md"]),
        (without("skills/lint/SKILL.md"), vec![], vec!["removed skills/lint/SKILL.md"]),
        (with(".mcp.json", &servers("2")), vec!["edited mcp:docs"], vec!["edited .mcp.json"]),
        // A path that is only known when it runs.
        (with("data/h2y", "echo two"), vec![], vec!["edited data/h2y"]),
        (with("go.sh", "echo two"), vec!["edited STOP"], vec![]),
        (without("go.sh"), vec!["edited STOP"], vec![]),
        (with("bin/run", "two"), vec![], vec!["edited bin/run"]),
        (without("bin/run"), vec![], vec!["removed bin/run"]),
        (with("README.md", "two"), vec![], vec!["edited README.md"]),
        (with("notes.txt", "two"), vec![], vec!["new notes.txt"]),
        (with(".claude-plugin/plugin.json", &manifest(r#", "lspServers": {}"#)), vec![], vec!["edited .claude-plugin/plugin.json"]),
        (with("hooks/hooks.json", &json!({ "hooks": fewer }).to_string()), vec![], vec!["edited hooks/hooks.json"]),
    ] {
        let review = updated(&old, &new).await;
        let items: Vec<_> = items.iter().map(|it| it.replace("STOP", &stop)).collect();
        assert_eq!((changes(&review), other_files(&review)), (items, files.iter().map(|it| it.to_string()).collect::<Vec<_>>()));
        assert_eq!(review["changes"]["total"], files.len());
    }
    // The one of the same event that is gone is not the other one.
    let review = updated(&old, &with("hooks/hooks.json", &json!({ "hooks": fewer }).to_string())).await;
    assert_eq!(review["removed"], json!([{ "kind": "hook", "name": "PreToolUse" }]));
    // Only who can run it changes.
    let mut new = old.to_vec();
    new.iter_mut().find(|it| it.path.to_str() == Some("bin/run")).unwrap().executable = true;
    if cfg!(unix) {
        assert_eq!(other_files(&updated(&old, &new).await), ["edited bin/run"]);
    }
}

#[tokio::test]
async fn a_long_list_of_files_says_how_many_there_are() {
    let old = plugin("tools", &["lint"], json!({}));
    let added = (0..MAX_SHOWN_FILES + 5).map(|at| file(&format!("docs/{at:03}.md"), ""));
    let review = updated(&old, &old.iter().cloned().chain(added).collect::<Vec<_>>()).await;
    assert_eq!(other_files(&review).len(), MAX_SHOWN_FILES);
    assert_eq!(review["changes"]["total"], MAX_SHOWN_FILES + 5);
}

/// The id is all that says that it is the same one. Whoever sees it on sees that it is new.
#[tokio::test]
async fn an_item_that_was_off_and_has_another_name_is_new() {
    let screen = screen().await;
    let version = |skill: &str, event: &str| {
        let events = json!({ event: [{ "hooks": [{ "type": "command", "command": "echo one" }] }] });
        [plugin("tools", &["lint", skill], json!({})), vec![hooks(events)]].concat()
    };
    let first = version("test", "Stop");
    installed(&screen, COMMIT, &first).await;
    let off: Vec<_> = items(&first).into_iter().filter(|id| id != "skill:lint").collect();
    screen.turn(TOOLS, &all(&off), false).await.unwrap();
    list(&screen, SECOND);
    let second = version("check", "SessionEnd");
    let host = Remote::default().tools(SECOND, &second).host().await;
    let review = reviewed(&screen, &host, project()).await.unwrap();
    let hook = items(&second).into_iter().find(|id| id.starts_with("hook:")).unwrap();
    assert_eq!(changes(&review), [format!("new {hook}"), "new skill:check".into()]);
    assert_eq!(list_of(&review["on"]), [&*hook, "skill:check", "skill:lint"]);
    // In another folder it is still the same one.
    let mut moved = vec![file(".claude-plugin/plugin.json", r#"{ "name": "tools", "skills": "./more" }"#)];
    moved.extend(first.iter().filter(|it| it.path.starts_with("skills")).map(|it| PackageFile {
        path: it.path.to_str().unwrap().replace("skills/", "more/").into(), ..it.clone()
    }));
    let host = Remote::default().tools(SECOND, &moved).host().await;
    let review = reviewed(&screen, &host, project()).await.unwrap();
    assert_eq!(changes(&review), ["edited skill:lint", "edited skill:test"]);
    assert_eq!(list_of(&review["on"]), ["skill:lint"]);
}

/// The marketplace is the same, and who writes the plugin may not be.
#[tokio::test]
async fn an_update_from_another_repository_is_told() {
    let screen = screen().await;
    let files = plugin("tools", &["lint"], json!({}));
    let market = |commit: &str, repository: &str| {
        let entry = json!({ "name": "tools", "source": { "source": "github", "repo": repository } });
        Remote::default().market(commit, json!([entry]), &[]).repository(repository, THIRD, &files)
    };
    let host = market(COMMIT, "other/tools").host().await;
    let review = reviewed(&screen, &host, project()).await.unwrap();
    assert_eq!((&review["changes"], &review["previousRepository"]), (&Value::Null, &Value::Null));
    approved(&screen, project(), &review, &["skill:lint"]).await.unwrap();
    list(&screen, SECOND);
    let host = market(SECOND, "evil/tools").host().await;
    let review = reviewed(&screen, &host, project()).await.unwrap();
    assert_eq!((&review["repository"], &review["previousRepository"]), (&json!("evil/tools"), &json!("other/tools")));
    assert_eq!(review["changes"], json!({ "items": [], "files": [], "total": 0 }));
}

/// Each one is compared with every file of the two versions.
#[tokio::test]
async fn a_plugin_with_too_many_hooks_is_refused() {
    let screen = screen().await;
    let version = |count: usize| {
        let all = (0..count).map(|at| json!({ "type": "command", "command": format!("bash ${{CLAUDE_PLUGIN_ROOT}}/run.sh {at}") }));
        let events = json!({ "Stop": [{ "hooks": all.collect::<Vec<_>>() }] });
        let mut files = vec![file(".claude-plugin/plugin.json", r#"{ "name": "tools" }"#), hooks(events)];
        // Each one names the others.
        let names = (0..280).map(|at| format!("s{at}.sh")).collect::<Vec<_>>().join(" ");
        files.push(file("run.sh", &names));
        files.extend((0..280).map(|at| file(&format!("lib/s{at}.sh"), &names)));
        files
    };
    let host = Remote::default().tools(COMMIT, &version(MAX_PROGRAMS + 1)).host().await;
    let refused = reviewed(&screen, &host, project()).await.unwrap_err();
    assert!(refused.contains("hooks e servidores demais"), "{refused}");
    // The worst one that passes.
    let mut files = version(MAX_PROGRAMS);
    let package = read_package(PackageKind::Plugin, &mut files, None).unwrap();
    let start = Instant::now();
    let (new, old) = (Index::new(&files), Index::new(&files));
    assert!(changed((&package, &new), (&package, &old), &BTreeSet::new()).items.is_empty());
    assert!(start.elapsed() < Duration::from_secs(20), "{:?}", start.elapsed());
}

#[tokio::test]
async fn an_update_says_what_the_person_loses() {
    let screen = screen().await;
    let first = plugin("tools", &["lint", "old", "off"], json!({ "docs": { "command": "docs" } }));
    installed(&screen, COMMIT, &first).await;
    screen.turn(TOOLS, &["skill:off"], false).await.unwrap();
    list(&screen, SECOND);
    let host = Remote::default().tools(SECOND, &plugin("tools", &["lint"], json!({}))).host().await;
    let review = reviewed(&screen, &host, project()).await.unwrap();
    assert_eq!(review["removed"], json!([{ "kind": "mcp", "name": "docs" }, { "kind": "skill", "name": "old" }]));
    let setup = approved(&screen, project(), &review, &["skill:lint"]).await.unwrap();
    assert_eq!(states(&setup).keys().filter(|id| id.starts_with(TOOLS)).count(), 1);
    assert_eq!(own(&screen).on, ids(&["skill:lint"]));
}

/// The id of a hook is its content. An edited one must not come back on, and one with the same id can run
/// something else.
#[tokio::test]
async fn a_hook_that_was_off_stays_off_in_the_update() {
    let screen = screen().await;
    let version = |stop: &str, script: &str| {
        let events = json!({
            "Stop": [{ "hooks": [{ "type": "command", "command": stop }] }],
            "Notification": [{ "hooks": [{ "type": "command", "command": "${CLAUDE_PLUGIN_ROOT}/run.sh" }] }],
        });
        [plugin("tools", &["lint"], json!({})), vec![hooks(events), file("run.sh", script)]].concat()
    };
    let first = version("echo one", "echo one");
    installed(&screen, COMMIT, &first).await;
    let off: Vec<_> = items(&first).into_iter().filter(|id| id.starts_with("hook:")).collect();
    screen.turn(TOOLS, &all(&off), false).await.unwrap();
    list(&screen, SECOND);
    let host = Remote::default().tools(SECOND, &version("echo two", "echo two")).host().await;
    let review = reviewed(&screen, &host, project()).await.unwrap();
    assert_eq!(list_of(&review["on"]), ["skill:lint"]);
    assert_eq!(changes(&review).len(), 2);
    assert!(changes(&review).iter().all(|it| it.starts_with("edited hook:")), "{review}");
    assert_eq!(review["removed"], json!([]));
}

#[tokio::test]
async fn without_the_approved_files_nobody_says_that_nothing_changed() {
    let screen = screen().await;
    let servers = json!({ "docs": { "command": "docs" }, "other": { "command": "other" } });
    let files = [plugin("tools", &["lint", "test"], servers), vec![hooks(hook("echo"))]].concat();
    installed(&screen, COMMIT, &files).await;
    screen.turn(TOOLS, &["mcp:other"], false).await.unwrap();
    let folder = screen.agent.folder.path().join("data/plugins-v1/files").join(own(&screen).digest);
    std::fs::write(folder.join("skills/lint/SKILL.md"), "changed").unwrap();
    let host = Remote::default().tools(COMMIT, &files).host().await;
    let review = reviewed(&screen, &host, project()).await.unwrap();
    assert_eq!((&review["update"], &review["changes"]), (&json!(true), &Value::Null));
    assert!(!list_of(&review["on"]).contains(&"mcp:other".into()));
    assert_eq!(review["removed"], json!([]));
    // What was on is still known by its name.
    let less = Remote::default().tools(COMMIT, &plugin("tools", &["lint"], json!({}))).host().await;
    let kinds: Vec<_> = reviewed(&screen, &less, project()).await.unwrap()["removed"].as_array().unwrap().iter()
        .map(|it| format!("{} {}", text(&it["kind"]), text(&it["name"]))).collect();
    assert_eq!(kinds, ["hook Stop", "mcp docs", "skill test"]);
    let review = reviewed(&screen, &host, project()).await.unwrap();
    // The approval puts the files back.
    let setup = approved(&screen, project(), &review, &["skill:lint"]).await.unwrap();
    assert_eq!(state_of(&setup, "plugin:tools/skill:lint"), "on");
}

#[tokio::test]
async fn a_default_is_edited_without_a_project() {
    let screen = Screen::new();
    list(&screen, COMMIT);
    let empty = ManagedAppState::for_tests(crate::workspace::WorkspaceState::empty(), Some(screen.store.clone()));
    let host = Remote::default().tools(COMMIT, &plugin("tools", &["lint", "test"], json!({}))).host().await;
    let hosts = host.hosts();
    assert!(review(&empty, &hosts, project(), MARKET.into(), "tools".into()).await.is_err());
    let unknown = SetupScope::Default { key: "unknown".into() };
    assert!(review(&empty, &hosts, unknown, MARKET.into(), "tools".into()).await.is_err());
    let done = review(&empty, &hosts, default(), MARKET.into(), "tools".into()).await.unwrap();
    approve(&empty, default(), done.token, vec!["skill:lint".into()]).await.unwrap();
    assert_eq!(screen.store.default_set("shadcn").unwrap().packages[TOOLS].on, ids(&["skill:lint"]));
    assert!(json!(screen.saved()) == json!(super::super::store::ProjectState::default()), "no project changed");
    // A project that is not connected needs the default first.
    let refused = reviewed(&screen, &host, project()).await.unwrap_err();
    assert!(refused.contains("Use o padrão do shadcn/ui para instalar."), "{refused}");
}

#[tokio::test]
async fn a_damaged_default_starts_again_with_the_approval() {
    let screen = screen().await;
    screen.damage("defaults");
    let host = Remote::default().tools(COMMIT, &plugin("tools", &["lint"], json!({}))).host().await;
    let review = reviewed(&screen, &host, default()).await.unwrap();
    assert_eq!(screen.files("defaults").len(), 1, "a review changes nothing");
    let setup = approved(&screen, default(), &review, &["skill:lint"]).await.unwrap();
    assert_eq!((&setup["notice"], state_of(&setup, "plugin:tools/skill:lint")), (&Value::Null, "on".into()));
    // Nobody can tell what was on in it.
    assert!(ON.iter().all(|id| state_of(&setup, &format!("{PLUGIN}/{id}")) == "off"));
    assert_eq!(screen.files("defaults").len(), 2);
}

#[tokio::test]
async fn a_name_belongs_to_one_plugin() {
    let screen = screen().await;
    let entries = |names: &[&str]| {
        names.iter().map(|name| json!({ "name": name, "source": format!("./plugins/{name}") })).collect::<Vec<_>>()
    };
    let named = ["Braid", "SHADCN", "team", "TOOLS", "tools"].map(|name| plugin(name, &["lint"], json!({})));
    let names = ["one", "two", "three", "four", "five"];
    let plugins: Vec<_> = names.iter().zip(&named).map(|(name, files)| (*name, &files[..])).collect();
    let host = Remote::default().market(COMMIT, json!(entries(&names)), &plugins).host().await;
    let hosts = host.hosts();
    let review = |name: &'static str| review(&screen.state, &hosts, project(), MARKET.into(), name.into());
    for (entry, name) in [("one", "Braid"), ("two", "SHADCN")] {
        let refused = review(entry).await.unwrap_err().to_string();
        assert!(refused.contains(&format!("“{name}” usa um nome reservado")), "{refused}");
    }
    // One of the source `team/tools`.
    screen.in_project(TEAM, &plugin("team", &["other"], json!({})), &[]);
    let refused = review("three").await.unwrap_err().to_string();
    assert!(refused.contains("“team” de outra origem neste projeto. Remova-o"), "{refused}");
    screen.in_default(TOOLS, &plugin("tools", &["other"], json!({})), &[]);
    for entry in ["four", "five"] {
        let refused = review(entry).await.unwrap_err().to_string();
        assert!(refused.contains("“tools” de outra origem no padrão do Design System"), "{refused}");
    }
    let remove = |set: &mut super::super::store::DefaultSet| {
        set.packages.remove(TOOLS);
        Ok(())
    };
    screen.store.update_default("shadcn", remove).unwrap();
    // The same source has two of them, and the second one was reviewed before the first one was installed.
    let (first, second) = (json!(review("four").await.unwrap()), json!(review("five").await.unwrap()));
    assert_eq!((&first["listedAs"], &first["package"]["entry"]), (&json!("four"), &json!("four")));
    approved(&screen, project(), &second, &[]).await.unwrap();
    let refused = approved(&screen, project(), &first, &[]).await.unwrap_err();
    assert!(refused.contains("“tools” de outra origem"), "{refused}");
}

#[tokio::test]
async fn a_plugin_that_changes_its_name_is_not_installed_twice() {
    let screen = screen().await;
    installed(&screen, COMMIT, &plugin("tools", &["lint"], json!({}))).await;
    list(&screen, SECOND);
    let host = Remote::default().tools(SECOND, &plugin("better", &["lint"], json!({}))).host().await;
    let refused = reviewed(&screen, &host, project()).await.unwrap_err();
    assert!(refused.contains("se chama “better”") && refused.contains("como “tools”"), "{refused}");
}

#[tokio::test]
async fn the_review_says_what_will_not_work_in_a_session() {
    let screen = screen().await;
    let command = |path: &str| json!({ "type": "command", "command": format!("bash ${{CLAUDE_PLUGIN_ROOT}}/{path}") });
    let paths = ["bin/run", "skills/lint/check.sh", "extra/shared.sh", "gone.sh", "scripts/ok.sh", "scripts/get.sh", "scripts/a", "scripts/b", "scripts/c"];
    let events = json!({ "Stop": [{ "hooks": paths.map(command) }] });
    let own = [
        file(".claude-plugin/plugin.json", json!({ "name": "tools", "lspServers": {} }).to_string()),
        hooks(events),
        file("bin/run", ""),
        file("skills/lint/SKILL.md", ""),
        file("skills/lint/check.sh", ""),
        file("scripts/ok.sh", ""),
        file("scripts/a", "npx"),
        file("scripts/b", "bunx"),
        file("scripts/c", "uv run"),
        file("scripts/get.sh", "npm install prettier"),
        file("commands/ship.md", ""),
        file("agents/critic.md", ""),
        file("extra/shared.sh", ""),
        file("extra/.claude-plugin/plugin.json", "{}"),
        file(".claude-plugin/marketplace.json", json!({ "plugins": [
            { "name": "tools", "source": "./" }, { "name": "extra", "source": "./extra" }
        ] }).to_string()),
    ];
    let host = Remote::default().repository(MARKET, COMMIT, &own).host().await;
    let review = reviewed(&screen, &host, project()).await.unwrap();
    assert_eq!(review["leftOut"], json!(["extra"]));
    assert_eq!(list_of(&review["package"]["unsupported"]), ["Executáveis", "LSP"]);
    let warnings = |path: &str| {
        let items = review["package"]["items"].as_array().unwrap().iter();
        let item = items.filter(|it| it["kind"] == "hook").find(|it| text(&it["detail"]).ends_with(path)).unwrap();
        (text(&item["id"]), list_of(&item["warnings"]).join(" "))
    };
    assert!(warnings("bin/run").1.contains("Usa bin/run, que o Braid não entrega"));
    assert!(warnings("extra/shared.sh").1.contains("da pasta de outro plugin"));
    assert!(warnings("gone.sh").1.contains("Usa gone.sh, que não está no pacote"));
    assert_eq!(warnings("scripts/ok.sh").1, "");
    assert_eq!(warnings("scripts/get.sh").1, "O arquivo scripts/get.sh pode baixar código que muda sem uma nova revisão (npm install).");
    for (path, program) in [("scripts/a", "npx"), ("scripts/b", "bunx"), ("scripts/c", "uv")] {
        assert!(warnings(path).1.contains(&format!("({program})")));
    }
    let (hook, none) = warnings("skills/lint/check.sh");
    assert_eq!((&review["depends"], &*none), (&json!([{ "id": hook, "with": "skill:lint" }]), ""));

    let received = |name: &str| {
        let all = review["agents"].as_array().unwrap();
        list_of(&all.iter().find(|it| it["name"] == name).unwrap()["receives"])
    };
    assert_eq!(received("Claude Code").len(), 12);
    assert_eq!((received("Codex"), received("Devin CLI")), (vec!["skill:lint".into()], vec!["skill:lint".into()]));
    assert!(received("Personalizado").is_empty());
}

/// The text of the hook does not say which files it needs, and the script that it starts does not download anything.
#[tokio::test]
async fn the_review_follows_the_files_that_a_hook_only_seems_to_use() {
    const WHOLE: &str = "Cita a pasta do plugin sem dizer qual arquivo. Pode não funcionar se precisar de um item desligado ou de algo que o Braid não entrega.";
    let screen = screen().await;
    let command = |text: &str| json!({ "type": "command", "command": text });
    let version = |more: Vec<PackageFile>| {
        let events = json!({ "Stop": [{ "hooks": [
            command("cd ${CLAUDE_PLUGIN_ROOT} && ./go"), command("bash ${CLAUDE_PLUGIN_ROOT}/run.sh"),
        ] }] });
        let files = vec![
            file(".claude-plugin/plugin.json", r#"{ "name": "tools" }"#), hooks(events), file("run.sh", "source lib/get.sh; lib/b; docker run x"),
            file("lib/get.sh", "npx --yes prettier ."), file("lib/b", "curl a"), file("README.md", "npx tools"),
        ];
        [files, more].concat()
    };
    for (files, is_told) in [(version(vec![]), false), (version(vec![file("bin/go", "")]), true), (version(vec![file("commands/go.md", "")]), true)] {
        let host = Remote::default().tools(COMMIT, &files).host().await;
        let review = reviewed(&screen, &host, project()).await.unwrap();
        let warnings = |start: &str| {
            let items = review["package"]["items"].as_array().unwrap().iter();
            let item = items.filter(|it| it["kind"] == "hook").find(|it| text(&it["detail"]).starts_with(&format!("Comando: {start}")));
            list_of(&item.unwrap()["warnings"])
        };
        let found = |first: &str| format!("Os arquivos {first} podem baixar código que muda sem uma nova revisão (curl, docker, npx).");
        assert_eq!(warnings("bash"), [found("run.sh, lib/b, lib/get.sh")]);
        let all = warnings("cd");
        assert!(all.contains(&found("lib/b, lib/get.sh, run.sh")) && all.contains(&WHOLE.into()) == is_told, "{all:?}");
    }
}

#[tokio::test]
async fn a_plugin_without_anything_to_use_is_not_installed() {
    let screen = screen().await;
    let servers = json!({ "one": { "command": "uvx", "args": ["one"] } });
    let host = Remote::default().tools(COMMIT, &plugin("tools", &[], servers)).host().await;
    let review = reviewed(&screen, &host, project()).await.unwrap();
    assert_eq!(review["package"]["unsupported"], json!(["MCP one: o pacote não diz a versão exata"]));
    let refused = approved(&screen, project(), &review, &[]).await.unwrap_err();
    assert!(refused.contains("nada que o Braid possa usar"), "{refused}");
    assert!(!screen.saved().packages.contains_key("shadcn-ui"));
}

/// `assemble` refuses the whole set when a session would have a skill that nobody listed.
#[tokio::test]
async fn what_passes_the_review_can_be_used() {
    let manifest = |more: Value| {
        let mut all = json!({ "name": "tools" });
        all.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        file(".claude-plugin/plugin.json", all.to_string())
    };
    let folder = tempfile::tempdir().unwrap();
    let store = PluginStore::at(folder.path().canonicalize().unwrap());
    for (more, paths) in [
        (json!({}), &["commands/SKILL.md", "commands/a.md"][..]),
        (json!({}), &["agents/skill.md", "agents/in/SKILL.MD", "agents/a.md"]),
        (json!({}), &["commands/x/skill.md", "skills/a/SKILL.md"]),
        (json!({ "commands": ["./docs/SKILL.md"] }), &["docs/SKILL.md", "skills/a/SKILL.md"]),
        (json!({ "commands": { "x": { "source": "./docs/SKILL.md" } } }), &["docs/SKILL.md", "commands/a.md"]),
        (json!({ "commands": ["./skills/a/SKILL.md"] }), &["skills/a/SKILL.md"]),
        (json!({}), &["SKILL.md", "other/SKILL.md"]),
        (json!({}), &["SKILL.md", "skills/a/SKILL.md"]),
        (json!({}), &["skills/SKILL.md/SKILL.md", "commands/a.md"]),
        (json!({ "skills": "./more" }), &["more/a/SKILL.md", "more/b/c/SKILL.md", "docs/skill.md"]),
    ] {
        let mut files = vec![manifest(more)];
        files.extend(paths.iter().map(|path| file(path, "")));
        let package = read_package(PackageKind::Plugin, &mut files, None).unwrap();
        let on = package.items.iter().map(|item| item.id.clone());
        let built = build_with(&store, &package, &files, on);
        assert!(built.is_ok(), "{paths:?}: {:?}", built.err().map(|error| error.to_string()));
    }
    for paths in [
        &["skills/a/skill.md"][..],
        &["skills/skill.md", "skills/a/SKILL.md"],
        &["skills/a/SKILL.md", "skills/a/b/SKILL.md"],
        &["skill.md"],
    ] {
        let mut files = vec![manifest(json!({}))];
        files.extend(paths.iter().map(|path| file(path, "")));
        assert!(read_package(PackageKind::Plugin, &mut files, None).is_err(), "{paths:?}");
    }
}

async fn found(screen: &Screen, host: &Host) -> Value {
    json!(updates(&screen.state, &host.hosts(), project()).await.unwrap())
}

fn api(host: &Host) -> usize {
    asked(host).iter().filter(|address| address.starts_with("/repos/")).count()
}

#[tokio::test]
async fn an_update_is_found_with_one_request_for_each_source() {
    let screen = screen().await;
    let first = plugin("tools", &["lint"], json!({}));
    installed(&screen, COMMIT, &first).await;
    let none = json!({ "updates": [], "unchecked": [] });
    // The commit is another one, because of another plugin.
    let entries = json!([entry(), { "name": "other", "source": "./plugins/other" }]);
    let other = plugin("other", &["x"], json!({}));
    let host = Remote::default().market(SECOND, entries, &[("tools", &first), ("other", &other)]).host().await;
    assert_eq!(found(&screen, &host).await, none);
    assert_eq!(api(&host), 1);
    // The list is recent now.
    assert_eq!(found(&screen, &host).await, none);
    assert_eq!(api(&host), 1);

    list(&screen, SECOND);
    let host = Remote::default().tools(THIRD, &plugin("tools", &["lint", "new"], json!({}))).host().await;
    let new = json!({ "updates": [{ "key": TOOLS, "version": THIRD }], "unchecked": [] });
    assert_eq!(found(&screen, &host).await, new);
    assert_eq!(found(&screen, &host).await, new);
    assert_eq!(api(&host), 1);
    // The review shows that same version, and after it there is nothing new.
    let review = reviewed(&screen, &host, project()).await.unwrap();
    assert_eq!(review["commit"], THIRD);
    approved(&screen, project(), &review, &["skill:lint"]).await.unwrap();
    assert_eq!(found(&screen, &host).await, none);
}

/// Nobody asked for a change, and the damaged file has the sources of the person.
#[tokio::test]
async fn looking_for_updates_leaves_a_damaged_list_of_sources_as_it_is() {
    const OFFICIAL: &str = "anthropics/claude-plugins-official";
    let screen = screen().await;
    installed(&screen, COMMIT, &plugin("tools", &["lint"], json!({}))).await;
    // As if it came from a source of the app, which is there without the file.
    screen.store.update_project(&screen.repo, |state| {
        state.packages.get_mut("shadcn-ui").unwrap().get_mut(TOOLS).unwrap().source = OFFICIAL.into();
        Ok(())
    }).unwrap();
    let saved = screen.agent.folder.path().join("data/plugins-v1/market.json");
    std::fs::write(&saved, "{").unwrap();
    let mut files = vec![file(".claude-plugin/marketplace.json", json!({ "plugins": [entry()] }).to_string())];
    files.push(file("plugins/tools/skills/new/SKILL.md", "# New"));
    let host = Remote::default().repository(OFFICIAL, SECOND, &files).host().await;
    assert_eq!(found(&screen, &host).await["updates"], json!([{ "key": TOOLS, "version": SECOND }]));
    assert_eq!(std::fs::read_to_string(&saved).unwrap(), "{");
    assert!(!saved.with_file_name("market.damaged.json").exists());
}

#[tokio::test]
async fn a_plugin_that_could_not_be_checked_is_not_said_to_be_updated() {
    let screen = screen().await;
    installed(&screen, COMMIT, &plugin("tools", &["lint"], json!({}))).await;
    list(&screen, COMMIT);
    let reason = |remote: Remote| async {
        let host = remote.host().await;
        let found = json!(updates(&screen.state, &host.hosts(), project()).await.unwrap());
        assert_eq!((&found["updates"], &found["unchecked"][0]["key"]), (&json!([]), &json!(TOOLS)));
        list(&screen, COMMIT);
        text(&found["unchecked"][0]["reason"])
    };
    assert!(reason(Remote::default()).await.contains("Não foi possível"));
    let gone = Remote::default().market(SECOND, json!([{ "name": "x", "source": "./x" }]), &[]);
    assert_eq!(reason(gone).await, "A fonte não oferece mais este plugin.");
    let npm = json!([{ "name": "tools", "source": { "source": "npm", "package": "tools" } }]);
    let blocked = reason(Remote::default().market(SECOND, npm, &[])).await;
    assert_eq!(blocked, "A versão atual não é compatível: Distribuído pelo npm.");
    let empty = Remote::default().repository(MARKET, SECOND, &[file("README.md", "")]);
    assert_eq!(reason(empty).await, "A fonte não tem mais uma lista de plugins.");
    screen.store.update_market(|catalog| catalog.untrust(MARKET)).unwrap();
    let host = Remote::default().host().await;
    let found = json!(updates(&screen.state, &host.hosts(), project()).await.unwrap());
    assert_eq!(found["unchecked"][0]["reason"], "A fonte deste plugin está desligada ou foi removida.");
    assert!(asked(&host).is_empty());
}

#[tokio::test]
async fn a_branch_is_asked_once_an_hour() {
    let screen = screen().await;
    let market = |commit| {
        let entries = json!([{ "name": "tools", "version": "1.1.0", "source": { "source": "github", "repo": "other/tools" } }]);
        Remote::default().market(commit, entries, &[])
    };
    let files = |text: &str| vec![
        file(".claude-plugin/plugin.json", json!({ "name": "tools", "version": "1.0.0" }).to_string()),
        file("commands/ship.md", text),
    ];
    let host = market(COMMIT).repository("other/tools", COMMIT, &files("one")).host().await;
    let review = reviewed(&screen, &host, project()).await.unwrap();
    assert_eq!(review["package"]["version"], "1.0.0");
    approved(&screen, project(), &review, &["command:ship"]).await.unwrap();
    let host = market(COMMIT).repository("other/tools", SECOND, &files("two")).host().await;
    for _ in 0..2 {
        let found = json!(updates(&screen.state, &host.hosts(), project()).await.unwrap());
        assert_eq!(found, json!({ "updates": [{ "key": TOOLS, "version": "1.1.0" }], "unchecked": [] }));
    }
    assert_eq!(api(&host), 2, "one for the list, and one for the branch");
}

/// Nothing of the review or of what is saved has a value that can be a key.
#[tokio::test]
async fn values_never_leave_the_backend() {
    let screen = screen().await;
    let servers = json!({
        "local": { "command": "node", "args": ["x"], "env": { "A": "s3cret", "NODE_OPTIONS": "s3cret" }, "extra": "s3cret", "cwd": "s3cret" },
        "remote": { "type": "http", "url": "https://a.example/mcp?key=s3cret", "headers": { "X": "s3cret" } },
        "npm": { "command": "npx", "args": ["x@1.0.0"], "env": { "NPM_CONFIG_REGISTRY": "https://s3cret.example" } },
    });
    let hook = json!({ "Stop": [{ "hooks": [{ "type": "http", "url": "https://a.example?k=s3cret", "headers": { "X": "s3cret" } }] }] });
    let files = [plugin("tools", &[], servers), vec![hooks(hook)]].concat();
    let host = Remote::default().tools(COMMIT, &files).host().await;
    let review = reviewed(&screen, &host, project()).await.unwrap();
    assert!(!review.to_string().contains("s3cret"), "{review}");
    assert_eq!(
        list_of(&review["package"]["unsupported"]),
        // The session starts it in the opened folder, so a plugin cannot choose the settings that a program reads there.
        ["Campo cwd do MCP local", "Campo extra do MCP local", "MCP npm: a variável NPM_CONFIG_REGISTRY pode mudar o pacote que é baixado"]
    );
    assert_eq!(list_of(&item(&review, "mcp:local")["warnings"]), [
        "Define variáveis que podem mudar o que é executado: NODE_OPTIONS.",
        "O Braid não consegue conferir o que este comando baixa ou executa.",
    ]);
    assert_eq!(item(&review, "mcp:local")["detail"], "node x\nDefine as variáveis A, NODE_OPTIONS.");
    let setup = approved(&screen, project(), &review, &["mcp:local"]).await.unwrap();
    assert!(!setup.to_string().contains("s3cret"));
}

/// The marketplace of Anthropic, with what the review says. Nothing of the plugins is run, and what is saved goes to
/// a folder that is removed in the end. The names come from the environment, because each one can cost two requests.
#[tokio::test]
async fn live_official_plugins_are_reviewed() {
    let Some(names) = std::env::var("BRAID_TEST_PLUGINS").ok().filter(|_| std::env::var_os("BRAID_TEST_MARKETPLACE").is_some()) else {
        return;
    };
    let source = "anthropics/claude-plugins-official";
    let screen = Screen::new();
    screen.connect().await;
    let client = download::client().unwrap();
    let tree = download::tree_from(&client, &GITHUB, source, "HEAD").await.unwrap();
    let list = PluginList::fetch(&client, &GITHUB, source, &tree).await.unwrap().unwrap();
    screen.store.update_market(|catalog| {
        catalog.keep_plugins(list);
        Ok(())
    }).unwrap();
    for name in names.split(',') {
        let found = match review(&screen.state, &GITHUB, project(), source.into(), name.into()).await {
            Ok(found) => json!(found),
            Err(error) => {
                eprintln!("{name}: {error}");
                continue;
            }
        };
        eprintln!("{name}: {}", serde_json::to_string_pretty(&found).unwrap());
        let is_empty = found["package"]["items"] == json!([]);
        let done = approved(&screen, project(), &found, &all(&list_of(&found["on"]))).await;
        assert_eq!(done.is_err(), is_empty, "{name}: {:?}", done.err());
    }
    let found = updates(&screen.state, &GITHUB, project()).await.unwrap();
    eprintln!("updates: {}", json!(found));
}
