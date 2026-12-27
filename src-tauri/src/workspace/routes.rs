//! The pages of the app, as `src/routes.ts` lists them. The file is only parsed, never run, and
//! agents rewrite it: anything that is not a plain list reads as no list at all.
use super::editor_link::project_file;
use crate::acp::files::scoped_entry;
use crate::error::{AppError, AppResult};
use crate::ManagedAppState;
use serde::Serialize;
use std::io::Read;
use std::path::Path;
use tauri::State;
use tree_sitter::{Node, Parser};

const FILE: &str = "src/routes.ts";
const MAX_BYTES: u64 = 256 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct AppRoute {
    pub path: String,
    pub name: String,
    pub file: Option<String>,
}

/// `None` when the file is not a plain list this can read. `file` has the path as the import gives it,
/// which `page_file` looks for in the project.
pub(crate) fn read_routes(source: &str) -> Option<Vec<AppRoute>> {
    let mut parser = Parser::new();
    parser.set_language(&tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into()).ok()?;
    let tree = parser.parse(source, None)?;
    let root = tree.root_node();
    if root.has_error() {
        return None;
    }
    let text = |node: Node| &source[node.byte_range()];
    let mut imports = Vec::new();
    let mut list = None;
    for statement in named(root) {
        match statement.kind() {
            "import_statement" => imports.extend(page_imports(statement, source).unwrap_or_default()),
            "export_statement" => {
                let Some(declaration) = statement.child_by_field_name("declaration") else { continue };
                for declarator in named(declaration) {
                    if declarator.child_by_field_name("name").is_some_and(|name| text(name) == "routes") {
                        list = declarator.child_by_field_name("value");
                    }
                }
            }
            // A statement that may change the list, such as `routes.push(...)`.
            "expression_statement" | "for_statement" | "for_in_statement" | "if_statement" => return None,
            _ => {}
        }
    }
    let mut list = list?;
    while matches!(list.kind(), "as_expression" | "satisfies_expression") {
        list = list.named_child(0)?;
    }
    if list.kind() != "array" {
        return None;
    }
    named(list)
        .into_iter()
        .map(|item| {
            if item.kind() != "object" {
                return None;
            }
            let (mut path, mut name, mut page) = (None, None, None);
            for property in named(item) {
                if property.kind() == "shorthand_property_identifier" {
                    match text(property) {
                        "Page" => page = Some("Page"),
                        "path" | "name" => return None,
                        _ => {}
                    }
                    continue;
                }
                if property.kind() != "pair" {
                    return None;
                }
                let key = property.child_by_field_name("key")?;
                let value = property.child_by_field_name("value")?;
                let key = match key.kind() {
                    "property_identifier" => text(key).to_owned(),
                    "string" => literal(key, source)?,
                    _ => return None,
                };
                match key.as_str() {
                    "path" => path = Some(literal(value, source)?),
                    "name" => name = Some(literal(value, source)?),
                    "Page" => page = (value.kind() == "identifier").then(|| text(value)),
                    _ => {}
                }
            }
            let file = imports.iter().find(|(local, _)| Some(*local) == page).map(|(_, file)| file.clone());
            Some(AppRoute { path: path?, name: name?, file })
        })
        .collect()
}

/// The children that are code, without the comments between them.
fn named(node: Node) -> Vec<Node> {
    let mut cursor = node.walk();
    let children = node.named_children(&mut cursor).filter(|child| child.kind() != "comment");
    children.collect()
}

