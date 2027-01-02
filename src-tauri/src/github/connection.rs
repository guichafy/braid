//! The repository of a project on GitHub: what would go, the connection and the first sending.

use super::api::{Api, Refusal};
use super::{account, Repo};
use crate::acp::config_store::{data_file_path, write_private_atomic};
use crate::error::{AppError, AppResult};
use crate::workspace::git::network::{Pushed, Remote};
use crate::workspace::git::{changes, setup, Git};
use crate::workspace::iteration::blocking;
use crate::workspace::iteration::experiment::{base, no_experiment};
use crate::workspace::task::{commands::project, start::slug};
use crate::ManagedAppState;
use chrono::{DateTime, Utc};
use parking_lot::Mutex;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use tauri::State;

const FILE: &str = "github-v1.json";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Connection {
    /// Canonical root. The file has it as the key.
    #[serde(skip)]
    pub project: PathBuf,
    pub repo: Repo,
    /// The account that connected it.
    pub user: String,
    /// Name of the remote in the repository, `origin` when Braid adds it.
    pub remote: String,
    /// The main branch, there and here.
    pub branch: String,
    pub public: bool,
    /// When both main branches were the same. `None`: one of them has commits that the other does not.
    pub sent_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConnectOffer {
    remotes: Vec<(String, Repo)>,
    /// For a new repository.
    name: String,
    /// The only branch that goes.
    branch: String,
    commits: usize,
    /// Files of the history that Braid never commits. They go with it.
    withheld_in_history: Vec<String>,
    revision: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Target {
    Create { name: String, public: bool },
    Existing(String),
}

/// What an operation with GitHub needs.
// The base and the sending of a task will read it.
#[allow(dead_code)]
pub(crate) struct Open {
    pub connection: Connection,
    pub api: Api,
}

/// What the offer shows and the sending uses.
struct Seen {
    branch: String,
    commit: String,
    remotes: Vec<(String, Repo)>,
    revision: String,
}

/// A repository where the account can send.
struct Found {
    repo: Repo,
    /// Its main branch. An empty one has a name too.
    branch: String,
    public: bool,
    /// It should be new, and was already there.
    taken: bool,
}

type Saved = BTreeMap<PathBuf, Connection>;

#[tauri::command]
pub(crate) async fn github_connection(
    state: State<'_, ManagedAppState>,
) -> AppResult<Option<Connection>> {
    let project = project(&state)?;
    blocking(move || connection_of(&project)).await
}

#[tauri::command]
pub(crate) async fn github_connect_offer(
    state: State<'_, ManagedAppState>,
) -> AppResult<ConnectOffer> {
    let project = project(&state)?;
    blocking(move || {
        no_experiment(&base()?, &project)?;
        offer(&Git::open(&project)?)
    })
    .await
}

/// `user`: the account that the person saw.
#[tauri::command]
pub(crate) async fn connect_github(
    user: String,
    target: Target,
    revision: String,
    state: State<'_, ManagedAppState>,
) -> AppResult<Connection> {
    let project = project(&state)?;
    let (file, git, seen) = blocking(move || {
        no_experiment(&base()?, &project)?;
        let file = data_file_path(FILE)?;
        let git = Git::open(&project)?;
        let seen = ready(&git, &file, &revision)?;
        Ok((file, git, seen))
    })
    .await?;
    let api = Api::new(account::token(git.root()).await?)?;
    connect_in(file, git, api, user, target, seen, Repo::address).await
}

/// Only forgets: the repository and the remote stay.
#[tauri::command]
pub(crate) async fn disconnect_github(state: State<'_, ManagedAppState>) -> AppResult<()> {
    let project = project(&state)?;
    blocking(move || {
        no_experiment(&base()?, &project)?;
        forget(&data_file_path(FILE)?, &project)
    })
    .await
}

pub(crate) fn connection_of(project: &Path) -> AppResult<Option<Connection>> {
    find(&data_file_path(FILE)?, project)
}

/// Before each operation with GitHub. Without a connection, nothing runs and nothing is asked.
// The base and the sending of a task will call it.
#[allow(dead_code)]
pub(crate) async fn open(project: &Path) -> AppResult<Option<Open>> {
    let Some(connection) = connection_of(project)? else {
        return Ok(None);
    };
    let api = Api::new(account::token(&connection.project).await?)?;
    check_account(&api, &connection.user).await?;
    Ok(Some(Open { connection, api }))
}

fn find(file: &Path, project: &Path) -> AppResult<Option<Connection>> {
    let found = load(file)?.remove_entry(&canonical(project));
    Ok(found.map(|(project, found)| Connection { project, ..found }))
}

fn forget(file: &Path, project: &Path) -> AppResult<()> {
    change(file, |saved| drop(saved.remove(&canonical(project))))
}

fn canonical(project: &Path) -> PathBuf {
    project.canonicalize().unwrap_or_else(|_| project.into())
}

fn load(file: &Path) -> AppResult<Saved> {
    let bytes = match fs::read(file) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Saved::new()),
        bytes => bytes?,
    };
    // Never as an empty one, which the next connection would save over it.
    serde_json::from_slice(&bytes).map_err(|_| {
        refused(&format!("Não foi possível ler as ligações com o GitHub. O arquivo {FILE}, na pasta de dados do Braid, está danificado. Apague-o e conecte os projetos de novo."))
    })
}

