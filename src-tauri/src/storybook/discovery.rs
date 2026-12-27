//! Static module evidence. Resolve imports only against the inventory of scoped TSX files.
use super::ScannedComponent;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use tree_sitter::{Node, Parser};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentDiscovery {
    pub partial: bool,
    pub by_id: BTreeMap<String, ExportFacts>,
    // A failed read elsewhere must not preserve ownership of a removed export.
    #[serde(skip)]
    inconclusive: HashSet<std::path::PathBuf>,
}

impl ComponentDiscovery {
    pub(super) fn mark_inconclusive(&mut self, path: impl AsRef<std::path::Path>) {
        self.partial = true;
        self.inconclusive.insert(path.as_ref().to_owned());
    }

    pub(crate) fn is_inconclusive(&self, path: &str) -> bool {
        std::path::Path::new(path)
            .ancestors()
            .any(|p| self.inconclusive.contains(p))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportFacts {
    pub react: bool,
    pub public_entry: bool,
    pub consumer_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub component_alias: Option<String>,
    pub role: Role,
    pub parent_id: Option<String>,
    pub revision: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    Control,
    Part,
    Page,
    Section,
    Provider,
    Unknown,
}

pub(super) struct Export {
    pub name: String,
    pub local: String,
    pub default: bool,
    role: Role,
    pub(super) react: bool,
    tag: String,
}

#[derive(Default)]
pub(super) struct ModuleFacts {
    pub exports: Vec<Export>,
    imports: HashMap<String, Binding>,
    forwards: HashMap<String, Binding>,
    stars: Vec<String>,
    revision: String,
    partial: bool,
}

#[derive(Clone)]
struct Binding {
    source: String,
    name: String,
}

fn has_token(node: Node, kind: &str) -> bool {
    let mut cursor = node.walk();
    let found = node.children(&mut cursor).any(|child| child.kind() == kind);
    found
}

fn field<'s>(node: Node, key: &str, source: &'s str) -> Option<&'s str> {
    node.child_by_field_name(key)
        .map(|n| &source[n.byte_range()])
}

fn imports(node: Node, source: &str, module: &str, facts: &mut ModuleFacts) {
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        let (name, local) = match child.kind() {
            "import_clause" | "named_imports" => {
                imports(child, source, module, facts);
                continue;
            }
            "identifier" => ("default", &source[child.byte_range()]),
            "import_specifier" if !has_token(child, "type") => {
                let Some(name) = field(child, "name", source) else {
                    continue;
                };
                (name, field(child, "alias", source).unwrap_or(name))
            }
            _ => continue,
        };
        facts.imports.insert(
            local.into(),
            Binding {
                source: module.into(),
                name: name.into(),
            },
        );
    }
}

// Traverse without recursion so deeply nested JSX does not consume the Rust stack.
fn render(node: Node, source: &str) -> Option<String> {
    if !matches!(
        node.kind(),
        "function_declaration"
            | "class_declaration"
            | "function_expression"
            | "arrow_function"
            | "call_expression"
            | "as_expression"
            | "satisfies_expression"
            | "parenthesized_expression"
    ) {
        return None;
    }
    let mut cursor = node.walk();
    loop {
        let next = cursor.node();
        match next.kind() {
            "jsx_opening_element" | "jsx_self_closing_element" => {
                return Some(field(next, "name", source).unwrap_or("").to_owned());
            }
            "call_expression"
                if matches!(
                    field(next, "function", source),
                    Some("React.createElement" | "createElement")
                ) =>
            {
                return Some(String::new())
            }
            _ => {}
        }
        if cursor.goto_first_child() {
            continue;
        }
        while !cursor.goto_next_sibling() {
            if !cursor.goto_parent() {
                return None;
            }
        }
    }
}