/// The local names that an import takes from a page in `src/pages/`, each with the path of the page. An
/// import with a namespace gives none.
fn page_imports<'a>(statement: Node, source: &'a str) -> Option<Vec<(&'a str, String)>> {
    let from = literal(statement.child_by_field_name("source")?, source)?;
    let page = from.strip_prefix("@/pages/").or_else(|| from.strip_prefix("./pages/"))?;
    if page.contains('\\') || page.split('/').any(|part| matches!(part, "" | "." | "..")) {
        return None;
    }
    let file = format!("src/pages/{page}");
    let clause = named(statement).into_iter().find(|child| child.kind() == "import_clause")?;
    let mut locals = Vec::new();
    for child in named(clause) {
        match child.kind() {
            "identifier" => locals.push(child),
            "named_imports" => locals.extend(named(child).into_iter().filter_map(|specifier| {
                specifier.child_by_field_name("alias").or_else(|| specifier.child_by_field_name("name"))
            })),
            "namespace_import" => return None,
            _ => {}
        }
    }
    Some(locals.into_iter().map(|local| (&source[local.byte_range()], file.clone())).collect())
}

/// The value of a quoted string. A template string is not one.
fn literal(node: Node, source: &str) -> Option<String> {
    if node.kind() != "string" {
        return None;
    }
    let mut value = String::new();
    for part in named(node) {
        let text = &source[part.byte_range()];
        match part.kind() {
            "string_fragment" => value.push_str(text),
            "escape_sequence" => value.push(unescape(text)?),
            _ => return None,
        }
    }
    Some(value)
}

fn unescape(sequence: &str) -> Option<char> {
    let rest = sequence.strip_prefix('\\')?;
    Some(match rest.chars().next()? {
        'n' => '\n',
        't' => '\t',
        'r' => '\r',
        'b' => '\u{8}',
        'f' => '\u{c}',
        'v' => '\u{b}',
        '0' if rest.len() == 1 => '\0',
        'u' | 'x' => {
            let hex = rest[1..].trim_start_matches('{').trim_end_matches('}');
            char::from_u32(u32::from_str_radix(hex, 16).ok()?)?
        }
        other => other,
    })
}

/// The file of an imported page, when the project has one that can open: the path as it is, then
/// with `.tsx`, then the `index.tsx` of a folder. No other extension is tried.
fn page_file(repo: &Path, page: &str) -> Option<String> {
    let files = [page.to_owned(), format!("{page}.tsx"), format!("{page}/index.tsx")];
    files.into_iter().find(|file| project_file(repo, file).is_ok())
}

fn read_from(repo: &Path) -> Option<Vec<AppRoute>> {
    let path = scoped_entry(repo, FILE).ok()?;
    if !path.is_file() {
        return None;
    }
    let mut source = String::new();
    std::fs::File::open(path).ok()?.take(MAX_BYTES + 1).read_to_string(&mut source).ok()?;
    if source.len() as u64 > MAX_BYTES {
        return None;
    }
    let mut routes = read_routes(&source)?;
    for route in &mut routes {
        route.file = route.file.take().and_then(|page| page_file(repo, &page));
    }
    Some(routes)
}

