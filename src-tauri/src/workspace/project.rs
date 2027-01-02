//! A project is a repository folder with its .fig files at the top level or in document folders.
//! Stage the next workspace in isolation so failed switches leave the editor intact.
use super::{
    library::{self, Library},
    origin::Origin,
    web_app,
    Repository, WorkspaceState,
};
use crate::acp::files::scoped_entry;
use crate::design_systems::{DesignSystemProfile, DesignSystemStore};
use crate::editor::{
    compose::{frame_ops, Layer},
    create_blank_document,
    ops::apply_ops_to_document,
    templates::{frame_spec, Layout},
};
use crate::error::{AppError, AppResult};
use crate::figma::{
    image_recovery::supply_from_opened_fig,
    parser::{
        parse_fig_bytes_with_archive, parse_fig_file_with_archive, resolve_cross_file_references,
        DocumentRole, ParsedFigDocument, RawFigArchive,
    },
    roundtrip::serialize_document_to_fig_bytes,
    shadcn_kit::{
        generate_shadcn_design_system_fig, generate_shadcn_template_screen,
        SHADCN_STYLE_COLLECTION_ID, SHADCN_THEME_COLLECTION_ID, SHADCN_THEME_DARK_MODE_ID,
    },
};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum ProjectRequest {
    Open {
        path: PathBuf,
    },
    Create {
        parent: PathBuf,
        name: String,
        #[serde(rename = "profileId")]
        profile_id: String,
        source: Source,
    },
}

#[derive(Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub(crate) enum Source {
    Blank { preset: Preset },
    Template { template: Template },
    Figma {
        path: PathBuf,
        /// What the person knows about the source, when it came from the Figma Community.
        #[serde(default)]
        origin: Option<Origin>,
    },
    /// A project that starts from code: the library of the Design System, without screens.
    Code,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Preset {
    Desktop,
    Mobile,
    Tablet,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Template {
    Login,
    Dashboard,
    Checkout,
    Custom(String),
}

/// What the creation is doing, for the person to follow.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Step {
    Reading,
    App,
    Copying,
    Opening,
}

pub(super) fn invalid(message: impl Into<String>) -> AppError {
    AppError::InvalidInput(message.into())
}

pub(crate) fn directory(path: &Path) -> AppResult<PathBuf> {
    let dir = path.canonicalize().map_err(|_| {
        invalid("Não foi possível acessar a pasta. Confira o caminho e as permissões.")
    })?;
    if dir.parent().is_none() || !dir.is_dir() {
        return Err(invalid(
            "Selecione uma pasta de projeto fora da raiz do disco.",
        ));
    }
    Ok(dir)
}

/// The profiles whose projects are born with `Biblioteca.ds.fig`.
pub(super) fn has_library(ds: &DesignSystemProfile) -> bool {
    matches!(ds.id.as_str(), "shadcn-ui" | "shadcn-base-ui")
}

pub(crate) fn profile(store: &DesignSystemStore, id: &str) -> AppResult<DesignSystemProfile> {
    store
        .profiles
        .iter()
        .find(|p| p.id == id)
        .cloned()
        .ok_or_else(|| invalid("Escolha um Design System disponível."))
}

impl ProjectRequest {
    #[cfg(test)]
    pub(crate) fn load(self, profiles: &DesignSystemStore) -> AppResult<WorkspaceState> {
        self.load_reporting(profiles, &|_| ())
    }

    pub(crate) fn load_reporting(
        self,
        profiles: &DesignSystemStore,
        report: &dyn Fn(Step),
    ) -> AppResult<WorkspaceState> {
        self.load_with(profiles, Library::local, report)
    }

    pub(super) fn load_with(
        self,
        profiles: &DesignSystemStore,
        library: impl FnOnce() -> AppResult<Library>,
        report: &dyn Fn(Step),
    ) -> AppResult<WorkspaceState> {
        match self {
            Self::Open { path } => open(&directory(&path)?),
            Self::Create {
                parent,
                name,
                profile_id,
                source,
            } => {
                report(Step::Reading);
                create(&parent, &name, source.resolve(profiles, &profile_id, library)?, report)
            }
        }
    }
}

fn is_fig(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("fig"))
}

fn open(dir: &Path) -> AppResult<WorkspaceState> {
    let mut ws = WorkspaceState::empty();
    Repository::load(dir.to_owned())?.apply(&mut ws);
    for path in project_figs(dir)? {
        load_document(&mut ws, &path, role_of(&path))?;
    }
    resolve_cross_file_references(&mut ws.documents);
    Ok(ws)
}

