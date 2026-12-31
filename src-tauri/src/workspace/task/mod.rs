//! A unit of work of the person and, later, its copy of the repository. Each one is in
//! `tasks-v1/<id>/task.json` in the app data, next to the copy.

pub(crate) mod commands;
pub(crate) mod conclude;
pub(crate) mod finish;
pub(crate) mod local_files;
pub(crate) mod start;
pub(crate) mod switch;
pub(crate) mod turn;

use super::{
    git::{changes::Change, Git},
    iteration::private,
};
use crate::{
    acp::{config_store::write_private_atomic, turn::Mode},
    error::{AppError, AppResult},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::{
    borrow::Cow,
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Component, Path, PathBuf},
};

/// Name of the base folder in the data of the app.
pub(crate) const FOLDER: &str = "tasks-v1";
const FILE: &str = "task.json";

#[derive(Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TaskState {
    #[default]
    Draft,
    Active,
    Done,
    Discarded,
}

/// A layer of the design that the task is about.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ContextRef {
    /// Relative path of the `.fig`.
    pub file: String,
    pub node_id: String,
    pub name: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Base {
    pub branch: String,
    pub commit: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Request {
    pub id: String,
    pub area: Mode,
    pub title: String,
    /// Commits of the branch around the request.
    pub before: String,
    pub after: String,
    /// It left the files, with itself or with an earlier one.
    #[serde(default)]
    pub undone: bool,
}

/// The task whose copy is the open folder.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OpenTask {
    pub id: String,
    pub title: String,
    pub project_path: PathBuf,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Task {
    pub id: String,
    /// Canonical root.
    pub project: PathBuf,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub state: TaskState,
    #[serde(default)]
    pub context: Vec<ContextRef>,
    pub base: Option<Base>,
    pub branch: Option<String>,
    pub copy: Option<PathBuf>,
    /// Commit with what came from the folder.
    pub carried: Option<String>,
    /// Path → sha256 at the start.
    #[serde(default)]
    pub local_files: BTreeMap<String, String>,
    #[serde(default)]
    pub requests: Vec<Request>,
    /// Commit in the base.
    pub result: Option<String>,
    /// What the `result` changed.
    #[serde(default)]
    pub files: Vec<Change>,
    /// Commit of the branch when the task ended. The branch is deleted only while it is there.
    pub tip: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl Task {
    pub(crate) fn draft(
        project: PathBuf,
        title: String,
        description: String,
        context: Vec<ContextRef>,
    ) -> Self {
        let now = Utc::now();
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            project,
            title,
            description,
            state: TaskState::Draft,
            context,
            base: None,
            branch: None,
            copy: None,
            carried: None,
            local_files: BTreeMap::new(),
            requests: Vec::new(),
            result: None,
            files: Vec::new(),
            tip: None,
            created_at: now,
            updated_at: now,
        }
    }

    /// Git in the copy. Every operation in a copy goes through here: the local files that came
    /// from the folder stay out of its commits, whatever the ignore rules of the copy say.
    pub(crate) fn open_copy(&self) -> AppResult<Git> {
        Ok(self.keep_local(Git::open(self.copy_path()?)?))
    }

    #[cfg(test)]
    fn open_copy_with_home(&self, home: &Path) -> AppResult<Git> {
        Ok(self.keep_local(Git::open_with_home(self.copy_path()?, home)?))
    }

    fn copy_path(&self) -> AppResult<&Path> {
        let copy = self.copy.as_deref();
        copy.ok_or_else(|| invalid("Esta tarefa não tem uma cópia."))
    }

    fn keep_local(&self, git: Git) -> Git {
        git.keeping_out(self.local_files.keys().cloned())
    }
}

pub(crate) struct Store {
    base: PathBuf,
}

/// The project of a copy, or `path` itself. The stores keyed by the path of the open folder use
/// it, so that a task has the choices and keys of its project.
#[cfg_attr(not(test), expect(dead_code))]
#[cfg_attr(test, allow(dead_code))]
pub(crate) fn project_of(path: &Path) -> Cow<'_, Path> {
    match crate::dev_server::data_dir() {
        Ok(data) => project_of_in(&data.join(FOLDER), path),
        Err(_) => path.into(),
    }
}

