//! The account of the person. The GitHub CLI keeps the login, and is asked for the token each time.

use super::api::{Api, Refusal};
use super::{Repo, Token};
#[cfg(windows)]
use crate::dev_server::runner::without_console;
use crate::dev_server::runner::{
    binary_names, candidate_bin_dirs, find_outside_repo, path_outside_repo, ProcessGroup,
};
use crate::error::{AppError, AppResult};
use crate::ManagedAppState;
use reqwest::Method;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tauri::State;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

const WAIT: Duration = Duration::from_secs(10);
/// Much longer than the wait: `gh` can be renewing the login, and the person loses it if that is interrupted.
const LIMIT: Duration = Duration::from_secs(5 * 60);
const MAX_ANSWER: u64 = 4096;

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Account {
    /// There is no `gh` in this computer.
    Missing,
    SignedOut,
    Ready {
        user: String,
    },
}

/// What the GitHub CLI says. Only GitHub knows whether the token is still good.
enum Login {
    Missing,
    SignedOut,
    Ready(Token),
}

impl Login {
    fn token(self) -> AppResult<Token> {
        let why = match self {
            Self::Ready(token) => return Ok(token),
            Self::Missing => "Não encontrei o GitHub CLI. Instale-o por https://cli.github.com e tente de novo.",
            Self::SignedOut => "O GitHub CLI não está conectado a uma conta. Use gh auth login no terminal e tente de novo. Se já entrou, atualize o GitHub CLI.",
        };
        Err(AppError::GitHub(why.to_owned()))
    }
}

/// Read from the GitHub CLI each time. `project`: a `gh` inside it is never run.
pub(crate) async fn token(project: &Path) -> AppResult<Token> {
    login(&candidate_bin_dirs(), Some(project), WAIT, LIMIT)
        .await?
        .token()
}

#[tauri::command]
pub(crate) async fn github_account(state: State<'_, ManagedAppState>) -> AppResult<Account> {
    let project = state.workspace.lock().project().map(Path::to_path_buf);
    match login(&candidate_bin_dirs(), project.as_deref(), WAIT, LIMIT).await? {
        Login::Missing => Ok(Account::Missing),
        Login::SignedOut => Ok(Account::SignedOut),
        Login::Ready(token) => signed_in(&Api::new(token)?).await,
    }
}

/// Runs the `gh` of one of `dirs`. After `wait` it goes on by itself, up to `limit`.
async fn login(
    dirs: &[PathBuf],
    project: Option<&Path>,
    wait: Duration,
    limit: Duration,
) -> AppResult<Login> {
    let no_answer = || {
        AppError::GitHub("O GitHub CLI não respondeu. Confira se gh auth status funciona no terminal e tente de novo.".to_owned())
    };
    // `gh` can be a shim of a version manager, which obeys the folder where it starts.
    let folder = tempfile::tempdir()?;
    let project = project.unwrap_or(folder.path());
    let project = project
        .canonicalize()
        .unwrap_or_else(|_| project.to_owned());
    let Some(gh) = find_outside_repo(&binary_names("gh"), dirs, &project) else {
        return Ok(Login::Missing);
    };
    let mut cmd = Command::new(gh);
    // The rest of the environment stays, because `gh` needs it to open its keyring.
    cmd.args(["auth", "token", "--hostname", "github.com"])
        .current_dir(folder.path())
        .env("PATH", path_outside_repo(dirs, &project))
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);
    #[cfg(windows)]
    without_console(cmd.as_std_mut());
    let mut child = cmd.spawn().map_err(|_| no_answer())?;
    let stdout = child.stdout.take().ok_or_else(no_answer)?;
    let asked = tokio::spawn(async move {
        let _folder = folder;
        let mut group = ProcessGroup(child.id());
        let mut answer = Vec::new();
        let ended = tokio::time::timeout(limit, async {
            stdout.take(MAX_ANSWER).read_to_end(&mut answer).await?;
            child.wait().await
        });
        let status = ended.await.ok()?.ok()?;
        group.0 = None;
        let is_whole = (answer.len() as u64) < MAX_ANSWER;
        let token = Token::new(String::from_utf8_lossy(&answer).into_owned())
            .filter(|_| status.success() && is_whole);
        Some(token.map_or(Login::SignedOut, Login::Ready))
    });
    match tokio::time::timeout(wait, asked).await {
        Ok(Ok(Some(login))) => Ok(login),
        _ => Err(no_answer()),
    }
}

async fn signed_in(api: &Api) -> AppResult<Account> {
    match user(api).await {
        Err(Refusal::SignIn) => Ok(Account::SignedOut),
        user => Ok(Account::Ready { user: user? }),
    }
}