/// Only the root and the project’s document folders, never dependency trees or links.
pub(super) fn project_figs(dir: &Path) -> AppResult<Vec<PathBuf>> {
    let mut files = Vec::new();
    let mut folders = vec![dir.to_owned()];
    for name in ["design", "apresentacoes", "apresentações"] {
        if let Ok(folder) = scoped_entry(dir, name) {
            if folder.is_dir() {
                folders.push(dir.join(name));
            }
        }
    }
    for folder in folders {
        for item in fs::read_dir(folder)? {
            let item = item?;
            if item.file_type()?.is_file()
                && is_fig(&item.path())
                && !item.file_name().to_string_lossy().starts_with('.')
            {
                files.push(item.path());
            }
        }
    }
    files.sort();
    Ok(files)
}

pub(super) fn role_of(path: &Path) -> DocumentRole {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    if name.to_ascii_lowercase().ends_with(".ds.fig") {
        DocumentRole::DesignSystem
    } else {
        DocumentRole::Screen
    }
}

/// Reads a `.fig` of the project into the workspace.
pub(super) fn load_document(
    ws: &mut WorkspaceState,
    path: &Path,
    role: DocumentRole,
) -> AppResult<()> {
    let filename = path.file_name().unwrap_or_default().to_string_lossy();
    let (mut doc, archive) = parse_fig_file_with_archive(path, role).map_err(|err| {
        invalid(format!(
            "Não foi possível abrir {filename}. Confira o arquivo .fig. {err}"
        ))
    })?;
    doc.name = filename.into_owned();
    add_document(ws, doc, archive);
    Ok(())
}

/// Adds a parsed document, sharing with it the images that the others have, and the opposite.
pub(super) fn add_document(
    ws: &mut WorkspaceState,
    mut doc: ParsedFigDocument,
    archive: RawFigArchive,
) {
    for other in &mut ws.documents {
        supply_from_opened_fig(&mut doc, other);
        supply_from_opened_fig(other, &doc);
    }
    ws.raw_archives.insert(doc.id.clone(), archive);
    ws.documents.push(doc);
}

fn create(parent: &Path, name: &str, files: ProjectFiles, report: &dyn Fn(Step)) -> AppResult<WorkspaceState> {
    let name = name.trim();
    if name.is_empty()
        || name.starts_with('.')
        || name.ends_with('.')
        || name.contains(['/', '\\', ':'])
        || name.chars().any(char::is_control)
    {
        return Err(invalid(
            "Use um nome de pasta sem barras, dois-pontos ou ponto inicial ou final.",
        ));
    }
    let parent = directory(parent)?;
    let ProjectFiles { mut ds, screen, library, credit } = files;
    report(Step::App);
    let mut app = match screen {
        Some(_) => web_app::render(name, &ds)?,
        None => web_app::render_code(name, &ds)?,
    };
    if let Some(readme) = app.iter_mut().find(|file| file.path == "README.md") {
        readme.bytes.extend(credit.bytes());
    }
    // The profile comes from the open project, and a customization is only of that one.
    ds.agent_toolkit = None;
    ds.token_config.target_files = vec![web_app::THEME_FILE.into()];
    let mut profiles = DesignSystemStore::with_builtin_presets();
    profiles.profiles.retain(|p| p.id != ds.id);
    profiles.active_id = ds.id.clone();
    profiles.profiles.push(ds);

    let mut contents = Vec::new();
    contents.extend(screen.map(|bytes| ("Telas.fig".to_owned(), bytes)));
    contents.extend(library.map(|bytes| ("Biblioteca.ds.fig".to_owned(), bytes)));
    contents.push((
        ".braid/design-systems.json".into(),
        serde_json::to_vec_pretty(&profiles)?,
    ));
    contents.extend(app.into_iter().map(|file| (file.path, file.bytes)));
    write_project(&parent.join(name), contents, report)
}

/// Writes a new project folder and opens it. On failure nothing it wrote is left behind.
fn write_project(
    target: &Path,
    files: impl IntoIterator<Item = (String, Vec<u8>)>,
    report: &dyn Fn(Step),
) -> AppResult<WorkspaceState> {
    report(Step::Copying);
    let mut created = Created::folder(target).map_err(|err| match err.kind() {
        std::io::ErrorKind::AlreadyExists => {
            invalid("Essa pasta já existe. Escolha outro nome ou abra o projeto existente.")
        }
        _ => invalid(format!("Não foi possível criar a pasta do projeto. {err}")),
    })?;
    let result = files
        .into_iter()
        .try_for_each(|(path, bytes)| created.write(&path, &bytes))
        .and_then(|()| {
            report(Step::Opening);
            open(target)
        });
    if result.is_err() {
        created.remove();
    }
    result
}