fn change(file: &Path, edit: impl FnOnce(&mut Saved)) -> AppResult<()> {
    static LOCK: Mutex<()> = Mutex::new(());
    let _lock = LOCK.lock();
    let mut saved = load(file)?;
    edit(&mut saved);
    write_private_atomic(file, &serde_json::to_vec_pretty(&saved)?)
}

fn offer(git: &Git) -> AppResult<ConnectOffer> {
    let seen = look(git)?;
    let folder = git.root().file_name().unwrap_or_default();
    let count = ["--no-replace-objects", "rev-list", "--count", &seen.commit];
    let commits = git.text(&count)?.parse();
    Ok(ConnectOffer {
        name: name_for(&folder.to_string_lossy()),
        commits: commits.map_err(|_| refused("Não foi possível contar os commits."))?,
        withheld_in_history: changes::withheld_in_history(git, &seen.commit)?,
        remotes: seen.remotes,
        branch: seen.branch,
        revision: seen.revision,
    })
}

fn look(git: &Git) -> AppResult<Seen> {
    let (folder, head) = setup::task_base(git)?;
    if git.text(&["rev-parse", "--is-shallow-repository"])? == "true" {
        return Err(refused("Esta pasta só tem uma parte do histórico do projeto. Use git fetch --unshallow no terminal e tente de novo."));
    }
    let (branch, commit) = match tip(git, "main")? {
        Some(main) => ("main".to_owned(), main),
        None => (folder, head),
    };
    let remotes = remotes(git)?;
    let revision = serde_json::to_string(&(&branch, &commit, &remotes))?;
    Ok(Seen {
        branch,
        commit,
        remotes,
        revision,
    })
}

/// What was offered, if it did not change, and if the connection can be saved.
fn ready(git: &Git, file: &Path, revision: &str) -> AppResult<Seen> {
    load(file)?;
    let seen = look(git)?;
    if seen.revision != revision {
        return Err(refused(
            "O projeto mudou depois que você conferiu. Revise e conecte de novo.",
        ));
    }
    Ok(seen)
}

/// The commit of a branch of the project.
fn tip(git: &Git, branch: &str) -> AppResult<Option<String>> {
    let reference = format!("refs/heads/{branch}");
    let found = git.ask(&["rev-parse", "--verify", "--quiet", &reference])?;
    Ok(found.map(|id| String::from_utf8_lossy(&id).trim_end().to_owned()))
}

/// The remotes that are on GitHub.
fn remotes(git: &Git) -> AppResult<Vec<(String, Repo)>> {
    let urls = git.ask(&["config", "-z", "--get-regexp", r"^remote\..*\.url$"])?;
    let urls = urls.unwrap_or_default();
    let urls = String::from_utf8_lossy(&urls);
    let found = urls.split('\0').filter_map(|entry| {
        let (key, url) = entry.split_once('\n')?;
        let name = key.strip_prefix("remote.")?.strip_suffix(".url")?;
        // `owner/name` alone is a folder of the computer.
        let repo = Repo::parse(url).filter(|_| url.contains(':'))?;
        Some((name.to_owned(), repo))
    });
    Ok(found.collect())
}

/// The name of a new repository for a project of this folder.
fn name_for(folder: &str) -> String {
    if named("a", folder).is_some() {
        return folder.to_owned();
    }
    let name = slug(folder);
    if name.is_empty() {
        return "projeto".to_owned();
    }
    name
}

/// `None`: GitHub does not take the name as it is.
fn named(owner: &str, name: &str) -> Option<Repo> {
    Repo::parse(&format!("{owner}/{name}")).filter(|repo| repo.name == name)
}

/// `address` is where Git finds a repository.
async fn connect_in(
    file: PathBuf,
    git: Git,
    api: Api,
    user: String,
    target: Target,
    seen: Seen,
    address: impl FnOnce(&Repo) -> String + Send + 'static,
) -> AppResult<Connection> {
    check_account(&api, &user).await?;
    let found = choose(&api, &user, target).await?;
    blocking(move || {
        let remote = Remote {
            address: address(&found.repo),
            token: api.token(),
        };
        let connection = join(&git, &remote, user, found, seen)?;
        change(&file, |saved| {
            saved.insert(connection.project.clone(), connection.clone());
        })?;
        Ok(connection)
    })
    .await
}

/// The GitHub CLI can have moved to another account.
async fn check_account(api: &Api, user: &str) -> AppResult<()> {
    let now = account::user(api).await?;
    if now.eq_ignore_ascii_case(user) {
        return Ok(());
    }
    Err(refused(&format!("O GitHub CLI está na conta {now}, e este projeto usa a conta {user}. Use gh auth switch no terminal e tente de novo.")))
}

