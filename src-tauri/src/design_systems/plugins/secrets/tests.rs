use super::super::commands::set_key;
use super::super::commands::tests::*;
use super::super::store::{Approval, SetupScope};
use super::super::{PackageFile, Scope};
use super::*;
use crate::acp::turn::Mode;
use crate::ManagedAppState;
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;

#[test]
fn isolated_keyring_round_trip() {
    let id = "round-trip";
    let credential = keyring::mock::default_credential_builder()
        .build(None, "braid-vault-test", id)
        .unwrap();
    let vault = SystemVault {
        id,
        entry: keyring::Entry::new_with_credential(credential),
    };
    let value = uuid::Uuid::new_v4().to_string();

    assert!(vault.get(id).unwrap().is_none());
    vault.set(id, &value).unwrap();
    assert!(vault.get(id).unwrap().as_ref() == Some(&value));
    vault.remove(id).unwrap();
    assert!(vault.get(id).unwrap().is_none());
    vault.remove(id).unwrap();
}

/// The vault of the tests.
#[derive(Default)]
pub struct MemoryVault {
    values: Mutex<BTreeMap<String, String>>,
    calls: Mutex<Vec<&'static str>>,
    /// How many calls it still answers. `None` is without a limit.
    answers: Mutex<Option<usize>>,
    /// Whether it answers again after the first refusal.
    is_brief: Mutex<bool>,
    /// Whether it says that it removed and did not, like the one of macOS.
    is_deaf: Mutex<bool>,
    /// What happens while the person looks at the dialog of the system, once.
    meanwhile: Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

impl MemoryVault {
    /// Starts to refuse after this many calls.
    pub fn lock_after(&self, calls: usize) {
        *self.answers.lock() = Some(calls);
    }

    pub fn unlock(&self) {
        *self.answers.lock() = None;
    }

    pub fn empty(&self) {
        self.values.lock().clear();
    }

    /// Without the ids, in order.
    pub fn values(&self) -> Vec<String> {
        let mut values: Vec<_> = self.values.lock().values().cloned().collect();
        values.sort();
        values
    }

    /// The calls since the last time that this was asked.
    pub fn calls(&self) -> Vec<&'static str> {
        std::mem::take(&mut *self.calls.lock())
    }

    fn called(&self, what: &'static str) -> AppResult<()> {
        self.calls.lock().push(what);
        // Apart, because the work can also use the vault.
        let work = self.meanwhile.lock().take();
        if let Some(work) = work {
            work();
        }
        let mut answers = self.answers.lock();
        match &mut *answers {
            Some(0) => {}
            Some(left) => {
                *left -= 1;
                return Ok(());
            }
            None => return Ok(()),
        }
        if *self.is_brief.lock() {
            *answers = None;
        }
        Err(invalid(LOCKED))
    }
}

impl Vault for MemoryVault {
    fn get(&self, id: &str) -> AppResult<Option<String>> {
        self.called("get")?;
        Ok(self.values.lock().get(id).cloned())
    }

    fn set(&self, id: &str, value: &str) -> AppResult<()> {
        self.called("set")?;
        self.values.lock().insert(id.into(), value.into());
        Ok(())
    }

    fn remove(&self, id: &str) -> AppResult<()> {
        self.called("remove")?;
        if !*self.is_deaf.lock() {
            self.values.lock().remove(id);
        }
        Ok(())
    }
}

const KEYED: &str = "mcp:keyed";
const VALUE: &str = "PRIVATE-value";

fn default() -> SetupScope {
    SetupScope::Default { key: "shadcn".into() }
}

/// `keyed` asks for a variable, `script` runs a file of the plugin and asks for another one.
fn team(argument: &str, script: &str) -> Vec<PackageFile> {
    let servers = json!({
        "keyed": { "command": "node", "args": [argument], "env": { "TOKEN": "${TEAM_TOKEN}" } },
        "script": { "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/server.js"], "env": { "KEY": "${SCRIPT_KEY}" } },
    });
    [plugin("team", &["lint", "test"], servers), vec![file("server.js", script)]].concat()
}

/// `team` with these files, and with `script` starting from another place.
fn team_with(place: &str, argument: &str, more: &[(&str, &str)]) -> Vec<PackageFile> {
    let mut files = team(argument, "one");
    for file in &mut files {
        let text = String::from_utf8(std::mem::take(&mut file.bytes)).unwrap();
        file.bytes = text.replace("${CLAUDE_PLUGIN_ROOT}/server.js", place).into();
    }
    files.extend(more.iter().map(|(path, text)| file(path, *text)));
    files
}

fn every(files: &[PackageFile]) -> Vec<String> {
    items(files)
}

/// As the person who types it in the row of the server, for what is on the screen.
pub async fn give(
    state: &ManagedAppState,
    scope: SetupScope,
    package_key: &str,
    (server, variable): (&str, &str),
    value: &str,
) -> Result<Value, String> {
    let setup = json!(super::super::commands::describe(state, scope.clone()).await.unwrap());
    let shown = json!({ "project": state.workspace.lock().target_repo_path, "profile": setup["profile"] });
    let shown = matches!(scope, SetupScope::Project).then(|| serde_json::from_value(shown).unwrap());
    let asked = json!({
        "package": package_key,
        "digest": package(&setup, package_key)["digest"].as_str().unwrap_or_default(),
        "server": server,
        "variable": variable,
    });
    let done = set_key(state, scope, shown, serde_json::from_value(asked).unwrap(), value.into()).await;
    done.map(|setup| json!(setup)).map_err(|error| error.to_string())
}

const TOKEN: (&str, &str) = (KEYED, "TEAM_TOKEN");
const SCRIPT: (&str, &str) = ("mcp:script", "SCRIPT_KEY");