fn classify(path: &str, name: &str, tag: Option<&str>) -> Role {
    let stem = path
        .rsplit('/')
        .next()
        .unwrap_or(path)
        .trim_end_matches(".tsx");
    if name.ends_with("Provider") || tag.is_some_and(|t| t.ends_with(".Provider")) {
        Role::Provider
    } else if matches!(name, "App" | "RootLayout")
        || matches!(stem, "page" | "layout" | "App" | "main" | "route")
        || name.ends_with("Page")
        || name.ends_with("Screen")
        || name.ends_with("Route")
        || path
            .split('/')
            .any(|s| matches!(s, "pages" | "routes" | "screens"))
    {
        Role::Page
    } else if name.ends_with("Section") {
        Role::Section
    } else if tag.is_some() {
        Role::Control
    } else {
        Role::Unknown
    }
}

fn default_label(stem: &str) -> String {
    let mut label = String::new();
    for segment in stem.split(|c: char| !c.is_ascii_alphanumeric()) {
        if let Some(first) = segment.chars().next() {
            label.push(first.to_ascii_uppercase());
            label.push_str(&segment[1..]);
        }
    }
    if !label.starts_with(char::is_uppercase) {
        label.insert_str(0, "Component");
    }
    label
}

pub(super) fn discover_tsx(path: &str, source: &str) -> ModuleFacts {
    let mut parser = Parser::new();
    parser
        .set_language(&tree_sitter_typescript::LANGUAGE_TSX.into())
        .expect("TSX grammar");
    let mut facts = ModuleFacts {
        revision: Sha256::digest(source.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect(),
        ..Default::default()
    };
    let Some(tree) = parser.parse(source, None) else {
        facts.partial = true;
        return facts;
    };
    let root = tree.root_node();
    facts.partial = root.has_error();
    let mut declarations = HashMap::new();
    let anonymous = default_label(
        path.rsplit('/')
            .next()
            .unwrap_or(path)
            .trim_end_matches(".tsx"),
    );
    let mut exports = Vec::new();
    let mut cursor = root.walk();
    for statement in root.named_children(&mut cursor) {
        let exported = statement.kind() == "export_statement";
        let default = exported && has_token(statement, "default");
        let module = field(statement, "source", source).map(|s| s.trim_matches(['\'', '"']));
        if (exported || statement.kind() == "import_statement") && has_token(statement, "type") {
            continue;
        }
        if statement.kind() == "import_statement" {
            if let Some(module) = module {
                imports(statement, source, module, &mut facts);
            }
            continue;
        }
        let declaration = if exported {
            if let Some(decl) = statement.child_by_field_name("declaration") {
                decl
            } else if let Some(value) = statement.child_by_field_name("value") {
                let name = if value.kind() == "identifier" {
                    &source[value.byte_range()]
                } else {
                    // A synthetic key cannot collide with a local TypeScript binding.
                    declarations.insert("", value);
                    ""
                };
                exports.push((name, "default"));
                continue;
            } else {
                let mut children = statement.walk();
                for clause in statement
                    .named_children(&mut children)
                    .filter(|n| n.kind() == "export_clause")
                {
                    let mut items = clause.walk();
                    for item in clause.named_children(&mut items) {
                        if has_token(item, "type") {
                            continue;
                        }
                        let Some(name) = field(item, "name", source) else {
                            continue;
                        };
                        let alias = field(item, "alias", source).unwrap_or(name);
                        if let Some(module) = module {
                            facts.forwards.insert(
                                alias.into(),
                                Binding {
                                    source: module.into(),
                                    name: name.into(),
                                },
                            );
                        } else {
                            exports.push((name, alias));
                        }
                    }
                }
                if has_token(statement, "*") {
                    if let Some(module) = module {
                        facts.stars.push(module.to_owned());
                    }
                }
                continue;
            }
        } else {
            statement
        };
        let mut record = |name, value| {
            declarations.insert(name, value);
            if exported {
                exports.push((name, if default { "default" } else { name }));
            }
        };
        match declaration.kind() {
            "function_declaration" | "class_declaration" => {
                if let Some(name) = field(declaration, "name", source) {
                    record(name, declaration);
                }
            }
            "lexical_declaration" | "variable_declaration" => {
                let mut children = declaration.walk();
                for decl in declaration.named_children(&mut children) {
                    if let (Some(name), Some(value)) = (
                        field(decl, "name", source),
                        decl.child_by_field_name("value"),
                    ) {
                        record(name, value);
                    }
                }
            }
            _ => {}
        }
    }
    let mut forwarded = HashSet::new();
    for (local, alias) in exports {
        let Some(&node) = declarations.get(local) else {
            if let Some(binding) = facts.imports.get(local) {
                facts.forwards.insert(alias.into(), binding.clone());
                forwarded.insert(local);
            }
            continue;
        };
        let default = alias == "default";
        let name = match (default, local) {
            (true, "") => anonymous.as_str(),
            (true, _) => local,
            _ => alias,
        };
        if (!default && !name.starts_with(char::is_uppercase))
            || name.ends_with("Props")
            || name.ends_with("Context")
        {
            continue;
        }
        let tag = render(node, source);
        let role = classify(path, name, tag.as_deref());
        facts.exports.push(Export {
            name: name.into(),
            local: if local.is_empty() {
                name.into()
            } else {
                local.into()
            },
            default,
            react: tag.is_some()
                || matches!(
                    field(node, "function", source),
                    Some("forwardRef" | "React.forwardRef" | "memo" | "React.memo")
                ),
            role,
            tag: tag.unwrap_or_default(),
        });
    }
    // Resolve every alias before excluding the barrel from consumer counts.
    for local in forwarded {
        facts.imports.remove(local);
    }
    facts
}

#[derive(Default)]
pub(super) struct Inventory {
    modules: HashMap<String, ModuleFacts>,
    aliases: Vec<(String, String)>,
    component_dirs: Vec<(String, String)>,
    packages: HashMap<String, String>,
    ids: HashMap<String, HashMap<String, String>>,
}

fn mapped_path(pattern: &str, to: &str, source: &str) -> Option<String> {
    if let Some(prefix) = pattern.strip_suffix('*') {
        let rest = source.strip_prefix(prefix)?;
        Some(format!("{}{rest}", to.trim_end_matches('*')))
    } else {
        (pattern == source).then(|| to.to_owned())
    }
}

fn normalized<'a>(mut parts: Vec<&'a str>, source: &'a str) -> Option<String> {
    for segment in source.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(segment),
        }
    }
    Some(parts.join("/"))
}