/// `project_of` for who was given another data folder.
pub(crate) fn project_of_in<'a>(base: &Path, path: &'a Path) -> Cow<'a, Path> {
    let store = Store::at(base.into());
    store
        .copy_id(path)
        .and_then(|id| store.load(id).ok())
        .map_or(Cow::Borrowed(path), |task| Cow::Owned(task.project))
}

impl Store {
    pub(crate) fn local() -> AppResult<Self> {
        let base = crate::dev_server::data_dir()?.join(FOLDER);
        private(&base)?;
        Ok(Self::at(base))
    }

    pub(crate) fn at(base: PathBuf) -> Self {
        Self {
            base: base.canonicalize().unwrap_or(base),
        }
    }

    /// Newest first. Adopts the tasks of a project that was moved.
    pub(crate) fn list(&self, project: &Path) -> AppResult<Vec<Task>> {
        self.list_in(project, Git::open(project).ok())
    }

    fn list_in(&self, project: &Path, git: Option<Git>) -> AppResult<Vec<Task>> {
        let project = project.canonicalize().unwrap_or_else(|_| project.into());
        let mut tasks = Vec::new();
        match fs::read_dir(&self.base) {
            Ok(entries) => {
                for entry in entries {
                    let name = entry?.file_name();
                    tasks.extend(name.to_str().and_then(|id| self.load(id).ok()));
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        if let Some(git) = git {
            self.adopt(&git, &project, &mut tasks);
        }
        tasks.retain(|task| task.project == project);
        tasks.sort_by_key(|task| Reverse(task.created_at));
        Ok(tasks)
    }

    /// A moved project still lists the copies of its tasks as worktrees. What fails here is tried
    /// again by the next list.
    fn adopt(&self, git: &Git, project: &Path, tasks: &mut [Task]) {
        // Without `-z`, which needs Git 2.36.
        let Ok(listed) = git.run(&["worktree", "list", "--porcelain"]) else {
            return;
        };
        let copies: Vec<PathBuf> = listed
            .split(|byte| *byte == b'\n')
            .filter_map(|line| std::str::from_utf8(line.strip_prefix(b"worktree ")?).ok())
            .map(|path| {
                Path::new(path)
                    .canonicalize()
                    .unwrap_or_else(|_| path.into())
            })
            .collect();
        let has_copy = |task: &Task| {
            copies
                .iter()
                .any(|copy| self.copy_id(copy) == Some(&task.id))
        };
        let moved: BTreeSet<PathBuf> = tasks
            .iter()
            .filter(|task| task.project != project && has_copy(task))
            // A folder that cannot be read did not move.
            .filter(|task| matches!(task.project.try_exists(), Ok(false)))
            .map(|task| task.project.clone())
            .collect();
        // Without paths: Git then fails on a deleted copy and never gets past it.
        if moved.is_empty() || git.run(&["worktree", "repair"]).is_err() {
            return;
        }
        let mut adopted: Vec<&mut Task> = tasks
            .iter_mut()
            .filter(|task| moved.contains(&task.project))
            .collect();
        // The ones with a copy are how the next list finds the move, so they are saved last.
        adopted.sort_by_key(|task| has_copy(task));
        for task in adopted {
            task.project = project.into();
            let moved = |saved: &mut Task| saved.project.clone_from(&task.project);
            if self.change(&task.id, moved).is_err() {
                break;
            }
        }
    }

    pub(crate) fn load(&self, id: &str) -> AppResult<Task> {
        let unreadable = || invalid("Não foi possível ler esta tarefa.");
        let bytes = fs::read(self.folder(id)?.join(FILE)).map_err(|_| unreadable())?;
        let task: Task = serde_json::from_slice(&bytes).map_err(|_| unreadable())?;
        // Saving it would otherwise write in the folder of another task.
        if task.id != id {
            return Err(unreadable());
        }
        Ok(task)
    }

    /// Loads, changes and saves under one lock, so that a change never loses what another wrote.
    /// Every change of a saved record goes through here.
    pub(crate) fn change(&self, id: &str, edit: impl FnOnce(&mut Task)) -> AppResult<Task> {
        static RECORDS: parking_lot::Mutex<()> = parking_lot::Mutex::new(());
        let _records = RECORDS.lock();
        let mut task = self.load(id)?;
        edit(&mut task);
        self.save(&task)?;
        Ok(task)
    }

    /// For a record that does not exist yet.
    pub(crate) fn save(&self, task: &Task) -> AppResult<()> {
        validate(task)?;
        let folder = self.folder(&task.id)?;
        private(&self.base)?;
        private(&folder)?;
        let file = folder.join(FILE);
        write_private_atomic(&file, &serde_json::to_vec_pretty(task)?)
    }

    pub(crate) fn folder(&self, id: &str) -> AppResult<PathBuf> {
        if !uuid::Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id) {
            return Err(invalid("Identificador de tarefa inválido."));
        }
        Ok(self.base.join(id))
    }

    /// The id in a path such as `<base>/<id>/<folder>`, where the copies are.
    fn copy_id<'a>(&self, path: &'a Path) -> Option<&'a str> {
        let mut parts = path.strip_prefix(&self.base).ok()?.components();
        match (parts.next(), parts.next(), parts.next()) {
            (Some(Component::Normal(id)), Some(_), None) => id.to_str(),
            _ => None,
        }
    }
}