/// Creates or finds the repository. Nothing is sent to it yet.
async fn choose(api: &Api, user: &str, target: Target) -> AppResult<Found> {
    let found = match target {
        Target::Existing(text) => {
            let repo = Repo::parse(text.trim()).ok_or_else(|| {
                refused("Informe o repositório como dono/nome, ou com o endereço dele no GitHub.")
            })?;
            let answer = api.rest(Method::GET, &repo.path(), None).await?;
            if answer["permissions"]["push"] != true {
                return Err(refused("Sua conta do GitHub não pode enviar para este repositório. Peça acesso de escrita a quem cuida dele, ou escolha outro."));
            }
            read(&answer, false)?
        }
        Target::Create { name, public } => {
            let repo = named(user, &name).ok_or_else(|| {
                refused("O GitHub não aceita este nome de repositório. Use só letras sem acento, números, ponto, hífen e sublinhado.")
            })?;
            let body = json!({ "name": name, "private": !public, "auto_init": false });
            let found = match api.rest(Method::POST, "user/repos", Some(body)).await {
                Ok(answer) => read(&answer, false)?,
                // An earlier try can have created it, or this one, without the answer.
                Err(refusal @ (Refusal::Offline | Refusal::Rejected(_))) => {
                    let answer = api.rest(Method::GET, &repo.path(), None).await;
                    read(&answer.map_err(|_| refusal)?, true)?
                }
                Err(refusal) => return Err(refusal.into()),
            };
            if found.public != public {
                return Err(not_ours(&found.repo));
            }
            found
        }
    };
    Ok(found)
}

/// What GitHub says of a repository, if it can receive.
fn read(answer: &Value, taken: bool) -> AppResult<Found> {
    let found = || {
        Some(Found {
            repo: Repo::parse(answer["full_name"].as_str()?)?,
            branch: answer["default_branch"].as_str()?.to_owned(),
            public: !answer["private"].as_bool()?,
            taken,
        })
    };
    let found = found().ok_or(Refusal::Rejected(String::new()))?;
    if answer["archived"] == true {
        return Err(refused(
            "Este repositório está arquivado no GitHub e não recebe envios. Escolha outro.",
        ));
    }
    Ok(found)
}

/// Puts the main branches together. The remote comes last, so that a failure leaves the offer as it was.
fn join(
    git: &Git,
    remote: &Remote,
    user: String,
    found: Found,
    seen: Seen,
) -> AppResult<Connection> {
    let path = found.repo.path();
    let is_it = |(_, repo): &&(String, Repo)| repo.path().eq_ignore_ascii_case(&path);
    let known = seen.remotes.iter().find(is_it).map(|(name, _)| name);
    let name = known.cloned().map_or_else(|| new_remote(git), Ok)?;
    let into = |branch: &str| format!("refs/remotes/{name}/{branch}");
    let there = git.fetch(remote, &found.branch, &into(&found.branch))?;
    let sent = send(git, remote, &found, &seen, there).inspect_err(|_| {
        if known.is_none() {
            let _ = git.run(&["update-ref", "--no-deref", "-d", &into(&found.branch)]);
        }
    });
    let (branch, same) = sent?;
    if let Some(commit) = &same {
        git.run(&["update-ref", "--no-deref", &into(&branch), commit])?;
    }
    if known.is_none() {
        git.run(&["remote", "add", &name, &found.repo.address()])?;
    }
    Ok(Connection {
        project: git.root().to_owned(),
        repo: found.repo,
        user,
        remote: name,
        branch,
        public: found.public,
        sent_at: same.map(|_| Utc::now()),
    })
}

/// Sends the main branch when it only adds commits to the one there. Gives its name, and the commit where both
/// are, if they are the same now.
fn send(
    git: &Git,
    remote: &Remote,
    found: &Found,
    seen: &Seen,
    there: Option<String>,
) -> AppResult<(String, Option<String>)> {
    let has = |commit: &str, older: &str| -> AppResult<bool> {
        let args = ["--no-replace-objects", "merge-base", "--is-ancestor"];
        Ok(git.ask(&[&args[..], &[older, commit]].concat())?.is_some())
    };
    // Without it, the repository is empty.
    if let Some(there) = there {
        let branch = found.branch.clone();
        let is_offered = branch == seen.branch;
        let other = if is_offered { None } else { tip(git, &branch)? };
        let here = other.as_ref().unwrap_or(&seen.commit);
        if found.taken && !has(&there, &seen.commit)? {
            return Err(not_ours(&found.repo));
        }
        let common = ["--no-replace-objects", "merge-base", here, &there];
        if git.ask(&common)?.is_none() {
            return Err(refused("Este repositório não tem nenhum commit em comum com o projeto. Nada foi enviado. Escolha outro repositório ou crie um novo."));
        }
        if there == *here {
            return Ok((branch, Some(there)));
        }
        // The person did not see what is in a branch that was not in the offer.
        if !is_offered || !has(here, &there)? {
            return Ok((branch, None));
        }
    }
    match git.push(remote, &seen.commit, &seen.branch)? {
        Pushed::Done => Ok((seen.branch.clone(), Some(seen.commit.clone()))),
        Pushed::Behind => Err(refused(
            "O repositório recebeu outros commits agora. Nada foi sobrescrito. Tente de novo.",
        )),
        Pushed::Refused(why) => Err(refused(&format!(
            "O GitHub recusou o envio da branch {}. {why}",
            seen.branch
        ))),
    }
}

/// A name for the remote that no other has.
fn new_remote(git: &Git) -> AppResult<String> {
    let taken = git.text(&["remote"])?;
    let is_free = |name: &String| !taken.lines().any(|line| line.eq_ignore_ascii_case(name));
    let first = ["origin", "github"].map(str::to_owned).into_iter();
    let mut names = first.chain((2..).map(|at| format!("github-{at}")));
    Ok(names.find(is_free).unwrap_or_default())
}

