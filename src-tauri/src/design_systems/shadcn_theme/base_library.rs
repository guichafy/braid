//! Creates `Biblioteca.ds.fig` for a project that never had a design, with the colors and the radius
//! that its CSS already has. The code of the project is only read.
use super::project_css::{read_project_theme, ProjectTheme};
use super::{apply_theme_to_workspace_as, theme_context, RadiusSource, ShadcnThemeInput};
use crate::acp::files::scoped_entry;
use crate::design_systems::registry::DetectedShadcnConfig;
use crate::design_systems::DesignSystemStore;
use crate::error::{AppError, AppResult};
use crate::figma::image_recovery::supply_from_opened_fig;
use crate::figma::parser::{
    parse_fig_bytes_with_archive, resolve_cross_file_references, DocumentRole, ParsedFigDocument, RawFigArchive,
};
use crate::figma::roundtrip::serialize_document_to_fig_bytes;
use crate::figma::shadcn_kit::generate_shadcn_design_system_fig;
use crate::fs_atomic::create_file;
use crate::workspace::WorkspaceState;
use serde::Serialize;
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

const FILE: &str = "Biblioteca.ds.fig";

/// Where the theme of the base came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum BaseTheme {
    Project,
    Default,
    /// The folder already had the file.
    Existing,
}

#[derive(Debug)]
pub(crate) struct BaseLibrary {
    document: ParsedFigDocument,
    archive: RawFigArchive,
    pub theme: BaseTheme,
    pub skipped: Vec<String>,
}

/// Writes the base in `root`, or opens the one that the folder already has. Without a repository the
/// library stays in memory, with the default theme.
pub(crate) fn create_base_library(
    root: Option<&Path>,
    config: Option<&DetectedShadcnConfig>,
    profiles: &DesignSystemStore,
) -> AppResult<BaseLibrary> {
    let Some(root) = root else {
        let (document, archive) = parse(&generate_shadcn_design_system_fig()?, None)?;
        return Ok(BaseLibrary { document, archive, theme: BaseTheme::Default, skipped: Vec::new() });
    };
    if let Some(library) = existing(root)? {
        return Ok(library);
    }
    let project = config.and_then(|config| read_project_theme(root, config));
    let mut bytes = generate_shadcn_design_system_fig()?;
    if let Some(theme) = &project {
        bytes = themed(&bytes, theme, profiles)?;
    }
    let path = scoped_entry(root, FILE).map_err(|_| linked())?;
    // Reading the final bytes first means that a base with a problem never reaches the folder.
    let (document, archive) = parse(&bytes, Some(&path))?;
    if let Some(library) = write(root, &path, &bytes)? {
        return Ok(library);
    }
    let (theme, skipped) = match project {
        Some(theme) => (BaseTheme::Project, theme.skipped),
        None => (BaseTheme::Default, Vec::new()),
    };
    Ok(BaseLibrary { document, archive, theme, skipped })
}

/// Another program can create the file while the base is generated. It stays as it is and is returned.
fn write(root: &Path, path: &Path, bytes: &[u8]) -> AppResult<Option<BaseLibrary>> {
    let Err(error) = create_file(path, bytes) else { return Ok(None) };
    let found = if error.kind() == ErrorKind::AlreadyExists { existing(root)? } else { None };
    found.map(Some).ok_or_else(|| {
        invalid("Não foi possível criar a Biblioteca.ds.fig na pasta do projeto. Confira as permissões e o espaço em disco.")
    })
}

fn existing(root: &Path) -> AppResult<Option<BaseLibrary>> {
    let path = scoped_entry(root, FILE).map_err(|_| linked())?;
    if !path.exists() {
        return Ok(None);
    }
    let (document, archive) = fs::read(&path).map_err(AppError::from)
        .and_then(|bytes| parse(&bytes, Some(&path)))
        .map_err(|_| invalid("Não foi possível abrir a Biblioteca.ds.fig desta pasta. O arquivo não foi alterado. Confira se ele é um .fig válido."))?;
    Ok(Some(BaseLibrary { document, archive, theme: BaseTheme::Existing, skipped: Vec::new() }))
}

fn parse(bytes: &[u8], path: Option<&Path>) -> AppResult<(ParsedFigDocument, RawFigArchive)> {
    let path = path.map(|path| path.to_string_lossy().into_owned());
    let (mut document, archive) = parse_fig_bytes_with_archive(bytes, path, FILE.into(), DocumentRole::DesignSystem)?;
    // The name inside the file may be another one.
    document.name = FILE.into();
    Ok((document, archive))
}