impl Inventory {
    // Read simple compilerOptions.paths mappings only. They can select an indexed module,
    // never a new path to open. Prefer the longest matching prefix.
    pub fn new(root: &std::path::Path) -> Self {
        let mut inventory = Self::default();
        for config in ["tsconfig.app.json", "tsconfig.json", "jsconfig.json"] {
            let Ok(file) = crate::acp::files::scoped_entry(root, config) else {
                continue;
            };
            if !file
                .metadata()
                .is_ok_and(|m| m.is_file() && m.len() <= 1024 * 1024)
            {
                continue;
            }
            let Ok(bytes) = std::fs::read(file) else {
                continue;
            };
            let Ok(json) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
                continue;
            };
            let options = &json["compilerOptions"];
            let Some(paths) = options["paths"].as_object() else {
                continue;
            };
            let base = options["baseUrl"].as_str().unwrap_or(".");
            for (pattern, targets) in paths {
                for to in targets
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v.as_str())
                {
                    if pattern.ends_with('*') == to.ends_with('*') {
                        inventory
                            .aliases
                            .push((pattern.clone(), format!("{base}/{to}")));
                    }
                }
            }
        }
        inventory
            .aliases
            .sort_by_key(|(k, _)| std::cmp::Reverse(k.len()));
        if let Some(config) = crate::design_systems::registry::detect_shadcn_components_json(root) {
            // Only the approved shadcn alias crosses IPC. Never expose raw compiler mappings.
            for alias in [Some(config.ui_alias), config.components_alias]
                .into_iter()
                .flatten()
            {
                let prefix = format!("{}/", alias.trim_end_matches('/'));
                for (pattern, to) in &inventory.aliases {
                    let Some(mapped) = mapped_path(pattern, to, &prefix) else {
                        continue;
                    };
                    let Some(dir) = normalized(vec![], &mapped) else {
                        continue;
                    };
                    if !dir.is_empty() {
                        inventory.component_dirs.push((format!("{dir}/"), alias));
                        break;
                    }
                }
            }
        }
        inventory
    }

    pub(super) fn component_path<'a>(&self, path: &'a str) -> Option<(&str, &'a str)> {
        self.component_dirs
            .iter()
            .filter_map(|(dir, alias)| Some((alias.as_str(), path.strip_prefix(dir)?)))
            .min_by_key(|(_, relative)| relative.len())
    }

    pub(super) fn preview_directory(&self, alias: &str) -> Option<&str> {
        self.component_dirs
            .iter()
            .find_map(|(dir, name)| (alias == name).then_some(dir.as_str()))
    }

    pub fn add(
        &mut self,
        path: &str,
        public: Option<String>,
        module: ModuleFacts,
        components: &[ScannedComponent],
        discovery: &mut ComponentDiscovery,
    ) {
        if module.partial {
            discovery.mark_inconclusive(path);
        }
        let component_alias = self
            .component_path(path)
            .map(|(alias, _)| alias.to_owned());
        let mut ids = HashMap::new();
        let roots: HashMap<_, _> = module
            .exports
            .iter()
            .zip(components)
            .filter_map(|(export, component)| {
                Some((export.tag.strip_suffix(".Root")?, &component.id))
            })
            .collect();
        for (export, component) in module.exports.iter().zip(components) {
            ids.insert(
                if export.default {
                    "default".into()
                } else {
                    export.name.clone()
                },
                component.id.clone(),
            );
            let parent_id = export
                .tag
                .rsplit_once('.')
                .filter(|(_, part)| *part != "Root")
                .and_then(|(namespace, _)| roots.get(namespace))
                .map(|id| (*id).clone());
            discovery.by_id.insert(
                component.id.clone(),
                ExportFacts {
                    react: export.react,
                    public_entry: public.is_some(),
                    consumer_count: 0,
                    component_alias: component_alias.clone(),
                    role: if parent_id.is_some() {
                        Role::Part
                    } else {
                        export.role
                    },
                    parent_id,
                    revision: module.revision.clone(),
                },
            );
        }
        self.ids.insert(path.into(), ids);
        if let Some(package) = public {
            self.packages.insert(package, path.into());
        }
        self.modules.insert(path.into(), module);
    }

    fn target(&self, from: &str, source: &str) -> Option<&str> {
        if let Some(path) = self.packages.get(source) {
            return Some(path);
        }
        for (pattern, to) in &self.aliases {
            let Some(mapped) = mapped_path(pattern, to, source) else {
                continue;
            };
            if let Some(path) = self.lookup(vec![], &mapped) {
                return Some(path);
            }
        }
        let parts = if source.starts_with("@/") {
            vec!["src"]
        } else if source.starts_with('.') {
            let mut dir: Vec<_> = from.split('/').collect();
            dir.pop();
            dir
        } else {
            return None;
        };
        self.lookup(parts, source.strip_prefix("@/").unwrap_or(source))
    }

    fn lookup<'a>(&self, parts: Vec<&'a str>, source: &'a str) -> Option<&str> {
        let key = normalized(parts, source)?;
        let stem = key
            .strip_suffix(".js")
            .or_else(|| key.strip_suffix(".jsx"))
            .unwrap_or(&key);
        [
            key.clone(),
            format!("{stem}.tsx"),
            format!("{stem}/index.tsx"),
        ]
        .iter()
        .find_map(|p| self.modules.get_key_value(p).map(|(path, _)| path.as_str()))
    }

    fn resolve_id(&self, from: &str, binding: &Binding) -> Option<&str> {
        let mut queue = vec![(self.target(from, &binding.source)?, binding.name.as_str())];
        let mut visited = HashSet::new();
        while let Some((path, name)) = queue.pop() {
            if !visited.insert((path, name)) {
                continue;
            }
            if let Some(id) = self.ids[path].get(name) {
                return Some(id);
            }
            let module = &self.modules[path];
            if let Some(next) = module.forwards.get(name) {
                queue.push((self.target(path, &next.source)?, next.name.as_str()));
            } else if name != "default" {
                for star in &module.stars {
                    if let Some(target) = self.target(path, star) {
                        queue.push((target, name));
                    }
                }
            }
        }
        None
    }

    pub fn resolve(&self, discovery: &mut ComponentDiscovery) {
        for (path, module) in &self.modules {
            let used: HashSet<_> = module
                .imports
                .values()
                .filter_map(|b| self.resolve_id(path, b))
                .collect();
            for id in used {
                if let Some(facts) = discovery.by_id.get_mut(id) {
                    facts.consumer_count += 1;
                }
            }
        }
        let mut pending: Vec<_> = self.packages.values().map(String::as_str).collect();
        let mut visited = HashSet::new();
        while let Some(path) = pending.pop() {
            if !visited.insert(path) {
                continue;
            }
            let module = &self.modules[path];
            for star in &module.stars {
                if let Some(target) = self.target(path, star) {
                    pending.push(target);
                    for (name, id) in &self.ids[target] {
                        if name != "default" {
                            if let Some(facts) = discovery.by_id.get_mut(id) {
                                facts.public_entry = true;
                            }
                        }
                    }
                }
            }
            for (name, binding) in &module.forwards {
                if name == "default" && !self.packages.values().any(|public| public == path) {
                    continue;
                }
                if let Some(facts) = self
                    .resolve_id(path, binding)
                    .and_then(|id| discovery.by_id.get_mut(id))
                {
                    facts.public_entry = true;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovery_prefers_the_most_specific_component_alias() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("tsconfig.json"),
            r#"{"compilerOptions":{"paths":{"~/*":["src/*"],"~/controls/*":["src/kit/*"]}}}"#,
        )
        .unwrap();
        std::fs::write(
            dir.path().join("components.json"),
            r#"{"aliases":{"ui":"~/controls"}}"#,
        )
        .unwrap();
        let inventory = Inventory::new(dir.path());
        assert_eq!(
            inventory.component_dirs,
            [("src/kit/".to_string(), "~/controls".to_string())]
        );
    }

    #[test]
    fn discovery_retains_helpers_and_exposes_render_roles() {
        let facts = discover_tsx(
            "src/mixed.tsx",
            r#"
            export const App = () => <HomePage/>
            export function HomePage() { return <main/> }
            export const UserCard = () => <section/>
            export const HeroSection = () => <div/>
            export const Shell = () => <Theme.Provider/>
            export const Helper = 3
            export const Element = <div/>
            export default memo(() => <button/>)
        "#,
        );
        let roles: Vec<_> = facts.exports.iter().map(|e| (e.role, e.react)).collect();
        assert_eq!(
            roles,
            [
                (Role::Page, true),
                (Role::Page, true),
                (Role::Control, true),
                (Role::Section, true),
                (Role::Provider, true),
                (Role::Unknown, false),
                (Role::Unknown, false),
                (Role::Control, true),
            ]
        );
        let anonymous = discover_tsx("src/user-card.tsx", "export default () => <article/>");
        assert_eq!(anonymous.exports[0].name, "UserCard");
        assert!(anonymous.exports[0].default);
        let legacy: super::super::ComponentCatalog =
            serde_json::from_str(r#"{"localComponents":[]}"#).unwrap();
        assert_eq!(legacy.discovery, ComponentDiscovery::default());
    }
}