fn not_ours(repo: &Repo) -> AppError {
    let name = String::from(repo.clone());
    refused(&format!("Sua conta já tem um repositório {name}. Escolha outro nome, ou conecte o projeto a ele como repositório existente."))
}

fn refused(message: &str) -> AppError {
    AppError::GitHub(message.to_owned())
}

#[cfg(all(test, unix))]
mod tests {
    use super::super::api::tests::serve;
    use super::super::Token;
    use super::*;
    use crate::workspace::git::tests::{commit, Project};
    use axum::body::to_bytes;
    use axum::extract::Request;
    use axum::http::StatusCode;
    use axum::{Json, Router};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    /// A GitHub for the account `ada`, with the repositories in a folder.
    #[derive(Clone)]
    struct Hub {
        git: Git,
        folder: PathBuf,
        repos: Arc<Mutex<Vec<Value>>>,
        /// What each request to create asked.
        asked: Arc<Mutex<Vec<Value>>>,
        /// It creates, and the answer does not arrive.
        loses: Arc<AtomicBool>,
    }

    impl Hub {
        fn add(&self, name: &str, private: bool) -> Value {
            let path = self.folder.join(format!("{name}.git"));
            let path = path.to_str().unwrap();
            let args = ["init", "--quiet", "--bare", "--initial-branch=main", path];
            self.git.run(&args).unwrap();
            let repo = json!({
                "full_name": name, "default_branch": "main", "private": private, "archived": false,
                "permissions": { "push": true },
            });
            self.repos.lock().push(repo.clone());
            repo
        }

        fn change(&self, edit: impl FnOnce(&mut Value)) {
            edit(self.repos.lock().last_mut().unwrap());
        }

        fn found(&self, name: &str) -> Option<Value> {
            let repos = self.repos.lock();
            let is_it = |repo: &&Value| {
                let full = repo["full_name"].as_str().unwrap();
                full.eq_ignore_ascii_case(name)
            };
            repos.iter().find(is_it).cloned()
        }

        async fn answer(self, request: Request) -> (StatusCode, Json<Value>) {
            let (head, body) = request.into_parts();
            if head.uri.path() == "/user" {
                return (StatusCode::OK, Json(json!({ "login": "ada" })));
            }
            if head.method == Method::POST {
                assert_eq!(head.uri.path(), "/user/repos");
                let body = to_bytes(body, usize::MAX).await.unwrap();
                let body: Value = serde_json::from_slice(&body).unwrap();
                let name = format!("ada/{}", body["name"].as_str().unwrap());
                let private = body["private"].as_bool().unwrap();
                self.asked.lock().push(body);
                if self.found(&name).is_some() {
                    let why = json!({ "message": "name already exists on this account" });
                    return (StatusCode::UNPROCESSABLE_ENTITY, Json(why));
                }
                let mut repo = self.add(&name, private);
                // GitHub does not promise it, and the repository is of the account.
                repo["permissions"].take();
                if self.loses.load(Ordering::Relaxed) {
                    return (StatusCode::BAD_GATEWAY, Json(Value::Null));
                }
                return (StatusCode::CREATED, Json(repo));
            }
            let name = head.uri.path().strip_prefix("/repos/").unwrap();
            match self.found(name) {
                Some(repo) if repo["moved"] == true => {
                    (StatusCode::MOVED_PERMANENTLY, Json(Value::Null))
                }
                Some(repo) => (StatusCode::OK, Json(repo)),
                None => (StatusCode::NOT_FOUND, Json(Value::Null)),
            }
        }
    }

    /// A project with one commit in `main`, and the GitHub of the person.
    struct World {
        project: Project,
        hub: Hub,
        file: PathBuf,
    }

    impl World {
        fn new() -> Self {
            let project = Project::new();
            fs::write(project.root.join("a"), "a\n").unwrap();
            let git = project.open().unwrap();
            commit(&git, "first");
            git.run(&["branch", "-M", "main"]).unwrap();
            let hub = Hub {
                git,
                folder: project.home.join("hub"),
                repos: Arc::default(),
                asked: Arc::default(),
                loses: Arc::default(),
            };
            let file = project.home.join("data").join(FILE);
            Self { project, hub, file }
        }

        fn git(&self) -> Git {
            self.project.open().unwrap()
        }

        fn commit(&self, text: &str) -> String {
            fs::write(self.project.root.join("a"), text).unwrap();
            commit(&self.git(), text);
            self.git().head().unwrap()
        }

        fn server(&self, name: &str) -> Git {
            let path = self.hub.folder.join(format!("{name}.git"));
            self.project.open_at(&path).unwrap()
        }

        /// Sends by hand, as the person could have done before.
        fn send(&self, name: &str, commit: &str, branch: &str) {
            let token = Token::new("gho_ada".to_owned()).unwrap();
            let address = format!("file://{}/{name}.git", self.hub.folder.display());
            let remote = Remote {
                address,
                token: &token,
            };
            let pushed = self.git().push(&remote, commit, branch);
            assert_eq!(pushed.unwrap(), Pushed::Done);
        }

