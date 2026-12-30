//! The adapters of Claude Code and Codex, which Braid installs in its data folder when the person chooses the agent.
//! One that the person installed comes first. The project never supplies `npm`, `node` or the adapter.

use super::config_store::AdapterTrustStore;
use super::protocol::{AcpHarnessConfig, AgentProvider};
use super::providers::{candidate_names, display_name, find_adapter, is_executable_file, EnvProbe};
use crate::dev_server::runner::{manager_command, ProcessGroup};
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::ffi::OsStr;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tempfile::TempDir;
use tokio::io::AsyncReadExt;
use tokio::process::{Child, Command};
use tokio::sync::{watch, Mutex};
use tokio::time::timeout;

/// Hundreds of megabytes in a slow connection. The person can cancel before.
const LIMIT: Duration = Duration::from_secs(20 * 60);
const NODE_LIMIT: Duration = Duration::from_secs(20);
/// The oldest that `claude-agent-acp` accepts. npm only warns about it.
const NODE_MAJOR: u32 = 22;
const FOLDER: &str = "adapters";
const STAGING: &str = ".installing-";
const STALE: Duration = Duration::from_secs(24 * 60 * 60);

pub(super) struct Adapter {
    provider: AgentProvider,
    package: &'static str,
    /// Another version is installed over this one without a new question.
    version: &'static str,
    program: &'static str,
    /// The package with the program of the agent, which is another package for each system.
    runtime: &'static str,
}

const ADAPTERS: [Adapter; 2] = [
    Adapter {
        provider: AgentProvider::ClaudeCode,
        package: "@agentclientprotocol/claude-agent-acp",
        version: "0.119.2",
        program: "claude-agent-acp",
        runtime: "@anthropic-ai/claude-agent-sdk",
    },
    Adapter {
        provider: AgentProvider::Codex,
        package: "@agentclientprotocol/codex-acp",
        version: "2.16.1",
        program: "codex-acp",
        runtime: "@openai/codex",
    },
];

/// What the app knows about the adapter that it installs, without asking anyone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AdapterInstall {
    Done,
    /// Installed when the person saves the agent.
    Pending,
    NeedsNode,
}

impl Adapter {
    pub fn of(provider: AgentProvider) -> Option<&'static Self> {
        ADAPTERS.iter().find(|it| it.provider == provider)
    }

    fn label(&self) -> &'static str {
        display_name(self.provider)
    }

    fn folder(&self, data: &Path) -> PathBuf {
        data.join(FOLDER)
            .join(format!("{}-{}", self.program, self.version))
    }

    fn program_in(&self, folder: &Path) -> Option<PathBuf> {
        let bin = folder.join("node_modules/.bin");
        candidate_names(self.program)
            .iter()
            .map(|name| bin.join(name))
            .find(|it| is_executable_file(it))
    }

    /// The program, and the folder where it starts: `node` and npm obey files of the current folder.
    pub fn installed(&self, data: &Path) -> Option<(PathBuf, PathBuf)> {
        let folder = self.folder(data);
        Some((self.program_in(&folder)?, folder))
    }

    pub fn state(&self, data: &Path, probe: &EnvProbe) -> AdapterInstall {
        if self.installed(data).is_some() {
            AdapterInstall::Done
        } else if probe.find_binary(&["npm"]).is_some() {
            AdapterInstall::Pending
        } else {
            AdapterInstall::NeedsNode
        }
    }

    /// npm ends well without the packages that are optional, as the program of the agent is.
    fn is_complete(&self, folder: &Path) -> bool {
        let modules = folder.join("node_modules");
        let runtime = fs::read(modules.join(self.runtime).join("package.json")).ok();
        let runtime: Option<Value> = runtime.and_then(|text| serde_json::from_slice(&text).ok());
        let systems = runtime
            .as_ref()
            .and_then(|it| it["optionalDependencies"].as_object());
        let has_system = systems
            .is_none_or(|all| all.is_empty() || all.keys().any(|name| modules.join(name).is_dir()));
        self.program_in(folder).is_some() && has_system
    }

    fn needs_node(&self, found: Option<u32>) -> AppError {
        let found = found
            .map(|it| format!(" Este computador tem a versão {it}."))
            .unwrap_or_default();
        AppError::AdapterInstall(format!(
            "O {} precisa do Node.js {NODE_MAJOR} ou mais novo.{found} Instale em nodejs.org e tente de novo.",
            self.label()
        ))
    }

    fn failed(&self, why: &str) -> AppError {
        AppError::AdapterInstall(format!(
            "Não foi possível instalar o {}. {why}",
            self.label()
        ))
    }

    fn not_written(&self, error: &io::Error) -> AppError {
        self.failed(if error.kind() == io::ErrorKind::StorageFull {
            NO_SPACE
        } else {
            "O Braid não conseguiu gravar na pasta de dados dele. Confira as permissões e tente de novo."
        })
    }
}