/// The login of the account.
pub(super) async fn user(api: &Api) -> Result<String, Refusal> {
    let answer = api.rest(Method::GET, "user", None).await?;
    let login = answer["login"].as_str().unwrap_or_default();
    // Only a name that can own a repository. `parse` also takes a whole address, which is not one.
    let repo = Repo::parse(&format!("{login}/x")).filter(|repo| repo.owner == login);
    Ok(repo.ok_or(Refusal::Rejected(String::new()))?.owner)
}

#[cfg(all(test, unix))]
mod tests {
    use super::super::api::tests::serve;
    use super::*;
    use axum::routing::get;
    use axum::{http::StatusCode, Json, Router};
    use serde_json::{json, Value};
    use std::fs;
    use std::os::unix::fs::{symlink, PermissionsExt};

    /// A `gh` that runs `script`, in a new folder. The script only has what is built in the shell.
    fn fake(folder: PathBuf, script: &str) -> PathBuf {
        fs::create_dir_all(&folder).unwrap();
        // Written here, it could be busy: a program that another test starts has it open for a moment too.
        let write = r#"printf '#!/bin/sh\n%s\n' "$1" > gh && /bin/chmod 755 gh"#;
        let status = std::process::Command::new("/bin/sh")
            .args(["-c", write, "sh", script])
            .current_dir(&folder)
            .status();
        assert!(status.unwrap().success());
        folder
    }

    async fn ask(dirs: &[PathBuf], project: &Path) -> Login {
        let limit = Duration::from_secs(20);
        login(dirs, Some(project), limit, limit).await.unwrap()
    }