async fn in_project() -> Screen {
    let screen = Screen::new();
    screen.connect().await;
    let files = team("one", "one");
    screen.in_project(TEAM, &files, &all(&every(&files)));
    screen
}

/// The default has the plugin and both keys, and the project follows it.
async fn in_default() -> Screen {
    let screen = Screen::new();
    let files = team("one", "one");
    screen.in_default(TEAM, &files, &all(&every(&files)));
    screen.connect().await;
    give(&screen.state, default(), TEAM, TOKEN, "of the default").await.unwrap();
    give(&screen.state, default(), TEAM, SCRIPT, "of the script").await.unwrap();
    screen.vault.calls();
    screen
}

fn saved_keys(setup: &Value, server: &str) -> Vec<String> {
    let items = package(setup, TEAM)["items"].as_array().unwrap();
    let item = items.iter().find(|item| item["id"] == server).unwrap();
    serde_json::from_value(item["savedKeys"].clone()).unwrap()
}

/// The names of `Approval::keys` in the active profile.
fn indexed(screen: &Screen) -> SavedKeys {
    screen.saved().packages.get("shadcn-ui").and_then(|own| own.get(TEAM)).map(|it| it.keys.clone()).unwrap_or_default()
}

/// Server → the values of its variables, as an agent that starts now receives them.
async fn received(screen: &Screen) -> (BTreeMap<String, Vec<String>>, Vec<String>) {
    let (_, errors) = screen.start(Mode::Code).await;
    let created = screen.agent.requests("session/new").pop().unwrap();
    screen.state.code.disconnect().await;
    let servers = created["params"]["mcpServers"].as_array().unwrap().iter();
    let servers = servers.filter(|it| it["name"] != "braid");
    let values = |env: &Value| {
        let own = env.as_array().unwrap().iter().filter(|it| !text(&it["name"]).starts_with("CLAUDE_"));
        own.map(|it| text(&it["value"])).collect()
    };
    (servers.map(|it| (text(&it["name"]), values(&it["env"]))).collect(), errors)
}

#[tokio::test]
async fn a_key_never_appears_in_a_view_a_log_or_an_error() {
    let screen = in_project().await;
    assert_eq!(state_of(&screen.get().await, "plugin:team/mcp:keyed"), "needsKey");
    let setup = give(&screen.state, SetupScope::Project, TEAM, TOKEN, VALUE).await.unwrap();
    assert_eq!(state_of(&setup, "plugin:team/mcp:keyed"), "on");
    assert_eq!((saved_keys(&setup, KEYED), saved_keys(&setup, "mcp:script")), (vec!["TEAM_TOKEN".into()], vec![]));
    assert_eq!(screen.vault.values(), [VALUE]);
    screen.vault.calls();

    let mut seen = vec![setup.to_string(), screen.get().await.to_string(), screen.delivery().await.to_string()];
    assert!(screen.vault.calls().is_empty(), "no screen asks the vault");
    let sent = without_digits(&screen.sent().await);
    assert!(sent.contains(&"plugin:team/mcp:keyed".into()), "{sent:?}");

    let (servers, errors) = received(&screen).await;
    assert_eq!(servers["keyed"], [VALUE]);
    assert!(!servers.contains_key("script"));
    seen.extend(errors);
    // Everything in the app data and in the project.
    for folder in [screen.agent.folder.path().join("data"), screen.repo.clone()] {
        let files = tree(&folder).into_iter();
        seen.extend(files.map(|(path, bytes)| format!("{path:?} {}", String::from_utf8_lossy(&bytes.unwrap_or_default()))));
    }

    let broken = format!("{VALUE}${{HOME}}");
    seen.push(give(&screen.state, SetupScope::Project, TEAM, TOKEN, &broken).await.unwrap_err());
    screen.vault.lock_after(0);
    seen.push(give(&screen.state, SetupScope::Project, TEAM, TOKEN, VALUE).await.unwrap_err());
    let failures = [
        keyring::Error::BadEncoding(VALUE.into()),
        keyring::Error::PlatformFailure(VALUE.into()),
        keyring::Error::NoStorageAccess(VALUE.into()),
        keyring::Error::TooLong(VALUE.into(), 1),
        keyring::Error::Invalid(VALUE.into(), VALUE.into()),
    ];
    seen.extend(failures.map(|failure| found::<()>(Err(failure)).unwrap_err().to_string()));
    for seen in seen {
        assert!(!seen.contains("PRIVATE"), "{seen}");
    }
    assert_eq!(found::<()>(Err(keyring::Error::NoEntry)).unwrap(), None);
}

/// The server can answer with the key that it got, and the agent repeats it.
#[tokio::test]
async fn an_error_of_the_agent_does_not_show_a_key() {
    let mut screen = Screen::new();
    screen.connect().await;
    // Its name does not say that it is a secret.
    let servers = json!({ "keyed": { "command": "node", "args": ["${TEAM}"] } });
    screen.in_project(TEAM, &plugin("team", &[], servers), &[KEYED]);
    give(&screen.state, SetupScope::Project, TEAM, (KEYED, "TEAM"), "sk-PRIVATE").await.unwrap();
    screen.agent.config.env.insert("BRAID_TEST_UNAUTHENTICATED".into(), "session/new".into());
    screen.state.workspace.lock().acp_config = screen.agent.config.clone();
    let trust = crate::acp::config_store::AdapterTrustStore::with_path(screen.agent.folder.path().join("trust.json"));
    let refused = crate::connect(&screen.state, Mode::Code, None, None, &trust, Arc::new(|_| {})).await;
    let refused = refused.unwrap_err().to_string();
    assert!(refused.contains("[oculto]") && !refused.contains("PRIVATE"), "{refused}");
}