const NO_SPACE: &str = "Falta espaço em disco. Libere cerca de 1 GB e tente de novo.";

/// The adapter that the agent chosen by the person needs and this computer does not have. Give it the saved `binary`:
/// a program there is either a choice of the person or what the first start found, and nobody asked for a download.
pub(super) fn missing(
    config: &AcpHarnessConfig,
    data: &Path,
    probe: &EnvProbe,
) -> Option<&'static Adapter> {
    if config.use_mock_agent || !config.binary.trim().is_empty() {
        return None;
    }
    let adapter = Adapter::of(config.effective_provider())?;
    let found =
        find_adapter(adapter.provider, probe).is_some() || adapter.installed(data).is_some();
    (!found).then_some(adapter)
}

/// npm and what it has written. Dropped in this order.
struct Running {
    group: ProcessGroup,
    child: Child,
    staging: TempDir,
}

/// One install at a time, because both areas can need the same adapter.
#[derive(Default)]
pub struct AdapterInstaller {
    running: Mutex<()>,
    cancelled: watch::Sender<()>,
}

impl AdapterInstaller {
    /// Installs what the agent needs, and says whether something was missing. `started` runs only then.
    pub async fn ensure(
        &self,
        config: &AcpHarnessConfig,
        trust: &AdapterTrustStore,
        project: Option<&Path>,
        started: impl FnOnce(),
    ) -> AppResult<bool> {
        let probe = EnvProbe::from_system();
        let probe = match project {
            Some(project) => probe.outside(project),
            None => probe,
        };
        self.ensure_with(config, trust.folder(), &probe, LIMIT, started)
            .await
    }

    async fn ensure_with(
        &self,
        config: &AcpHarnessConfig,
        data: &Path,
        probe: &EnvProbe,
        limit: Duration,
        started: impl FnOnce(),
    ) -> AppResult<bool> {
        // Before everything else, so that no cancellation is missed.
        let mut cancelled = self.cancelled.subscribe();
        let Some(adapter) = missing(config, data, probe) else {
            return Ok(false);
        };
        started();
        // Out of the race below, to wait for its end and only then let another one start.
        let mut turn = None;
        let mut slot = None;
        let done = tokio::select! {
            _ = cancelled.changed() => Err(AppError::AdapterInstall(format!("A instalação do {} foi cancelada.", adapter.label()))),
            done = timeout(limit, async {
                turn = Some(self.running.lock().await);
                // The other area may have installed it meanwhile.
                match missing(config, data, probe) {
                    Some(adapter) => install(adapter, data, probe, &mut slot).await,
                    None => Ok(()),
                }
            }) => done.unwrap_or_else(|_| Err(adapter.failed("A instalação demorou demais. Confira a conexão e tente de novo."))),
        };
        if let Some(Running {
            mut group,
            mut child,
            staging,
        }) = slot
        {
            group.kill();
            let _ = child.wait().await;
            // Hundreds of megabytes, which only an install that failed leaves here.
            let _ = tokio::task::spawn_blocking(move || drop(staging)).await;
        }
        drop(turn);
        done.map(|()| true)
    }

    pub fn cancel(&self) {
        self.cancelled.send_replace(());
    }