        async fn connect(&self, target: Target) -> AppResult<Connection> {
            self.connect_as("ada", target, self.hub.folder.clone())
                .await
        }

        async fn connect_as(
            &self,
            user: &str,
            target: Target,
            folder: PathBuf,
        ) -> AppResult<Connection> {
            let git = self.git();
            let revision = look(&git)?.revision;
            let seen = ready(&git, &self.file, &revision)?;
            let hub = self.hub.clone();
            let answer = move |request: Request| hub.clone().answer(request);
            let api = serve(Router::new().fallback(answer)).await;
            let address = move |repo: &Repo| {
                format!(
                    "file://{}/{}.git",
                    folder.display(),
                    repo.path().replace("repos/", "")
                )
            };
            connect_in(
                self.file.clone(),
                git,
                api,
                user.to_owned(),
                target,
                seen,
                address,
            )
            .await
        }

        async fn refusal(&self, target: Target) -> String {
            self.connect(target).await.unwrap_err().to_string()
        }

        /// No connection, no remote and no reference of one.
        fn assert_untouched(&self) {
            assert!(find(&self.file, &self.project.root).unwrap().is_none());
            let git = self.git();
            assert_eq!(git.text(&["remote"]).unwrap(), "");
            assert_eq!(git.text(&["for-each-ref", "refs/remotes"]).unwrap(), "");
        }
    }

    fn private(name: &str) -> Target {
        Target::Create {
            name: name.to_owned(),
            public: false,
        }
    }

    fn existing(name: &str) -> Target {
        Target::Existing(name.to_owned())
    }

    /// A new commit in `main` of the server.
    fn theirs(server: &Git, parent: Option<&str>) -> String {
        let tree = server.text(&["mktree"]).unwrap();
        let mut args = vec!["commit-tree", &tree, "-m", "theirs"];
        args.extend(parent.into_iter().flat_map(|parent| ["-p", parent]));
        let commit = server.text(&args).unwrap();
        server
            .run(&["update-ref", "refs/heads/main", &commit])
            .unwrap();
        commit
    }

    #[test]
    fn the_offer_counts_what_goes_and_names_the_withheld_files() {
        let world = World::new();
        let git = world.git();
        let write = |path: &str, text: &str| {
            let path = world.project.root.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        };
        write(".env", "KEY=1\n");
        write("app/.npmrc", "//x/:_authToken=abc\n");
        write("web/.npmrc", "save-exact=true\n");
        write(".env.example", "KEY=\n");
        commit(&git, "secrets");
        git.run(&["rm", "--quiet", ".env"]).unwrap();
        write("app/.npmrc", "save-exact=true\n");
        commit(&git, "clean");
        // In no other commit of the merge.
        git.run(&["checkout", "--quiet", "-b", "side", "HEAD~1"])
            .unwrap();
        write("b", "b");
        commit(&git, "side");
        git.run(&["checkout", "--quiet", "main"]).unwrap();
        git.run(&["merge", "--quiet", "--no-ff", "--no-commit", "side"])
            .err();
        write("key.pem", "key");
        commit(&git, "merge");
        let found = offer(&git).unwrap();
        assert_eq!(
            (found.name.as_str(), found.branch.as_str()),
            ("project", "main")
        );
        assert_eq!(found.commits, 5);
        assert_eq!(found.withheld_in_history, [".env", "app/.npmrc", "key.pem"]);
        assert_eq!(found.remotes, []);

        // The replacement does not go, and what it hides does.
        let alone = git.text(&["commit-tree", "HEAD^{tree}", "-m", "alone"]);
        git.run(&["replace", "HEAD", &alone.unwrap()]).unwrap();
        assert_eq!(offer(&git).unwrap().commits, 5);
        git.run(&["replace", "-d", "HEAD"]).unwrap();

        // What is only in another branch does not go.
        git.run(&["checkout", "--quiet", "-b", "other"]).unwrap();
        write("other.key", "key");
        commit(&git, "other");
        for (name, url) in [
            ("origin", "git@github.com:ada/Site.git"),
            ("lab", "https://gitlab.com/ada/site.git"),
            // A folder of the computer.
            ("backup", "ada/site"),
        ] {
            git.run(&["remote", "add", name, url]).unwrap();
        }
        let found = offer(&git).unwrap();
        assert_eq!((found.branch.as_str(), found.commits), ("main", 5));
        assert!(!found.withheld_in_history.contains(&"other.key".to_owned()));
        let shown = json!(found);
        assert_eq!(shown["remotes"], json!([["origin", "ada/Site"]]));
        assert_eq!(shown["withheldInHistory"][0], ".env");

        git.run(&["branch", "-D", "main"]).unwrap();
        let found = offer(&git).unwrap();
        assert_eq!((found.branch.as_str(), found.commits), ("other", 6));
    }

    #[test]
    fn the_name_offered_is_one_that_github_takes() {
        for (folder, name) in [
            ("My.app_1", "My.app_1"),
            ("Loja do João", "loja-do-joao"),
            ("-x", "x"),
            ("x.git", "x-git"),
            ("🎉", "projeto"),
        ] {
            assert_eq!(name_for(folder), name);
            assert!(Repo::parse(&format!("a/{name}")).is_some(), "{name}");
        }
    }