    /// Whether `done` comes true without much delay.
    async fn soon(done: impl Fn() -> bool) -> bool {
        for _ in 0..400 {
            if done() {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        false
    }

    fn alive(pid: &str) -> bool {
        let mut kill = std::process::Command::new("/bin/kill");
        let asked = kill.args(["-0", pid]).stderr(Stdio::null()).status();
        asked.unwrap().success()
    }

    fn refusal(login: Login) -> String {
        login.token().err().expect("an error").to_string()
    }

    #[tokio::test]
    async fn the_token_of_the_cli_is_read_and_not_kept() {
        let temp = tempfile::tempdir().unwrap();
        let script = r#"[ "$* $GH_PROMPT_DISABLED$GH_NO_UPDATE_NOTIFIER" = 'auth token --hostname github.com 11' ] || exit 1
            [ -n "$HOME" ] && ! read -r _ || exit 1
            pwd > "$0.folder"
            read -r login < "$0.login" && echo "$login""#;
        let bin = fake(temp.path().join("bin"), script);
        for token in ["gho_first", "gho_second"] {
            fs::write(bin.join("gh.login"), format!("{token}\n")).unwrap();
            let found = ask(&[bin.clone()], temp.path().join("project").as_path()).await;
            assert_eq!(found.token().unwrap().as_str(), token);
            let folder = fs::read_to_string(bin.join("gh.folder")).unwrap();
            assert!(!Path::new(folder.trim()).exists(), "{folder}");
        }
    }

    #[tokio::test]
    async fn a_cli_without_a_login_is_signed_out() {
        let temp = tempfile::tempdir().unwrap();
        for script in [
            "exit 1",
            "echo gho_old; exit 1",
            "exit 0",
            "echo not a token",
            // Longer than any token, in one word.
            "printf %05000d 0",
        ] {
            let bin = fake(temp.path().join("bin"), script);
            let found = ask(&[bin], &temp.path().join("project")).await;
            assert!(matches!(found, Login::SignedOut), "{script}");
            let text = refusal(found);
            assert!(text.contains("gh auth login"), "{text}");
            assert!(text.contains("atualize o GitHub CLI"), "{text}");
        }
    }

    #[tokio::test]
    async fn a_computer_without_the_cli_says_so() {
        let temp = tempfile::tempdir().unwrap();
        let dirs = [temp.path().to_owned(), temp.path().join("none")];
        let found = ask(&dirs, &temp.path().join("project")).await;
        assert!(matches!(found, Login::Missing));
        assert!(refusal(found).contains("https://cli.github.com"));
    }

    #[tokio::test]
    async fn a_gh_inside_the_project_is_never_run() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path();
        let inside = fake(base.join("project/bin"), "echo inside");
        let links = base.join("links");
        fs::create_dir(&links).unwrap();
        symlink(inside.join("gh"), links.join("gh")).unwrap();
        // The project can be open through a link too.
        let project = base.join("linked");
        symlink(base.join("project"), &project).unwrap();
        let mut dirs = vec![inside, project.join("bin"), links];
        assert!(matches!(ask(&dirs, &project).await, Login::Missing));

        let script = r#"case "$PATH" in */project/bin*|*/linked/*) echo inside;; */outside) echo outside;; esac"#;
        dirs.push(fake(base.join("outside"), script));
        let token = ask(&dirs, &project).await.token().unwrap();
        assert_eq!(token.as_str(), "outside");
    }

    #[tokio::test]
    async fn a_slow_gh_is_left_to_finish() {
        let temp = tempfile::tempdir().unwrap();
        // Its folder is still there too.
        let script = r#"while [ ! -e "$0.go" ]; do /bin/sleep 0.05; done
            [ -d "$PWD" ] && : > "$0.done""#;
        let bin = fake(temp.path().join("bin"), script);
        let (wait, limit) = (Duration::from_millis(50), Duration::from_secs(60));
        let found = login(&[bin.clone()], None, wait, limit).await;
        let error = found.err().expect("an error").to_string();
        assert!(error.contains("não respondeu"), "{error}");
        fs::write(bin.join("gh.go"), "").unwrap();
        assert!(soon(|| bin.join("gh.done").exists()).await);
    }

    #[tokio::test]
    async fn a_gh_that_hangs_is_stopped() {
        let temp = tempfile::tempdir().unwrap();
        // The second one has nothing more to say, and stays.
        for start in ["", "exec >&-"] {
            let script = format!("{start}\n/bin/sleep 60 & echo $$ $! > \"$0.pids\"; wait");
            let bin = fake(temp.path().join(format!("bin{}", start.len())), &script);
            let (wait, limit) = (Duration::from_millis(50), Duration::from_secs(60));
            assert!(login(&[bin.clone()], None, wait, limit).await.is_err());
            let pids = || fs::read_to_string(bin.join("gh.pids")).unwrap_or_default();
            assert!(soon(|| pids().ends_with('\n')).await, "{start}");

            tokio::time::pause();
            tokio::time::advance(limit).await;
            tokio::time::resume();
            let gone = || !pids().split_whitespace().any(alive);
            assert!(soon(gone).await, "{start}");
        }
    }

    #[tokio::test]
    async fn a_gh_that_does_not_start_is_not_signed_out() {
        let temp = tempfile::tempdir().unwrap();
        let bin = fake(temp.path().join("bin"), "echo gho_login");
        fs::set_permissions(bin.join("gh"), fs::Permissions::from_mode(0o644)).unwrap();
        let found = login(&[bin], None, LIMIT, LIMIT).await;
        let error = found.err().expect("an error").to_string();
        assert!(error.contains("não respondeu"), "{error}");
    }

    #[tokio::test]
    async fn the_error_of_the_cli_is_not_shown() {
        let temp = tempfile::tempdir().unwrap();
        let project = temp.path().join("project");
        let bin = fake(temp.path().join("bin"), "echo gho_secret >&2; exit 1");
        let text = refusal(ask(&[bin], &project).await);
        assert!(!text.contains("gho_secret"), "{text}");
        // Nor in the terminal where Braid started.
        let script = "[ /dev/fd/2 -ef /dev/null ] && echo thrown_away";
        let bin = fake(temp.path().join("bin"), script);
        let token = ask(&[bin], &project).await.token().unwrap();
        assert_eq!(token.as_str(), "thrown_away");
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn the_account_has_the_name_that_github_gives() {
        let user = |status: StatusCode, body: Value| async move {
            let answer = move || async move { (status, Json(body)) };
            let api = serve(Router::new().route("/user", get(answer))).await;
            signed_in(&api).await
        };
        for name in ["my-name", "octo_corp"] {
            let found = user(StatusCode::OK, json!({ "login": name, "id": 1 })).await;
            let shown = json!({ "kind": "ready", "user": name });
            assert_eq!(json!(found.unwrap()), shown);
        }
        let found = user(StatusCode::UNAUTHORIZED, json!({ "message": "Bad" })).await;
        assert_eq!(json!(found.unwrap()), json!({ "kind": "signedOut" }));
        assert_eq!(json!(Account::Missing), json!({ "kind": "missing" }));

        for login in [json!("a/b"), json!("https://github.com/a"), json!(5)] {
            let found = user(StatusCode::OK, json!({ "login": login })).await;
            assert!(found.is_err(), "{login}: {found:?}");
        }
        let limited = user(StatusCode::FORBIDDEN, json!({ "message": "Not now" })).await;
        assert!(limited.unwrap_err().to_string().contains("Not now"));
    }
}