/// Every file and folder that one creation wrote, in order.
struct Created {
    root: PathBuf,
    paths: Vec<PathBuf>,
}

impl Created {
    /// Never reuses an existing folder or follows a link at the destination.
    fn folder(root: &Path) -> std::io::Result<Self> {
        fs::create_dir(root)?;
        Ok(Self {
            root: root.to_owned(),
            paths: vec![root.to_owned()],
        })
    }

    /// Fails when the file exists. `write_atomic` would replace it, and a partial file needs no
    /// protection here because `remove` deletes it.
    fn write(&mut self, relative: &str, bytes: &[u8]) -> AppResult<()> {
        let path = scoped_entry(&self.root, relative).map_err(invalid)?;
        let missing: Vec<&Path> = path
            .ancestors()
            .skip(1)
            .take_while(|dir| !dir.exists())
            .collect();
        for dir in missing.into_iter().rev() {
            fs::create_dir(dir)?;
            self.paths.push(dir.to_owned());
        }
        let mut file = fs::File::create_new(&path)?;
        self.paths.push(path);
        file.write_all(bytes)?;
        Ok(())
    }

    /// Folders are only removed when empty, so files added by someone else stay.
    fn remove(self) {
        for path in self.paths.iter().rev() {
            let _ = fs::remove_file(path).or_else(|_| fs::remove_dir(path));
        }
    }
}

pub(crate) fn read_fig(path: &Path) -> AppResult<Vec<u8>> {
    if !is_fig(path) || !path.is_file() {
        return Err(invalid(
            "Escolha uma cópia local do Figma com extensão .fig.",
        ));
    }
    let bytes = fs::read(path).map_err(|err| {
        invalid(format!(
            "Não foi possível ler o arquivo .fig escolhido. {err}"
        ))
    })?;
    Ok(bytes)
}

struct ProjectFiles {
    ds: DesignSystemProfile,
    /// Absent in a project that starts from code.
    screen: Option<Vec<u8>>,
    library: Option<Vec<u8>>,
    /// Added to the README.
    credit: String,
}

impl Source {
    fn resolve(
        self,
        profiles: &DesignSystemStore,
        profile_id: &str,
        library: impl FnOnce() -> AppResult<Library>,
    ) -> AppResult<ProjectFiles> {
        let configured = || profile(profiles, profile_id);
        let (ds, doc) = match self {
            Self::Figma { path, origin } => {
                return Ok(ProjectFiles {
                    ds: configured()?,
                    credit: origin.map(|origin| origin.credit()).transpose()?.unwrap_or_default(),
                    screen: Some(read_fig(&path)?),
                    library: None,
                })
            }
            Self::Blank { preset } => {
                let size = match preset {
                    Preset::Desktop => "desktop",
                    Preset::Mobile => "mobile",
                    Preset::Tablet => "tablet",
                };
                let ds = configured()?;
                let mut doc =
                    create_blank_document("Telas.fig".into(), DocumentRole::Screen, Some(size));
                if has_library(&ds) {
                    if let Some(frame) = doc.pages.get_mut(0).and_then(|p| p.children.get_mut(0)) {
                        frame
                            .bound_variables
                            .insert("fill".into(), "color/background".into());
                        if let Some(fill) = frame.fills.first_mut() {
                            fill.color = crate::editor::ops::parse_hex_color("#09090B");
                            fill.bound_variable = Some("color/background".into());
                        }
                        frame.active_modes.insert(
                            SHADCN_THEME_COLLECTION_ID.into(),
                            SHADCN_THEME_DARK_MODE_ID.into(),
                        );
                        frame
                            .active_modes
                            .insert(SHADCN_STYLE_COLLECTION_ID.into(), "10:21".into());
                    }
                    let screen = serialize_document_to_fig_bytes(
                        &doc,
                        None,
                        &Default::default(),
                        &Default::default(),
                    )?;
                    return Ok(ProjectFiles {
                        ds,
                        screen: Some(screen),
                        library: Some(generate_shadcn_design_system_fig()?),
                        credit: String::new(),
                    });
                }
                (ds, doc)
            }
            Self::Template { template } => {
                let (label, layout) = match template {
                    Template::Custom(id) => {
                        let (ds, screen) = library()?.load(&id, profile_id)?;
                        return Ok(ProjectFiles { ds, screen: Some(screen), library: None, credit: String::new() });
                    }
                    Template::Login => ("Login", Layout::Login),
                    Template::Dashboard => ("Painel", Layout::Dashboard),
                    Template::Checkout => ("Checkout", Layout::Checkout),
                };
                let ds = configured()?;
                if has_library(&ds) {
                    let lib_bytes = generate_shadcn_design_system_fig()?;
                    let (lib_doc, _) = parse_fig_bytes_with_archive(
                        &lib_bytes,
                        None,
                        "Biblioteca.ds.fig".into(),
                        DocumentRole::DesignSystem,
                    )?;
                    let screen_doc = generate_shadcn_template_screen(layout, &lib_doc, &ds.name)?;
                    let screen = serialize_document_to_fig_bytes(
                        &screen_doc,
                        None,
                        &Default::default(),
                        &Default::default(),
                    )?;
                    return Ok(ProjectFiles {
                        ds,
                        screen: Some(screen),
                        library: Some(lib_bytes),
                        credit: String::new(),
                    });
                }
                let mut doc = create_blank_document("Telas.fig".into(), DocumentRole::Screen, None);
                let spec = frame_spec(
                    label,
                    label,
                    &serde_json::to_value(&ds)?,
                    layout,
                    layout == Layout::Dashboard,
                );
                doc.pages[0].children.clear();
                let frame = Layer::parse(&spec).map_err(invalid)?;
                let (_, ops) =
                    frame_ops(&doc, &doc.pages[0], &ds, frame, &spec).map_err(invalid)?;
                apply_ops_to_document(&mut doc, &ops)?;
                (ds, doc)
            }
            Self::Code => {
                let ds = configured()?;
                let library = has_library(&ds).then(generate_shadcn_design_system_fig).transpose()?;
                return Ok(ProjectFiles { ds, screen: None, library, credit: String::new() });
            }
        };
        Ok(ProjectFiles {
            ds,
            screen: Some(serialize_document_to_fig_bytes(
                &doc,
                None,
                &Default::default(),
                &Default::default(),
            )?),
            library: None,
            credit: String::new(),
        })
    }
}