    #[test]
    fn a_project_that_cannot_start_a_task_says_what_is_missing() {
        let project = Project::new();
        let refusal = |project: &Project| {
            let found = project.open().and_then(|git| offer(&git));
            found.err().expect("an error").to_string()
        };
        assert!(refusal(&project).contains("Inicie o Git"));
        fs::remove_dir_all(project.root.join(".git")).unwrap();
        assert!(refusal(&project).contains("Inicie o Git"));

        // The rest of the history would not be in the offer.
        let world = World::new();
        let head = world.commit("second");
        fs::write(world.project.root.join(".git/shallow"), head).unwrap();
        assert!(refusal(&world.project).contains("--unshallow"));
    }

    #[test]
    fn what_changed_after_the_offer_stops_before_a_request() {
        let world = World::new();
        let git = world.git();
        let ready = |revision: &str| ready(&git, &world.file, revision).map(drop);
        let revision = offer(&git).unwrap().revision;
        ready(&revision).unwrap();
        let remote = "https://github.com/ada/site";
        git.run(&["remote", "add", "origin", remote]).unwrap();
        let error = ready(&revision).unwrap_err().to_string();
        assert!(error.contains("mudou depois que você conferiu"), "{error}");
        let revision = offer(&git).unwrap().revision;
        ready(&revision).unwrap();
        world.commit("second");
        assert!(ready(&revision).is_err());
    }

    #[test]
    fn a_damaged_file_is_an_error_and_stays() {
        let world = World::new();
        fs::create_dir_all(world.file.parent().unwrap()).unwrap();
        for text in ["{", "[]", r#"{ "/a": { "repo": "a/../b" } }"#, ""] {
            fs::write(&world.file, text).unwrap();
            let git = world.git();
            let revision = offer(&git).unwrap().revision;
            for error in [
                find(&world.file, &world.project.root).unwrap_err(),
                forget(&world.file, &world.project.root).unwrap_err(),
                // Before something is made that could not be saved.
                ready(&git, &world.file, &revision).err().unwrap(),
            ] {
                assert!(error.to_string().contains(FILE), "{error}");
            }
            assert_eq!(fs::read_to_string(&world.file).unwrap(), text);
        }
    }

