//! The state of Git in the open project, and "Iniciar Git".

use super::{changes, invalid, Git, Opened};
use crate::{
    error::{AppError, AppResult},
    fs_atomic::{create_file, replace_file},
    workspace::iteration::{blocking, root},
    ManagedAppState,
};
use serde::Serialize;
use std::{fs, path::Path, time::SystemTime};
use tauri::State;

/// Proposed when the project has no `.gitignore`.
const IGNORE: &str = "node_modules/\ndist/\nbuild/\ncoverage/\n.vite/\n*.tsbuildinfo\n.env\n.env.*\n!.env.example\n.braid/baselines/\n.DS_Store\n";
const SHOWN: usize = 200;
const INSIDE: &str = "Esta pasta faz parte de outro repositório. O Git não pode ser iniciado aqui.";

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
    confirmed: bool,
    state: State<'_, ManagedAppState>,
) -> AppResult<ProjectGit> {
    let _turn = state.reserve_turn()?;
    let repo = root(&state)?;
    blocking(move || init(Git::discover(&repo), name, email, confirmed)).await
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
    confirmed: bool,
) -> AppResult<ProjectGit> {
    if !confirmed {
        return Err(invalid("Confirme antes de iniciar o Git neste projeto."));
    }
    let Opened::Root(git) = opened? else {
        return Err(invalid(INSIDE));
    };
    match state(&git)? {
        ProjectGit::Missing {
            files,
            lacks_ignore,
            ..
        } => {
            // The proposed `.gitignore` alone is nothing to commit.
            if files
                .iter()
                .all(|file| lacks_ignore && file == ".gitignore")
            {
                return Err(nothing());
            }
            create(&git, name, email, lacks_ignore)?;
        }
        ProjectGit::Ready { .. } => save_identity(&git, name, email)?,
        ProjectGit::Blocked { reason } => return Err(invalid(&reason)),
        ProjectGit::Inside { .. } => return Err(invalid(INSIDE)),
    }
    state(&git)
}

/// Why the Git of the computer is not enough. `None` also for a version that cannot be read.
fn too_old(version: &str) -> Option<String> {
    let number = version
        .strip_prefix("git version ")?
        .split_whitespace()
        .next()?;
    let mut parts = number.split('.').map(str::parse::<u32>);
    let (Some(Ok(major)), Some(Ok(minor))) = (parts.next(), parts.next()) else {
        return None;
    };
    // `merge-tree --write-tree`, which updating a task needs.
    ((major, minor) < (2, 38)).then(|| {
        format!(
            "O Braid precisa do Git 2.38 ou mais novo, e este computador tem o {number}. Atualize o Git."
        )
    })
}