#[tauri::command]
pub(crate) async fn list_app_routes(state: State<'_, ManagedAppState>) -> AppResult<Option<Vec<AppRoute>>> {
    let Some(repo) = state.workspace.lock().target_repo_path.clone() else {
        return Ok(None);
    };
    tokio::task::spawn_blocking(move || read_from(&repo))
        .await
        .map_err(|_| AppError::InvalidInput("Não foi possível ler as telas do app.".into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::design_systems::DesignSystemStore;
    use crate::workspace::web_app::{pages_for, render_with};

    fn route(path: &str, name: &str, file: Option<&str>) -> AppRoute {
        AppRoute { path: path.into(), name: name.into(), file: file.map(str::to_owned) }
    }

    /// The list of a project that has these files.
    fn read_with(files: &[&str], source: &str) -> Option<Vec<AppRoute>> {
        let temp = tempfile::tempdir().unwrap();
        // As when the person chooses the folder.
        let repo = temp.path().canonicalize().unwrap();
        for file in files.iter().chain(&[FILE]) {
            let path = repo.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, if *file == FILE { source } else { "" }).unwrap();
        }
        read_from(&repo)
    }

    #[test]
    fn reads_what_the_template_writes() {
        let ds = DesignSystemStore::default().active().clone();
        let files = render_with("Loja", &ds, &pages_for(["Sign In", "A \"b\" \\ é"])).unwrap();
        let paths: Vec<_> = files.iter().map(|file| file.path.as_str()).collect();
        let list = files.iter().find(|file| file.path == FILE).unwrap();
        assert_eq!(
            read_with(&paths, std::str::from_utf8(&list.bytes).unwrap()),
            Some(vec![
                route("/sign-in", "Sign In", Some("src/pages/SignIn.tsx")),
                route("/a-b-e", "A \"b\" \\ é", Some("src/pages/ABE.tsx")),
            ])
        );
    }

    #[test]
    fn reads_an_empty_list() {
        assert_eq!(read_routes("export const routes: Route[] = [];\n"), Some(vec![]));
    }

    #[test]
    fn reads_a_list_an_agent_rewrote() {
        let source = "import Agenda from '@/pages/agenda/Agenda';\nimport { Home } from \"@/components/Home\";\n\nexport const routes = [\n  // the calendar\n  { 'path': '/agenda', name: 'Agenda d\\'hoje \\u00e9', Page: Agenda },\n  { path: \"/inicio\", name: \"Início\", Page: Home },\n] satisfies Route[];\n";
        assert_eq!(
            read_with(&["src/pages/agenda/Agenda.tsx", "src/components/Home.tsx"], source),
            Some(vec![
                route("/agenda", "Agenda d'hoje é", Some("src/pages/agenda/Agenda.tsx")),
                route("/inicio", "Início", None),
            ])
        );
    }

    #[test]
    fn finds_the_file_of_every_way_to_import_a_page() {
        // The files outside `src/pages/` are what the refused paths lead to.
        let files = [
            "src/pages/Carrinho.tsx", "src/pages/Compra.tsx", "src/pages/loja/Carrinho.tsx",
            "src/pages/loja/index.tsx", "src/pages/ajuda.tsx", "src/pages/ajuda/index.tsx", "src/pages/Antiga.jsx",
            "src/components/Carrinho.tsx", "src/Carrinho.tsx", "Carrinho.tsx", "pages/Carrinho.tsx",
        ];
        for (import, file) in [
            ("import Carrinho from \"@/pages/Carrinho\";", Some("src/pages/Carrinho.tsx")),
            ("import { Carrinho } from \"@/pages/Carrinho\";", Some("src/pages/Carrinho.tsx")),
            ("import { Page as Carrinho } from \"@/pages/Compra\";", Some("src/pages/Compra.tsx")),
            ("import { default as Carrinho } from \"@/pages/Compra\";", Some("src/pages/Compra.tsx")),
            ("import Compra, { Carrinho } from \"@/pages/Compra\";", Some("src/pages/Compra.tsx")),
            ("import Carrinho, { Outra } from \"@/pages/Compra\";", Some("src/pages/Compra.tsx")),
            ("import Carrinho from \"./pages/Carrinho\";", Some("src/pages/Carrinho.tsx")),
            ("import { Carrinho } from './pages/loja/Carrinho.tsx';", Some("src/pages/loja/Carrinho.tsx")),
            ("import { Carrinho } from \"@/pages/loja\";", Some("src/pages/loja/index.tsx")),
            // As in Vite, the file comes before the folder.
            ("import Carrinho from \"@/pages/ajuda\";", Some("src/pages/ajuda.tsx")),
            ("import Carrinho from \"./pages/Antiga.jsx\";", Some("src/pages/Antiga.jsx")),
            ("import Carrinho from \"./pages/Carrinho.jsx\";", None),
            ("import Carrinho from \"./pages/Carrinho.js\";", None),
            ("import Carrinho from \"@/pages/Futura\";", None),
            // The name of the page in its own file is not the one in this list.
            ("import { Carrinho as Outra } from \"@/pages/Carrinho\";", None),
            ("import * as Carrinho from \"@/pages/Carrinho\";", None),
            ("import Carrinho, * as tudo from \"@/pages/Carrinho\";", None),
            ("import { Carrinho } from \"@/pages\";", None),
            ("import { Carrinho } from \"@/components/Carrinho\";", None),
            ("import { Carrinho } from \"./components/Carrinho\";", None),
            ("import { Carrinho } from \"../pages/Carrinho\";", None),
            ("import { Carrinho } from \"@/pages/../components/Carrinho\";", None),
            ("import { Carrinho } from \"./pages/../../Carrinho\";", None),
            ("import { Carrinho } from \"./pages/loja/\\x2e\\x2e/../Carrinho\";", None),
            ("import { Carrinho } from \"./pages/..\\\\Carrinho\";", None),
            ("import { Carrinho } from \"@/pages//Carrinho\";", None),
            ("const Carrinho = lazy(() => import(\"@/pages/Carrinho\"));", None),
        ] {
            let source = format!("{import}\nexport const routes = [{{ path: \"/\", name: \"Carrinho\", Page: Carrinho }}];");
            assert_eq!(read_with(&files, &source), Some(vec![route("/", "Carrinho", file)]), "{import}");
        }
    }

    #[test]
    fn one_file_can_have_several_pages() {
        let source = "import Loja, { Carrinho, Resumo as Page } from \"./pages/Loja\";\nexport const routes = [\n  { path: \"/loja\", name: \"Loja\", Page: Loja },\n  { path: \"/carrinho\", name: \"Carrinho\", Page: Carrinho },\n  { path: \"/resumo\", name: \"Resumo\", Page },\n];";
        let file = Some("src/pages/Loja.tsx");
        assert_eq!(
            read_with(&["src/pages/Loja.tsx"], source),
            Some(vec![route("/loja", "Loja", file), route("/carrinho", "Carrinho", file), route("/resumo", "Resumo", file)])
        );
    }

    #[test]
    fn refuses_what_it_cannot_list() {
        for source in [
            "export const routes = [{ path: \"/a\", name: \"A\" }, ...outras];",
            "export const routes = [{ ...base, path: \"/a\", name: \"A\" }];",
            "export const routes = [page(\"/a\", \"A\")];",
            "export const routes = montar();",
            "export const routes = [{ path: \"/a\", name: \"A\" }].concat(outras);",
            "export const routes = [{ path: `/a`, name: \"A\" }];",
            "export const routes = [{ path: \"/a\", name: titulo }];",
            "export const routes = [{ path: \"/a\" }];",
            "export const routes = [{ path: \"/a\", name: \"A\" }",
            "export const routes = [];\nconst = ;",
            "export const pages = [];",
            "const routes = [];",
            "export const routes = [];\nroutes.push({ path: \"/a\", name: \"A\" });",
            "",
        ] {
            assert_eq!(read_routes(source), None, "{source}");
        }
    }

    #[test]
    fn a_project_without_the_list_has_no_screens() {
        let repo = tempfile::tempdir().unwrap();
        assert_eq!(read_from(repo.path()), None);
        std::fs::create_dir(repo.path().join("src")).unwrap();
        let file = repo.path().join("src/routes.ts");
        std::fs::write(&file, "export const routes = [];").unwrap();
        assert_eq!(read_from(repo.path()), Some(vec![]));
        std::fs::write(&file, format!("export const routes = [];\n//{}", "a".repeat(256 * 1024))).unwrap();
        assert_eq!(read_from(repo.path()), None);
        #[cfg(unix)]
        {
            let outside = tempfile::tempdir().unwrap();
            std::fs::write(outside.path().join("routes.ts"), "export const routes = [];").unwrap();
            std::fs::remove_file(&file).unwrap();
            std::os::unix::fs::symlink(outside.path().join("routes.ts"), &file).unwrap();
            assert_eq!(read_from(repo.path()), None);
        }
    }
}