fn invalid(message: &str) -> AppError {
    AppError::InvalidInput(message.into())
}

fn validate(task: &Task) -> AppResult<()> {
    if task.title.trim().is_empty()
        || task.title.chars().count() > 120
        || task.title.chars().any(char::is_control)
    {
        return Err(invalid(
            "O título precisa de 1 a 120 caracteres, em uma só linha.",
        ));
    }
    if task.description.chars().count() > 20_000 {
        return Err(invalid("A descrição passa de 20.000 caracteres."));
    }
    if task.context.len() > 20 {
        return Err(invalid("A tarefa aceita até 20 itens de contexto."));
    }
    let inside = |file: &str| {
        !file.is_empty()
            && Path::new(file)
                .components()
                .all(|part| matches!(part, Component::Normal(_)))
    };
    if !task.context.iter().all(|item| inside(&item.file)) {
        return Err(invalid(
            "O contexto precisa apontar para um arquivo dentro do projeto.",
        ));
    }
    Ok(())
}

/// A saved task of `project` under `data`, and where its copy would be.
#[cfg(test)]
pub(crate) fn copy_of(data: &Path, project: &Path) -> PathBuf {
    let id = uuid::Uuid::new_v4().to_string();
    let task = serde_json::from_value(serde_json::json!({
        "id": id,
        "project": project,
        "title": "t",
        "createdAt": Utc::now(),
        "updatedAt": Utc::now(),
    }));
    let store = Store::at(data.join(FOLDER));
    store.save(&task.unwrap()).unwrap();
    let copy = store.folder(&id).unwrap().join("copy");
    fs::create_dir_all(&copy).unwrap();
    copy
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        design_systems::plugins::{PluginStore, ProjectState},
        workspace::git::tests::{commit, Project},
    };
    use chrono::Duration;
    use std::fs;

    fn store() -> (tempfile::TempDir, Store) {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::at(temp.path().canonicalize().unwrap());
        (temp, store)
    }

    fn task(project: &Path, title: &str) -> Task {
        serde_json::from_value(serde_json::json!({
            "id": uuid::Uuid::new_v4(),
            "project": project,
            "title": title,
            "createdAt": Utc::now(),
            "updatedAt": Utc::now(),
        }))
        .unwrap()
    }

    fn titles(tasks: &[Task]) -> Vec<&str> {
        tasks.iter().map(|task| task.title.as_str()).collect()
    }

    /// A repository with one commit, and a saved task with a live worktree in the store.
    fn with_copy(store: &Store) -> (Project, Task) {
        let project = Project::new();
        fs::write(project.root.join("a"), "x").unwrap();
        commit(&project.open().unwrap(), "first");
        let task = add_copy(store, &project, "braid/x");
        (project, task)
    }

    fn add_copy(store: &Store, project: &Project, branch: &str) -> Task {
        let mut task = task(&project.root, branch);
        let copy = store.folder(&task.id).unwrap().join("project");
        fs::create_dir_all(copy.parent().unwrap()).unwrap();
        let path = copy.to_str().unwrap();
        project
            .open()
            .unwrap()
            .run(&["worktree", "add", "--quiet", "-b", branch, path])
            .unwrap();
        task.copy = Some(copy);
        store.save(&task).unwrap();
        task
    }

    #[test]
    fn tasks_of_another_project_do_not_appear() {
        let (_temp, store) = store();
        let mut first = task(Path::new("/projects/a"), "antiga");
        first.created_at -= Duration::hours(1);
        store.save(&first).unwrap();
        store.save(&task(Path::new("/projects/a"), "nova")).unwrap();
        store
            .save(&task(Path::new("/projects/b"), "outra"))
            .unwrap();
        let tasks = store.list_in(Path::new("/projects/a"), None).unwrap();
        assert_eq!(titles(&tasks), ["nova", "antiga"]);
    }

    #[test]
    fn a_damaged_file_hides_only_its_own_task() {
        let (_temp, store) = store();
        let project = Path::new("/projects/a");
        store.save(&task(project, "boa")).unwrap();
        let damaged = task(project, "ruim");
        store.save(&damaged).unwrap();
        let file = store.folder(&damaged.id).unwrap().join("task.json");
        fs::write(&file, "{").unwrap();
        assert_eq!(titles(&store.list_in(project, None).unwrap()), ["boa"]);
        assert!(store.load(&damaged.id).is_err());
        assert_eq!(fs::read(file).unwrap(), b"{");
    }

    #[test]
    fn an_id_that_is_not_a_uuid_is_refused() {
        let (_temp, store) = store();
        for id in ["../x", "", "a/b", "{67e55044-10b1-426f-9247-bb680e5fe0c8}"] {
            assert!(store.folder(id).is_err(), "{id}");
            assert!(store.load(id).is_err(), "{id}");
        }
    }

    #[test]
    fn a_saved_task_reads_back_and_is_private() {
        let (_temp, store) = store();
        let mut saved = task(Path::new("/projects/a"), "t");
        saved.state = TaskState::Active;
        store.save(&saved).unwrap();
        let file = store.folder(&saved.id).unwrap().join("task.json");
        // A later version may add fields.
        let mut json: serde_json::Value =
            serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(json["state"], "active");
        json["later"] = true.into();
        // An earlier one did not have all of them.
        json["requests"] = serde_json::json!([
            { "id": "r", "area": "code", "title": "t", "before": "a", "after": "b" }
        ]);
        fs::write(&file, json.to_string()).unwrap();
        let read = store.load(&saved.id).unwrap();
        assert!(read.state == TaskState::Active && !read.requests[0].undone);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&file), 0o600);
            assert_eq!(mode(&store.base), 0o700);
            assert_eq!(mode(file.parent().unwrap()), 0o700);
        }
    }

    #[test]
    fn a_task_out_of_the_limits_is_not_saved() {
        let (_temp, store) = store();
        let good = task(Path::new("/projects/a"), &"é".repeat(120));
        store.save(&good).unwrap();
        let refused = |change: &dyn Fn(&mut Task)| {
            let mut bad = good.clone();
            change(&mut bad);
            assert!(store.save(&bad).is_err());
        };
        let padded = format!(" {}", "a".repeat(120));
        for title in ["", "   ", "a\nb", "a\n", &"a".repeat(121), &padded] {
            refused(&|task| task.title = title.into());
        }
        refused(&|task| task.description = "a".repeat(20_001));
        let context = |file: &str| ContextRef {
            file: file.into(),
            node_id: "1:2".into(),
            name: "n".into(),
        };
        for file in ["", "/a.fig", "../a.fig", "a/../../b.fig"] {
            refused(&|task| task.context = vec![context(file)]);
        }
        refused(&|task| task.context = vec![context("a.fig"); 21]);
    }

    #[test]
    fn a_renamed_project_gets_its_tasks_back() {
        let (_temp, store) = store();
        let (project, task_with_copy) = with_copy(&store);
        store.save(&task(&project.root, "rascunho")).unwrap();
        let renamed = project.root.with_file_name("renamed");
        fs::rename(&project.root, &renamed).unwrap();
        let tasks = store
            .list_in(&renamed, project.open_at(&renamed).ok())
            .unwrap();
        assert_eq!(tasks.len(), 2);
        assert!(tasks.iter().all(|task| task.project == renamed));
        let copy = task_with_copy.copy.unwrap();
        project.open_at(&copy).unwrap().run(&["status"]).unwrap();
        assert_eq!(store.load(&task_with_copy.id).unwrap().project, renamed);
    }

    #[test]
    fn a_deleted_copy_does_not_stop_the_adoption() {
        let (_temp, store) = store();
        let (project, kept) = with_copy(&store);
        let deleted = add_copy(&store, &project, "braid/y");
        fs::remove_dir_all(deleted.copy.unwrap()).unwrap();
        let renamed = project.root.with_file_name("renamed");
        fs::rename(&project.root, &renamed).unwrap();
        let tasks = store
            .list_in(&renamed, project.open_at(&renamed).ok())
            .unwrap();
        assert_eq!(tasks.len(), 2);
        let copy = kept.copy.unwrap();
        project.open_at(&copy).unwrap().run(&["status"]).unwrap();
    }

    #[test]
    fn a_project_that_still_exists_keeps_its_tasks() {
        let (_temp, store) = store();
        let (project, task) = with_copy(&store);
        let other = project.root.with_file_name("other");
        let copied = std::process::Command::new("cp")
            .arg("-r")
            .args([&project.root, &other])
            .status()
            .unwrap();
        assert!(copied.success());
        let link = task.copy.as_ref().unwrap().join(".git");
        let before = fs::read(&link).unwrap();
        let tasks = store.list_in(&other, project.open_at(&other).ok()).unwrap();
        assert!(tasks.is_empty());
        assert_eq!(store.load(&task.id).unwrap().project, project.root);
        assert_eq!(fs::read(link).unwrap(), before);
    }

    #[test]
    fn a_copy_uses_the_plugins_keys_and_skills_of_its_project() {
        // Keys and skills have the same check beside their stores.
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path().canonicalize().unwrap();
        let store = Store::at(data.join(FOLDER));
        let project = Path::new("/projects/a");
        let task = task(project, "t");
        store.save(&task).unwrap();
        let copy = store.folder(&task.id).unwrap().join("a");
        assert_eq!(project_of_in(&store.base, &copy), project);
        for other in [
            Path::new("/projects/b").to_path_buf(),
            store.folder(&task.id).unwrap(),
            copy.join("sub"),
            store.base.join(uuid::Uuid::new_v4().to_string()).join("a"),
        ] {
            assert_eq!(project_of_in(&store.base, &other), other);
        }
        let plugins = PluginStore::in_data(&data);
        let state = ProjectState {
            devin: Some("h".into()),
            ..Default::default()
        };
        plugins.save_project(&copy, &state).unwrap();
        assert!(plugins.project(project).unwrap() == state);
        assert!(plugins.project(&copy).unwrap() == state);
        assert!(plugins.project(Path::new("/projects/b")).unwrap() == ProjectState::default());
    }
}
