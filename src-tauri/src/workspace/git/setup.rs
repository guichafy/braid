//! The state of Git in the open project, and "Iniciar Git".

use super::{changes, invalid, Git, Opened};
use crate::{
    error::{AppError, AppResult},
    fs_atomic::create_file,
    workspace::iteration::{blocking, root},
    ManagedAppState,
};
use serde::Serialize;
use std::{fs, path::Path};
use tauri::State;

/// Proposed when the project has no `.gitignore`.
const IGNORE: &str = "node_modules/\ndist/\nbuild/\ncoverage/\n.vite/\n*.tsbuildinfo\n.env\n.env.*\n!.env.example\n.braid/baselines/\n.DS_Store\n";
const SHOWN: usize = 200;

#[derive(Debug, Serialize)]
pub(crate) struct Identity {
    name: String,
    email: String,
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "status",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum ProjectGit {
    Missing {
        files: Vec<String>,
        total: usize,
        withheld: Vec<String>,
        lacks_ignore: bool,
        identity: Option<Identity>,
    },
    Inside {
        root: String,
    },
    Blocked {
        reason: String,
    },
    Ready {
        branch: Option<String>,
        identity: Option<Identity>,
    },
}

#[tauri::command]
pub(crate) async fn project_git(state: State<'_, ManagedAppState>) -> AppResult<ProjectGit> {
    let repo = root(&state)?;
    blocking(move || inspect(Git::discover(&repo))).await
}

#[tauri::command]
pub(crate) async fn init_project_git(
    name: Option<String>,
    email: Option<String>,
    ignore: bool,
    confirmed: bool,
    state: State<'_, ManagedAppState>,
) -> AppResult<ProjectGit> {
    let _turn = state.reserve_turn()?;
    let repo = root(&state)?;
    blocking(move || init(Git::discover(&repo), name, email, ignore, confirmed)).await
}

fn inspect(opened: AppResult<Opened>) -> AppResult<ProjectGit> {
    match opened {
        Ok(Opened::Root(git)) => state(&git),
        Ok(Opened::Inside(root)) => Ok(ProjectGit::Inside {
            root: root.to_string_lossy().into_owned(),
        }),
        // Without the English prefix of the error: the sentence goes to the screen as it is.
        Err(error) => Ok(ProjectGit::Blocked {
            reason: match error {
                AppError::InvalidInput(reason) => reason,
                other => other.to_string(),
            },
        }),
    }
}

fn init(
    opened: AppResult<Opened>,
    name: Option<String>,
    email: Option<String>,
    ignore: bool,
    confirmed: bool,
) -> AppResult<ProjectGit> {
    if !confirmed {
        return Err(invalid("Confirme antes de iniciar o Git neste projeto."));
    }
    let Opened::Root(git) = opened? else {
        return Err(invalid(
            "Esta pasta faz parte de outro repositório. O Git não pode ser iniciado aqui.",
        ));
    };
    match state(&git)? {
        ProjectGit::Missing {
            total,
            lacks_ignore,
            ..
        } => {
            if total == 0 {
                return Err(nothing());
            }
            create(&git, name, email, ignore && lacks_ignore)?;
        }
        ProjectGit::Ready { .. } => save_identity(&git, name, email)?,
        ProjectGit::Blocked { reason } => return Err(invalid(&reason)),
        ProjectGit::Inside { .. } => unreachable!("only `inspect` answers it"),
    }
    state(&git)
}

/// The state of a folder that is not part of another repository.
fn state(git: &Git) -> AppResult<ProjectGit> {
    // `None` without a repository.
    let (status, output) = git.execute(&["rev-parse", "--is-bare-repository"], b"", None)?;
    let bare = status.success().then(|| output.starts_with(b"true"));
    if let Some(reason) = blocker(git, bare)? {
        return Ok(ProjectGit::Blocked {
            reason: reason.into(),
        });
    }
    let identity = configured(git, "user.name")?
        .zip(configured(git, "user.email")?)
        .map(|(name, email)| Identity { name, email });
    let repository = bare.is_some();
    if repository
        && git
            .ask(&["rev-parse", "--verify", "--quiet", "HEAD"])?
            .is_some()
    {
        let branch = git
            .ask(&["symbolic-ref", "--quiet", "--short", "HEAD"])?
            .map(|name| String::from_utf8_lossy(&name).trim_end().to_owned());
        return Ok(ProjectGit::Ready { branch, identity });
    }
    let lacks_ignore = git.root.join(".gitignore").symlink_metadata().is_err();
    let (mut files, withheld) = first_commit(git, repository, lacks_ignore)?;
    let total = files.len();
    files.truncate(SHOWN);
    Ok(ProjectGit::Missing {
        files,
        total,
        withheld,
        lacks_ignore,
        identity,
    })
}

/// Why Braid does not use Git here.
fn blocker(git: &Git, bare: Option<bool>) -> AppResult<Option<&'static str>> {
    const SUBMODULES: &str = "Projetos com submódulos ainda não são aceitos pelo Braid.";
    match bare {
        Some(true) => {
            return Ok(Some(
                "Este repositório é do tipo bare, sem pasta de trabalho, e o Braid não o aceita.",
            ))
        }
        None if git.root.join(".git").symlink_metadata().is_ok() => {
            return Ok(Some(
                "O Git não conseguiu ler o repositório desta pasta. Confira a pasta .git.",
            ))
        }
        _ => {}
    }
    if git.root.join(".gitmodules").symlink_metadata().is_ok() {
        return Ok(Some(SUBMODULES));
    }
    if bare.is_none() {
        return Ok(None);
    }
    if git.has_submodules()? {
        return Ok(Some(SUBMODULES));
    }
    Ok(sparse(git)?.then_some(
        "Este repositório usa sparse checkout, que o Braid ainda não aceita. Desative com “git sparse-checkout disable”.",
    ))
}