    /// Cancels, and waits until npm has ended and its folder is gone.
    pub async fn stop(&self) {
        self.cancel();
        let _ended = self.running.lock().await;
    }
}

async fn install(
    adapter: &'static Adapter,
    data: &Path,
    probe: &EnvProbe,
    slot: &mut Option<Running>,
) -> AppResult<()> {
    let npm = probe
        .find_binary(&["npm"])
        .ok_or_else(|| adapter.needs_node(None))?;
    let node = probe
        .find_binary(&["node"])
        .ok_or_else(|| adapter.needs_node(None))?;
    let path = probe
        .path_variable()
        .ok_or_else(|| adapter.needs_node(None))?;
    let root = data.join(FOLDER);
    let staging = new_staging(&root).map_err(|error| adapter.not_written(&error))?;

    match node_major(&node, &path, staging.path()).await {
        Some(major) if major >= NODE_MAJOR => {}
        found => return Err(adapter.needs_node(found)),
    }
    let mut command = manager_command(&npm);
    command
        .args([
            "install",
            "--save-exact",
            "--include=optional",
            "--no-audit",
            "--no-fund",
            "--loglevel=error",
        ])
        // None of these packages has one, and nobody reviewed what a new one would run.
        .arg("--ignore-scripts")
        .arg(format!("{}@{}", adapter.package, adapter.version))
        .current_dir(staging.path())
        .env("PATH", &path)
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    let mut child = command.spawn().map_err(|_| adapter.needs_node(None))?;
    let stderr = child.stderr.take();
    let running = slot.insert(Running {
        group: ProcessGroup(child.id()),
        child,
        staging,
    });
    let mut said = Vec::new();
    if let Some(mut stderr) = stderr {
        let _ = stderr.read_to_end(&mut said).await;
    }
    let ended = running.child.wait().await;
    if !ended.is_ok_and(|status| status.success()) {
        return Err(adapter.failed(&reason(&String::from_utf8_lossy(&said))));
    }
    // It has ended, and its number can be of another process soon.
    running.group.0 = None;
    if !adapter.is_complete(running.staging.path()) {
        return Err(adapter.failed("O npm não trouxe o programa para este sistema. Confira a configuração do npm e tente de novo."));
    }
    let (from, data) = (running.staging.path().to_owned(), data.to_owned());
    tokio::task::spawn_blocking(move || finish(adapter, &from, &data))
        .await
        .map_err(|_| adapter.failed("Tente de novo."))?
        .map_err(|error| adapter.not_written(&error))
}

pub(super) fn new_staging(root: &Path) -> io::Result<TempDir> {
    fs::create_dir_all(root)?;
    let mut builder = tempfile::Builder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    let staging = builder.prefix(STAGING).tempdir_in(root)?;
    // Without this file, npm would install in the closest folder above that has one.
    fs::write(staging.path().join("package.json"), "{}")?;
    Ok(staging)
}