/// The state of a folder that is not part of another repository.
fn state(git: &Git) -> AppResult<ProjectGit> {
    if let Some(reason) = too_old(&git.text(&["--version"])?) {
        return Ok(ProjectGit::Blocked { reason });
    }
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
    // An orphan branch: a "first" commit would start a second history.
    if repository && !git.run(&["rev-list", "-n", "1", "--all"])?.is_empty() {
        return Ok(ProjectGit::Blocked {
            reason: "A branch atual não tem commits, mas o repositório já tem histórico. Volte para uma branch com commits para usar o Git pelo Braid.".into(),
        });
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

/// The branch and the commit that a task starts from, or why it cannot start.
pub(crate) fn task_base(git: &Git) -> AppResult<(String, String)> {
    let (branch, identity) = match state(git)? {
        ProjectGit::Ready { branch, identity } => (branch, identity),
        ProjectGit::Blocked { reason } => return Err(invalid(&reason)),
        _ => {
            return Err(invalid(
                "O projeto ainda não tem um commit. Inicie o Git antes de começar a tarefa.",
            ))
        }
    };
    if half_done(git)? {
        return Err(invalid(
            "Há uma operação do Git pela metade na pasta. Termine ou cancele antes de começar.",
        ));
    }
    let branch = branch.ok_or_else(|| {
        invalid(
            "A pasta não está em uma branch (HEAD solto). Entre em uma branch antes de começar.",
        )
    })?;
    if identity.is_none() {
        return Err(invalid(
            "Faltam o nome e o e-mail do Git. Configure os dois antes de começar a tarefa.",
        ));
    }
    // A ref is a file: with `braid`, no `braid/…` can exist.
    let taken = ["rev-parse", "--verify", "--quiet", "refs/heads/braid"];
    if git.ask(&taken)?.is_some() {
        return Err(invalid(
            "O repositório já tem uma branch chamada “braid”, que impede as branches das tarefas. Renomeie-a e comece de novo.",
        ));
    }
    Ok((branch, git.text(&["rev-parse", "HEAD"])?))
}

/// Whether a merge, a rebase, a cherry-pick or a revert waits for its end in the folder.
pub(crate) fn half_done(git: &Git) -> AppResult<bool> {
    let mut found = !git.run(&["ls-files", "-u", "-z"])?.is_empty();
    for name in [
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "rebase-merge",
        "rebase-apply",
    ] {
        found |= git.git_path(name)?.symlink_metadata().is_ok();
    }
    Ok(found)
}

/// Why Braid does not use Git here.
fn blocker(git: &Git, bare: Option<bool>) -> AppResult<Option<&'static str>> {
    const SUBMODULES: &str = "Projetos com submódulos ainda não são aceitos pelo Braid.";
    if bare == Some(true) {
        return Ok(Some(
            "Este repositório é do tipo bare, sem pasta de trabalho, e o Braid não o aceita.",
        ));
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
    // The empty repository does not read the options of this one.
    let own = git.ask(&["config", "--type=path", "--get", "core.excludesFile"])?;
    let own = own
        .map(|path| {
            let path = changes::utf8(path.strip_suffix(b"\n").unwrap_or(&path))?;
            AppResult::Ok(format!("core.excludesFile={path}"))
        })
        .transpose()?;
    let git_dir = format!("--git-dir={}", utf8(&empty)?);
    let mut base = Vec::new();
    if let Some(option) = &own {
        base.extend(["-c", option.as_str()]);
    }
    // The project, where Git already runs.
    base.extend([git_dir.as_str(), "--work-tree=."]);
    let list = [
        &base[..],
        &["ls-files", "--others", "--exclude-standard", "-z"],
    ]
    .concat();
    let output = git.run(&list)?;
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
    // The proposed one does not exist yet, and the person's own rules may cover it.
    let ignored = [
        &base[..],
        &["check-ignore", "-q", "--no-index", ".gitignore"],
    ]
    .concat();
    if lacks_ignore && git.ask(&ignored)?.is_none() {
        files.push(".gitignore".to_owned());
        files.sort();
    }
    Ok((files, withheld))
}

/// `git init`, the ignore file, the identity and the first commit. On failure, what was created
/// goes away and the index comes back; an identity saved in an existing repository stays.
fn create(git: &Git, name: Option<String>, email: Option<String>, ignore: bool) -> AppResult<()> {
    let repository = git.root.join(".git");
    let existed = repository.symlink_metadata().is_ok();
    let index = if existed {
        let path = git.git_path("index")?;
        let before = read_index(&path)?;
        Some((path, before))
    } else {
        None
    };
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
        // What was staged before the rules leaves the index; the files stay.
        let ignored = git.run(&[
            "ls-files",
            "--cached",
            "--ignored",
            "--exclude-standard",
            "-z",
        ])?;
        if !ignored.is_empty() {
            git.run_with(
                &["update-index", "--force-remove", "-z", "--stdin"],
                &ignored,
                None,
            )?;
        }
        changes::commit(git, "Start project")?.ok_or_else(nothing)?;
        Ok(())
    })();
    if result.is_err() {
        // The first error matters more than a failure to clean up.
        if wrote {
            let _ = fs::remove_file(ignore_file);
        }
        match index {
            Some((path, before)) => drop(restore_index(&path, before)),
            None => drop(fs::remove_dir_all(repository)),
        }
    }
    result
}

/// The bytes and the time of the index, which Git compares with the times of the files.
type Index = Option<(Vec<u8>, SystemTime)>;

fn read_index(path: &Path) -> AppResult<Index> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some((bytes, fs::metadata(path)?.modified()?))),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