    #[test]
    fn a_target_comes_as_the_screen_sends_it() {
        let read = |target: Value| serde_json::from_value::<Target>(target).unwrap();
        let new = read(json!({ "create": { "name": "site", "public": true } }));
        assert!(matches!(new, Target::Create { name, public: true } if name == "site"));
        let other = read(json!({ "existing": "ada/site" }));
        assert!(matches!(other, Target::Existing(name) if name == "ada/site"));
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn a_new_repository_is_private_unless_asked() {
        for public in [false, true] {
            let world = World::new();
            let name = "site".to_owned();
            let made = world.connect(Target::Create { name, public }).await;
            assert_eq!(made.unwrap().public, public);
            let asked = json!({ "name": "site", "private": !public, "auto_init": false });
            assert_eq!(*world.hub.asked.lock(), [asked]);
        }
        let world = World::new();
        for name in ["", "a b", "a/b", "..", "x.git", "-x", "ação"] {
            let error = world.refusal(private(name)).await;
            assert!(error.contains("nome"), "{name}: {error}");
        }
        assert!(world.hub.asked.lock().is_empty());
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn the_first_send_makes_the_branch_there_and_notes_the_date() {
        let world = World::new();
        let head = world.commit("second");
        // Only the branch of the offer goes, also from another one.
        let git = world.git();
        git.run(&["checkout", "--quiet", "-b", "other"]).unwrap();
        world.commit("other");
        let made = world.connect(private("site")).await.unwrap();
        let server = world.server("ada/site");
        let refs = ["for-each-ref", "--format=%(objectname) %(refname)"];
        let sent = format!("{head} refs/heads/main");
        assert_eq!(server.text(&refs).unwrap(), sent);
        assert_eq!(tip(&git, "main").unwrap(), Some(head.clone()));
        let noted = git.text(&["rev-parse", "refs/remotes/origin/main"]);
        assert_eq!(noted.unwrap(), head);
        let url = git.text(&["config", "--get", "remote.origin.url"]);
        assert_eq!(url.unwrap(), "https://github.com/ada/site.git");

        let age = Utc::now() - made.sent_at.expect("a date");
        assert!((0..60).contains(&age.num_seconds()), "{age}");
        assert_eq!(made.project, world.project.root);
        let shown = json!(made);
        let whole = json!({
            "repo": "ada/site", "user": "ada", "remote": "origin", "branch": "main",
            "public": false, "sentAt": made.sent_at,
        });
        assert_eq!(shown, whole);
        let saved = find(&world.file, &world.project.root).unwrap().unwrap();
        assert_eq!(saved.project, world.project.root);
        assert_eq!(json!(saved), whole);
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn a_repository_without_a_common_commit_is_refused() {
        let world = World::new();
        world.hub.add("ada/site", true);
        let server = world.server("ada/site");
        let first = theirs(&server, None);
        let error = world.refusal(existing("ada/site")).await;
        assert!(error.contains("nenhum commit em comum"), "{error}");
        assert_eq!(tip(&server, "main").unwrap(), Some(first));
        world.assert_untouched();
        // Also when no branch here has the name of the one there.
        world.git().run(&["branch", "-M", "other"]).unwrap();
        let error = world.refusal(existing("ada/site")).await;
        assert!(error.contains("nenhum commit em comum"), "{error}");
        world.assert_untouched();
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn a_repository_that_is_ahead_connects_and_says_so() {
        for diverged in [false, true] {
            let world = World::new();
            world.hub.add("ada/site", true);
            let server = world.server("ada/site");
            let first = world.git().head().unwrap();
            world.send("ada/site", &first, "main");
            let ahead = theirs(&server, Some(&first));
            if diverged {
                world.commit("mine");
            }
            let made = world.connect(existing("ada/site")).await.unwrap();
            assert_eq!(made.sent_at, None, "{diverged}");
            assert_eq!(tip(&server, "main").unwrap(), Some(ahead.clone()));
            let git = world.git();
            let noted = git.text(&["rev-parse", "refs/remotes/origin/main"]);
            assert_eq!(noted.unwrap(), ahead);
            assert!(find(&world.file, &world.project.root).unwrap().is_some());
        }
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn a_repository_that_is_behind_gets_the_new_commits() {
        let world = World::new();
        world.hub.add("ada/Site", false);
        let first = world.git().head().unwrap();
        world.send("ada/Site", &first, "main");
        let second = world.commit("second");
        // The second time there is nothing to send.
        for text in ["ada/site", " https://github.com/ada/site.git\n"] {
            let made = world.connect(existing(text)).await.unwrap();
            assert!(made.sent_at.is_some() && made.public);
            assert_eq!(json!(made.repo), "ada/Site");
            let server = world.server("ada/Site");
            assert_eq!(tip(&server, "main").unwrap().as_ref(), Some(&second));
        }
        assert_eq!(world.git().text(&["remote"]).unwrap(), "origin");
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn a_failure_after_creating_connects_to_it_the_second_time() {
        let world = World::new();
        let nowhere = world.project.home.join("nowhere");
        let first = world.connect_as("ada", private("site"), nowhere).await;
        let error = first.unwrap_err().to_string();
        assert!(error.contains("Confira a conexão"), "{error}");
        world.assert_untouched();
        let made = world.connect(private("site")).await.unwrap();
        assert!(made.sent_at.is_some());
        // The app closed after sending, and before saving.
        forget(&world.file, &world.project.root).unwrap();
        world.connect(private("site")).await.unwrap();
        assert_eq!(world.hub.repos.lock().len(), 1);

        // The answer did not arrive.
        let world = World::new();
        world.hub.loses.store(true, Ordering::Relaxed);
        world.connect(private("site")).await.unwrap();
        assert_eq!(world.hub.asked.lock().len(), 1);
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn a_repository_of_the_same_name_that_is_not_ours_is_not_taken() {
        for (is_private, commits) in [(false, 0), (true, 1), (true, 2)] {
            let world = World::new();
            world.hub.add("ada/site", is_private);
            let server = world.server("ada/site");
            let first = world.git().head().unwrap();
            match commits {
                0 => {}
                1 => drop(theirs(&server, None)),
                // A start of the same history can be any older project.
                _ => world.send("ada/site", &first, "main"),
            }
            world.commit("second");
            let before = tip(&server, "main").unwrap();
            let error = world.refusal(private("site")).await;
            assert!(error.contains("já tem um repositório"), "{error}");
            assert_eq!(tip(&server, "main").unwrap(), before);
            world.assert_untouched();
        }
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn a_repository_that_cannot_receive_is_refused() {
        let world = World::new();
        world.hub.add("team/site", true);
        for (key, value, says) in [
            ("archived", json!(true), "arquivado"),
            ("permissions", json!({ "push": false }), "não pode enviar"),
            ("permissions", Value::Null, "não pode enviar"),
            ("private", Value::Null, "não completou"),
            ("moved", json!(true), "mudou de nome ou de dono"),
        ] {
            let before = world.hub.found("team/site").unwrap();
            world.hub.change(|repo| repo[key] = value);
            let error = world.refusal(existing("team/site")).await;
            assert!(error.contains(says), "{key}: {error}");
            world.hub.change(|repo| *repo = before);
        }
        let error = world.refusal(existing("https://gitlab.com/a/b")).await;
        assert!(error.contains("dono/nome"), "{error}");
        let error = world.refusal(existing("team/other")).await;
        assert!(error.contains("não encontrou"), "{error}");
        assert_eq!(tip(&world.server("team/site"), "main").unwrap(), None);
        world.assert_untouched();
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn a_branch_that_was_not_in_the_offer_is_not_sent() {
        for has_it in [true, false] {
            let world = World::new();
            world.hub.add("ada/site", true);
            let develop = json!("develop");
            world.hub.change(|repo| repo["default_branch"] = develop);
            let git = world.git();
            let first = git.head().unwrap();
            world.send("ada/site", &first, "develop");
            if has_it {
                git.run(&["checkout", "--quiet", "-b", "develop"]).unwrap();
                world.commit("not shown");
                git.run(&["checkout", "--quiet", "main"]).unwrap();
            }
            world.commit("shown");
            let made = world.connect(existing("ada/site")).await.unwrap();
            assert_eq!((made.branch.as_str(), made.sent_at), ("develop", None));
            let server = world.server("ada/site");
            assert_eq!(tip(&server, "develop").unwrap(), Some(first));
            assert_eq!(tip(&server, "main").unwrap(), None);

            if has_it {
                // Sent by hand, it is the same here and there.
                let mine = tip(&git, "develop").unwrap().unwrap();
                world.send("ada/site", &mine, "develop");
                let made = world.connect(existing("ada/site")).await.unwrap();
                assert!(made.sent_at.is_some());
            }
        }
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn an_empty_repository_gets_the_branch_of_the_offer() {
        let world = World::new();
        world.hub.add("ada/site", true);
        world.git().run(&["branch", "-M", "master"]).unwrap();
        let made = world.connect(existing("ada/site")).await.unwrap();
        assert_eq!(made.branch, "master");
        let head = world.git().head().unwrap();
        let server = world.server("ada/site");
        assert_eq!(tip(&server, "master").unwrap(), Some(head));
        assert_eq!(tip(&server, "main").unwrap(), None);
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn a_remote_of_the_person_keeps_its_name_and_address() {
        let ours = "ssh://git@github.com/ADA/Site.git";
        let lab = "https://gitlab.com/ada/site.git";
        let other = "https://github.com/ada/other.git";
        for (remotes, name) in [
            (vec![("origin", lab), ("up", ours)], "up"),
            (vec![("origin", lab)], "github"),
            (vec![("Origin", other), ("github", lab)], "github-2"),
        ] {
            let world = World::new();
            world.hub.add("ada/site", true);
            let git = world.git();
            for (name, url) in &remotes {
                git.run(&["remote", "add", name, url]).unwrap();
            }
            let made = world.connect(existing("ada/site")).await.unwrap();
            assert_eq!(made.remote, name);
            for (name, url) in remotes {
                let found = git.text(&["config", "--get-all", &format!("remote.{name}.url")]);
                assert_eq!(found.unwrap(), url);
            }
            let noted = format!("refs/remotes/{name}/main");
            let noted = git.text(&["rev-parse", &noted]).unwrap();
            assert_eq!(noted, git.head().unwrap());
        }
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn a_refused_send_saves_nothing() {
        let world = World::new();
        world.hub.add("ada/site", true);
        let server = world.server("ada/site");
        let first = world.git().head().unwrap();
        world.send("ada/site", &first, "main");
        world.commit("second");
        let closed = ["config", "receive.hideRefs", "refs/heads/main"];
        server.run(&closed).unwrap();
        let offered = look(&world.git()).unwrap().revision;
        let error = world.refusal(existing("ada/site")).await;
        assert!(error.contains("recusou o envio"), "{error}");
        assert!(error.contains("hidden ref"), "{error}");
        world.assert_untouched();
        // The same offer is good for the next try.
        assert_eq!(look(&world.git()).unwrap().revision, offered);
        server.run(&["config", "--unset", closed[1]]).unwrap();
        world.connect(existing("ada/site")).await.unwrap();
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn commits_that_arrive_during_the_sending_stay() {
        let world = World::new();
        world.hub.add("ada/site", true);
        let server = world.server("ada/site");
        let arrived = theirs(&server, None);
        // Nobody could see them before.
        let hidden = ["config", "uploadpack.hideRefs", "refs/heads/main"];
        server.run(&hidden).unwrap();
        let error = world.refusal(existing("ada/site")).await;
        assert!(error.contains("Nada foi sobrescrito"), "{error}");
        assert_eq!(tip(&server, "main").unwrap(), Some(arrived));
        world.assert_untouched();
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn another_account_of_the_cli_is_told_before_sending() {
        let user = || async { Json(json!({ "login": "ben" })) };
        let api = serve(Router::new().fallback(user)).await;
        check_account(&api, "BEN").await.unwrap();
        let error = check_account(&api, "ada").await.unwrap_err().to_string();
        for text in ["ben", "ada", "gh auth switch"] {
            assert!(error.contains(text), "{error}");
        }

        // Nor is a repository created in an account that the person did not see.
        let world = World::new();
        let folder = world.hub.folder.clone();
        let made = world.connect_as("ben", private("site"), folder).await;
        assert!(made.unwrap_err().to_string().contains("gh auth switch"));
        assert!(world.hub.asked.lock().is_empty());
        world.assert_untouched();
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn a_moved_project_has_no_connection() {
        let world = World::new();
        world.connect(private("site")).await.unwrap();
        let root = &world.project.root;
        let link = root.with_file_name("link");
        std::os::unix::fs::symlink(root, &link).unwrap();
        assert!(find(&world.file, &link).unwrap().is_some());

        let moved = root.with_file_name("moved");
        fs::rename(root, &moved).unwrap();
        assert!(find(&world.file, &moved).unwrap().is_none());
        fs::rename(&moved, root).unwrap();
        // The one that leaves takes no other with it.
        forget(&world.file, &world.project.home).unwrap();
        assert!(find(&world.file, root).unwrap().is_some());
        forget(&world.file, &link).unwrap();
        assert!(find(&world.file, root).unwrap().is_none());
        assert_eq!(world.git().text(&["remote"]).unwrap(), "origin");
    }
}