/// The adapter only appears complete. Then the versions that this one replaces go away.
fn finish(adapter: &Adapter, staging: &Path, data: &Path) -> io::Result<()> {
    let folder = adapter.folder(data);
    if folder.exists() && adapter.installed(data).is_none() {
        fs::remove_dir_all(&folder)?;
    }
    if let Err(error) = fs::rename(staging, &folder) {
        // Another window of the app may have finished first.
        if adapter.installed(data).is_none() {
            return Err(error);
        }
    }
    let other_version = format!("{}-", adapter.program);
    for entry in fs::read_dir(data.join(FOLDER))?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let old = name.starts_with(&other_version) && entry.path() != folder;
        if old || (name.starts_with(STAGING) && is_stale(&entry)) {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
    Ok(())
}

/// Left by an app that closed in the middle. A recent one can be of another window.
fn is_stale(entry: &fs::DirEntry) -> bool {
    let changed = entry.metadata().and_then(|it| it.modified());
    changed.is_ok_and(|at| at.elapsed().is_ok_and(|age| age > STALE))
}

/// `None` when it does not run, as the one of a version manager without a version for this folder.
async fn node_major(node: &Path, path: &OsStr, folder: &Path) -> Option<u32> {
    let mut command = Command::new(node);
    command
        .arg("--version")
        .current_dir(folder)
        .env("PATH", path)
        .stdin(Stdio::null())
        .kill_on_drop(true);
    let output = timeout(NODE_LIMIT, command.output()).await.ok()?.ok()?;
    let version = String::from_utf8(output.stdout).ok()?;
    version
        .trim()
        .strip_prefix('v')?
        .split('.')
        .next()?
        .parse()
        .ok()
}

/// What npm says can have the address of a private registry, so only the code of the error is used.
fn reason(said: &str) -> String {
    let code = said.lines().find_map(|line| {
        let rest = line
            .strip_prefix("npm error code ")
            .or_else(|| line.strip_prefix("npm ERR! code "))?;
        let known = |it: char| it.is_ascii_uppercase() || it.is_ascii_digit() || it == '_';
        (rest.len() <= 48 && rest.chars().all(known)).then_some(rest)
    });
    match code {
        Some("ENOSPC") => NO_SPACE.into(),
        Some(
            "ENOTFOUND" | "EAI_AGAIN" | "ECONNREFUSED" | "ECONNRESET" | "ETIMEDOUT" | "ENETUNREACH"
            | "EHOSTUNREACH" | "ERR_SOCKET_TIMEOUT" | "FETCH_ERROR",
        ) => "Sem conexão com o registro do npm. Confira a rede e tente de novo.".into(),
        Some(code @ ("E401" | "E403" | "E404" | "ETARGET" | "E426")) => {
            format!("O registro configurado no npm recusou o pacote ({code}). Confira o .npmrc deste computador.")
        }
        Some(code) => format!(
            "O npm parou com o erro {code}. Confira a instalação do Node.js e tente de novo."
        ),
        None => {
            "O npm não terminou. Confira a rede e a instalação do Node.js e tente de novo.".into()
        }
    }
}

#[tauri::command]
pub(crate) fn cancel_adapter_install(state: tauri::State<'_, crate::ManagedAppState>) {
    state.adapters.cancel();
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::acp::protocol::PermissionMode;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::Arc;

    /// A computer with a `node` and an `npm` that only pretend, and the data folder of the app.
    struct Computer {
        _temp: TempDir,
        bin: PathBuf,
        data: PathBuf,
    }

    /// Writes the program and the package of this system, as npm does.
    const INSTALLS: &str = r#"
mkdir -p node_modules/.bin node_modules/@openai/codex node_modules/@openai/codex-this
printf '#!/bin/sh\n' > node_modules/.bin/codex-acp && chmod +x node_modules/.bin/codex-acp
printf '{"optionalDependencies":{"@openai/codex-this":"1","@openai/codex-other":"1"}}' > node_modules/@openai/codex/package.json
"#;

    impl Computer {
        fn new(node: &str, npm: &str) -> Self {
            let temp = tempfile::tempdir().unwrap();
            let folder = temp.path().canonicalize().unwrap();
            let computer = Self {
                bin: folder.join("bin"),
                data: folder.join("app data"),
                _temp: temp,
            };
            fs::create_dir_all(&computer.bin).unwrap();
            computer.program("node", &format!("echo {node}"));
            computer.npm(npm);
            computer
        }

        fn program(&self, name: &str, script: &str) {
            let file = self.bin.join(name);
            fs::write(&file, format!("#!/bin/sh\n{script}\n")).unwrap();
            fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        }

        /// Every start leaves a line with the folder and the arguments.
        fn npm(&self, script: &str) {
            let log = self.bin.join("calls");
            self.program(
                "npm",
                &format!("echo \"$PWD|$*\" >> '{}'\n{script}", log.display()),
            );
        }

        fn calls(&self) -> Vec<String> {
            fs::read_to_string(self.bin.join("calls"))
                .unwrap_or_default()
                .lines()
                .map(str::to_owned)
                .collect()
        }

        fn probe(&self) -> EnvProbe {
            EnvProbe::with_dirs(vec![self.bin.clone(), "/usr/bin".into(), "/bin".into()])
        }

        async fn ensure(
            &self,
            installer: &AdapterInstaller,
            config: &AcpHarnessConfig,
        ) -> Result<(), String> {
            let limit = Duration::from_secs(20);
            let done = installer
                .ensure_with(config, &self.data, &self.probe(), limit, || {})
                .await;
            done.map(|_| ()).map_err(|error| error.to_string())
        }

        fn adapters(&self) -> Vec<String> {
            let folder = fs::read_dir(self.data.join(FOLDER))
                .into_iter()
                .flatten()
                .flatten();
            let mut names: Vec<_> = folder
                .map(|it| it.file_name().to_string_lossy().into_owned())
                .collect();
            names.sort();
            names
        }
    }

    fn chosen(provider: AgentProvider) -> AcpHarnessConfig {
        AcpHarnessConfig {
            provider: Some(provider),
            binary: String::new(),
            args: vec![],
            ..Default::default()
        }
    }

    fn codex() -> &'static Adapter {
        Adapter::of(AgentProvider::Codex).unwrap()
    }

    #[tokio::test]
    async fn keyed_npx_reuses_only_its_private_cache_and_runs_outside_the_project() {
        use crate::acp::{isolation::{server_json, MissingInput}, keyed::prepare};
        use crate::design_systems::plugins::{Key, McpSpec, NamedServer, PluginStore};

        let computer = Computer::new("", "");
        let project = computer.data.join("project");
        let local = project.join("node_modules/.bin");
        fs::create_dir_all(&local).unwrap();
        fs::copy(computer.bin.join("node"), local.join("node")).unwrap();
        let runtime = computer.bin.join("runtime");
        computer.program("runtime", "exit 0");
        computer.program("node", &format!("test ! -e node_modules/.bin/node && echo '{}'", runtime.display()));
        computer.program("npm", r#"
set -e
while [ "$#" -gt 0 ] && [ "$1" != "--cache" ]; do shift; done
test -n "$2"
mkdir -p "$2"
if [ -f "$2/ready" ]; then
  : > "$2/reused"
else
  test ! -f "$0.offline"
  : > "$2/ready"
fi
while [ -f "$0.wait" ]; do sleep 0.05; done
test -f "$2/ready"
mkdir -p node_modules/probe
echo '{"name":"probe","version":"1.0.0","bin":{"run":"index.js"}}' > node_modules/probe/package.json
: > node_modules/probe/index.js
"#);
        let probe = || EnvProbe::with_dirs(vec![local.clone(), computer.bin.clone(), "/bin".into()]);
        let original = McpSpec::Local {
            command: "npx".into(),
            args: vec!["probe@1.0.0".into()],
            env: Default::default(),
        };
        let server = || NamedServer {
            name: "probe".into(),
            spec: original.clone(),
            plugin_root: Default::default(),
            plugin_data: Default::default(),
            project: Some(project.clone()),
            npx_folder: Some(computer.data.clone()),
            keys: [(String::new(), Key::Value(uuid::Uuid::new_v4().to_string()))].into(),
        };
        let npx = Some(Path::new("npx"));
        let given = Default::default();
        let store = PluginStore::at(computer.data.join("store"));
        store.private_folder(store.sessions()).unwrap();
        let caches = || fs::read_dir(store.sessions()).unwrap()
            .map(|entry| entry.unwrap().path()).collect::<Vec<_>>();
        let mut servers = [server(), server(), server()];
        servers[2].keys.clear();
        let folders = prepare(&mut servers, &project, &store, npx, &given, probe).await;
        assert_eq!(folders.len(), 2);
        assert!(servers[2].spec == original);
        for server in &servers[..2] {
            let sent = server_json(server, npx, true, &given).unwrap();
            assert!(sent["command"].as_str().is_some_and(|p| Path::new(p) == runtime));
            let entry = Path::new(sent["args"][0].as_str().unwrap());
            assert!(entry.is_file() && folders.iter().any(|f| entry.starts_with(f.folder.path())));
        }
        let first = folders[0].folder.path().to_owned();
        let [cache]: [PathBuf; 1] = caches().try_into().unwrap();
        drop(folders);
        assert!(!first.exists());
        assert!(cache.join("ready").is_file());
        assert_eq!(fs::metadata(&cache).unwrap().permissions().mode() & 0o777, 0o700);
        let _ = fs::remove_file(cache.join("reused"));
        let other = PluginStore::at(computer.data.join("store"));
        let clean = || {
            let old = std::time::SystemTime::now() - Duration::from_secs(8 * 86400);
            fs::File::open(&cache).unwrap().set_modified(old).unwrap();
            crate::design_systems::plugins::remove_stale(&other, Duration::from_secs(7 * 86400));
        };
        fs::write(computer.bin.join("npm.offline"), "").unwrap();
        let mut next = [server()];
        let pause = computer.bin.join("npm.wait");
        fs::write(&pause, "").unwrap();
        let during_install = async {
            while !cache.join("reused").exists() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            clean();
            fs::remove_file(pause).unwrap();
        };
        let install = prepare(&mut next, &project, &store, npx, &given, probe);
        let (fresh, cleaned) = tokio::join!(install, timeout(Duration::from_secs(5), during_install));
        cleaned.unwrap();
        assert!(fresh.len() == 1 && fresh[0].folder.path() != first);
        assert!(cache.join("reused").is_file());
        clean();
        assert!(cache.is_dir());
        let again = prepare(&mut [server()], &project, &store, npx, &given, probe).await;
        assert_eq!(again.len(), 1, "an open session must still reconnect offline");
        drop((fresh, again));
        clean();
        assert!(!cache.exists(), "unused downloads must be removed");

        // Upgrading offline still finds packages that predate per-version caches.
        let legacy = store.sessions().join("npm-cache");
        store.private_folder(&legacy).unwrap();
        fs::write(legacy.join("ready"), "").unwrap();
        let upgrade = prepare(&mut [server()], &project, &store, npx, &given, probe).await;
        assert_eq!(upgrade.len(), 1);
        assert!(legacy.join("reused").is_file());

        computer.program("node", &format!("echo '{}'", local.join("node").display()));
        let mut servers = [server()];
        assert!(prepare(&mut servers, &project, &store, npx, &given, probe).await.is_empty());
        assert!(matches!(server_json(&servers[0], npx, true, &given), Err(MissingInput::Install)));
    }

    #[tokio::test]
    async fn the_pinned_adapter_is_installed_once_in_the_data_of_the_app() {
        let computer = Computer::new("v24.1.0", INSTALLS);
        let installer = AdapterInstaller::default();
        assert_eq!(
            codex().state(&computer.data, &computer.probe()),
            AdapterInstall::Pending
        );
        // What an older version of Braid installed, and what an app that closed and another window left.
        let old = computer.data.join("adapters/codex-acp-1.0.0/node_modules");
        let (stale, recent) = (
            computer.data.join("adapters/.installing-old"),
            computer.data.join("adapters/.installing-new"),
        );
        for folder in [
            &old,
            &stale,
            &recent,
            &computer.data.join("adapters/claude-agent-acp-1.0.0"),
        ] {
            fs::create_dir_all(folder).unwrap();
        }
        let before = std::time::SystemTime::now() - 2 * STALE;
        fs::File::open(&stale)
            .unwrap()
            .set_modified(before)
            .unwrap();

        let config = chosen(AgentProvider::Codex);
        for _ in 0..2 {
            computer.ensure(&installer, &config).await.unwrap();
        }
        let calls = computer.calls();
        assert_eq!(calls.len(), 1, "{calls:?}");
        let (folder, args) = calls[0].split_once('|').unwrap();
        assert!(
            Path::new(folder).starts_with(computer.data.join(FOLDER)),
            "{folder}"
        );
        assert!(
            args.contains("--ignore-scripts")
                && args.ends_with("@agentclientprotocol/codex-acp@2.16.1"),
            "{args}"
        );
        assert_eq!(
            computer.adapters(),
            [
                ".installing-new",
                "claude-agent-acp-1.0.0",
                "codex-acp-2.16.1"
            ]
        );
        let (program, folder) = codex().installed(&computer.data).unwrap();
        assert!(program.starts_with(&folder) && folder.ends_with("codex-acp-2.16.1"));
        assert_eq!(
            codex().state(&computer.data, &computer.probe()),
            AdapterInstall::Done
        );
    }

    #[tokio::test]
    async fn only_an_agent_that_the_person_chose_and_that_misses_the_adapter_downloads() {
        let computer = Computer::new("v24.1.0", INSTALLS);
        let installer = AdapterInstaller::default();
        let mock = AcpHarnessConfig {
            use_mock_agent: true,
            ..chosen(AgentProvider::Codex)
        };
        // Of the person, or what the first start found. It may be gone.
        let program = AcpHarnessConfig {
            binary: "/gone/codex-acp".into(),
            ..chosen(AgentProvider::Codex)
        };
        let (devin, custom) = (chosen(AgentProvider::Devin), chosen(AgentProvider::Custom));
        for config in [mock, program, devin, custom] {
            computer.ensure(&installer, &config).await.unwrap();
        }
        computer.program("codex-acp", "");
        let config = AcpHarnessConfig {
            permission_mode: Some(PermissionMode::Edit),
            ..chosen(AgentProvider::Codex)
        };
        computer.ensure(&installer, &config).await.unwrap();
        assert!(computer.calls().is_empty() && !computer.data.exists());
    }

    #[tokio::test]
    async fn a_failure_says_why_leaves_nothing_and_can_be_tried_again() {
        let secret = "https://user:token@registry.private";
        let computer = Computer::new("v24.1.0", "");
        let installer = AdapterInstaller::default();
        let config = chosen(AgentProvider::Codex);
        for (code, why) in [
            ("ENOTFOUND", "Confira a rede"),
            ("ENOSPC", "espaço em disco"),
            ("E404", "(E404)"),
            ("EACCES", "EACCES"),
            ("private-registry", "não terminou"),
        ] {
            computer.npm(&format!(
                "mkdir node_modules; echo 'npm error code {code}\nnpm error {secret}' >&2; exit 1"
            ));
            let error = computer.ensure(&installer, &config).await.unwrap_err();
            assert!(
                error.starts_with("Não foi possível instalar o Codex.") && error.contains(why),
                "{error}"
            );
            assert!(!error.contains("private"), "{error}");
            assert!(computer.adapters().is_empty());
        }
        // npm ends well without the program of this system.
        computer.npm(&format!(
            "{INSTALLS}\nrm -r node_modules/@openai/codex-this"
        ));
        let error = computer.ensure(&installer, &config).await.unwrap_err();
        assert!(error.contains("para este sistema"), "{error}");
        assert!(computer.adapters().is_empty());

        computer.npm(INSTALLS);
        computer.ensure(&installer, &config).await.unwrap();
        assert_eq!(computer.adapters(), ["codex-acp-2.16.1"]);
    }

    #[tokio::test]
    async fn without_a_recent_node_the_message_says_what_to_install() {
        let installer = AdapterInstaller::default();
        for (node, says) in [("v18.20.1", "tem a versão 18"), ("; exit 1", "nodejs.org")] {
            let computer = Computer::new(node, INSTALLS);
            let error = computer
                .ensure(&installer, &chosen(AgentProvider::ClaudeCode))
                .await
                .unwrap_err();
            assert!(
                error.contains("O Claude Code precisa do Node.js 22") && error.contains(says),
                "{error}"
            );
            assert!(computer.calls().is_empty() && computer.adapters().is_empty());
        }
        let computer = Computer::new("v24.1.0", INSTALLS);
        fs::remove_file(computer.bin.join("npm")).unwrap();
        let probe = EnvProbe::with_dirs(vec![computer.bin.clone()]);
        assert_eq!(
            codex().state(&computer.data, &probe),
            AdapterInstall::NeedsNode
        );
        let config = chosen(AgentProvider::Codex);
        let done = installer
            .ensure_with(&config, &computer.data, &probe, LIMIT, || {})
            .await;
        assert!(done.unwrap_err().to_string().contains("nodejs.org"));
    }

    #[tokio::test]
    async fn a_cancelled_or_endless_install_stops_npm_and_leaves_nothing() {
        let computer = Arc::new(Computer::new("v24.1.0", ""));
        computer.npm("mkdir node_modules; sleep 60 & echo $! > ../../../bin/child; echo started > ../../../bin/started; wait");
        let config = chosen(AgentProvider::Codex);
        let ended = |computer: &Computer| {
            let child = fs::read_to_string(computer.bin.join("child")).unwrap();
            // SAFETY: signal 0 only asks whether the process exists.
            unsafe { libc_kill(child.trim().parse().unwrap(), 0) != 0 }
        };
        let installer = Arc::new(AdapterInstaller::default());
        let running = tokio::spawn({
            let (computer, installer, config) =
                (computer.clone(), installer.clone(), config.clone());
            async move { computer.ensure(&installer, &config).await }
        });
        while !computer.bin.join("started").exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        installer.cancel();
        assert_eq!(
            running.await.unwrap().unwrap_err(),
            "A instalação do Codex foi cancelada."
        );
        assert!(computer.adapters().is_empty());
        for _ in 0..200 {
            if ended(&computer) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(ended(&computer));

        let short = Duration::from_secs(1);
        let done = installer
            .ensure_with(&config, &computer.data, &computer.probe(), short, || {})
            .await;
        assert!(done.unwrap_err().to_string().contains("demorou demais"));
        assert!(computer.adapters().is_empty());

        // The app that closes waits, or npm and its folder would stay.
        fs::remove_file(computer.bin.join("started")).unwrap();
        let running = tokio::spawn({
            let (computer, installer) = (computer.clone(), installer.clone());
            async move { computer.ensure(&installer, &config).await }
        });
        while !computer.bin.join("started").exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        installer.stop().await;
        assert!(computer.adapters().is_empty());
        assert!(running.await.unwrap().is_err());
    }

    /// The types of the interface are written by hand.
    #[test]
    fn the_interface_receives_the_names_that_it_knows() {
        use crate::acp::{diagnostics::Diagnostic, protocol::AcpUiEvent, providers::DetectedAgent};
        let json = |value: Result<Value, serde_json::Error>| value.unwrap();
        for (event, name) in [
            (AcpUiEvent::InstallingAdapter, "installing_adapter"),
            (AcpUiEvent::AdapterInstalled, "adapter_installed"),
        ] {
            let event = json(serde_json::to_value(event));
            assert_eq!(event, serde_json::json!({ "eventType": name }));
        }
        for (install, name) in [
            (AdapterInstall::Done, "done"),
            (AdapterInstall::Pending, "pending"),
            (AdapterInstall::NeedsNode, "needs_node"),
        ] {
            let agent = json(serde_json::to_value(DetectedAgent {
                provider: AgentProvider::Codex,
                adapter_path: None,
                cli_path: None,
                install: Some(install),
            }));
            assert_eq!(agent["install"], name);
        }
        let report = json(serde_json::to_value(Diagnostic::default()));
        assert_eq!(report["needsInstall"], false);
    }

    extern "C" {
        #[link_name = "kill"]
        fn libc_kill(pid: i32, sig: i32) -> i32;
    }

    #[tokio::test]
    async fn both_areas_wait_for_the_same_install() {
        let computer = Computer::new("v24.1.0", &format!("sleep 0.3\n{INSTALLS}"));
        let (installer, config) = (AdapterInstaller::default(), chosen(AgentProvider::Codex));
        let (one, other) = tokio::join!(
            computer.ensure(&installer, &config),
            computer.ensure(&installer, &config)
        );
        assert_eq!((one, other), (Ok(()), Ok(())));
        assert_eq!(computer.calls().len(), 1);
    }
}