fn restore_index(path: &Path, before: Index) -> std::io::Result<()> {
    let Some((bytes, modified)) = before else {
        return fs::remove_file(path);
    };
    replace_file(path, &bytes)?;
    fs::File::options()
        .write(true)
        .open(path)?
        .set_modified(modified)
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
        // `.gitignore`, `.env.example`, `a` and `src/`.
        assert_eq!((total, files.len()), (253, 200));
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
        let error = init(discover(&project, &app), None, None, true).unwrap_err();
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
        let denied = init(discover(&project, &project.root), None, None, false);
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
        assert_eq!(files, [".gitignore", "a"]);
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
        // Without an identity: refused after `git init` and the ignore file, before the commit.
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

    /// What `project_git` lists is what the first commit has.
    fn committed_as_listed(project: &Project) -> Vec<String> {
        let ProjectGit::Missing { files, total, .. } = look(project) else {
            panic!("not missing")
        };
        assert_eq!(total, files.len());
        start(project, None, None).unwrap();
        let tree = git(project, &["ls-tree", "-r", "--name-only", "HEAD"]);
        assert_eq!(tree.lines().collect::<Vec<_>>(), files);
        files
    }

    #[test]
    fn the_first_commit_has_what_was_listed() {
        let project = folder();
        for path in ["node_modules/x", ".env", "site.pem"] {
            write(&project, path, "x");
        }
        assert_eq!(committed_as_listed(&project), [".gitignore", "a"]);

        // Staged before the first commit, ignore rules or not.
        let project = Project::new();
        for path in ["a", "node_modules/x", ".env", "site.pem", "mine"] {
            write(&project, path, "x");
        }
        fs::write(project.root.join(".git/info/exclude"), "mine\n").unwrap();
        git(&project, &["add", "-f", "."]);
        assert_eq!(committed_as_listed(&project), [".gitignore", "a"]);
        for path in ["node_modules/x", ".env", "site.pem", "mine"] {
            assert!(project.root.join(path).is_file(), "{path}");
        }

        let project = Project::new();
        for path in ["a", "secret/b", "kept"] {
            write(&project, path, "x");
        }
        write(&project, "rules", "secret/\n");
        project.configure("[core]\n\texcludesFile = rules");
        assert_eq!(
            committed_as_listed(&project),
            [".gitignore", "a", "kept", "rules"]
        );

        // Ignored by the person, so neither listed nor committed.
        let project = folder();
        write(&project, "global", ".gitignore\nglobal\n");
        let path = project.root.join("global");
        let config = String::from_utf8(global(&project)).unwrap();
        fs::write(
            project.home.join(".gitconfig"),
            format!("{config}[core]\n\texcludesFile = {}\n", path.display()),
        )
        .unwrap();
        assert_eq!(committed_as_listed(&project), ["a"]);
    }

    #[test]
    fn a_repository_that_git_cannot_read_is_never_nested() {
        let project = folder();
        write(&project, "app/a", "x");
        // Stands in for a repository of another owner, which Git also refuses to read.
        write(&project, ".git", "gitdir: /nowhere\n");
        let app = project.root.join("app");
        let ProjectGit::Inside { root } = inspect(discover(&project, &app)).unwrap() else {
            panic!("not inside")
        };
        assert_eq!(Path::new(&root), project.root);
        assert!(Git::open_in(&app, Some(project.home.clone().into()), None).is_err());
        assert!(init(discover(&project, &app), None, None, true).is_err());
        assert!(!app.join(".git").exists());
        assert!(reason(&project).contains("ler o repositório"));
        assert!(project.open().is_err());
    }

    #[test]
    fn a_subfolder_of_a_bare_or_unsafe_repository_is_inside_it() {
        let bare = folder();
        bare.open()
            .unwrap()
            .run(&["init", "--quiet", "--bare"])
            .unwrap();
        let unsafe_one = Project::new();
        unsafe_one.configure("[filter \"x\"]\n\tclean = run-me");
        for project in [bare, unsafe_one] {
            write(&project, "app/a", "x");
            let app = project.root.join("app");
            let ProjectGit::Inside { root } = inspect(discover(&project, &app)).unwrap() else {
                panic!("not inside")
            };
            assert_eq!(Path::new(&root), project.root);
            assert!(Git::open_in(&app, Some(project.home.clone().into()), None).is_err());
        }
    }

    #[test]
    fn an_orphan_branch_of_a_repository_with_history_is_blocked() {
        let project = Project::new();
        write(&project, "a", "x");
        commit(&project.open().unwrap(), "first");
        git(&project, &["checkout", "--quiet", "--orphan", "other"]);
        assert!(reason(&project).contains("histórico"));
        assert!(start(&project, None, None).is_err());
        assert_eq!(git(&project, &["rev-list", "--all", "--count"]), "1");
    }

    #[test]
    fn a_failed_commit_leaves_the_folder_as_it_was() {
        // Git accepts the configuration and refuses the name only when it commits.
        let project = folder();
        fs::write(project.home.join(".gitconfig"), "").unwrap();
        assert!(start(&project, Some(",;"), Some("a@b")).is_err());
        assert!(!project.root.join(".git").exists());
        assert!(!project.root.join(".gitignore").exists());

        // A repository that was there keeps its index, byte for byte.
        let project = Project::new();
        write(&project, "a", "x");
        write(&project, "node_modules/x", "x");
        git(&project, &["add", "."]);
        let branch = git(&project, &["symbolic-ref", "HEAD"]);
        write(&project, &format!(".git/{branch}.lock"), "");
        let index = project.root.join(".git/index");
        let before = (
            fs::read(&index).unwrap(),
            index.metadata().unwrap().modified().unwrap(),
        );
        assert!(start(&project, None, None).is_err());
        assert_eq!(
            (
                fs::read(&index).unwrap(),
                index.metadata().unwrap().modified().unwrap()
            ),
            before
        );
        assert!(project.root.join(".git").is_dir());
        assert!(!project.root.join(".gitignore").exists());
    }

    #[test]
    fn a_failed_commit_without_an_index_leaves_none() {
        let project = Project::new();
        write(&project, "a", "x");
        let branch = git(&project, &["symbolic-ref", "HEAD"]);
        write(&project, &format!(".git/{branch}.lock"), "");
        assert!(start(&project, None, None).is_err());
        assert!(!project.root.join(".git/index").exists());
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

    #[test]
    fn a_git_older_than_merge_tree_is_refused_with_both_versions() {
        for enough in [
            "git version 2.38.0",
            "git version 2.39.5 (Apple Git-154)",
            "git version 2.53.0.windows.1",
            "git version 3.0",
            "git version next",
            "",
        ] {
            assert_eq!(too_old(enough), None, "{enough}");
        }
        let reason = too_old("git version 2.37.1 (Apple Git-137.1)").unwrap();
        assert!(
            reason.contains("2.37.1") && reason.contains("2.38"),
            "{reason}"
        );
        assert!(too_old("git version 1.9.5.windows.1").is_some());
    }
}