/// Applies the theme in a workspace that has only the library, so the history and the profiles of
/// the open project know nothing about it.
fn themed(bytes: &[u8], theme: &ProjectTheme, profiles: &DesignSystemStore) -> AppResult<Vec<u8>> {
    let (document, archive) = parse(bytes, None)?;
    let mut ws = WorkspaceState::empty_with(None, None);
    ws.design_systems = profiles.clone();
    ws.documents = vec![document];
    let mut input = ShadcnThemeInput {
        source_revision: Some(theme_context(&ws, None, None)?.source_revision),
        edits: vec!["css".into()],
        css: Some(theme.css.clone()),
        ..Default::default()
    };
    if let Some(radius) = &theme.radius {
        input.edits.push("radius".into());
        input.radius = Some(radius.clone());
        input.radius_source = Some(RadiusSource::Custom);
    }
    apply_theme_to_workspace_as(&mut ws, &input, false, None, "user")?;
    let document = &ws.documents[0];
    let changes = ws.history.by_doc.get(&document.id).cloned().unwrap_or_default();
    serialize_document_to_fig_bytes(document, Some(&archive), &changes.mutated_node_ids, &changes.deleted_node_ids)
}

/// Whether the workspace already has a shadcn/ui library.
pub(crate) fn is_open(ws: &WorkspaceState) -> bool {
    ws.documents.iter().any(|doc| {
        let has = |name: &str| doc.variable_collections.iter().any(|collection| collection.name == name);
        doc.role == DocumentRole::DesignSystem && has("Theme") && has("Style")
    })
}

impl BaseLibrary {
    /// Adds the library to the project it was created for, which may not be the open one anymore.
    /// `false` when the library is already open.
    pub(crate) fn enter(mut self, ws: &mut WorkspaceState, root: Option<&Path>) -> AppResult<bool> {
        if ws.target_repo_path.as_deref() != root {
            return Err(invalid("O projeto aberto mudou antes de a base ficar pronta. Nada foi adicionado a ele."));
        }
        let file = |doc: &ParsedFigDocument| Path::new(doc.file_path.as_deref()?).canonicalize().ok();
        let own = file(&self.document);
        if is_open(ws) || (own.is_some() && ws.documents.iter().any(|doc| file(doc) == own)) {
            return Ok(false);
        }
        for other in &mut ws.documents {
            supply_from_opened_fig(&mut self.document, other);
            supply_from_opened_fig(other, &self.document);
        }
        ws.raw_archives.insert(self.document.id.clone(), self.archive);
        ws.documents.insert(0, self.document);
        resolve_cross_file_references(&mut ws.documents);
        Ok(true)
    }
}

fn linked() -> AppError {
    invalid("A Biblioteca.ds.fig desta pasta é um link ou não pode ser acessada. Nada foi criado.")
}