pub(crate) fn preview(
    profiles: &DesignSystemStore,
    profile_id: &str,
    template: Template,
) -> AppResult<library::Preview> {
    let files = Source::Template { template }.resolve(profiles, profile_id, Library::local)?;
    let screen = files.screen.ok_or_else(|| invalid("Este template não tem telas."))?;
    library::preview(&screen)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::figma::sample::{generate_sample_design_system_fig, generate_sample_screen_fig};
    use crate::workspace::routes::read_routes;
    use serde_json::json;

    #[test]
    fn startup_and_opening_a_repository_do_not_load_examples() {
        let current = WorkspaceState::empty();
        assert!(current.target_repo_path.is_none() && current.documents.is_empty());
        let repo = tempfile::tempdir().unwrap();
        fs::write(repo.path().join("Panel.tsx"), "export function Panel() {}").unwrap();
        let request: ProjectRequest =
            serde_json::from_value(json!({"kind":"open", "path":repo.path()})).unwrap();
        let ws = request.load(&current.design_systems).unwrap();
        assert!(ws.documents.is_empty());
        assert!(ws.repo_scanned_components.iter().any(|c| c.name == "Panel"));
    }

    #[test]
    fn blank_projects_reopen_with_the_chosen_size_and_profile() {
        let parent = tempfile::tempdir().unwrap();
        let current = WorkspaceState::empty();
        for (preset, size) in [
            ("desktop", (1440., 900.)),
            ("mobile", (390., 844.)),
            ("tablet", (768., 1024.)),
        ] {
            let request: ProjectRequest = serde_json::from_value(json!({
                "kind":"create", "parent":parent.path(), "name":preset, "profileId":"shadcn-ui",
                "source":{"mode":"blank", "preset":preset}
            })).unwrap();
            let steps = std::cell::RefCell::new(Vec::new());
            let created = request.load_reporting(&current.design_systems, &|step| steps.borrow_mut().push(step)).unwrap();
            assert_eq!(steps.into_inner(), [Step::Reading, Step::App, Step::Copying, Step::Opening]);
            let ws = open(created.target_repo_path.as_deref().unwrap()).unwrap();
            assert_eq!(ws.active_ds().id, "shadcn-ui");
            assert_eq!(ws.documents.len(), 2);
            let screen = ws.documents.iter().find(|d| d.role == DocumentRole::Screen).unwrap();
            let frame = &screen.pages[0].children[0];
            assert_eq!((frame.width, frame.height), size);
            assert!(frame.children.is_empty());
            assert!(ws.history.by_doc.is_empty());
        }
    }

    /// The profiles come from the open project, which can have a set of its own.
    #[test]
    fn a_new_project_does_not_inherit_the_set_of_the_open_one() {
        let mut store = DesignSystemStore::default();
        for ds in &mut store.profiles {
            ds.agent_toolkit = Some(Default::default());
        }
        let parent = tempfile::tempdir().unwrap();
        for source in [json!({"mode":"code"}), json!({"mode":"blank", "preset":"mobile"})] {
            let name = source["mode"].as_str().unwrap().to_owned();
            let request: ProjectRequest = serde_json::from_value(json!({
                "kind":"create", "parent":parent.path(), "name":name, "profileId":"shadcn-ui", "source":source
            })).unwrap();
            let ws = request.load(&store).unwrap();
            assert!(ws.active_ds().agent_toolkit.is_none());
            let written = fs::read_to_string(parent.path().join(name).join(".braid/design-systems.json")).unwrap();
            assert!(!written.contains("agentToolkit"), "{written}");
        }
    }

    #[test]
    fn built_in_templates_work_with_every_built_in_profile() {
        let store = DesignSystemStore::default();
        let parent = tempfile::tempdir().unwrap();
        for profile in &store.profiles {
            let ws = ProjectRequest::Create {
                parent: parent.path().into(),
                name: profile.id.clone(),
                profile_id: profile.id.clone(),
                source: Source::Template { template: Template::Checkout },
            }
            .load(&store)
            .unwrap();
            assert_eq!(ws.active_ds().id, profile.id);
            assert!(ws.documents.iter().any(|d| d.role == DocumentRole::DesignSystem));
            let screen = ws.documents.iter().find(|d| d.role == DocumentRole::Screen).unwrap();
            let frame = &screen.pages[0].children[0];
            let ir = crate::figma::ir::build_design_ir(frame, &ws.active_ds().code_connect, &[]);
            assert!(ir.audit.total_instances > 0, "{}", profile.id);
            assert_eq!(ir.audit.unmapped_instances, 0, "{}", profile.id);
        }
    }

    #[test]
    fn a_project_is_created_without_copied_skills() {
        let store = DesignSystemStore::default();
        let parent = tempfile::tempdir().unwrap();
        for profile in &store.profiles {
            let sources = [
                ("telas", Source::Template { template: Template::Login }),
                ("codigo", Source::Code),
            ];
            for (name, source) in sources {
                let ws = ProjectRequest::Create {
                    parent: parent.path().into(),
                    name: format!("{}-{name}", profile.id),
                    profile_id: profile.id.clone(),
                    source,
                }
                .load(&store)
                .unwrap();
                let root = ws.target_repo_path.unwrap();
                for home in [".agents", ".claude"] {
                    assert!(!root.join(home).exists(), "{} {name}: {home}", profile.id);
                }
                let mut files = walkdir::WalkDir::new(&root).into_iter().map(|entry| entry.unwrap());
                assert!(!files.any(|entry| entry.file_name() == "SKILL.md"), "{} {name}", profile.id);
            }
        }
    }

    #[test]
    fn templates_use_configured_profiles_and_keep_their_editable_layers() {
        let mut current = WorkspaceState::empty();
        let mut ds = current.active_ds().clone();
        ds.id = "custom".into();
        ds.name = "Minha marca".into();
        ds.brand_color = "#12AB78".into();
        ds.is_builtin = false;
        ds.code_connect.entries[0].component_name = "EquipeButton".into();
        current.design_systems.profiles.push(ds.clone());
        let parent = tempfile::tempdir().unwrap();
        for template in [Template::Login, Template::Dashboard, Template::Checkout] {
            let frame = preview(&current.design_systems, &ds.id, template.clone())
                .unwrap()
                .frame;
            let ws = ProjectRequest::Create {
                parent: parent.path().into(),
                name: frame.name.clone(),
                profile_id: ds.id.clone(),
                source: Source::Template { template },
            }
            .load(&current.design_systems)
            .unwrap();
            let result = &ws.documents[0].pages[0].children[0];
            assert_eq!(frame.name, result.name);
            assert_eq!(ws.active_ds().id, "custom");
            assert!(result.children.iter().any(|n| n
                .text
                .as_ref()
                .is_some_and(|t| t.characters == "Minha marca")));
            let paint = result.children[0].fills[0].color.as_ref().unwrap();
            assert_eq!((paint.g * 255.).round(), 171.);
            assert!(result.children.iter().any(|n| n.instance_ref.is_some()));
            assert!(ws.history.by_doc.is_empty());
        }
    }

    #[test]
    fn light_brand_colors_produce_legible_button_labels() {
        // Generic frame_spec path with a light brand color picks dark text (#000000)
        let mut store = DesignSystemStore::default();
        let mut light_brand = store.active().clone();
        light_brand.id = "light-brand-test".into();
        light_brand.brand_color = "#E4E4E7".into();
        light_brand.is_builtin = false;
        store.profiles.push(light_brand);
        let frame = preview(&store, "light-brand-test", Template::Login)
            .unwrap()
            .frame;
        let label = frame
            .children
            .iter()
            .flat_map(|n| &n.children)
            .find(|n| n.text.as_ref().is_some_and(|t| t.characters == "Entrar"))
            .unwrap();
        assert_eq!(label.fills[0].color.as_ref().unwrap().to_hex(), "#000000");

        // Real-instance shadcn-ui Login template uses dark foreground (#18181B) on light primary (#FAFAFA)
        let shadcn_frame = preview(&store, "shadcn-ui", Template::Login)
            .unwrap()
            .frame;
        fn find_text<'a>(n: &'a crate::figma::parser::FigNode, text: &str) -> Option<&'a crate::figma::parser::FigNode> {
            if n.text.as_ref().is_some_and(|t| t.characters == text) {
                return Some(n);
            }
            n.children.iter().find_map(|c| find_text(c, text))
        }
        let shadcn_label = find_text(&shadcn_frame, "Entrar").unwrap();
        assert_eq!(
            shadcn_label.fills[0].color.as_ref().unwrap().to_hex(),
            "#18181B"
        );
    }

    #[test]
    fn agent_folders_open_with_the_project_without_scanning_unrelated_or_linked_folders() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        for dir in ["design", "apresentacoes", "src"] {
            fs::create_dir(root.join(dir)).unwrap();
            fs::write(root.join(dir).join("Home.fig"), b"").unwrap();
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.join("src"), root.join("apresentações")).unwrap();
        assert_eq!(
            project_figs(root).unwrap(),
            [
                root.join("apresentacoes/Home.fig"),
                root.join("design/Home.fig")
            ]
        );
    }

    #[test]
    fn libraries_and_screens_are_told_apart_by_their_names() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("Biblioteca.ds.fig"), generate_sample_design_system_fig().unwrap()).unwrap();
        fs::write(dir.path().join("Telas.fig"), generate_sample_screen_fig().unwrap()).unwrap();
        let ws = open(dir.path()).unwrap();
        assert_eq!(ws.documents.len(), 2);
        assert!(matches!(ws.documents[0].role, DocumentRole::DesignSystem));
        assert!(matches!(ws.documents[1].role, DocumentRole::Screen));
        assert_eq!(ws.raw_archives.len(), 2);
    }

    #[test]
    fn imported_fig_is_an_independent_copy_and_failed_creation_is_non_destructive() {
        let parent = tempfile::tempdir().unwrap();
        let path = parent.path().join("origem.fig");
        let source = || {
            Source::Figma { path: path.clone(), origin: None }
                .resolve(&DesignSystemStore::default(), "shadcn-ui", Library::local)
                .unwrap()
        };
        fs::write(&path, b"broken").unwrap();
        for name in ["../escape", "a/b", "..", " ", "Projeto"] {
            assert!(create(parent.path(), name, source(), &|_| ()).is_err());
        }
        assert_eq!(fs::read_dir(parent.path()).unwrap().count(), 1);
        let original = generate_sample_screen_fig().unwrap();
        fs::write(&path, &original).unwrap();
        let ws = create(parent.path(), "Projeto", source(), &|_| ()).unwrap();
        let destination = Path::new(ws.documents[0].file_path.as_ref().unwrap());
        assert_eq!(fs::read(destination).unwrap(), original);
        fs::write(destination, b"edited").unwrap();
        assert!(create(parent.path(), "Projeto", source(), &|_| ()).is_err());
        assert_eq!(fs::read(destination).unwrap(), b"edited");
        assert_eq!(fs::read(path).unwrap(), original);
    }

    #[test]
    fn created_projects_include_a_runnable_app() {
        let parent = tempfile::tempdir().unwrap();
        let fig = parent.path().join("origem.fig");
        fs::write(&fig, generate_sample_screen_fig().unwrap()).unwrap();
        for (name, source) in [
            ("Em branco", json!({"mode":"blank", "preset":"desktop"})),
            ("Modelo", json!({"mode":"template", "template":"login"})),
            ("Do Figma", json!({"mode":"figma", "path":fig})),
            ("Da Community", json!({"mode":"figma", "path":fig, "origin": {
                "title": "Kit", "url": "https://www.figma.com/community/file/12", "author": "Estúdio", "license": "MIT"
            }})),
        ] {
            let request: ProjectRequest = serde_json::from_value(json!({
                "kind":"create", "parent":parent.path(), "name":name, "profileId":"shadcn-ui",
                "source":source
            }))
            .unwrap();
            let ws = request.load(&DesignSystemStore::default()).unwrap();
            let root = ws.target_repo_path.as_deref().unwrap();
            for file in ["package.json", "package-lock.json", "src/App.tsx", ".gitignore", "Telas.fig"] {
                assert!(root.join(file).is_file(), "{name}: {file}");
            }
            let readme = fs::read_to_string(root.join("README.md")).unwrap();
            assert_eq!(readme.contains("## Origem do design"), name == "Da Community", "{readme}");
            assert!(ws
                .repo_scanned_components
                .iter()
                .any(|c| c.name == "Button" && c.id.starts_with("repo-")));
            // Read back from disk by `open`, so agents are pointed at a stylesheet that exists.
            let targets = &ws.active_ds().token_config.target_files;
            assert_eq!(targets, &[crate::workspace::web_app::THEME_FILE]);
            assert!(root.join(&targets[0]).is_file());
        }
    }

    #[test]
    fn a_scan_of_a_created_app_keeps_the_saved_modes() {
        let parent = tempfile::tempdir().unwrap();
        let mut store = DesignSystemStore::default();
        let mut personal = store.active().clone();
        personal.id = "minha-marca".into();
        personal.is_builtin = false;
        store.profiles.push(personal);
        for profile in ["shadcn-ui", "shadcn-base-ui", "minha-marca"] {
            let request: ProjectRequest = serde_json::from_value(json!({
                "kind":"create", "parent":parent.path(), "name":profile, "profileId":profile,
                "source":{"mode":"blank", "preset":"desktop"}
            }))
            .unwrap();
            let ws = request.load(&store).unwrap();
            let root = ws.target_repo_path.as_deref().unwrap();
            let mut ds = ws.active_ds().clone();
            assert_eq!(ds.token_config.mode_strategy, "class-dark", "{profile}");
            for modes in ["class-dark", "none"] {
                ds.token_config.mode_strategy = modes.into();
                let scan = crate::design_systems::tokens_scanner::scan_repository_tokens(root, &ds, &[], &[]).unwrap();
                assert_eq!(scan.detected_mode_strategy, modes, "{profile}");
            }
        }
    }

    #[test]
    fn failed_creation_removes_only_its_own_files() {
        let parent = tempfile::tempdir().unwrap();
        let target = parent.path().join("Projeto");
        let foreign = target.clone();
        let files = [
            ("Telas.fig", generate_sample_screen_fig().unwrap()),
            ("src/lib/a.ts", b"a".to_vec()),
            ("src/App.tsx", b"gerado".to_vec()),
            ("src/main.tsx", b"main".to_vec()),
        ];
        // Another program writes in the new folder right before `src/App.tsx` is created.
        let files = files.into_iter().map(move |(path, bytes)| {
            if path == "src/App.tsx" {
                fs::write(foreign.join(path), "de outra pessoa").unwrap();
                fs::write(foreign.join("notas.txt"), "notas").unwrap();
            }
            (path.to_owned(), bytes)
        });

        assert!(write_project(&target, files, &|_| ()).is_err());

        let mut left: Vec<_> = walkdir::WalkDir::new(&target)
            .min_depth(1)
            .into_iter()
            .map(|entry| entry.unwrap().path().strip_prefix(&target).unwrap().to_owned())
            .collect();
        left.sort();
        assert_eq!(left, ["notas.txt", "src", "src/App.tsx"].map(PathBuf::from));
        let app = fs::read_to_string(target.join("src/App.tsx")).unwrap();
        assert_eq!(app, "de outra pessoa");
    }

    #[test]
    fn failed_creation_leaves_nothing_behind() {
        let parent = tempfile::tempdir().unwrap();
        // Everything is written before the invalid design is found.
        let files = ProjectFiles {
            credit: String::new(),
            ds: profile(&DesignSystemStore::default(), "shadcn-ui").unwrap(),
            screen: Some(b"broken".to_vec()),
            library: Some(generate_sample_design_system_fig().unwrap()),
        };
        assert!(create(parent.path(), "Projeto", files, &|_| ()).is_err());
        assert_eq!(fs::read_dir(parent.path()).unwrap().count(), 0);
    }

    #[test]
    fn creating_a_shadcn_project_writes_biblioteca_ds_fig_and_resolves_template_instances() {
        let parent = tempfile::tempdir().unwrap();
        let store = DesignSystemStore::with_builtin_presets();

        // Blank project
        let blank_req: ProjectRequest = serde_json::from_value(json!({
            "kind": "create",
            "parent": parent.path(),
            "name": "ShadcnBlank",
            "profileId": "shadcn-ui",
            "source": { "mode": "blank", "preset": "desktop" }
        }))
        .unwrap();
        let blank_ws = blank_req.load(&store).unwrap();
        assert_eq!(blank_ws.documents.len(), 2);
        assert!(blank_ws.documents.iter().any(|d| d.name == "Biblioteca.ds.fig" && d.role == DocumentRole::DesignSystem));
        assert!(blank_ws.documents.iter().any(|d| d.name == "Telas.fig" && d.role == DocumentRole::Screen));

        // Login template project
        let login_req: ProjectRequest = serde_json::from_value(json!({
            "kind": "create",
            "parent": parent.path(),
            "name": "ShadcnLogin",
            "profileId": "shadcn-ui",
            "source": { "mode": "template", "template": "login" }
        }))
        .unwrap();
        let login_ws = login_req.load(&store).unwrap();
        assert_eq!(login_ws.documents.len(), 2);
        let screen = login_ws.documents.iter().find(|d| d.name == "Telas.fig").unwrap();
        let root = &screen.pages[0].children[0];
        let ir = crate::figma::ir::build_design_ir(root, &login_ws.active_ds().code_connect, &[]);
        assert!(ir.audit.total_instances >= 5);
        assert_eq!(ir.audit.unmapped_instances, 0, "unmapped: {:?}", ir.audit.unmapped_components);
        assert_eq!(ir.audit.coverage_percent, Some(100.0));
    }

    fn code_project(parent: &Path, profile: &str, store: &DesignSystemStore) -> PathBuf {
        let request: ProjectRequest = serde_json::from_value(json!({
            "kind":"create", "parent":parent, "name":profile, "profileId":profile,
            "source":{"mode":"code"}
        }))
        .unwrap();
        request.load(store).unwrap().target_repo_path.unwrap()
    }

    #[test]
    fn code_projects_have_a_library_and_no_screens() {
        let parent = tempfile::tempdir().unwrap();
        let store = DesignSystemStore::with_builtin_presets();
        for profile in ["shadcn-ui", "shadcn-base-ui"] {
            let root = code_project(parent.path(), profile, &store);
            assert!(root.join("Biblioteca.ds.fig").is_file(), "{profile}");
            assert!(!root.join("Telas.fig").exists(), "{profile}");
            let ws = open(&root).unwrap();
            assert_eq!(ws.active_ds().id, profile);
            assert_eq!(ws.documents.len(), 1, "{profile}");
            assert_eq!(ws.documents[0].role, DocumentRole::DesignSystem);
            assert!(ws.pending_theme_references.is_empty() && ws.history.by_doc.is_empty());
            let readme = fs::read_to_string(root.join("README.md")).unwrap();
            assert!(readme.contains("`Biblioteca.ds.fig`") && !readme.contains("Telas.fig"), "{readme}");
        }
    }

    #[test]
    fn code_projects_of_other_profiles_have_no_design() {
        let parent = tempfile::tempdir().unwrap();
        let mut store = DesignSystemStore::with_builtin_presets();
        let mut personal = store.active().clone();
        personal.id = "minha-marca".into();
        personal.is_builtin = false;
        store.profiles.push(personal);
        let root = code_project(parent.path(), "minha-marca", &store);
        let ws = open(&root).unwrap();
        assert_eq!(ws.active_ds().id, "minha-marca");
        assert!(ws.documents.is_empty());
        let readme = fs::read_to_string(root.join("README.md")).unwrap();
        assert!(!readme.contains(".fig"), "{readme}");
    }

    #[test]
    fn code_projects_start_with_an_empty_route_list() {
        let parent = tempfile::tempdir().unwrap();
        let store = DesignSystemStore::with_builtin_presets();
        for profile in ["shadcn-ui", "shadcn-base-ui"] {
            let root = code_project(parent.path(), profile, &store);
            let read = |file: &str| fs::read_to_string(root.join(file)).unwrap();
            assert_eq!(read_routes(&read("src/routes.ts")), Some(vec![]));
            assert!(!root.join("src/components/PendingScreen.tsx").exists());
            let guide = read("AGENTS.md");
            assert!(guide.contains("src/routes.ts") && guide.contains("src/pages/"), "{guide}");
            for file in ["AGENTS.md", "README.md", "src/App.tsx"] {
                assert!(!read(file).contains("PendingScreen"), "{file}");
            }
            // The guide teaches the shape that the screen selector reads.
            let example = guide.split("```ts\n").nth(1).and_then(|rest| rest.split("```").next()).unwrap();
            let routes = read_routes(example).expect(example);
            assert!(routes.len() == 1 && routes[0].file.is_some(), "{routes:?}");
        }
    }
}