fn sparse(git: &Git) -> AppResult<bool> {
    let option = git.ask(&["config", "--type=bool", "--get", "core.sparseCheckout"])?;
    if option.is_some_and(|value| value.starts_with(b"true")) {
        return Ok(true);
    }
    // A file skipped by hand, without patterns, is not a sparse checkout.
    Ok(git.git_path("info/sparse-checkout")?.is_file()
        && git
            .run(&["ls-files", "-t", "-z"])?
            .split(|byte| *byte == 0)
            .any(|entry| entry.starts_with(b"S ")))
}

fn configured(git: &Git, key: &str) -> AppResult<Option<String>> {
    Ok(git
        .ask(&["config", "--get", key])?
        .map(|value| String::from_utf8_lossy(&value).trim().to_owned())
        .filter(|value| !value.is_empty()))
}

/// The files the first commit takes, and those it leaves out, listed by an empty repository
/// elsewhere, so that nothing is written in the project.
fn first_commit(
    git: &Git,
    repository: bool,
    lacks_ignore: bool,
) -> AppResult<(Vec<String>, Vec<String>)> {
    let folder = tempfile::tempdir()?;
    let empty = folder.path().join("git");
    git.run(&["init", "--quiet", "--bare", "--template=", utf8(&empty)?])?;
    let mut exclude = Vec::new();
    if repository {
        match fs::read(git.git_path("info/exclude")?) {
            Ok(own) => exclude = own,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    if lacks_ignore {
        exclude.push(b'\n');
        exclude.extend(IGNORE.as_bytes());
    }
    fs::create_dir_all(empty.join("info"))?;
    fs::write(empty.join("info/exclude"), exclude)?;
    let output = git.run(&[
        &format!("--git-dir={}", utf8(&empty)?),
        // The project, where Git already runs.
        "--work-tree=.",
        "ls-files",
        "--others",
        "--exclude-standard",
        "-z",
    ])?;
    let (mut files, mut withheld) = (Vec::new(), Vec::new());
    for path in output.split(|byte| *byte == 0).filter(|p| !p.is_empty()) {
        let path = changes::utf8(path)?;
        // A folder with its own repository ends in `/` and stays out too.
        if path.ends_with('/') || changes::withheld(&git.root, path) {
            withheld.push(path.to_owned());
        } else {
            files.push(path.to_owned());
        }
    }
    Ok((files, withheld))
}

/// `git init`, the ignore file, the identity and the first commit, or none of them.
fn create(git: &Git, name: Option<String>, email: Option<String>, ignore: bool) -> AppResult<()> {
    let repository = git.root.join(".git");
    let existed = repository.symlink_metadata().is_ok();
    let ignore_file = git.root.join(".gitignore");
    let mut wrote = false;
    let result = (|| {
        if !existed {
            // No hooks or other files from the templates of the machine.
            git.run(&["init", "--quiet", "--template=", "--initial-branch=main"])?;
        }
        if ignore {
            create_file(&ignore_file, IGNORE.as_bytes())?;
            wrote = true;
        }
        save_identity(git, name, email)?;
        changes::commit(git, "Start project")?.ok_or_else(nothing)?;
        Ok(())
    })();
    if result.is_err() {
        // The first error matters more than a failure to clean up.
        if wrote {
            let _ = fs::remove_file(ignore_file);
        }
        if !existed {
            let _ = fs::remove_dir_all(repository);
        }
    }
    result
}

/// Saves in this repository what the person does not have configured yet.
fn save_identity(git: &Git, name: Option<String>, email: Option<String>) -> AppResult<()> {
    let mut missing = Vec::new();
    for (key, value) in [("user.name", name), ("user.email", email)] {
        if configured(git, key)?.is_some() {
            continue;
        }
        let value = value.unwrap_or_default().trim().to_owned();
        if value.is_empty()
            || value.chars().count() > 200
            || value.contains(|c: char| c.is_control() || matches!(c, '<' | '>'))
            || (key == "user.email" && !value.contains('@'))
        {
            return Err(invalid(
                "Informe o nome e o e-mail dos commits: uma linha cada, sem “<” ou “>”, com até 200 caracteres, e o e-mail com “@”.",
            ));
        }
        missing.push((key, value));
    }
    for (key, value) in missing {
        git.run(&["config", "--local", "--", key, &value])?;
    }
    Ok(())
}

fn nothing() -> AppError {
    invalid("Não há arquivos para o primeiro commit. A pasta está vazia ou só tem arquivos que ficam fora do Git.")
}

fn utf8(path: &Path) -> AppResult<&str> {
    path.to_str()
        .ok_or_else(|| invalid("O caminho da pasta está fora do padrão UTF-8."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::git::tests::{commit, Project};

    fn write(project: &Project, path: &str, text: &str) {
        let path = project.root.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    /// A project folder without Git, with one file.
    fn folder() -> Project {
        let project = Project::new();
        fs::remove_dir_all(project.root.join(".git")).unwrap();
        write(&project, "a", "x");
        project
    }

    fn discover(project: &Project, root: &Path) -> AppResult<Opened> {
        Git::discover_in(root, Some(project.home.clone().into()), None)
    }

    fn look(project: &Project) -> ProjectGit {
        inspect(discover(project, &project.root)).unwrap()
    }

    fn start(project: &Project, name: Option<&str>, email: Option<&str>) -> AppResult<ProjectGit> {
        init(
            discover(project, &project.root),
            name.map(str::to_owned),
            email.map(str::to_owned),
            true,
            true,
        )
    }

    fn reason(project: &Project) -> String {
        match look(project) {
            ProjectGit::Blocked { reason } => reason,
            other => panic!("{other:?}"),
        }
    }

    fn git(project: &Project, args: &[&str]) -> String {
        project.open().unwrap().text(args).unwrap()
    }

    fn global(project: &Project) -> Vec<u8> {
        fs::read(project.home.join(".gitconfig")).unwrap()
    }

    #[test]
    fn a_folder_without_git_lists_what_the_first_commit_takes() {
        let project = folder();
        for n in 0..250 {
            write(&project, &format!("src/{n}"), "x");
        }
        for path in ["node_modules/x/index.js", ".env", ".env.local", "site.pem"] {
            write(&project, path, "x");
        }
        write(&project, ".env.example", "x");
        let ProjectGit::Missing {
            files,
            total,
            withheld,
            lacks_ignore,
            identity,
        } = look(&project)
        else {
            panic!("not missing")
        };
        // `a`, `.env.example` and `src/`.
        assert_eq!((total, files.len()), (252, 200));
        assert!(files.iter().all(|file| !file.starts_with("node_modules")));
        assert_eq!(withheld, ["site.pem"]);
        assert!(lacks_ignore);
        assert_eq!(identity.unwrap().name, "Ada");
        assert!(!project.root.join(".git").exists());
        assert!(!project.root.join(".gitignore").exists());
    }

    #[test]
    fn a_subfolder_names_the_root_of_its_repository() {
        let project = Project::new();
        write(&project, "app/a", "x");
        let app = project.root.join("app");
        let ProjectGit::Inside { root } = inspect(discover(&project, &app)).unwrap() else {
            panic!("not inside")
        };
        assert_eq!(Path::new(&root).canonicalize().unwrap(), project.root);
        let error = init(discover(&project, &app), None, None, true, true).unwrap_err();
        assert!(error.to_string().contains("outro repositório"));
        assert!(!app.join(".git").exists());
    }

    #[test]
    fn git_that_is_missing_or_a_repository_with_submodules_is_blocked() {
        let project = folder();
        // No program inside the project folder counts, and every program is inside `/`.
        #[cfg(unix)]
        {
            let ProjectGit::Blocked { reason } =
                inspect(discover(&project, Path::new("/"))).unwrap()
            else {
                panic!("not blocked")
            };
            assert!(reason.starts_with("Não encontrei o Git"), "{reason}");
        }
        write(&project, ".gitmodules", "");
        assert!(reason(&project).contains("submódulos"));
        assert!(start(&project, None, None).is_err());
        assert!(!project.root.join(".git").exists());

        let project = Project::new();
        write(&project, "a", "x");
        let opened = project.open().unwrap();
        commit(&opened, "first");
        let head = opened.text(&["rev-parse", "HEAD"]).unwrap();
        opened
            .run(&[
                "update-index",
                "--add",
                "--cacheinfo",
                &format!("160000,{head},sub"),
            ])
            .unwrap();
        assert!(reason(&project).contains("submódulos"));
    }

    #[test]
    fn sparse_bare_unreadable_and_unsafe_repositories_are_blocked() {
        let project = Project::new();
        write(&project, "a", "x");
        write(&project, "out/b", "x");
        let opened = project.open().unwrap();
        commit(&opened, "first");
        opened
            .run(&["sparse-checkout", "set", "--no-cone", "/*", "!/out/"])
            .unwrap();
        assert!(reason(&project).contains("sparse"));
        // The patterns still hide the file when the option is gone.
        opened
            .run(&["config", "--worktree", "core.sparseCheckout", "false"])
            .unwrap();
        assert!(reason(&project).contains("sparse"));

        let project = folder();
        let opened = project.open().unwrap();
        opened.run(&["init", "--quiet", "--bare"]).unwrap();
        assert!(reason(&project).contains("bare"));

        let project = folder();
        fs::create_dir(project.root.join(".git")).unwrap();
        assert!(reason(&project).contains("ler o repositório"));

        let project = Project::new();
        project.configure("[filter \"x\"]\n\tclean = run-me");
        let reason = reason(&project);
        assert!(reason.contains("filter.x.clean") && !reason.starts_with("Invalid"));
        assert!(start(&project, None, None).is_err());
    }

    #[test]
    fn init_creates_main_and_one_commit_without_a_global_change() {
        let project = folder();
        write(&project, ".env", "secret");
        write(&project, "site.pem", "secret");
        let before = global(&project);
        let denied = init(discover(&project, &project.root), None, None, true, false);
        assert!(denied.is_err() && !project.root.join(".git").exists());
        let state = start(&project, Some("Other"), None).unwrap();
        assert!(
            matches!(&state, ProjectGit::Ready { branch: Some(branch), .. } if branch == "main"),
            "{state:?}"
        );
        assert_eq!(global(&project), before);
        assert_eq!(
            git(&project, &["log", "--format=%an %s"]),
            "Ada Start project"
        );
        assert_eq!(git(&project, &["ls-files"]), ".gitignore\na");
        assert_eq!(
            fs::read_to_string(project.root.join(".gitignore")).unwrap(),
            IGNORE
        );
        assert!(!project.root.join(".git/hooks").exists());
    }

    #[test]
    fn identity_is_saved_only_in_this_repository() {
        let project = folder();
        fs::write(project.home.join(".gitconfig"), "").unwrap();
        let long = "a".repeat(201);
        for (name, email) in [
            (None, Some("a@b")),
            (Some("Bo"), None),
            (Some(" "), Some("a@b")),
            (Some("Bo\nX"), Some("a@b")),
            (Some("Bo <x>"), Some("a@b")),
            (Some(long.as_str()), Some("a@b")),
            (Some("Bo"), Some("ab")),
        ] {
            assert!(start(&project, name, email).is_err(), "{name:?} {email:?}");
            assert!(!project.root.join(".git").exists());
        }
        let ProjectGit::Ready { identity, .. } =
            start(&project, Some("-Bo"), Some("bo@example.com")).unwrap()
        else {
            panic!("not ready")
        };
        assert_eq!(identity.unwrap().name, "-Bo");
        assert_eq!(
            git(&project, &["config", "--local", "user.email"]),
            "bo@example.com"
        );
        assert_eq!(global(&project), b"");
    }

    #[test]
    fn a_repository_without_commits_gets_its_first_one() {
        let project = Project::new();
        git(&project, &["symbolic-ref", "HEAD", "refs/heads/trunk"]);
        fs::write(project.root.join(".git/info/exclude"), "mine\n").unwrap();
        write(&project, "a", "x");
        write(&project, "mine", "x");
        let ProjectGit::Missing { files, .. } = look(&project) else {
            panic!("not missing")
        };
        assert_eq!(files, ["a"]);
        start(&project, None, None).unwrap();
        assert_eq!(git(&project, &["symbolic-ref", "--short", "HEAD"]), "trunk");
        assert_eq!(git(&project, &["log", "--format=%s"]), "Start project");
    }

    #[test]
    fn a_ready_repository_only_gets_the_identity() {
        let project = Project::new();
        write(&project, "a", "x");
        commit(&project.open().unwrap(), "first");
        fs::write(project.home.join(".gitconfig"), "").unwrap();
        write(&project, "b", "x");
        assert!(matches!(
            look(&project),
            ProjectGit::Ready { identity: None, .. }
        ));
        assert!(start(&project, None, None).is_err());
        start(&project, Some("Bo"), Some("bo@example.com")).unwrap();
        assert_eq!(git(&project, &["config", "--local", "user.name"]), "Bo");
        assert_eq!(git(&project, &["log", "--format=%s"]), "first");
        assert!(!project.root.join(".gitignore").exists());
    }

    #[test]
    fn an_existing_ignore_file_is_not_changed() {
        let project = folder();
        write(&project, ".gitignore", "a\n");
        write(&project, "node_modules/x", "x");
        let ProjectGit::Missing {
            files,
            lacks_ignore,
            ..
        } = look(&project)
        else {
            panic!("not missing")
        };
        assert!(!lacks_ignore);
        assert_eq!(files, [".gitignore", "node_modules/x"]);
        start(&project, None, None).unwrap();
        assert_eq!(
            fs::read_to_string(project.root.join(".gitignore")).unwrap(),
            "a\n"
        );
    }

    #[test]
    fn a_failure_removes_only_what_was_created() {
        let project = folder();
        // Refused after `git init` and the ignore file.
        fs::write(project.home.join(".gitconfig"), "").unwrap();
        assert!(start(&project, None, None).is_err());
        assert!(!project.root.join(".git").exists());
        assert!(!project.root.join(".gitignore").exists());
        assert_eq!(fs::read_to_string(project.root.join("a")).unwrap(), "x");

        let project = Project::new();
        write(&project, "a", "x");
        write(&project, ".gitignore", "mine\n");
        fs::write(project.home.join(".gitconfig"), "").unwrap();
        assert!(start(&project, None, None).is_err());
        assert!(project.root.join(".git").is_dir());
        assert!(project.root.join(".gitignore").is_file());
    }

    #[test]
    fn a_folder_with_nothing_to_commit_gets_no_repository() {
        for path in [None, Some("site.pem")] {
            let project = folder();
            fs::remove_file(project.root.join("a")).unwrap();
            if let Some(path) = path {
                write(&project, path, "x");
            }
            let error = start(&project, None, None).unwrap_err().to_string();
            assert!(error.contains("primeiro commit"), "{error}");
            assert!(!project.root.join(".git").exists());
            assert!(!project.root.join(".gitignore").exists());
        }
    }
}