fn invalid(message: &str) -> AppError {
    AppError::InvalidInput(message.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::editor::components::list_component_sets;
    use crate::editor::create_blank_document;
    use crate::figma::parser::FigNode;
    use crate::workspace::project::ProjectRequest;
    use serde_json::json;
    use std::collections::BTreeMap;
    use std::path::PathBuf;

    const CSS: &str = "@import './cores.css';\n@layer base { :root { --primary: var(--marca); --radius: 0.25rem; } }\n.dark { --marca: #ABCDEF; --card: oklch(0.2 0 0); }";

    /// A repository with shadcn/ui and without any `.fig`.
    fn repository(css: &str) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let write = |path: &str, text: &str| {
            let path = dir.path().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        };
        write("components.json", &json!({
            "style": "new-york", "tsx": true,
            "tailwind": { "css": "src/index.css", "cssVariables": true },
            "aliases": { "components": "@/components", "ui": "@/components/ui", "utils": "@/lib/utils" },
        }).to_string());
        write("src/index.css", css);
        write("src/cores.css", ":root { --marca: #123456; }");
        DesignSystemStore::with_builtin_presets().save_to_path(dir.path()).unwrap();
        dir
    }

    fn open(root: &Path) -> WorkspaceState {
        ProjectRequest::Open { path: root.into() }.load(&DesignSystemStore::with_builtin_presets()).unwrap()
    }

    fn create(ws: &WorkspaceState) -> AppResult<BaseLibrary> {
        create_base_library(ws.target_repo_path.as_deref(), ws.detected_shadcn.as_ref(), &ws.design_systems)
    }

    /// Every file of the folder with its bytes.
    fn files(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
        let mut files = BTreeMap::new();
        let mut folders = vec![root.to_owned()];
        while let Some(folder) = folders.pop() {
            for entry in fs::read_dir(folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    folders.push(path);
                } else {
                    files.insert(path.strip_prefix(root).unwrap().into(), fs::read(path).unwrap());
                }
            }
        }
        files
    }

    fn fills<'a>(node: &'a FigNode, token: &str, found: &mut Vec<&'a FigNode>) {
        if node.bound_variables.get("fill").is_some_and(|name| name == token) {
            found.push(node);
        }
        node.children.iter().for_each(|child| fills(child, token, found));
    }

    #[test]
    fn the_base_starts_with_the_theme_of_the_project() {
        let dir = repository(CSS);
        let before = files(dir.path());
        let mut ws = open(dir.path());
        let library = create(&ws).unwrap();
        assert_eq!((library.theme, library.skipped.as_slice()), (BaseTheme::Project, [].as_slice()));

        // The open project gets only the finished document.
        let root = ws.target_repo_path.clone();
        assert!(library.enter(&mut ws, root.as_deref()).unwrap());
        assert_eq!(ws.documents.len(), 1);
        assert!(ws.history.by_doc.is_empty() && ws.pending_theme_references.is_empty());
        assert!(ws.raw_archives.contains_key(&ws.documents[0].id));

        let mut after = files(dir.path());
        assert!(after.remove(Path::new(FILE)).is_some());
        assert_eq!(after, before);

        let reopened = open(dir.path());
        for ws in [&ws, &reopened] {
            let doc = &ws.documents[0];
            assert_eq!((doc.name.as_str(), doc.role.clone()), (FILE, DocumentRole::DesignSystem));
            let path = PathBuf::from(doc.file_path.as_deref().unwrap());
            assert_eq!(path, root.as_deref().unwrap().join(FILE));
            let context = theme_context(ws, None, None).unwrap();
            assert_eq!(context.light_tokens["--primary"], "#123456");
            assert_eq!(context.dark_tokens["--primary"], "#ABCDEF");
            assert_eq!(context.radius, "0.25rem");
            // What the CSS does not have keeps the default.
            assert_eq!(context.light_tokens["--card"], "#FFFFFF");
            assert_eq!(list_component_sets(&ws.documents).len(), 20);
            let mut primary = Vec::new();
            doc.pages.iter().for_each(|page| fills(page, "color/primary", &mut primary));
            assert!(primary.len() > 10);
            for node in primary {
                let color = node.fills[0].color.as_ref().unwrap().to_hex();
                assert!(["#123456", "#ABCDEF"].contains(&color.as_str()), "{}: {color}", node.name);
            }
        }
    }

    /// The dark borders that `shadcn init` writes are white with some opacity.
    #[test]
    fn colors_with_opacity_reach_the_saved_library() {
        for (css, border) in [
            ("@import \"tw-animate-css\"; @custom-variant dark (&:is(.dark *));\n@theme inline { --color-border: var(--border); --radius-sm: calc(var(--radius) - 4px); }\n:root { --radius: 0.625rem; --border: oklch(0.922 0 0); } .dark { --border: oklch(1 0 0 / 10%); --input: oklch(1 0 0 / 15%); }", "#FFFFFF1A"),
            ("@tailwind base; @layer base { :root { --radius: 10px; --border: 214.3 31.8% 91.4%; } .dark { --border: 0 0% 100% / 0.5; } }", "#FFFFFF80"),
        ] {
            let dir = repository(css);
            let library = create(&open(dir.path())).unwrap();
            assert_eq!((library.theme, library.skipped.len()), (BaseTheme::Project, 0));
            let context = theme_context(&open(dir.path()), None, None).unwrap();
            assert_eq!(context.dark_tokens["--border"], border);
            assert_eq!(context.radius, "0.625rem");
        }
    }

    #[test]
    fn a_project_without_readable_colors_gets_the_default_theme() {
        let dir = repository("@import 'tailwindcss';");
        let library = create(&open(dir.path())).unwrap();
        assert_eq!((library.theme, library.skipped.len()), (BaseTheme::Default, 0));
        let context = theme_context(&open(dir.path()), None, None).unwrap();
        assert_eq!([&context.light_tokens, &context.dark_tokens].map(|mode| mode["--primary"].as_str()), ["#18181B", "#FAFAFA"]);
        assert_eq!(context.radius, "0.5rem");

        let dir = repository(":root { --primary: #123456; --ring: color-mix(in oklab, red, blue); --radius: calc(1rem - 2px); }");
        let library = create(&open(dir.path())).unwrap();
        assert_eq!(library.theme, BaseTheme::Project);
        assert_eq!(library.skipped, ["--ring", "--radius"]);
    }

    #[test]
    fn an_existing_library_is_opened_and_never_replaced() {
        let dir = repository(CSS);
        let mut ws = open(dir.path());
        let bytes = generate_shadcn_design_system_fig().unwrap();
        fs::write(dir.path().join(FILE), &bytes).unwrap();
        let library = create(&ws).unwrap();
        assert_eq!((library.theme, library.skipped.len()), (BaseTheme::Existing, 0));
        let root = ws.target_repo_path.clone();
        assert!(library.enter(&mut ws, root.as_deref()).unwrap());
        assert_eq!(ws.documents[0].name, FILE);
        assert_eq!(theme_context(&ws, None, None).unwrap().light_tokens["--primary"], "#18181B");
        assert_eq!(fs::read(dir.path().join(FILE)).unwrap(), bytes);

        // The same when the file appears only while the base is generated.
        let late = write(dir.path(), &dir.path().join(FILE), b"new base").unwrap().unwrap();
        assert_eq!(late.theme, BaseTheme::Existing);
        assert_eq!(fs::read(dir.path().join(FILE)).unwrap(), bytes);
    }

    #[test]
    fn what_cannot_be_opened_or_written_adds_nothing() {
        let message = |dir: &tempfile::TempDir| create(&open(dir.path())).unwrap_err().to_string();

        let dir = repository(CSS);
        let ws = open(dir.path());
        fs::write(dir.path().join(FILE), b"not a fig").unwrap();
        let error = create(&ws).unwrap_err().to_string();
        assert!(error.contains("Não foi possível abrir a Biblioteca.ds.fig"), "{error}");
        assert_eq!(fs::read(dir.path().join(FILE)).unwrap(), b"not a fig");

        let dir = repository(CSS);
        fs::create_dir(dir.path().join(FILE)).unwrap();
        let error = message(&dir);
        assert!(error.contains("Não foi possível abrir a Biblioteca.ds.fig"), "{error}");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let outside = tempfile::tempdir().unwrap();
            let target = outside.path().join("fora.fig");
            let dir = repository(CSS);
            // Also while nothing exists there: writing would follow the link.
            std::os::unix::fs::symlink(&target, dir.path().join(FILE)).unwrap();
            let error = message(&dir);
            assert!(error.contains("link"), "{error}");
            assert!(!target.exists());
            fs::write(&target, generate_shadcn_design_system_fig().unwrap()).unwrap();
            assert_eq!(message(&dir), error);

            let dir = repository(CSS);
            fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o555)).unwrap();
            let error = message(&dir);
            fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o755)).unwrap();
            assert!(error.contains("Não foi possível criar a Biblioteca.ds.fig"), "{error}");
            assert!(!dir.path().join(FILE).exists());
        }
    }

    #[test]
    fn the_library_enters_only_the_project_it_was_created_for() {
        let (dir, other) = (repository(CSS), repository(CSS));
        let library = create(&open(dir.path())).unwrap();
        let root = dir.path().canonicalize().unwrap();
        let mut ws = open(other.path());
        assert!(library.enter(&mut ws, Some(&root)).is_err());
        assert!(ws.documents.is_empty() && ws.raw_archives.is_empty());
        assert!(!other.path().join(FILE).exists());

        // A project closed meanwhile, or opened after a request without one.
        let library = create_base_library(None, None, &ws.design_systems).unwrap();
        assert!(library.enter(&mut ws, None).is_err());
        assert!(ws.documents.is_empty());
    }

    #[test]
    fn a_library_that_is_already_open_is_not_added_again() {
        let dir = repository(CSS);
        let mut ws = open(dir.path());
        let root = ws.target_repo_path.clone();
        assert!(!is_open(&ws));
        for added in [true, false] {
            assert_eq!(create(&ws).unwrap().enter(&mut ws, root.as_deref()).unwrap(), added);
            assert!(is_open(&ws));
            assert_eq!((ws.documents.len(), ws.raw_archives.len()), (1, 1));
        }

        // A file with this name may have no theme at all and still be open.
        let dir = repository(CSS);
        let blank = create_blank_document("Blank".into(), DocumentRole::DesignSystem, None);
        let bytes = serialize_document_to_fig_bytes(
            &blank, None, &Default::default(), &Default::default(),
        ).unwrap();
        fs::write(dir.path().join(FILE), bytes).unwrap();
        let mut ws = open(dir.path());
        assert!(!is_open(&ws));
        let root = ws.target_repo_path.clone();
        assert!(!create(&ws).unwrap().enter(&mut ws, root.as_deref()).unwrap());
        assert_eq!(ws.documents.len(), 1);
    }

    #[test]
    fn without_a_repository_the_library_stays_in_memory() {
        let mut ws = WorkspaceState::empty_with(None, None);
        let library = create(&ws).unwrap();
        assert_eq!(library.theme, BaseTheme::Default);
        assert!(library.enter(&mut ws, None).unwrap());
        assert_eq!((ws.documents[0].name.as_str(), &ws.documents[0].file_path), (FILE, &None));
        assert!(ws.history.by_doc.is_empty());
    }
}