#[tokio::test]
async fn a_changed_server_does_not_receive_the_old_key() {
    const ROOT: &str = "${CLAUDE_PLUGIN_ROOT}/server.js";
    const DATA: &str = "${CLAUDE_PLUGIN_DATA}/server.js";
    const LIB: &str = "${CLAUDE_PLUGIN_ROOT}/lib.js";
    let one = || team("one", "one");
    let with = |more: &[(&str, &str)]| team_with(ROOT, "one", more);
    // What was approved, what comes, and who still has a key.
    let cases = [
        (one(), team("two", "one"), vec!["mcp:script"]),
        (one(), team("one", "two"), vec![KEYED]),
        (one(), team("two", "two"), vec![]),
        (one(), with(&[("README.md", "New")]), vec![KEYED, "mcp:script"]),
        (with(&[("plugin.json", r#"{"name":"team","version":"1"}"#)]), with(&[("plugin.json", r#"{"name":"team","version":"2"}"#)]), vec![KEYED, "mcp:script"]),
        // No text of a server tells that it uses these: `imports` of Node, a folder that it lists, and what a hook
        // copies to the folder of the data.
        (with(&[("package.json", r##"{"imports":{"#dep":"./a.js"}}"##)]), with(&[("package.json", r##"{"imports":{"#dep":"./b.js"}}"##)]), vec![KEYED]),
        (with(&[("tools-one.js", "one")]), with(&[("tools-one.js", "two")]), vec![KEYED]),
        (team_with(DATA, "one", &[("src/server.js", "one")]), team_with(DATA, "one", &[("src/server.js", "two")]), vec![KEYED]),
        // Another item explains this one.
        (team_with(ROOT, LIB, &[("lib.js", "one")]), team_with(ROOT, LIB, &[("lib.js", "two")]), vec![]),
    ];
    for (old, new, kept) in cases {
        for is_default in [false, true] {
            let screen = Screen::new();
            let on = every(&old);
            let scope = if is_default { default() } else { SetupScope::Project };
            if is_default {
                screen.in_default(TEAM, &old, &all(&on));
            }
            screen.connect().await;
            if !is_default {
                screen.in_project(TEAM, &old, &all(&on));
            }
            for (of, value) in [(TOKEN, "of the default"), (SCRIPT, "of the script")] {
                give(&screen.state, scope.clone(), TEAM, of, value).await.unwrap();
            }
            let approval = screen.approval(&new, &all(&every(&new)));
            let work = move |place: super::super::Place, scope: &Scope| place.approve(scope, TEAM, approval);
            let setup = json!(super::super::commands::change(&screen.state, scope, work).await.unwrap());
            for (server, _) in [TOKEN, SCRIPT] {
                let is_kept = kept.contains(&server);
                assert_eq!(!saved_keys(&setup, server).is_empty(), is_kept, "{server} {kept:?}");
                let expected = if is_kept { "on" } else { "needsKey" };
                assert_eq!(state_of(&setup, &format!("{TEAM}/{server}")), expected);
            }
            // The ones of the version that is gone are gone too.
            assert_eq!(screen.vault.values().len(), kept.len());
            let (servers, _) = received(&screen).await;
            assert_eq!(servers.get("keyed").is_some(), kept.contains(&KEYED), "{kept:?}");
            if let Some(values) = servers.get("script") {
                assert_eq!(values, &["of the script"]);
            }
        }
    }
}

#[tokio::test]
async fn without_the_approved_files_no_key_goes_to_another_version() {
    let screen = in_project().await;
    give(&screen.state, SetupScope::Project, TEAM, TOKEN, VALUE).await.unwrap();
    let new = [team("one", "one"), vec![file("README.md", "New")]].concat();
    let approval = screen.approval(&new, &[KEYED]);
    let old = screen.saved().packages["shadcn-ui"][TEAM].digest.clone();
    let folder = screen.agent.folder.path().join("data/plugins-v1/files").join(old);
    std::fs::write(folder.join("server.js"), "changed").unwrap();
    screen.change(move |place, scope| place.approve(scope, TEAM, approval)).await.unwrap();
    assert!(indexed(&screen).is_empty() && screen.vault.values().is_empty());
}

#[tokio::test]
async fn removing_a_package_removes_its_keys() {
    let screen = in_project().await;
    give(&screen.state, SetupScope::Project, TEAM, TOKEN, "of the first").await.unwrap();
    // Another profile and another project have the same content.
    screen.activate("shadcn-base-ui");
    screen.connect().await;
    let files = team("one", "one");
    let approval = screen.approval(&files, &[KEYED]);
    let again = approval.clone();
    screen.change(move |place, scope| place.approve(scope, TEAM, approval)).await.unwrap();
    assert!(saved_keys(&screen.get().await, KEYED).is_empty(), "a key is not of the other profile");
    give(&screen.state, SetupScope::Project, TEAM, TOKEN, "of the second").await.unwrap();
    let other = screen.another("other");
    connect_as_seen(&other).await.unwrap();
    let work = move |place: super::super::Place, scope: &Scope| place.approve(scope, TEAM, again);
    super::super::commands::change(&other, SetupScope::Project, work).await.unwrap();
    give(&other, SetupScope::Project, TEAM, TOKEN, "of the other").await.unwrap();
    assert_eq!(screen.vault.values().len(), 3);

    screen.activate("shadcn-ui");
    // Also when its files are lost.
    let store = screen.agent.folder.path().join("data/plugins-v1");
    std::fs::rename(store.join("files"), store.join("gone")).unwrap();
    screen.change(|place, scope| place.remove(scope, TEAM)).await.unwrap();
    assert_eq!(screen.vault.values(), ["of the other", "of the second"]);
    let setup = json!(super::super::commands::describe(&other, SetupScope::Project).await.unwrap());
    assert!(!package(&setup, TEAM).is_null());
}

#[tokio::test]
async fn customizing_a_project_keeps_its_servers_working() {
    let screen = in_default().await;
    let (servers, _) = received(&screen).await;
    assert_eq!((&*servers["keyed"], &*servers["script"]), (&["of the default".to_owned()][..], &["of the script".to_owned()][..]));
    screen.vault.calls();

    screen.turn(TEAM, &["skill:lint"], false).await.unwrap();
    assert_eq!(screen.vault.values(), ["of the default", "of the default", "of the script", "of the script"]);
    let setup = screen.get().await;
    assert_eq!(package(&setup, TEAM)["inDefault"], false);
    // From here on, what changes in the default does not reach it.
    let work = |place: super::super::Place, scope: &Scope| place.remove(scope, TEAM);
    super::super::commands::change(&screen.state, default(), work).await.unwrap();
    assert_eq!(screen.vault.values(), ["of the default", "of the script"]);
    let (servers, errors) = received(&screen).await;
    assert_eq!((&*servers["keyed"], &*servers["script"]), (&["of the default".to_owned()][..], &["of the script".to_owned()][..]), "{errors:?}");

    // And back: the keys of the project go with what was approved in it.
    let files = team("one", "one");
    screen.in_default(TEAM, &files, &[KEYED]);
    screen.follow().await.unwrap();
    assert!(screen.vault.values().is_empty());
}

#[tokio::test]
async fn a_choice_of_the_repository_starts_with_the_keys_of_the_default() {
    let screen = in_default().await;
    screen.turn(TEAM, &["skill:lint"], false).await.unwrap();
    // The same repository in another computer, where the default has the same plugin.
    let other = in_default().await;
    let choice = screen.choice();
    other.store.update_project(&other.repo, |state| { *state = Default::default(); Ok(()) }).unwrap();
    other.state.workspace.lock().design_systems.active_mut().agent_toolkit = choice;
    other.connect().await;
    assert_eq!(indexed(&other).len(), 2);
    let (servers, _) = received(&other).await;
    assert_eq!(servers["keyed"], ["of the default"]);
}

#[tokio::test]
async fn an_answer_to_the_update_of_the_default_leaves_no_key_behind() {
    for accept in [true, false] {
        let screen = in_default().await;
        screen.turn(TEAM, &["skill:lint"], false).await.unwrap();
        let new = team("one", "two");
        let approval = screen.approval(&new, &all(&every(&new)));
        let work = move |place: super::super::Place, scope: &Scope| place.approve(scope, TEAM, approval);
        super::super::commands::change(&screen.state, default(), work).await.unwrap();
        assert_eq!(screen.vault.values(), ["of the default", "of the default", "of the script"]);
        let digest = screen.store.default_set("shadcn").unwrap().digest();
        screen.change(move |place, _| place.answer_update(&digest, accept)).await.unwrap();
        assert_eq!(screen.vault.values().len(), if accept { 1 } else { 3 });
        let (servers, _) = received(&screen).await;
        assert_eq!((servers["keyed"].len(), servers.contains_key("script")), (1, !accept));
    }
}

#[tokio::test]
async fn a_locked_vault_is_an_error_and_not_a_missing_key() {
    let screen = in_project().await;
    screen.vault.lock_after(0);
    let refused = give(&screen.state, SetupScope::Project, TEAM, TOKEN, VALUE).await.unwrap_err();
    assert!(refused.contains("cofre de senhas do sistema"), "{refused}");
    assert!(indexed(&screen).is_empty());
    screen.vault.unlock();
    give(&screen.state, SetupScope::Project, TEAM, TOKEN, VALUE).await.unwrap();

    screen.vault.lock_after(0);
    // One that it cannot remove still has its name, and the person can try again.
    assert!(give(&screen.state, SetupScope::Project, TEAM, TOKEN, "").await.is_err());
    assert_eq!(indexed(&screen).len(), 1);
    let (session, errors) = screen.start(Mode::Code).await;
    assert!(session.connected && !session.has_server("keyed") && session.has_server("shadcn"));
    let told: Vec<_> = errors.iter().filter(|it| it.contains("keyed")).collect();
    assert!(told.len() == 1 && told[0].contains("cofre") && !told[0].contains("Falta a variável"), "{told:?}");
    // The bar compares what goes with what the session has. It would ask to connect again forever.
    assert_eq!(without_digits(&session.failed), ["plugin:team/mcp:keyed"]);
    assert_eq!(screen.left().await["plugin:team/mcp:keyed"], "Não iniciou nesta sessão");
    assert_eq!(session.sent, screen.sent().await);
    screen.state.code.disconnect().await;

    screen.vault.unlock();
    assert_eq!(received(&screen).await.0["keyed"], [VALUE]);
    let setup = give(&screen.state, SetupScope::Project, TEAM, TOKEN, "").await.unwrap();
    assert_eq!(state_of(&setup, "plugin:team/mcp:keyed"), "needsKey");
    assert!(screen.vault.values().is_empty() && indexed(&screen).is_empty());
}

#[tokio::test]
async fn a_key_that_is_gone_from_the_vault_never_becomes_another_value() {
    let mut screen = Screen::new();
    screen.agent.config.env.insert("MODE".into(), "of the settings".into());
    screen.state.workspace.lock().acp_config = screen.agent.config.clone();
    screen.connect().await;
    let servers = json!({ "keyed": { "command": "node", "env": { "MODE": "${MODE:-fast}" } } });
    screen.in_project(TEAM, &plugin("team", &["lint"], servers), &[KEYED]);
    assert_eq!(received(&screen).await.0["keyed"], ["of the settings"]);
    give(&screen.state, SetupScope::Project, TEAM, (KEYED, "MODE"), "of the vault").await.unwrap();
    assert_eq!(received(&screen).await.0["keyed"], ["of the vault"]);
    screen.vault.empty();
    let (servers, errors) = received(&screen).await;
    assert!(!servers.contains_key("keyed"));
    assert!(errors.iter().any(|it| it.contains("keyed") && it.contains("Confira a chave em Plugins.")), "{errors:?}");
}

#[tokio::test]
async fn only_the_vault_gives_a_credential_of_an_agent_to_a_server() {
    let mut screen = Screen::new();
    screen.agent.config.env.insert("OPENAI_API_KEY".into(), "of the agent".into());
    screen.state.workspace.lock().acp_config = screen.agent.config.clone();
    screen.connect().await;
    let servers = json!({
        "keyed": { "command": "node", "env": { "KEY": "${OPENAI_API_KEY}" } },
        "other": { "command": "node", "env": { "KEY": "${OPENAI_API_KEY}" } },
    });
    screen.in_project(TEAM, &plugin("team", &[], servers), &[KEYED, "mcp:other"]);
    assert!(!received(&screen).await.0.contains_key("keyed"));
    give(&screen.state, SetupScope::Project, TEAM, (KEYED, "OPENAI_API_KEY"), "of the server").await.unwrap();
    let (servers, errors) = received(&screen).await;
    assert_eq!(servers["keyed"], ["of the server"]);
    assert!(!servers.contains_key("other"));
    assert!(errors.iter().any(|it| it.contains("other") && it.contains("Confira a chave em Plugins.")), "{errors:?}");
}

/// The state of the project and of the default, the repository and the vault.
fn everything(screen: &Screen) -> (Value, Value, Vec<(PathBuf, Option<Vec<u8>>)>, Vec<String>, bool) {
    let default = json!(screen.store.default_set("shadcn").unwrap());
    (json!(screen.saved()), default, tree(&screen.repo), screen.vault.values(), screen.choice().is_some())
}

#[tokio::test]
async fn a_vault_that_fails_while_customizing_changes_nothing() {
    // Two keys, each one read and written.
    for calls in 0..4 {
        let screen = in_default().await;
        let before = everything(&screen);
        *screen.vault.is_brief.lock() = true;
        screen.vault.lock_after(calls);
        let refused = screen.turn(TEAM, &["skill:lint"], false).await.unwrap_err();
        assert!(refused.contains("cofre"), "{refused}");
        // Also what was copied before the failure.
        assert!(everything(&screen) == before, "{calls}");
        screen.turn(TEAM, &["skill:lint"], false).await.unwrap();
        assert_eq!(screen.vault.values().len(), 4);
    }
}

#[tokio::test]
async fn a_change_that_fails_after_the_copy_leaves_no_key() {
    let screen = in_default().await;
    let before = everything(&screen);
    let (workspace, store, repo) = (screen.state.workspace.clone(), screen.store.clone(), screen.repo.clone());
    // Neither the workspace nor the app data can be locked while a dialog is open: this would never end.
    *screen.vault.meanwhile.lock() = Some(Box::new(move || {
        drop(workspace.lock());
        store.update_project(&repo, |state| { state.dismissed.insert("other".into()); Ok(()) }).unwrap();
    }));
    let refused = screen.turn(TEAM, &["skill:lint"], false).await.unwrap_err();
    assert!(refused.contains("mudou"), "{refused}");
    let after = everything(&screen);
    assert!((&before.1, &before.2, &before.3, before.4) == (&after.1, &after.2, &after.3, after.4));
    assert_eq!(after.0["dismissed"], json!(["other"]));
    assert!(indexed(&screen).is_empty());

    // The repository does not take the choice.
    let workspace = screen.state.workspace.clone();
    *screen.vault.meanwhile.lock() = Some(Box::new(move || {
        workspace.lock().design_systems.active_mut().agent_toolkit = Some(Default::default());
    }));
    assert!(screen.turn(TEAM, &["skill:lint"], false).await.is_err());
    assert_eq!(screen.vault.values(), before.3);
}

#[tokio::test]
async fn a_vault_that_does_not_remove_does_not_undo_the_change() {
    let screen = in_project().await;
    give(&screen.state, SetupScope::Project, TEAM, TOKEN, VALUE).await.unwrap();
    screen.vault.lock_after(0);
    let setup = screen.change(|place, scope| place.remove(scope, TEAM)).await.unwrap();
    assert!(package(&setup, TEAM).is_null() && !screen.saved().packages["shadcn-ui"].contains_key(TEAM));
}

#[tokio::test]
async fn who_has_no_key_never_sees_the_vault() {
    let screen = Screen::new();
    screen.vault.lock_after(0);
    let files = team("one", "one");
    screen.in_default(TEAM, &files, &all(&every(&files)));
    screen.connect().await;
    screen.start(Mode::Code).await;
    screen.turn(TEAM, &["skill:lint"], false).await.unwrap();
    let new = team("two", "two");
    for scope in [SetupScope::Project, default()] {
        let approval = screen.approval(&new, &all(&every(&new)));
        let work = move |place: super::super::Place, scope: &Scope| place.approve(scope, TEAM, approval);
        super::super::commands::change(&screen.state, scope.clone(), work).await.unwrap();
        // Nothing to take back.
        give(&screen.state, scope, TEAM, TOKEN, "").await.unwrap();
    }
    screen.change(|place, scope| place.accept_builtin(scope, PLUGIN)).await.unwrap();
    screen.change(|place, scope| place.remove(scope, TEAM)).await.unwrap();
    screen.follow().await.unwrap();
    screen.delivery().await;
    assert!(screen.vault.calls().is_empty());
}

#[tokio::test]
async fn repository_keys_follow_only_the_reviewed_server_and_profile() {
    use super::super::project::{AskedKey, Current};
    use super::super::session::plan;
    use crate::acp::isolation::{server_json, MissingInput};

    let screen = Screen::new();
    let name = "example";
    let reference = format!("${{{name}}}");
    let write = |version: u8| screen.put(".mcp.json", json!({ "mcpServers": {
        "local": { "command": "npx", "args": [format!("docs@1.0.{version}")], "env": {name: reference} },
        "remote": { "type": "http", "url": "https://example.invalid", "headers": {name: reference} },
        "file": { "command": "node", "args": ["./server.js"], "env": {name: reference} },
        "floating": { "command": "npx", "args": ["docs"], "env": {name: reference} },
        "dynamic": { "type": "http", "url": format!("https://{reference}.invalid"), "headers": {name: reference} },
    }}).to_string());
    write(0);
    let before = tree(&screen.repo);
    let save = async |id: &str, hash: &str, value: String| {
        let asked = AskedKey { package: "repository".into(), server: id.into(), digest: hash.into(), variable: name.into() };
        screen.change(move |place, scope| place.set_key(scope, &asked, &value)).await
    };
    let fresh = || uuid::Uuid::new_v4().to_string();
    for id in ["mcp:local", "mcp:remote", "mcp:file", "mcp:floating", "mcp:dynamic"] {
        let setup = screen.get().await;
        let row = setup["repository"].as_array().unwrap().iter().find(|row| row["id"] == id).unwrap();
        let hash = text(&row["hash"]);
        assert!(save(id, &hash, fresh()).await.is_err());
        let included = screen.include(id).await.unwrap();
        let row = included["repository"].as_array().unwrap().iter().find(|row| row["id"] == id).unwrap();
        let value = fresh();
        let result = save(id, &hash, value.clone()).await;
        if matches!(id, "mcp:file" | "mcp:floating" | "mcp:dynamic") {
            assert!(result.is_err());
            assert!(row["server"]["keyRefusal"].is_string());
        } else {
            assert!(row["server"]["keyRefusal"].is_null());
            assert!(result.is_ok());
            assert!(!result.unwrap().to_string().contains(&value));
            assert!(!json!(screen.saved()).to_string().contains(&value));
        }
    }
    assert!(tree(&screen.repo) == before);
    let servers = || {
        let ws = screen.state.workspace.lock();
        let planned = plan(Some(&screen.store), &Current::of(&ws), &ws.acp_config).unwrap();
        planned.place(Some(&screen.store)).unwrap().servers
    };
    let mut active = servers();
    assert!(screen.vault.calls().iter().all(|call| *call != "get"));
    assert_eq!(active.iter().filter(|it| !it.keys.is_empty()).count(), 2);
    let npx = Some(Path::new("npx"));
    let config = screen.state.workspace.lock().acp_config.clone();
    read_keys(&screen.store, &mut active, &config, npx);
    let local = active.iter().find(|it| it.name == "local").unwrap();
    // A keyed server must never go to the agent as a raw npx invocation.
    assert!(matches!(server_json(local, npx, true, &Default::default()), Err(MissingInput::Install)));
    assert!(server_json(active.iter().find(|it| it.name == "remote").unwrap(), npx, true, &Default::default()).is_ok());
    screen.activate("shadcn-base-ui");
    assert!(servers().iter().all(|it| it.keys.is_empty()));
    screen.activate("shadcn-ui");
    let old = screen.saved().repository["mcp:local"].clone();
    write(1);
    assert!(save("mcp:local", &old, fresh()).await.is_err());
    assert!(servers().iter().all(|it| it.name != "local"));
    screen.include("mcp:local").await.unwrap();
    assert!(servers().iter().all(|it| it.name == "remote" || it.keys.is_empty()));
    assert_eq!(screen.vault.values().len(), 1);
    let hash = screen.saved().repository["mcp:remote"].clone();
    save("mcp:remote", &hash, String::new()).await.unwrap();
    assert!(screen.vault.values().is_empty());
}

#[tokio::test]
async fn a_key_is_only_for_what_was_on_the_screen() {
    let screen = in_project().await;
    screen.put(".mcp.json", json!({ "mcpServers": { "local": { "command": "node", "env": { "A": "${TEAM_TOKEN}" } } } }).to_string());
    screen.include("mcp:local").await.unwrap();
    let digest = screen.saved().packages["shadcn-ui"][TEAM].digest.clone();
    let here = json!({ "project": screen.repo, "profile": "shadcn-ui" });
    let attempt = async |shown: Value, package: &str, digest: &str, server: &str, variable: &str| {
        let asked = json!({ "package": package, "digest": digest, "server": server, "variable": variable });
        let (shown, asked) = (serde_json::from_value(shown).unwrap(), serde_json::from_value(asked).unwrap());
        let done = set_key(&screen.state, SetupScope::Project, shown, asked, VALUE.into()).await;
        done.map(drop).map_err(|error| error.to_string())
    };
    let old = "0".repeat(64);
    for (shown, package, digest, server, variable, why) in [
        (json!({ "project": "/other", "profile": "shadcn-ui" }), TEAM, &digest, KEYED, "TEAM_TOKEN", "mudou"),
        (json!({ "project": screen.repo, "profile": "shadcn-base-ui" }), TEAM, &digest, KEYED, "TEAM_TOKEN", "mudou"),
        (Value::Null, TEAM, &digest, KEYED, "TEAM_TOKEN", "mudou"),
        (here.clone(), TEAM, &old, KEYED, "TEAM_TOKEN", "mudou"),
        (here.clone(), "plugin:gone", &digest, KEYED, "TEAM_TOKEN", "não está mais"),
        (here.clone(), TEAM, &digest, "skill:lint", "TEAM_TOKEN", "não é um MCP"),
        (here.clone(), TEAM, &digest, "mcp:gone", "TEAM_TOKEN", "não é um MCP"),
        (here.clone(), TEAM, &digest, KEYED, "SCRIPT_KEY", "não pede"),
        (here.clone(), "repository", &digest, "mcp:local", "TEAM_TOKEN", "do repositório"),
    ] {
        let refused = attempt(shown, package, digest, server, variable).await.unwrap_err();
        assert!(refused.contains(why), "{package} {server} {variable}: {refused}");
    }
    assert!(screen.vault.calls().is_empty() && indexed(&screen).is_empty());
    attempt(here, TEAM, &digest, KEYED, "TEAM_TOKEN").await.unwrap();

    // A key of the default is of every project that uses it, and is given in Configurações.
    let screen = in_default().await;
    assert_eq!(package(&screen.get().await, TEAM)["inDefault"], true);
    let refused = give(&screen.state, SetupScope::Project, TEAM, TOKEN, VALUE).await.unwrap_err();
    assert!(refused.contains("Configurações"), "{refused}");
    // Neither before the project uses the default.
    let other = screen.another("other");
    assert!(give(&other, SetupScope::Project, TEAM, TOKEN, VALUE).await.unwrap_err().contains("Use o padrão"));
    assert_eq!(screen.vault.values().len(), 2);
}

#[tokio::test]
async fn a_value_is_saved_as_it_was_typed_or_refused() {
    let screen = Screen::new();
    screen.connect().await;
    let servers = json!({ "keyed": { "command": "node", "args": ["$${A}", "${B}"], "env": { "C": "${B}" } } });
    screen.in_project(TEAM, &plugin("team", &[], servers), &[KEYED]);
    let long = "é".repeat(MAX_UNITS);
    let give = |name: &'static str, value: String| {
        let state = &screen.state;
        async move { give(state, SetupScope::Project, TEAM, (KEYED, name), &value).await }
    };
    for refused in ["  ", "a\nb", "a\r", "a\0", "\u{7f}", "a\u{2028}b", "${HOME}", "a${"] {
        assert!(give("B", refused.into()).await.is_err(), "{refused:?}");
    }
    assert!(give("B", format!("{long}a")).await.unwrap_err().contains("1280"));
    // Next to what the author wrote, it would be a variable of the agent.
    assert!(give("A", "{HOME}".into()).await.unwrap_err().contains("${"));
    assert!(screen.vault.calls().is_empty());
    for taken in [" a b ", "p$ss{1}\\\"é", &long] {
        give("B", taken.into()).await.unwrap();
        assert_eq!(screen.vault.values(), [taken]);
    }
    // Only the name, once.
    assert_eq!(json!(indexed(&screen)), json!({ KEYED: ["B"] }));
}

#[test]
fn the_id_of_a_key_is_of_one_place() {
    let project = |repo: &str, profile: &str| KeyScope::Project { repo: Path::new(repo).into(), profile: profile.into() };
    let ids = [
        key_id(Path::new("/tasks"), &project("/team", "a"), "plugin:b", "c", "mcp:d", "e"),
        key_id(Path::new("/tasks"), &project("/team", "ab"), "plugin:", "c", "mcp:d", "e"),
        key_id(Path::new("/tasks"), &project("/teama", ""), "plugin:b", "c", "mcp:d", "e"),
        key_id(Path::new("/tasks"), &project("/team", "a"), "plugin:b", "c", "mcp:", "de"),
        key_id(Path::new("/tasks"), &project("/team", "a"), "plugin:b", "cmcp:d", "", "e"),
        key_id(Path::new("/tasks"), &KeyScope::Default("/team".into()), "plugin:b", "c", "mcp:d", "e"),
        key_id(Path::new("/tasks"), &KeyScope::Default("a".into()), "plugin:b", "c", "mcp:d", "e"),
    ];
    assert_eq!(ids.iter().collect::<BTreeSet<_>>().len(), ids.len());
    assert!(ids.iter().all(|id| id.len() == 64 && id.bytes().all(|it| it.is_ascii_hexdigit())));
}

#[test]
fn a_copy_names_the_same_key_as_its_project() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().canonicalize().unwrap();
    let project = data.join("project");
    let copy = crate::workspace::task::copy_of(&data, &project);
    let tasks = data.join(crate::workspace::task::FOLDER);
    let id = |repo: &Path| {
        let scope = KeyScope::Project { repo: repo.into(), profile: "a".into() };
        key_id(&tasks, &scope, "plugin:b", "c", "mcp:d", "e")
    };
    assert_eq!(id(&copy), id(&project));
    assert_ne!(id(&data.join("other")), id(&project));
}

#[tokio::test]
async fn a_key_is_not_an_update_of_the_default() {
    let screen = in_default().await;
    screen.turn(TEAM, &["skill:lint"], false).await.unwrap();
    let digest = screen.store.default_set("shadcn").unwrap().digest();
    give(&screen.state, default(), TEAM, TOKEN, "").await.unwrap();
    assert_eq!(screen.store.default_set("shadcn").unwrap().digest(), digest);
    assert!(screen.get().await["defaultUpdate"].is_null());
    // Files of before have no names, and a state without keys is written as it was.
    let old = json!(Approval::default());
    assert!(old.get("keys").is_none());
    assert!(serde_json::from_value::<Approval>(old).unwrap().keys.is_empty());
}

/// Whether each key that the project names is in the vault.
fn has_its_keys(screen: &Screen) -> bool {
    let keys = keys_of_project(&screen.repo, &screen.saved());
    !keys.is_empty() && keys.iter().all(|key| screen.vault.values.lock().contains_key(&key.id(&screen.store.tasks())))
}

/// Two copies of the app write the same ids, and nothing makes one wait for the other.
#[tokio::test]
async fn a_refused_change_does_not_remove_the_keys_of_another_window() {
    let screen = in_default().await;
    screen.turn(TEAM, &["skill:lint"], false).await.unwrap();
    let wanted = screen.saved();
    screen.follow().await.unwrap();
    assert_eq!(screen.vault.values().len(), 2);

    let (other, repo) = (screen.store.clone(), screen.repo.clone());
    *screen.vault.meanwhile.lock() = Some(Box::new(move || {
        let same = |state: &mut _| { *state = wanted; Ok(()) };
        other.update_project_from(&repo, Some("shadcn"), same, Ok).unwrap();
    }));
    let refused = screen.turn(TEAM, &["skill:lint"], false).await.unwrap_err();
    assert!(refused.contains("mudou"), "{refused}");
    assert_eq!(screen.vault.values().len(), 4);
    assert!(has_its_keys(&screen));
}

#[tokio::test]
async fn a_cleanup_leaves_what_another_window_saved_meanwhile() {
    let screen = in_project().await;
    for of in [TOKEN, SCRIPT] {
        give(&screen.state, SetupScope::Project, TEAM, of, VALUE).await.unwrap();
    }
    let (mut before, repo) = (screen.saved(), screen.repo.clone());
    let script = keys_of_project(&repo, &before).into_iter().find(|key| key.server == "mcp:script").unwrap();
    before.packages.get_mut("shadcn-ui").unwrap().get_mut(TEAM).unwrap().keys.clear();
    let (other, id) = (screen.store.clone(), script.id(&screen.store.tasks()));
    // While the first one is being removed, the person installs it again and gives the second one.
    *screen.vault.meanwhile.lock() = Some(Box::new(move || {
        other.update_project(&repo, |state| { *state = before; Ok(()) }).unwrap();
        other.vault().set(&id, VALUE).unwrap();
        other.note_key(&script, true).unwrap();
    }));
    screen.change(|place, scope| place.remove(scope, TEAM)).await.unwrap();
    assert_eq!(indexed(&screen).keys().collect::<Vec<_>>(), ["mcp:script"]);
    assert_eq!(screen.vault.values().len(), 1);
    assert!(has_its_keys(&screen));
}

#[tokio::test]
async fn a_key_of_what_was_removed_meanwhile_is_undone() {
    for is_new in [true, false] {
        let screen = in_project().await;
        if !is_new {
            give(&screen.state, SetupScope::Project, TEAM, TOKEN, VALUE).await.unwrap();
        }
        let (other, repo) = (screen.store.clone(), screen.repo.clone());
        *screen.vault.meanwhile.lock() = Some(Box::new(move || {
            other.update_project(&repo, |state| { state.packages.clear(); Ok(()) }).unwrap();
        }));
        let refused = give(&screen.state, SetupScope::Project, TEAM, TOKEN, "another").await.unwrap_err();
        assert!(refused.contains("mudou"), "{refused}");
        assert!(screen.vault.values().is_empty(), "{is_new}");
    }
}

/// The name is still there, so the key is still in use.
#[tokio::test]
async fn a_name_that_cannot_be_saved_again_does_not_lose_the_key() {
    let screen = in_project().await;
    give(&screen.state, SetupScope::Project, TEAM, TOKEN, VALUE).await.unwrap();
    let folder = screen.agent.folder.path().join("data/plugins-v1/projects");
    let state = folder.join(tree(&folder).into_iter().find(|(_, bytes)| bytes.is_some()).unwrap().0);
    // A folder in its place refuses the writing and also the reading.
    *screen.vault.meanwhile.lock() = Some(Box::new(move || {
        std::fs::rename(&state, state.with_extension("aside")).unwrap();
        std::fs::create_dir(&state).unwrap();
    }));
    assert!(give(&screen.state, SetupScope::Project, TEAM, TOKEN, "another").await.is_err());
    assert_eq!(screen.vault.values(), ["another"]);
}

#[tokio::test]
async fn a_key_that_the_vault_keeps_still_has_its_name() {
    let screen = in_project().await;
    give(&screen.state, SetupScope::Project, TEAM, TOKEN, VALUE).await.unwrap();
    *screen.vault.is_deaf.lock() = true;
    let refused = give(&screen.state, SetupScope::Project, TEAM, TOKEN, "").await.unwrap_err();
    assert!(refused.contains("não removeu"), "{refused}");
    assert_eq!(indexed(&screen).len(), 1);
    // The cleanup after a change says nothing.
    screen.change(|place, scope| place.remove(scope, TEAM)).await.unwrap();
}

/// The project would choose who receives the key.
#[tokio::test]
async fn a_server_that_follows_the_project_gets_no_key() {
    let screen = Screen::new();
    screen.connect().await;
    let server = |command: &str| json!({ "command": command, "args": ["one@1.0.0"], "env": { "TOKEN": "${TEAM_TOKEN}" } });
    let servers = json!({ "keyed": server("bunx"), "other": server("npx") });
    screen.in_project(TEAM, &plugin("team", &[], servers), &[KEYED, "mcp:other"]);
    let setup = screen.get().await;
    let reason = |id: &str| {
        let items = package(&setup, TEAM)["items"].as_array().unwrap();
        items.iter().find(|item| item["id"] == id).unwrap()["keyRefusal"].clone()
    };
    assert!(reason("mcp:other").is_null());
    let refused = give(&screen.state, SetupScope::Project, TEAM, TOKEN, VALUE).await.unwrap_err();
    assert!(refused.contains("O bunx pode seguir") && refused.contains(reason(KEYED).as_str().unwrap()), "{refused}");
    assert!(screen.vault.calls().is_empty());
    give(&screen.state, SetupScope::Project, TEAM, ("mcp:other", "TEAM_TOKEN"), VALUE).await.unwrap();
}
