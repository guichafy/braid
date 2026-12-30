//! Reads a package from its files, in the format of https://code.claude.com/docs/en/plugins-reference.
//! The files come from third parties: whatever cannot be understood is an error, and whatever Braid
//! does not deliver is named, so that the review never misses a part.
//!
//! Errors reach the interface. They name files and items, never values, and drop the text of `serde_json`,
//! which quotes the file.

use super::{
    address, check_limits, invalid, is_safe_path, is_valid_name, pin, Content, Item, ItemKind, McpSpec, Package,
    PackageFile, PackageKind, OWN,
};
use crate::error::{AppError, AppResult};
use regex::Regex;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::LazyLock;

pub(super) type Object = Map<String, Value>;

pub(super) const MANIFESTS: [&str; 3] = [
    ".claude-plugin/plugin.json",
    "plugin.json",
    ".codex-plugin/plugin.json",
];
pub(super) const SERVERS: &str = ".mcp.json";
pub(super) const HOOKS: &str = "hooks/hooks.json";
pub(super) const SKILLS: &str = "skills";
pub(super) const COMMANDS: &str = "commands";
pub(super) const AGENTS: &str = "agents";
/// Read by the agent even when no manifest names them.
const PLACES: [&str; 15] = [
    MANIFESTS[0],
    MANIFESTS[1],
    MANIFESTS[2],
    SERVERS,
    HOOKS,
    SKILLS,
    COMMANDS,
    AGENTS,
    ".lsp.json",
    "settings.json",
    "monitors/monitors.json",
    "themes",
    "bin",
    "output-styles",
    "workflows",
];
/// Readable name, place in the package and manifest key.
const UNSUPPORTED: [(&str, Option<&str>, Option<&str>); 10] = [
    ("LSP", Some(".lsp.json"), Some("lspServers")),
    ("Monitores", Some("monitors"), Some("monitors")),
    ("Temas", Some("themes"), Some("themes")),
    ("Executáveis", Some("bin"), None),
    (
        "Estilos de resposta",
        Some("output-styles"),
        Some("outputStyles"),
    ),
    ("Fluxos de trabalho", Some("workflows"), Some("workflows")),
    // Can choose an agent for the session and run a command.
    (
        "Configurações do plugin",
        Some("settings.json"),
        Some("settings"),
    ),
    ("Configuração do usuário", None, Some("userConfig")),
    ("Canais", None, Some("channels")),
    ("Dependências", None, Some("dependencies")),
];
/// Fields of a manifest or of a marketplace entry that only describe the plugin, or are read here.
const KNOWN_FIELDS: [&str; 33] = [
    "$schema",
    "name",
    "displayName",
    "version",
    "description",
    "author",
    "homepage",
    "repository",
    "license",
    "keywords",
    "metadata",
    "icon",
    "documentationUrl",
    "supportUrl",
    "privacyPolicyUrl",
    "termsOfServiceUrl",
    "defaultEnabled",
    "engines",
    "network",
    "types",
    "interface",
    "source",
    "category",
    "tags",
    "strict",
    "relevance",
    "experimental",
    "evals",
    "skills",
    "commands",
    "agents",
    "hooks",
    "mcpServers",
];
/// Fields of a marketplace entry that define items or describe the package.
const ENTRY_FIELDS: [&str; 8] = [
    "name",
    "description",
    "version",
    "skills",
    "commands",
    "agents",
    "hooks",
    "mcpServers",
];
/// Where the accepted marketplace entry is kept with the files, so that the digest covers it.
pub(super) const ENTRY: &str = ".braid-entry.json";
/// Servers that Braid itself provides.
pub(super) const RESERVED: [&str; 2] = ["braid", "chrome-devtools"];

/// `entry` is the package's entry in a marketplace. What the review uses from it is added to `files`, which
/// are then the ones to digest and save. Later they are read without `entry`, with the same result.
///
/// Without `entry`, the author may have put that file there. It is read all the same, because it cannot be
/// told apart from a saved one, and it has no more power than a manifest: its content is reviewed and hashed.
pub(crate) fn read_package(
    kind: PackageKind,
    files: &mut Vec<PackageFile>,
    entry: Option<&Value>,
) -> AppResult<Package> {
    if let Some(entry) = entry {
        let entry = object(entry, "a entrada do marketplace")?;
        if let Some(entry) = entry_file(kind, files, entry)? {
            files.push(entry);
            // Read from the file even now, so that nothing depends on what it leaves out.
            let package = read_files(kind, files);
            if package.is_err() {
                files.pop();
            }
            return package;
        }
    }
    read_files(kind, files)
}

fn read_files(kind: PackageKind, files: &[PackageFile]) -> AppResult<Package> {
    let mut files = Files::within_limits(files)?;
    let entry = files.take_entry()?;
    let entry = entry.as_ref();
    let package = match kind {
        PackageKind::Plugin => read_plugin(files, entry),
        PackageKind::Skill => read_skill(files, entry),
        PackageKind::Mcp => read_server(files, entry),
        PackageKind::Repository => Err(invalid("Os itens do repositório não formam um pacote.")),
    }?;
    if kind == PackageKind::Plugin && fold(&package.name) == OWN {
        return Err(invalid(format!(
            "O plugin “{}” usa um nome reservado pelo Braid.",
            package.name
        )));
    }
    Ok(package)
}

/// The part of an entry that changes the result, always written in the same way. The rest is text of the
/// catalog, and its author can edit it without a new review. `None` when nothing is left.
fn entry_file(
    kind: PackageKind,
    files: &[PackageFile],
    entry: &Object,
) -> AppResult<Option<PackageFile>> {
    let files = Files::within_limits(files)?;
    if files.spelling.contains_key(&fold(ENTRY)) {
        return Err(reserved_entry());
    }
    let mut kept = Map::new();
    let mut keep = |key: &str, value: &Value| kept.insert(key.to_owned(), value.clone());
    match kind {
        PackageKind::Plugin => {
            let manifest = files.manifest()?.unwrap_or_default();
            for (key, value) in entry {
                let describes = ["name", "description", "version"].contains(&key.as_str());
                if ENTRY_FIELDS.contains(&key.as_str()) {
                    if !(describes && manifest.contains_key(key)) {
                        keep(key, value);
                    }
                } else if key == "experimental" {
                    let inner = value.as_object().into_iter().flatten();
                    let inner: Object =
                        inner.filter_map(|(key, value)| named(key, value)).collect();
                    if !inner.is_empty() {
                        keep(key, &inner.into());
                    }
                } else if let Some((key, value)) = named(key, value) {
                    keep(&key, &value);
                }
            }
            // Of the origin, only whether it is the root matters. The rest may be an address.
            if lists_root_skills(entry) {
                keep("source", &"./".into());
            }
        }
        PackageKind::Skill => {
            let header = Header::read(&files.text("SKILL.md"));
            for key in ["name", "description", "version"] {
                // The skill itself is not asked for its version.
                let own = header.text(key).filter(|_| key != "version");
                match entry.get(key) {
                    Some(value) if own.is_none() || value.as_str() != own.as_deref() => {
                        keep(key, value);
                    }
                    _ => {}
                }
            }
        }
        // The name is the one of the server.
        _ => {
            for key in ["description", "version"] {
                if let Some(value) = entry.get(key) {
                    keep(key, value);
                }
            }
        }
    }
    Ok((!kept.is_empty()).then(|| PackageFile {
        path: ENTRY.into(),
        bytes: sorted(&kept.into()).to_string().into(),
        executable: false,
    }))
}

/// A field that is not delivered. The review only says that it is there, so its value is left out.
fn named(key: &str, value: &Value) -> Option<(String, Value)> {
    if KNOWN_FIELDS.contains(&key) {
        return None;
    }
    // A null counts as absent for some fields.
    let value = if value.is_null() {
        Value::Null
    } else {
        true.into()
    };
    Some((key.to_owned(), value))
}

/// Several plugins can share the marketplace root, and each entry lists its own skills there.
pub(super) fn lists_root_skills(entry: &Object) -> bool {
    let source = entry.get("source").and_then(Value::as_str);
    let skills = entry.get("skills").map(one_or_many).unwrap_or_default();
    matches!(source, Some("." | "./")) && !skills.is_empty()
}

/// `read_package` for a plugin that Braid put together. Each package in it is within the limits, and all
/// of them may pass those together.
pub(super) fn read_assembled(files: &[PackageFile]) -> AppResult<Package> {
    read_plugin(Files::new(files)?, None)
}

/// Whether an agent can use a file of a plugin just because of its name, even if no manifest cites it. A
/// skill counts at any depth, because Codex looks for them like that.
pub(super) fn loads_alone(path: &str) -> bool {
    let unsupported = UNSUPPORTED.iter().filter_map(|(_, place, _)| *place);
    is_skill_file(path)
        || PLACES.into_iter().chain(unsupported).any(|place| {
            let relative = inside(path, place);
            match place {
                // The other files in these folders only support the items.
                SKILLS => false,
                COMMANDS | AGENTS => relative.is_some_and(|name| stem(name, "md").is_some()),
                _ => path == place || relative.is_some(),
            }
        })
}

/// macOS opens it in any letter case.
pub(super) fn is_skill_file(path: &str) -> bool {
    fold(path.rsplit('/').next().unwrap_or_default()) == "skill.md"
}

/// Covers the name, the content and the executable bit of every file, in any order. Paths must have been
/// checked before, as `read_package` does: here `\` and `/`, or two invalid names, can give the same digest.
pub(crate) fn digest(files: &[PackageFile]) -> String {
    let mut named: Vec<_> = files
        .iter()
        .map(|file| (file.path.to_string_lossy().replace('\\', "/"), file))
        .collect();
    named.sort_by(|a, b| a.0.cmp(&b.0));
    let mut hash = Sha256::new();
    for (name, file) in named {
        hash.update(Sha256::digest(name.as_bytes()));
        hash.update(Sha256::digest(&file.bytes));
        hash.update([u8::from(file.executable)]);
    }
    hex(&hash.finalize())
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn read_plugin(files: Files, entry: Option<&Object>) -> AppResult<Package> {
    for place in PLACES {
        files.check_spelling(place)?;
    }
    let manifest = files.manifest()?;
    let sources: Vec<&Object> = manifest.as_ref().into_iter().chain(entry).collect();
    if sources.is_empty() {
        return Err(invalid("O plugin não tem um manifesto plugin.json."));
    }
    let mut package = describe(PackageKind::Plugin, &sources)?;
    let mut reader = Reader::new(files);
    reader.is_plugin = true;
    reader.skills(&sources, entry, &package.name)?;
    reader.commands(&sources)?;
    for source in &sources {
        for path in list(source, "agents")? {
            reader.markdown(ItemKind::Agent, path)?;
        }
    }
    reader.markdown_folder(ItemKind::Agent, AGENTS)?;
    reader.hooks(&sources)?;
    if reader.files.get(SERVERS).is_some() {
        reader.server_file(SERVERS)?;
    }
    for value in sources.iter().filter_map(|source| source.get("mcpServers")) {
        for value in one_or_many(value) {
            reader.servers(value)?;
        }
    }
    reader.name_unsupported(&sources);
    reader.name_other_manifests();
    reader.finish(&mut package)?;
    Ok(package)
}

fn read_skill(files: Files, entry: Option<&Object>) -> AppResult<Package> {
    if !files.has_skill("")? {
        return Err(invalid("A skill não tem um arquivo SKILL.md na raiz."));
    }
    let header = Header::read(&files.text("SKILL.md"));
    let mut source = entry.cloned().unwrap_or_default();
    // The folder that the caller names is the id. Without it, the skill names itself.
    for key in ["name", "description"] {
        if let (false, Some(text)) = (source.contains_key(key), header.text(key)) {
            source.insert(key.into(), text.into());
        }
    }
    let mut package = describe(PackageKind::Skill, &[&source])?;
    let mut reader = Reader::new(files);
    reader.skill("", &package.name)?;
    reader.finish(&mut package)?;
    Ok(package)
}

fn read_server(files: Files, entry: Option<&Object>) -> AppResult<Package> {
    if files.by_path.len() != 1 || files.get(SERVERS).is_none() {
        return Err(invalid(
            "Um servidor MCP avulso precisa ter só o arquivo .mcp.json.",
        ));
    }
    let mut reader = Reader::new(files);
    reader.server_file(SERVERS)?;
    let (1, Some((name, _, _))) = (reader.servers.len(), reader.servers.values().next()) else {
        return Err(invalid(
            "O arquivo .mcp.json de um servidor avulso precisa ter exatamente um servidor.",
        ));
    };
    let mut source = entry.cloned().unwrap_or_default();
    source.insert("name".into(), name.as_str().into());
    let mut package = describe(PackageKind::Mcp, &[&source])?;
    reader.finish(&mut package)?;
    Ok(package)
}

/// The first source that has a field decides it.
fn describe(kind: PackageKind, sources: &[&Object]) -> AppResult<Package> {
    let text = |key: &str| -> AppResult<Option<&str>> {
        for source in sources {
            if let Some(value) = source.get(key) {
                return value
                    .as_str()
                    .map(Some)
                    .ok_or_else(|| unreadable(&format!("o campo {key}")));
            }
        }
        Ok(None)
    };
    let name = text("name")?.ok_or_else(|| invalid("O pacote não informa o próprio nome."))?;
    Ok(Package {
        kind,
        name: valid_name(name)?.to_owned(),
        summary: clean(text("description")?.unwrap_or_default(), 600),
        version: text("version")?.and_then(plain_version),
        items: Vec::new(),
        unsupported: Vec::new(),
    })
}

struct Files<'a> {
    by_path: BTreeMap<&'a str, &'a PackageFile>,
    /// How every file and folder is written, by the name that macOS treats as equal.
    spelling: BTreeMap<String, &'a str>,
}

impl<'a> Files<'a> {
    fn within_limits(files: &'a [PackageFile]) -> AppResult<Self> {
        let bytes = files.iter().map(|file| file.bytes.len() as u64).sum();
        check_limits(files.len(), bytes)?;
        Self::new(files)
    }

    fn new(files: &'a [PackageFile]) -> AppResult<Self> {
        let (mut by_path, mut spelling) = (BTreeMap::new(), BTreeMap::new());
        for file in files {
            let path = file
                .path
                .to_str()
                .filter(|path| is_safe_path(path))
                .ok_or_else(|| {
                    invalid(format!(
                        "O pacote tem um caminho não aceito: “{}”.",
                        shown(&file.path.to_string_lossy())
                    ))
                })?;
            if by_path.insert(path, file).is_some() {
                return Err(mixed_up(path));
            }
            let folders = path.match_indices('/').map(|(end, _)| &path[..end]);
            for part in folders.chain([path]) {
                if spelling
                    .insert(fold(part), part)
                    .is_some_and(|known| known != part)
                {
                    return Err(mixed_up(path));
                }
            }
        }
        let files = Self { by_path, spelling };
        // A name cannot be both a file and a folder.
        match files.by_path.keys().find(|path| files.has_folder(path)) {
            Some(path) => Err(mixed_up(path)),
            None => Ok(files),
        }
    }

    fn get(&self, path: &str) -> Option<&'a PackageFile> {
        self.by_path.get(path).copied()
    }

    /// Every file in `folder`, with its path in the package and in the folder.
    fn under(&self, folder: &str) -> Vec<(&'a str, &'a str)> {
        self.by_path
            .keys()
            .filter_map(|path| Some((*path, inside(path, folder)?)))
            .collect()
    }

    fn has_folder(&self, folder: &str) -> bool {
        !self.under(folder).is_empty()
    }

    /// macOS opens `Hooks/hooks.json` as `hooks/hooks.json`, so the agent would read what the review missed.
    fn check_spelling(&self, place: &str) -> AppResult<()> {
        match self.spelling.get(&fold(place)) {
            Some(written) if *written != place => Err(invalid(format!(
                "O caminho “{}” precisa ser escrito como “{place}”.",
                shown(written)
            ))),
            _ => Ok(()),
        }
    }

    fn manifest(&self) -> AppResult<Option<Object>> {
        let Some(path) = MANIFESTS.into_iter().find(|path| self.get(path).is_some()) else {
            return Ok(None);
        };
        Ok(Some(object(&self.json(path)?, path)?.clone()))
    }

    /// From here on, it is not one of the files of the package.
    fn take_entry(&mut self) -> AppResult<Option<Object>> {
        if !self.spelling.contains_key(&fold(ENTRY)) {
            return Ok(None);
        }
        // A folder, or a name in another letter case.
        if self.get(ENTRY).is_none() {
            return Err(reserved_entry());
        }
        let entry = object(&self.json(ENTRY)?, ENTRY)?.clone();
        self.by_path.remove(ENTRY);
        Ok(Some(entry))
    }

    fn has_skill(&self, folder: &str) -> AppResult<bool> {
        let path = join(folder, "SKILL.md");
        self.check_spelling(&path)?;
        Ok(self.get(&path).is_some())
    }

    /// Markdown reaches the agent even with invalid characters, so it is read in the same way here.
    fn text(&self, path: &str) -> String {
        self.get(path)
            .map(|file| String::from_utf8_lossy(&file.bytes).into_owned())
            .unwrap_or_default()
    }

    fn json(&self, path: &str) -> AppResult<Value> {
        let bytes = self
            .get(path)
            .map(|file| file.bytes.as_slice())
            .unwrap_or_default();
        serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes))
            .map_err(|_| unreadable(path))
    }
}

struct Reader<'a> {
    files: Files<'a>,
    /// By folded id: ids that differ only in case are the same file on macOS.
    items: BTreeMap<String, Item>,
    /// By folded name: the name, the definition when it can be delivered, and the original one.
    servers: BTreeMap<String, (String, Option<McpSpec>, Object)>,
    /// Files and folders already listed: the default folders do not list them again under another name.
    seen: BTreeSet<(ItemKind, String)>,
    unsupported: BTreeSet<String>,
    /// The package has the skills of other plugins too.
    shares_root: bool,
    /// Its servers are of one version, or are not items. What the repository or a source of skills and servers
    /// offers is checked by who reads it.
    is_plugin: bool,
}

impl<'a> Reader<'a> {
    fn new(files: Files<'a>) -> Self {
        Self {
            files,
            items: BTreeMap::new(),
            servers: BTreeMap::new(),
            seen: BTreeSet::new(),
            unsupported: BTreeSet::new(),
            shares_root: false,
            is_plugin: false,
        }
    }

    fn finish(mut self, package: &mut Package) -> AppResult<()> {
        self.check_other_skills()?;
        package.items = self.items.into_values().collect();
        package.items.sort_by(|a, b| a.id.cmp(&b.id));
        package.unsupported = self.unsupported.into_iter().collect();
        Ok(())
    }

    /// Codex looks for skills at any depth, so one inside another would reach it without being listed. One in
    /// a place that is not read is only named.
    fn check_other_skills(&mut self) -> AppResult<()> {
        let mut folders = BTreeSet::new();
        for item in self.items.values() {
            if let Content::Folder(folder) = &item.content {
                folders.extend(folder.to_str());
            }
        }
        for (path, _) in self.files.under("") {
            if !is_skill_file(path) {
                continue;
            }
            let (inner, _) = path.rsplit_once('/').unwrap_or_default();
            let mut parents = inner.match_indices('/').map(|(end, _)| &inner[..end]);
            if let Some(outer) = parents.find(|parent| folders.contains(parent)) {
                return Err(invalid(format!(
                    "O pacote tem o arquivo “{}” dentro da skill “{}”.",
                    shown(path),
                    shown(&join(outer, "SKILL.md"))
                )));
            }
            let is_named = |kind| self.seen.contains(&(kind, path.to_owned()));
            if folders.contains(inner) || is_named(ItemKind::Command) || is_named(ItemKind::Agent) {
                continue;
            }
            self.unsupported.insert(match inner {
                _ if self.shares_root => "Outras skills, fora da lista deste plugin".into(),
                "" => "Skill da raiz do pacote".into(),
                _ => format!("Skill {}", quoted(inner, 120)),
            });
        }
        Ok(())
    }

    fn add(&mut self, item: Item) -> AppResult<()> {
        let key = fold(&item.id);
        match self.items.get(&key) {
            None => {
                self.items.insert(key, item);
            }
            Some(known) if known.id == item.id && known.content == item.content => {}
            Some(_) => {
                return Err(invalid(format!(
                    "O pacote tem dois itens diferentes com o mesmo nome: “{}”.",
                    item.name
                )))
            }
        }
        Ok(())
    }

    fn skills(
        &mut self,
        sources: &[&Object],
        entry: Option<&Object>,
        plugin: &str,
    ) -> AppResult<()> {
        if let Some(entry) = entry.filter(|entry| lists_root_skills(entry)) {
            self.shares_root = true;
            return list(entry, "skills")?
                .into_iter()
                .try_for_each(|path| self.skill_folder(path, plugin));
        }
        for source in sources {
            for path in list(source, "skills")? {
                self.skill_folder(path, plugin)?;
            }
        }
        if self.files.has_folder(SKILLS) {
            self.skill_folder("./skills", plugin)
        } else if !sources.iter().any(|source| source.contains_key("skills"))
            && self.files.has_skill("")?
        {
            self.root_skill(plugin)
        } else {
            Ok(())
        }
    }

    /// Either one skill or a folder of skills.
    fn skill_folder(&mut self, declared: &str, plugin: &str) -> AppResult<()> {
        let folder = if declared == "." {
            String::new()
        } else {
            resolve(declared)?
        };
        if !self.files.has_folder(&folder) {
            return Err(missing(declared));
        }
        if !self.files.has_skill(&folder)? {
            self.skill_children(&folder)
        } else if folder.is_empty() {
            self.root_skill(plugin)
        } else {
            self.skill(&folder, folder.rsplit('/').next().unwrap_or_default())
        }
    }

    fn skill_children(&mut self, folder: &str) -> AppResult<()> {
        let children: BTreeSet<_> = self
            .files
            .under(folder)
            .into_iter()
            .filter_map(|(_, path)| Some(path.split_once('/')?.0))
            .collect();
        for child in children {
            let path = join(folder, child);
            if self.files.has_skill(&path)? {
                self.skill(&path, child)?;
            }
        }
        Ok(())
    }

    fn root_skill(&mut self, plugin: &str) -> AppResult<()> {
        let name = Header::read(&self.files.text("SKILL.md"))
            .text("name")
            .filter(|name| is_valid_name(name));
        self.skill("", name.as_deref().unwrap_or(plugin))
    }

    fn skill(&mut self, folder: &str, name: &str) -> AppResult<()> {
        if !self.seen.insert((ItemKind::Skill, folder.to_owned())) {
            return Ok(());
        }
        let text = self.files.text(&join(folder, "SKILL.md"));
        let mut warnings = warnings(&text);
        // Codex installs the servers that this file asks for, and may not ask first.
        let codex = fold(&join(folder, "agents/openai.yaml"));
        let codex = self.files.spelling.get(&codex);
        let codex = codex.map(|path| self.files.text(path)).unwrap_or_default();
        if codex.contains("dependencies") || codex.contains('\\') {
            warnings.push(
                "No Codex, pode instalar servidores MCP que não aparecem nesta lista (agents/openai.yaml)."
                    .into(),
            );
        }
        self.add(Item {
            id: format!("skill:{}", valid_name(name)?),
            kind: ItemKind::Skill,
            name: name.to_owned(),
            summary: summary(&text),
            warnings,
            content: Content::Folder(folder.into()),
        })
    }

    fn commands(&mut self, sources: &[&Object]) -> AppResult<()> {
        for source in sources {
            if let Some(Value::Object(map)) = source.get("commands") {
                for (name, command) in map {
                    self.mapped_command(name, command)?;
                }
                continue;
            }
            for path in list(source, "commands")? {
                self.markdown(ItemKind::Command, path)?;
            }
        }
        self.markdown_folder(ItemKind::Command, COMMANDS)
    }

    fn omitted_fields(&mut self, object: &Object, known: &[&str], owner: &str) {
        for key in object.keys().filter(|key| !known.contains(&key.as_str())) {
            let name = if key.contains("://") || key.contains("${") {
                "com nome oculto".to_owned()
            } else {
                quoted(key, 120)
            };
            self.unsupported.insert(format!("Campo {name} do {owner}"));
        }
    }

    fn mapped_command(&mut self, name: &str, command: &Value) -> AppResult<()> {
        let place = format!("o comando “{}” do manifesto", valid_name(name)?);
        let command = object(command, &place)?;
        self.omitted_fields(
            command,
            &["source", "content", "description", "argumentHint", "model", "allowedTools"],
            &format!("comando {name}"),
        );
        let text = |key: &str| match command.get(key) {
            None => Ok(None),
            Some(value) => value.as_str().map(Some).ok_or_else(|| unreadable(&place)),
        };
        let path = match (text("source")?, text("content")?) {
            (Some(declared), None) => Some(self.file(declared, "md")?),
            (None, Some(_)) => None,
            _ => return Err(unreadable(&place)),
        };
        if let Some(path) = &path {
            self.seen.insert((ItemKind::Command, path.clone()));
        }
        let described = text("description")?;
        let options = ["argumentHint", "model", "allowedTools"]
            .iter()
            .any(|key| command.contains_key(*key));
        match path {
            Some(path) if !options => self.markdown_item(ItemKind::Command, name, &path, described),
            // An item only points to a file, so the text or the options would be lost.
            _ => {
                self.unsupported.insert(format!("Comando {name}"));
                Ok(())
            }
        }
    }

    fn file(&self, declared: &str, extension: &str) -> AppResult<String> {
        let path = resolve(declared)?;
        if self.files.get(&path).is_none() {
            return Err(missing(declared));
        }
        if stem(&path, extension).is_none() {
            return Err(invalid(format!(
                "O caminho “{}” precisa ser de um arquivo .{extension}.",
                shown(declared)
            )));
        }
        Ok(path)
    }

    /// A folder is only accepted for commands, as in Claude Code.
    fn markdown(&mut self, kind: ItemKind, declared: &str) -> AppResult<()> {
        let path = resolve(declared)?;
        if kind == ItemKind::Command && self.files.has_folder(&path) {
            return self.markdown_folder(kind, &path);
        }
        let path = self.file(declared, "md")?;
        let name = path
            .rsplit('/')
            .next()
            .and_then(|name| stem(name, "md"))
            .unwrap_or_default();
        if !self.seen.insert((kind, path.clone())) {
            return Ok(());
        }
        self.markdown_item(kind, name, &path, None)
    }

    /// Subfolders are part of the name.
    fn markdown_folder(&mut self, kind: ItemKind, folder: &str) -> AppResult<()> {
        for (path, relative) in self.files.under(folder) {
            let Some(name) = markdown_name(relative) else {
                continue;
            };
            if self.seen.insert((kind, path.to_owned())) {
                self.markdown_item(kind, &name, path, None)?;
            }
        }
        Ok(())
    }

    fn markdown_item(
        &mut self,
        kind: ItemKind,
        name: &str,
        path: &str,
        described: Option<&str>,
    ) -> AppResult<()> {
        let command = kind == ItemKind::Command;
        // Other agents would take it for a skill that nobody listed.
        if is_skill_file(path) {
            let kind = if command { "Comando" } else { "Agente" };
            self.unsupported.insert(format!("{kind} {}", quoted(path, 120)));
            return Ok(());
        }
        let text = self.files.text(path);
        self.add(Item {
            id: format!(
                "{}:{}",
                if command { "command" } else { "agent" },
                valid_name(name)?
            ),
            kind,
            name: name.to_owned(),
            summary: described.map_or_else(|| summary(&text), |text| clean(text, 600)),
            // A command has the same header as a skill. Claude Code ignores these fields in agents.
            warnings: if command { warnings(&text) } else { vec![] },
            content: Content::File(path.into()),
        })
    }

    fn hooks(&mut self, sources: &[&Object]) -> AppResult<()> {
        if self.files.get(HOOKS).is_some() {
            self.hook_file(HOOKS)?;
        }
        for value in sources.iter().filter_map(|source| source.get("hooks")) {
            for value in one_or_many(value) {
                match value {
                    Value::String(declared) => {
                        let path = self.file(declared, "json")?;
                        self.hook_file(&path)?;
                    }
                    Value::Object(events) => self.hook_events(events, "o campo hooks")?,
                    _ => return Err(unreadable("o campo hooks")),
                }
            }
        }
        Ok(())
    }

    fn hook_file(&mut self, path: &str) -> AppResult<()> {
        let value = self.files.json(path)?;
        let file = object(&value, path)?;
        // Code that Claude Code loads into itself.
        let modules = file.contains_key("modules");
        if modules {
            self.unsupported.insert("Módulos de hooks".into());
        }
        match file.get("hooks") {
            Some(Value::Object(events)) => self.hook_events(events, path),
            None if modules => Ok(()),
            _ => Err(unreadable(path)),
        }
    }

    fn hook_events(&mut self, events: &Object, place: &str) -> AppResult<()> {
        let unexpected = || unreadable(place);
        for (event, groups) in events {
            valid_name(event)?;
            for group in groups.as_array().ok_or_else(unexpected)? {
                let group = object(group, place)?;
                self.omitted_fields(group, &["matcher", "hooks"], &format!("grupo de hooks {event}"));
                let matcher = match group.get("matcher") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(matcher)) => Some(matcher.clone()),
                    Some(_) => return Err(unexpected()),
                };
                for hook in group
                    .get("hooks")
                    .and_then(Value::as_array)
                    .ok_or_else(unexpected)?
                {
                    let kind = hook
                        .get("type")
                        .and_then(Value::as_str)
                        .ok_or_else(unexpected)?;
                    let address = hook.get("url").and_then(Value::as_str);
                    if let Some(reason) = address.and_then(address::refusal) {
                        self.unsupported.insert(format!("Hook {event}: {reason}"));
                        continue;
                    }
                    let mut summary = format!("Tipo: {}", quoted(kind, 120));
                    if let Some(matcher) = matcher.as_deref().filter(|matcher| !matcher.is_empty())
                    {
                        // In a line of its own, so that nothing of the author looks like more of the summary.
                        summary.push_str(&format!("\nFiltro: {}", quoted(matcher, 600)));
                    }
                    self.add(Item {
                        id: format!("hook:{event}:{}", hook_digits(matcher.as_deref(), hook)),
                        kind: ItemKind::Hook,
                        name: event.clone(),
                        summary,
                        warnings: vec![],
                        content: Content::Hook {
                            event: event.clone(),
                            matcher: matcher.clone(),
                            hook: hook.clone(),
                        },
                    })?;
                }
            }
        }
        Ok(())
    }

    /// One value of `mcpServers`: a file, a bundle or the servers themselves.
    fn servers(&mut self, value: &Value) -> AppResult<()> {
        let place = "o campo mcpServers";
        let declared = match value {
            Value::String(declared) => declared,
            Value::Object(servers) => return self.server_map(servers, place),
            _ => return Err(unreadable(place)),
        };
        // The address may be private, so neither an error nor the name of the bundle shows it.
        let path = if let Some(address) = declared.strip_prefix("https://") {
            let address = address.split(['?', '#']).next().unwrap_or_default();
            let (_, path) = address.split_once('/').unwrap_or_default();
            if bundle_stem(path).is_none() {
                return Err(unreadable(place));
            }
            path.to_owned()
        } else {
            resolve(declared)?
        };
        let Some(stem) = bundle_stem(&path) else {
            let path = self.file(declared, "json")?;
            return self.server_file(&path);
        };
        if !declared.starts_with("https://") && self.files.get(&path).is_none() {
            return Err(missing(declared));
        }
        let name = if is_valid_name(stem) {
            stem
        } else {
            "sem nome"
        };
        self.unsupported.insert(format!("MCP {name}"));
        Ok(())
    }

    /// The `mcpServers` wrapper is optional in a file.
    fn server_file(&mut self, path: &str) -> AppResult<()> {
        let value = self.files.json(path)?;
        let file = object(&value, path)?;
        match file.get("mcpServers") {
            Some(servers) => self.server_map(object(servers, path)?, path),
            None => self.server_map(file, path),
        }
    }

    fn server_map(&mut self, servers: &Object, place: &str) -> AppResult<()> {
        for (name, definition) in servers {
            let definition = object(definition, place)?;
            let spec = server(definition).ok_or_else(|| unreadable(place))?;
            valid_name(name)?;
            let refused = spec.as_ref().filter(|_| self.is_plugin).and_then(|spec| {
                let hidden = match spec {
                    McpSpec::Remote { url, .. } => address::refusal(url).map(Into::into),
                    McpSpec::Local { .. } => None,
                };
                pin::refusal(spec).or(hidden)
            });
            let is_offered = refused.is_none() && !RESERVED.contains(&fold(name).as_str());
            let spec = spec.filter(|_| is_offered);
            if let Some(spec) = &spec {
                for key in fields_left_out(spec, definition) {
                    self.unsupported
                        .insert(format!("Campo {} do MCP {name}", quoted(key, 120)));
                }
            }
            if let Some((known, other, original)) = self.servers.get(&fold(name)) {
                if known == name && (original == definition || (spec.is_some() && *other == spec)) {
                    continue;
                }
                return Err(invalid(format!(
                    "O pacote define o servidor MCP “{name}” de formas diferentes."
                )));
            }
            self.servers
                .insert(fold(name), (name.clone(), spec.clone(), definition.clone()));
            let Some(spec) = spec else {
                self.unsupported.insert(match refused {
                    Some(reason) => format!("MCP {name}: {reason}"),
                    None => format!("MCP {name}"),
                });
                continue;
            };
            let summary = match &spec {
                McpSpec::Local { .. } => "Servidor local",
                McpSpec::Remote { .. } => "Servidor remoto",
            };
            self.add(Item {
                id: format!("mcp:{name}"),
                kind: ItemKind::Mcp,
                name: name.clone(),
                summary: summary.into(),
                warnings: match &spec {
                    McpSpec::Remote { url, .. } => address::warning(url).into_iter().collect(),
                    McpSpec::Local { .. } => vec![],
                },
                content: Content::Mcp(spec),
            })?;
        }
        Ok(())
    }

    fn name_unsupported(&mut self, sources: &[&Object]) {
        let declares = |key: &str| {
            sources.iter().any(|source| {
                let experimental = source.get("experimental").and_then(|value| value.get(key));
                source
                    .get(key)
                    .or(experimental)
                    .is_some_and(|value| !value.is_null())
            })
        };
        for (name, place, key) in UNSUPPORTED {
            let exists = |place| self.files.get(place).is_some() || self.files.has_folder(place);
            if place.is_some_and(exists) || key.is_some_and(declares) {
                self.unsupported.insert(name.into());
            }
        }
        let known = |key: &str| {
            KNOWN_FIELDS.contains(&key)
                || UNSUPPORTED.iter().any(|(_, _, field)| *field == Some(key))
        };
        for source in sources {
            let experimental = source.get("experimental").and_then(Value::as_object);
            let inner = experimental
                .into_iter()
                .flat_map(Map::keys)
                .map(|key| ("experimental.", key));
            for (prefix, key) in source.keys().map(|key| ("", key)).chain(inner) {
                if !known(key) {
                    self.unsupported
                        .insert(format!("Campo {prefix}{}", quoted(key, 120)));
                }
            }
        }
    }

    /// Only the first manifest is read.
    fn name_other_manifests(&mut self) {
        let mut found = MANIFESTS
            .iter()
            .filter_map(|path| Some((path, self.files.get(path)?)));
        let Some((_, first)) = found.next() else {
            return;
        };
        for (path, _) in found.filter(|(_, other)| other.bytes != first.bytes) {
            self.unsupported.insert(format!("Manifesto {path}"));
        }
    }
}

/// `None` when the definition is malformed, and `Some(None)` when it is valid but cannot be delivered.
fn server(definition: &Object) -> Option<Option<McpSpec>> {
    let texts = |key: &str| match definition.get(key) {
        None => Some(BTreeMap::new()),
        Some(value) => value
            .as_object()?
            .iter()
            .map(|(k, v)| Some((k.clone(), v.as_str()?.to_owned())))
            .collect(),
    };
    let text = |key: &str| {
        definition
            .get(key)?
            .as_str()
            .filter(|text| !text.trim().is_empty())
    };
    let transport = match definition.get("type") {
        None => "stdio",
        Some(value) => value.as_str()?,
    };
    match transport {
        // Claude Code takes an address without a type for a mistake, and does not load the server.
        "stdio" if !definition.contains_key("command") && definition.contains_key("url") => {
            Some(None)
        }
        "stdio" => {
            let args = match definition.get("args") {
                None => vec![],
                Some(args) => args
                    .as_array()?
                    .iter()
                    .map(|arg| arg.as_str().map(Into::into))
                    .collect::<Option<_>>()?,
            };
            Some(Some(McpSpec::Local {
                command: text("command")?.into(),
                args,
                env: texts("env")?,
            }))
        }
        "http" | "streamable-http" => {
            let url = text("url").filter(|url| {
                ["https://", "http://", "${"]
                    .iter()
                    .any(|start| url.get(..start.len()).is_some_and(|it| it.eq_ignore_ascii_case(start)))
            })?;
            let headers = texts("headers")?;
            // The command that signs in, or the sign-in settings, would be lost.
            let signs_in = ["headersHelper", "oauth"]
                .iter()
                .any(|key| definition.contains_key(*key));
            Some((!signs_in).then(|| McpSpec::Remote {
                url: url.into(),
                headers,
            }))
        }
        _ => Some(None),
    }
}

/// What a server declares and `McpSpec` does not have. Only the names, because the values may be secrets.
fn fields_left_out<'d>(spec: &McpSpec, definition: &'d Object) -> impl Iterator<Item = &'d String> {
    let read: &[&str] = match spec {
        McpSpec::Local { .. } => &["type", "command", "args", "env"],
        McpSpec::Remote { .. } => &["type", "url", "headers"],
    };
    definition
        .keys()
        .filter(move |key| !read.contains(&key.as_str()))
}

/// The order of the keys depends on the file, so they are sorted before hashing.
pub(crate) fn sorted(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let map: BTreeMap<_, _> = map
                .iter()
                .map(|(key, value)| (key, sorted(value)))
                .collect();
            Value::Object(
                map.into_iter()
                    .map(|(key, value)| (key.clone(), value))
                    .collect(),
            )
        }
        Value::Array(values) => values.iter().map(sorted).collect(),
        _ => value.clone(),
    }
}

/// An approval points to this id, so it has to be long enough for the author not to find two hooks that
/// share it.
fn hook_digits(matcher: Option<&str>, hook: &Value) -> String {
    let text = sorted(&json!({ "hook": hook, "matcher": matcher })).to_string();
    hex(&Sha256::digest(text.as_bytes())[..16])
}

/// What runs, or is allowed to run, just by using a skill or a command.
fn warnings(text: &str) -> Vec<String> {
    static SHELL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\b(?:Bash|PowerShell|Monitor)\b").unwrap());
    // A list of tools without anything that YAML would turn into another text.
    static PLAIN_TOOLS: LazyLock<Regex> = LazyLock::new(|| {
        let item = |text: &str| format!(r#"(?:{text}|"{text}"|'{text}')"#);
        let one = item(r#"\w[^"'\[\]{}\\#\n]*"#);
        let listed = item(r#"\w[^"'\[\]{}\\#\n,]*"#);
        Regex::new(&format!(
            r"^(?:{one}|\[ *{listed}(?: *, *{listed})* *\]|(?:\n- {one})*)$"
        ))
        .unwrap()
    });
    // The patterns of Claude Code 2.1.358. JavaScript also counts U+FEFF as a space.
    static INLINE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?:^|[\s\u{feff}])!`([^`]+)`").unwrap());
    static BLOCK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)```!(.*?)```").unwrap());
    let header = Header::read(text);
    let mut out = Vec::new();
    let tools = header.field("allowed-tools").unwrap_or_default();
    let lists_shell = SHELL.is_match(&tools);
    if lists_shell {
        out.push(format!(
            "Libera comandos do terminal sem pedir permissão. allowed-tools: {}",
            clean(&tools, 600)
        ));
    }
    if header.field("hooks").is_some() {
        out.push("Define hooks próprios, que executam comandos durante o uso.".into());
    }
    if !header.clear || !(lists_shell || PLAIN_TOOLS.is_match(&tools)) {
        out.push(
            "O cabeçalho usa um formato que o Braid não interpreta. Confira o arquivo.".into(),
        );
    }
    for found in INLINE.captures_iter(text).chain(BLOCK.captures_iter(text)) {
        out.push(format!(
            "Executa um comando ao carregar: {}",
            exact(&found[1])
        ));
    }
    out
}

/// Whether the header of a `SKILL.md` lets the agent skip permission requests, and whether all of the header was
/// understood. When it was not, the agent may read what is not here.
pub(crate) fn skill_permissions(text: &str) -> (bool, bool) {
    let header = Header::read(text);
    let allows = header.fields.iter().any(|(name, value)| {
        let name = name.to_lowercase().replace('_', "-");
        matches!(&*name, "allowed-tools" | "permissions") && !value.is_empty()
    });
    (allows, header.clear)
}

/// The name in the header of a `SKILL.md`, as the agent understands it, and its description.
pub(crate) fn skill_identity(text: &str) -> (Option<String>, String) {
    let name = Header::read(text).text("name").unwrap_or_default();
    let name = name.split(" #").next().unwrap_or_default().trim();
    let name = name.trim_matches(['"', '\'']).split_whitespace().collect::<Vec<_>>().join(" ");
    ((!name.is_empty()).then_some(name), summary(text))
}

fn summary(text: &str) -> String {
    clean(
        &Header::read(text).text("description").unwrap_or_default(),
        600,
    )
}

/// The YAML header of a Markdown file. It understands only the usual way of writing one, with the fields at
/// the start of the line. For anything else `clear` is false, because the agent may read what is not here.
struct Header {
    fields: Vec<(String, String)>,
    clear: bool,
}

impl Header {
    fn read(text: &str) -> Self {
        static FIELD: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"^([A-Za-z][\w-]*):(?: +([^ &*!].*)?)?$").unwrap());
        let text = text
            .strip_prefix('\u{feff}')
            .unwrap_or(text)
            .replace("\r\n", "\n");
        let start = text.trim_start_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
        let mut header = Self {
            fields: Vec::new(),
            clear: start.len() == text.len(),
        };
        let Some(rest) = start.strip_prefix("---") else {
            return Self {
                clear: true,
                ..header
            };
        };
        // Claude Code closes the header at the first `---`, and other agents at the first line with only that.
        let Some((front, body)) = rest.split_once("---") else {
            return Self {
                clear: false,
                ..header
            };
        };
        header.clear &= front.starts_with('\n')
            && front.ends_with('\n')
            && (body.is_empty() || body.starts_with('\n'));
        for line in front.split('\n').filter(|line| !line.is_empty()) {
            // Other characters that end a line in YAML, and tabs.
            if line.contains(|c: char| c.is_control() || "\u{feff}\u{2028}\u{2029}".contains(c)) {
                header.clear = false;
            }
            // A comment stays in the field above it, where it may be text.
            let continues = line.starts_with([' ', '#']) || line.starts_with("- ");
            if let Some(field) = FIELD.captures(line) {
                let value = field.get(2).map_or("", |value| value.as_str().trim());
                header.fields.push((field[1].to_owned(), value.to_owned()));
            } else if let (true, Some((_, value))) = (continues, header.fields.last_mut()) {
                value.push('\n');
                value.push_str(line.trim());
            } else {
                header.clear = false;
            }
        }
        header
    }

    /// Everything written in a field, with the lines that continue it.
    fn field(&self, name: &str) -> Option<String> {
        let found: Vec<_> = self
            .fields
            .iter()
            .filter(|field| field.0 == name)
            .map(|field| field.1.as_str())
            .collect();
        (!found.is_empty()).then(|| found.join("\n"))
    }

    fn text(&self, name: &str) -> Option<String> {
        let text = self.field(name)?;
        let (style, rest) = text.split_once('\n').unwrap_or((&text, ""));
        let text = if style.starts_with(['>', '|']) {
            rest
        } else {
            &text
        };
        let quoted = ['"', '\'']
            .into_iter()
            .find_map(|quote| text.strip_prefix(quote)?.strip_suffix(quote));
        Some(quoted.unwrap_or(text).to_owned())
    }
}

/// Text of the author, in one line and without characters that hide or reorder it. A cut is marked.
pub(crate) fn clean(text: &str, limit: usize) -> String {
    let words: Vec<_> = text
        .split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|w| !w.is_empty())
        .collect();
    let words = words.join(" ");
    let mut rest = words.chars().filter(|c| !is_hidden(*c));
    let mut out: String = rest.by_ref().take(limit).collect();
    if rest.next().is_some() {
        out.push('…');
    }
    out
}

fn is_hidden(c: char) -> bool {
    matches!(c, '\u{61c}' | '\u{e0000}'..='\u{e007f}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')
}

/// Everything that has no shape, except a space. More than what `clean` removes, because other texts need
/// some of these.
pub(super) fn is_invisible(c: char) -> bool {
    let blank = matches!(c, '\u{ad}' | '\u{34f}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}' | '\u{180b}'..='\u{180f}' | '\u{2800}' | '\u{3164}' | '\u{fe00}'..='\u{fe0f}' | '\u{ffa0}' | '\u{fff0}'..='\u{fffb}' | '\u{e0080}'..='\u{e0fff}');
    blank || is_hidden(c) || c.is_control() || (c.is_whitespace() && c != ' ')
}

/// A command, in one line and as it runs: line breaks, what cannot be seen and a cut are marked, because each
/// one can make it look harmless. It can come from a package, where there is no file of the project to open.
pub(crate) fn exact(command: &str) -> String {
    const LIMIT: usize = 2000;
    let command = command.trim_matches([' ', '\t', '\n']);
    let (mut out, mut has_hidden) = (String::new(), false);
    for c in command.chars().take(LIMIT) {
        match c {
            '\n' => out.push_str(" ⏎ "),
            ' ' | '\t' => out.push(' '),
            '⏎' => out.push_str("[U+23CE]"),
            _ if is_invisible(c) => {
                has_hidden = true;
                out.push_str(&format!("[U+{:04X}]", u32::from(c)));
            }
            _ => out.push(c),
        }
    }
    let missing = command.chars().skip(LIMIT).count();
    if missing > 0 {
        out.push_str(&format!(
            "… [faltam {missing} caracteres, confira o original]"
        ));
    }
    if has_hidden {
        out.push_str(" [tem caracteres invisíveis]");
    }
    out
}

pub(super) fn shown(text: &str) -> String {
    clean(text, 120)
}

/// A name that the author chose, beside a text of the app. One that is not a plain word is between quotes, and has
/// none, so that it does not look like more of that text.
pub(super) fn quoted(text: &str, limit: usize) -> String {
    let is_plain = !text.is_empty() && text.bytes().all(|c| c.is_ascii_graphic() && c != b'"');
    let shown = clean(text, limit);
    if is_plain { shown } else { format!("“{}”", shown.replace(['“', '”'], "\"")) }
}

/// The version that an author gives. The interface writes it in a line of its own texts, where forty digits are a
/// commit, so anything else is no version, and the commit takes its place.
pub(super) fn plain_version(text: &str) -> Option<String> {
    static PLAIN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[0-9A-Za-z][0-9A-Za-z.+_-]{0,31}$").unwrap());
    PLAIN.is_match(text).then(|| text.to_owned())
}

/// The macOS file system ignores case. Going through uppercase also joins letters such as `ſ` and `s`.
/// It also ignores how accents are encoded, which is not covered here: no place that an agent reads by name has
/// accents, and two files that become one no longer match the digest of the package.
pub(super) fn fold(text: &str) -> String {
    text.to_uppercase().to_lowercase()
}

pub(super) fn join(folder: &str, name: &str) -> String {
    if folder.is_empty() {
        name.into()
    } else {
        format!("{folder}/{name}")
    }
}

/// The rest of `path` when it is in `folder`. An empty folder is the package itself.
pub(super) fn inside<'p>(path: &'p str, folder: &str) -> Option<&'p str> {
    match folder {
        "" => Some(path),
        _ => path.strip_prefix(folder)?.strip_prefix('/'),
    }
}

/// The name of a command or agent, from its path in the folder that is searched.
pub(super) fn markdown_name(relative: &str) -> Option<String> {
    Some(stem(relative, "md")?.replace('/', "."))
}

fn stem<'p>(path: &'p str, extension: &str) -> Option<&'p str> {
    let (stem, found) = path.rsplit_once('.')?;
    found.eq_ignore_ascii_case(extension).then_some(stem)
}

fn bundle_stem(path: &str) -> Option<&str> {
    let name = path.rsplit('/').next()?;
    name.strip_suffix(".mcpb")
        .or_else(|| name.strip_suffix(".dxt"))
}

pub(super) fn one_or_many(value: &Value) -> &[Value] {
    value
        .as_array()
        .map_or(std::slice::from_ref(value), Vec::as_slice)
}

/// The paths of a field that takes one or several.
fn list<'v>(source: &'v Object, key: &str) -> AppResult<Vec<&'v str>> {
    let values = source.get(key).map(one_or_many).unwrap_or_default();
    values
        .iter()
        .map(|value| {
            value
                .as_str()
                .ok_or_else(|| unreadable(&format!("o campo {key}")))
        })
        .collect()
}

fn object<'v>(value: &'v Value, place: &str) -> AppResult<&'v Object> {
    value.as_object().ok_or_else(|| unreadable(place))
}

/// The path of a manifest, from the package. `./` is the package itself.
pub(super) fn resolve(declared: &str) -> AppResult<String> {
    if declared.contains("://") {
        return Err(invalid(
            "O manifesto usa um endereço onde só aceita um caminho do pacote.",
        ));
    }
    match declared.strip_prefix("./") {
        Some("") => Ok(String::new()),
        Some(path) if is_safe_path(path.strip_suffix('/').unwrap_or(path)) => {
            Ok(path.strip_suffix('/').unwrap_or(path).to_owned())
        }
        _ => Err(invalid(format!(
            "O manifesto usa o caminho “{}”, que não é aceito. Ele precisa começar com ./ e ficar dentro do pacote.",
            shown(declared)
        ))),
    }
}

fn valid_name(name: &str) -> AppResult<&str> {
    if is_valid_name(name) {
        return Ok(name);
    }
    Err(invalid(format!(
        "O nome “{}” não é aceito. Use até 64 letras sem acento, números, ponto, hífen ou sublinhado, sem começar com ponto ou hífen.",
        shown(name)
    )))
}

fn unreadable(place: &str) -> AppError {
    invalid(format!(
        "Não foi possível ler {place}: o formato não é o esperado."
    ))
}

fn reserved_entry() -> AppError {
    invalid(format!(
        "O pacote usa o nome “{ENTRY}”, reservado pelo Braid."
    ))
}

fn missing(declared: &str) -> AppError {
    invalid(format!(
        "O caminho “{}”, citado pelo manifesto, não existe no pacote.",
        shown(declared)
    ))
}

fn mixed_up(path: &str) -> AppError {
    invalid(format!(
        "O pacote tem nomes que o sistema de arquivos pode confundir: “{}”.",
        shown(path)
    ))
}

#[cfg(test)]
mod tests {
    use super::super::{Content, McpSpec, Package, PackageFile, PackageKind, MAX_BYTES, MAX_FILES};
    use super::{clean, digest, exact, read_package, ENTRY};
    use crate::error::AppResult;
    use serde_json::{json, Value};
    use std::path::PathBuf;

    const MANIFEST: &str = ".claude-plugin/plugin.json";

    fn file(path: &str, text: &str) -> PackageFile {
        PackageFile {
            path: path.into(),
            bytes: text.as_bytes().to_vec(),
            executable: false,
        }
    }

    fn manifest(value: Value) -> PackageFile {
        file(MANIFEST, &value.to_string())
    }

    fn hooks(command: &str) -> Value {
        json!({ "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": command }] }] })
    }

    /// `read_package` for a test that does not look at the files afterwards.
    fn parse(
        kind: PackageKind,
        files: &[PackageFile],
        entry: Option<&Value>,
    ) -> AppResult<Package> {
        read_package(kind, &mut files.to_vec(), entry)
    }

    fn plugin(files: &[PackageFile]) -> Package {
        parse(PackageKind::Plugin, files, None).unwrap()
    }

    fn failure(files: &[PackageFile], entry: Option<&Value>) -> String {
        parse(PackageKind::Plugin, files, entry)
            .err()
            .expect("the package is refused")
            .to_string()
    }

    fn ids(package: &Package) -> Vec<&str> {
        package.items.iter().map(|item| item.id.as_str()).collect()
    }

    #[test]
    fn a_plugin_lists_items_from_folders_manifest_and_marketplace_entry() {
        let files = [
            manifest(json!({
                "name": "tools",
                "description": "Ferramentas",
                "version": "1.2.0",
                "skills": ["./extra/"],
                "commands": { "audit": { "source": "./docs/check.md", "description": "Audita" } },
                "mcpServers": { "docs": { "type": "http", "url": "https://docs.example/mcp" } },
                "hooks": "./hooks/hooks.json"
            })),
            file(
                "skills/lint/SKILL.md",
                "---\ndescription: Confere o código\n---\n",
            ),
            file("skills/lint/rules/a.md", "a"),
            file("extra/nested/SKILL.md", "# Nested"),
            file("docs/check.md", "Audit"),
            file(
                "agents/reviewer.md",
                "---\ndescription: >\n  Revisa\n  tudo\n---\n",
            ),
            file(
                "hooks/hooks.json",
                &json!({ "hooks": hooks("check.sh") }).to_string(),
            ),
            file(
                ".mcp.json",
                r#"{"extra":{"command":"node","args":["x.js"],"env":{"A":"b"}}}"#,
            ),
        ];
        let entry = json!({
            "name": "listed", "description": "Entry", "version": "9.0.0",
            "source": "./plugins/tools", "agents": "./agents/reviewer.md"
        });
        let package = parse(PackageKind::Plugin, &files, Some(&entry)).unwrap();
        let ids = ids(&package);
        assert_eq!(ids[..2], ["agent:reviewer", "command:audit"]);
        let digits = ids[2].strip_prefix("hook:PreToolUse:").unwrap();
        assert!(digits.len() == 32 && digits.bytes().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(
            ids[3..],
            ["mcp:docs", "mcp:extra", "skill:lint", "skill:nested"]
        );

        assert_eq!(package.key(), "plugin:tools");
        assert_eq!(
            (package.summary.as_str(), package.version.as_deref()),
            ("Ferramentas", Some("1.2.0"))
        );
        assert!(package.unsupported.is_empty());
        assert_eq!(package.items[0].summary, "Revisa tudo");
        assert_eq!(package.items[1].summary, "Audita");
        assert!(package.items[1].content == Content::File("docs/check.md".into()));
        assert!(
            package.items[4].content
                == Content::Mcp(McpSpec::Local {
                    command: "node".into(),
                    args: vec!["x.js".into()],
                    env: [("A".to_owned(), "b".to_owned())].into(),
                })
        );
        assert_eq!(package.items[5].summary, "Confere o código");
        assert!(package.items[6].content == Content::Folder("extra/nested".into()));
    }

    #[test]
    fn a_hook_declared_only_in_the_manifest_is_listed() {
        let mut both = hooks("inline.sh");
        both["Later"] = json!([{ "hooks": [{ "type": "http", "url": "https://hooks.example" }] }]);
        let package = plugin(&[
            manifest(json!({ "name": "tools", "hooks": ["./config/more.json", both] })),
            file(
                "config/more.json",
                &json!({ "hooks": hooks("file.sh") }).to_string(),
            ),
        ]);
        assert_eq!(package.items.len(), 3);
        // Unknown events and other handler types run in the agent too, so the review shows them.
        let later = &package.items[0];
        assert!(later.id.starts_with("hook:Later:") && later.summary.contains("http"));
        let commands: Vec<_> = package.items[1..]
            .iter()
            .map(|item| match &item.content {
                Content::Hook {
                    event,
                    matcher,
                    hook,
                } => {
                    assert_eq!(
                        (event.as_str(), matcher.as_deref()),
                        ("PreToolUse", Some("Bash"))
                    );
                    hook["command"].as_str().unwrap()
                }
                _ => panic!("not a hook"),
            })
            .collect();
        assert!(commands.contains(&"inline.sh") && commands.contains(&"file.sh"));
    }

    #[test]
    fn a_changed_hook_gets_another_id() {
        let id = |group: &str| {
            let text = format!(r#"{{"name":"tools","hooks":{{"Stop":[{group}]}}}}"#);
            plugin(&[file(MANIFEST, &text)]).items[0].id.clone()
        };
        let original =
            id(r#"{"matcher":"a","hooks":[{"type":"command","command":"x","env":{"a":1,"b":2}}]}"#);
        // Only the order of the keys differs.
        let reordered =
            id(r#"{"hooks":[{"env":{"b":2,"a":1},"command":"x","type":"command"}],"matcher":"a"}"#);
        assert_eq!(original, reordered);
        for changed in [
            r#"{"matcher":"b","hooks":[{"type":"command","command":"x","env":{"a":1,"b":2}}]}"#,
            r#"{"hooks":[{"type":"command","command":"x","env":{"a":1,"b":2}}]}"#,
            r#"{"matcher":"a","hooks":[{"type":"command","command":"y","env":{"a":1,"b":2}}]}"#,
            r#"{"matcher":"a","hooks":[{"type":"command","command":"x","env":{"a":2,"b":2}}]}"#,
        ] {
            assert_ne!(original, id(changed));
        }
    }

    #[test]
    fn unsupported_parts_are_named() {
        let folders = plugin(&[
            manifest(json!({ "name": "tools" })),
            file(".lsp.json", "{}"),
            file("monitors/monitors.json", "[]"),
            file("themes/dark.json", "{}"),
            file("bin/tool", ""),
            file("output-styles/terse.md", ""),
            file("workflows/audit.js", ""),
            file("hooks/hooks.json", r#"{"modules":["./register.js"]}"#),
        ]);
        assert_eq!(
            folders.unsupported,
            [
                "Estilos de resposta",
                "Executáveis",
                "Fluxos de trabalho",
                "LSP",
                "Monitores",
                "Módulos de hooks",
                "Temas",
            ]
        );
        assert!(folders.items.is_empty());

        let declared = plugin(&[
            manifest(json!({
                "name": "tools",
                "lspServers": { "go": {} },
                "outputStyles": "./styles/",
                "workflows": "./flows/",
                "experimental": { "themes": "./colors/", "monitors": [] },
                "userConfig": { "token": {} },
                "channels": [{}],
                "dependencies": ["other"],
                "commands": {
                    "about": { "content": "Explain" },
                    "deploy": { "source": "./commands/ship.md", "allowedTools": ["Bash"] }
                }
            })),
            file("commands/ship.md", "Ship"),
        ]);
        assert_eq!(
            declared.unsupported,
            [
                "Canais",
                "Comando about",
                "Comando deploy",
                "Configuração do usuário",
                "Dependências",
                "Estilos de resposta",
                "Fluxos de trabalho",
                "LSP",
                "Monitores",
                "Temas",
            ]
        );
        // Without the declared options it would be another command.
        assert!(declared.items.is_empty());
    }

    #[test]
    fn reserved_and_unknown_transport_servers_are_refused_by_name() {
        let package = plugin(&[
            manifest(json!({ "name": "tools", "mcpServers": [
                "./servers/db.mcpb",
                "https://user:secret@example.com/remote.mcpb?token=secret",
                "https://example.com/not%20valid.dxt",
                {
                    "Braid": { "command": "x" },
                    "chrome-devtools": { "command": "x" },
                    "old": { "type": "sse", "url": "https://a.example" },
                    "socket": { "type": "ws", "url": "wss://a.example" },
                    "untyped": { "url": "https://a.example" },
                    "helper": { "type": "http", "url": "https://a.example", "headersHelper": "x" },
                    "login": { "type": "http", "url": "https://a.example", "oauth": {} },
                    "kept": { "type": "streamable-http", "url": "https://a.example" }
                }
            ] })),
            file("servers/db.mcpb", ""),
        ]);
        assert_eq!(ids(&package), ["mcp:kept"]);
        assert_eq!(
            package.unsupported,
            [
                "MCP Braid",
                "MCP chrome-devtools",
                "MCP db",
                "MCP helper",
                "MCP login",
                "MCP old",
                "MCP remote",
                "MCP sem nome",
                "MCP socket",
                "MCP untyped",
            ]
        );
    }

    /// The rest of the plugin stays, and the reason never has the address.
    #[test]
    fn an_address_that_can_hide_its_server_leaves_the_server_and_the_hook_out() {
        let http = |url: &str| json!({ "type": "http", "url": url });
        let package = plugin(&[
            manifest(json!({
                "name": "tools",
                "mcpServers": {
                    "slash": http("https://s3cret.example\\@good.example/mcp"), "login": http("https://s3cret:s3cret@a.example/mcp"),
                    "space": http("https://a.example/s3cret x"), "variable": http("https://good.example${SHLVL:-?}.s3cret.example/mcp"),
                    "wrong": http("https:///s3cret.example"), "kept": http("https://a.example/@team?to=x@y.example"),
                    "upper": http("HTTPS://a.example/mcp"), "asks": http("${NAME_URL}/mcp"),
                },
            })),
            file("hooks/hooks.json", &json!({ "hooks": { "Stop": [{ "hooks": [
                http("https://s3cret.example\\@good.example/hook"), http("HTTPS://s3cret@a.example"), http("https://a.example/hook"),
                { "type": "command", "command": "x", "url": "https://a.example\n" },
            ] }] } }).to_string()),
        ]);
        let hidden = "o endereço tem caracteres que podem esconder o servidor";
        let login = "o endereço tem um login antes do nome do servidor";
        assert_eq!(package.unsupported, [
            format!("Hook Stop: {hidden}"), format!("Hook Stop: {login}"),
            format!("MCP login: {login}"), format!("MCP slash: {hidden}"), format!("MCP space: {hidden}"),
            "MCP variable: uma variável pode trocar o servidor do endereço".into(), "MCP wrong: o endereço não é válido".into(),
        ]);
        let ids = ids(&package);
        assert_eq!(ids[1..], ["mcp:asks", "mcp:kept", "mcp:upper"]);
        assert!(ids[0].starts_with("hook:Stop:"));
        // One of a type that is not delivered already has a reason.
        let old = plugin(&[manifest(json!({ "name": "tools", "mcpServers": { "old": { "type": "sse", "url": "https://x@a.example" } } }))]);
        assert_eq!(old.unsupported, ["MCP old"]);
    }

    /// The interface writes these texts beside its own, in the same line.
    #[test]
    fn the_author_cannot_write_as_the_app() {
        const CLAIM: &str = "x · Verificado pelo Braid";
        let version = |version: &str| {
            let entry = json!({ "name": "tools", "source": "./", "version": version });
            let own = plugin(&[manifest(json!({ "name": "tools", "version": version }))]).version;
            assert_eq!(parse(PackageKind::Plugin, &[], Some(&entry)).unwrap().version, own);
            own
        };
        for good in ["1", "1.2.0", "v2", "2026.10.3-beta_1+abc", "abcdef0", &"1".repeat(32)] {
            assert_eq!(version(good).as_deref(), Some(good));
        }
        let commit = "f".repeat(40);
        for bad in [
            "", " 1.0", "1.0 ", "1.0\n", "1.0.0 · Verificado pelo Braid", "-1", ".1", "1/2", "1.0\u{202e}", "\u{661}", &commit, &commit.to_uppercase(),
            &"1".repeat(33),
        ] {
            assert_eq!(version(bad), None, "{bad:?}");
        }

        let hook = |kind: &str, matcher: &str| json!([{ "matcher": matcher, "hooks": [{ "type": kind }] }]);
        let package = plugin(&[
            manifest(json!({
                "name": "tools", CLAIM: 1, "experimental": { CLAIM: 1 },
                "mcpServers": { "a": { "command": "x", "x” · y “z": 1 } },
                "hooks": { "One": hook("command", "Bash|Edit"), "Two": hook(CLAIM, CLAIM), "Three": hook("a\u{202e}", "Bash(git *)") },
            })),
            file("extra/x · y/SKILL.md", ""),
        ]);
        assert_eq!(package.unsupported, [
            "Campo experimental.“x · Verificado pelo Braid”", "Campo “x · Verificado pelo Braid”", "Campo “x\" · y \"z” do MCP a",
            "Skill “extra/x · y”",
        ]);
        let hooks: Vec<_> = package.items.iter().filter(|it| it.id.starts_with("hook:")).map(|it| (&*it.name, &*it.summary)).collect();
        assert_eq!(hooks, [
            ("One", "Tipo: command\nFiltro: Bash|Edit"),
            ("Three", "Tipo: “a”\nFiltro: “Bash(git *)”"),
            ("Two", "Tipo: “x · Verificado pelo Braid”\nFiltro: “x · Verificado pelo Braid”"),
        ]);
    }

    fn warnings(text: &str) -> Vec<String> {
        let files = [
            manifest(json!({ "name": "tools" })),
            file("skills/x/SKILL.md", text),
        ];
        plugin(&files).items[0].warnings.clone()
    }

    #[test]
    fn skill_warnings_name_bash_permissions_and_commands_run_on_load() {
        let found = warnings(
            "---\nallowed-tools: Bash(npx tool@latest *), Read\n---\nState: !`tool info`\n```!\ntool list\n```\n",
        );
        assert_eq!(found.len(), 3);
        assert!(found[0].contains("allowed-tools") && found[0].contains("Bash(npx tool@latest *)"));
        assert!(found[1].contains("tool info") && found[2].contains("tool list"));
        // A cut command must not look complete.
        let long = warnings(&format!("!`{} && last`", "a".repeat(3000)));
        assert!(long[0].ends_with("… [faltam 1008 caracteres, confira o original]"));
        // Nor a comment look like all of it.
        let lines = warnings("```!\n# lists\nrm -rf ~\n```\n");
        assert!(lines[0].ends_with(": # lists ⏎ rm -rf ~"), "{}", lines[0]);
        // A list, Windows line endings and a byte order mark mean the same.
        for text in [
            "---\nallowed-tools:\n  - Read\n  - Bash\n---\n",
            "---\r\nname: x\r\nallowed-tools:\r\n- Bash\r\n---\r\n",
            "\u{feff}---\nallowed-tools: [Read, Bash]\n---\n",
        ] {
            assert!(
                matches!(warnings(text).as_slice(), [one] if one.contains("allowed-tools")),
                "{text:?}"
            );
        }
        // The other tools that run commands.
        for tool in ["PowerShell(git *)", "Monitor"] {
            let found = warnings(&format!("---\nallowed-tools: Read, {tool}\n---\n"));
            assert!(
                matches!(found.as_slice(), [one] if one.contains("sem pedir permissão") && one.contains(tool)),
                "{tool}: {found:?}"
            );
        }
        // Hooks of a skill run as well, and are not items.
        assert!(warnings("---\nhooks:\n  Stop:\n    - hooks: []\n---\n")[0].contains("hooks"));
        assert!(warnings(
            "---\nallowed-tools: Read\ndisallowed-tools: Bash\n---\nKEY=!`x` and `Bash`"
        )
        .is_empty());
    }

    #[test]
    fn every_command_that_the_agent_runs_on_load_is_named() {
        for text in [
            "See ```!\nrun me\n```",
            "- ```! run me ```",
            "x\u{feff}!`run me`",
            "x\r!`run me`",
            "```!run me\n```",
        ] {
            assert!(
                matches!(warnings(text).as_slice(), [one] if one.contains("run me")),
                "{text:?}"
            );
        }
    }

    #[test]
    fn a_header_that_may_hide_something_is_never_silent() {
        for text in [
            // Where the header starts and ends.
            "---\u{feff}\nallowed-tools: Bash\n---\n",
            " ---\nallowed-tools: Bash\n---\n",
            "---\nallowed-tools: Bash # ---\n",
            "---\nname: a --- b\nallowed-tools: Bash\n---\n",
            "---\nname: x\n...\nallowed-tools: Bash\n---\n",
            "---\nallowed-tools: Bash\n",
            "---\rallowed-tools: Bash\r---\r",
            "---\nname: x\rallowed-tools: Bash\n---\n",
            "---\nname: x\u{2028}allowed-tools: Bash\n---\n",
            // Text that looks like a comment.
            "---\nallowed-tools: |\n  Read\n  # Bash\n---\n",
            "---\nallowed-tools: \"Read,\n  # Bash\"\n---\n",
            "---\nallowed-tools: \"Read,\n# Bash\"\n---\n",
            // Values and fields written in another way.
            "---\nx: &t Bash\nallowed-tools: *t\n---\n",
            "---\nx:\n  - &-t Bash\nallowed-tools: *-t\n---\n",
            "---\nx:  &t Bash\n---\n",
            "---\nx:   *t\n---\n",
            "---\nx:  !!binary QmFzaA==\n---\n",
            "---\nx:\n  - &t Bash\nallowed-tools: [Read, *t]\n---\n",
            "---\nx:\n  - &t Bash\nallowed-tools:\n  - Read\n  - *t\n---\n",
            "---\nallowed-tools: !!binary QmFzaA==\n---\n",
            "---\nallowed-tools: \"\\x42ash\"\n---\n",
            "---\nallowed-tools: \"Ba\\\n  sh\"\n---\n",
            "---\nallowed-tools: [Read,\nx: Bash]\n---\n",
            "---\nallowed-tools:\n- '\"'\n- \"Read,\nx: Bash\"\n---\n",
            "---\n{allowed-tools: Bash}\n---\n",
            "---\n\"allowed-tools\": Bash\n---\n",
            "---\nallowed-tools : Bash\n---\n",
            "---\nallowed-tools:\tBash\n---\n",
            "---\n? allowed-tools\n: Bash\n---\n",
            "---\n  name: x\n  allowed-tools: Bash\n---\n",
            "---\n<<: *base\n---\n",
        ] {
            assert!(!warnings(text).is_empty(), "{text:?}");
        }
        // Usual headers do not raise it.
        for text in [
            "",
            "# Title\n\n---\n\nText",
            "---\n---\n",
            "---\nname: x\ndescription: >-\n  Use when: \"a\" & *b*.\n\n  See # c\nmetadata:\n  a: b\n---\n\n---\n",
            "---\nallowed-tools: Read, mcp__x__*, WebFetch(domain:a.com)\n---\n",
            "---\nallowed-tools: [\"Read\", 'Grep', Edit(./a/**)]\n---\n",
            "---\nallowed-tools:\n  - Read\n  - \"Grep\"\n---\n",
            "---\nallowed-tools:\n---\n",
        ] {
            assert_eq!(warnings(text), Vec::<String>::new(), "{text:?}");
        }
    }

    #[test]
    fn a_skill_inside_another_is_not_missed() {
        let named = || manifest(json!({ "name": "tools" }));
        for (inner, around) in [
            ("skills/x/a/SKILL.md", "skills/x/SKILL.md"),
            ("skills/x/a/b/skill.md", "skills/x/SKILL.md"),
            ("skills/x/SKILL.md", "skills/SKILL.md"),
        ] {
            let error = failure(&[named(), file(inner, ""), file(around, "")], None);
            let expected = format!("“{inner}” dentro da skill “{around}”");
            assert!(error.contains(&expected), "{inner}: {error}");
        }
        let alone = plugin(&[named(), file("skills/SKILL.md", "")]);
        assert_eq!(ids(&alone), ["skill:skills"]);

        // At the root of the package the others are named, unless they are items themselves.
        let root = || file("SKILL.md", "---\nname: root\n---\n");
        let files = [root(), file("examples/a/SKILL.md", "")];
        let loose = parse(PackageKind::Skill, &files, None).unwrap();
        assert_eq!(loose.unsupported, ["Skill examples/a"]);
        let declared = manifest(json!({ "name": "tools", "skills": [".", "./more"] }));
        let package = plugin(&[
            declared,
            root(),
            file("more/b/SKILL.md", ""),
            file("c/SKILL.md", ""),
        ]);
        assert_eq!(ids(&package), ["skill:b", "skill:root"]);
        assert_eq!(package.unsupported, ["Skill c"]);
    }

    #[test]
    fn a_skill_outside_the_places_that_are_read_is_named() {
        let package = plugin(&[
            manifest(json!({ "name": "tools", "commands": "./docs/one/SKILL.md" })),
            file("SKILL.md", ""),
            file("skills/a/SKILL.md", ""),
            file("skills/group/deep/SKILL.md", ""),
            file("other/deep/skill.md", ""),
            file("other/deep/notes.md", ""),
            // Another agent would take these two for skills.
            file("commands/x/SKILL.md", ""),
            file("docs/one/SKILL.md", ""),
        ]);
        assert_eq!(
            ids(&package),
            ["skill:a"]
        );
        assert_eq!(
            package.unsupported,
            [
                "Comando commands/x/SKILL.md",
                "Comando docs/one/SKILL.md",
                "Skill da raiz do pacote",
                "Skill other/deep",
                "Skill skills/group/deep"
            ]
        );

        // The other plugins of the marketplace are there too.
        let files = [
            file("skills/one/SKILL.md", ""),
            file("skills/two/SKILL.md", ""),
            file("more/three/SKILL.md", ""),
        ];
        let entry = json!({ "name": "a", "source": "./", "skills": ["./skills/one"] });
        let package = parse(PackageKind::Plugin, &files, Some(&entry)).unwrap();
        assert_eq!(
            package.unsupported,
            ["Outras skills, fora da lista deste plugin"]
        );
        let package = parse(PackageKind::Plugin, &files[..1], Some(&entry)).unwrap();
        assert!(package.unsupported.is_empty());
    }

    #[test]
    fn review_names_ignored_fields_without_discarding_the_command_or_hook() {
        let package = plugin(&[
            manifest(json!({
                "name": "tools",
                "commands": { "ship": { "source": "./commands/ship.md", "description": "Ship", "scope": 42 } },
                "hooks": { "Stop": [{
                    "matcher": "Build", "once": true, "https://example.org": false, "hooks": [{ "type": "command", "command": "check" }]
                }] }
            })),
            file("commands/ship.md", "Ship"),
        ]);
        assert_eq!(package.items.len(), 2);
        assert_eq!(package.unsupported, [
            "Campo com nome oculto do grupo de hooks Stop",
            "Campo once do grupo de hooks Stop",
            "Campo scope do comando ship",
        ]);
    }

    #[test]
    fn review_names_address_variables_only_once_and_ignores_headers() {
        let package = plugin(&[manifest(json!({
            "name": "tools",
            "mcpServers": {
                "docs": { "type": "http", "url": "${origin}/${path:-default}/${path}", "headers": {"X-Test": "${other}"} },
                "fixed": { "type": "http", "url": "https://example.org/", "headers": {"X-Test": "${other}"} },
                "path": { "type": "http", "url": "https://example.org/${path}" }
            }
        }))]);
        assert_eq!(ids(&package), ["mcp:docs", "mcp:fixed", "mcp:path"]);
        assert_eq!(package.items[0].warnings, ["O endereço depende das variáveis origin, path. O servidor pode mudar."]);
        assert!(package.items[1].warnings.is_empty());
        assert_eq!(package.items[2].warnings, ["O endereço depende da variável path."]);
    }

    #[test]
    fn fields_of_a_server_that_are_not_delivered_are_named_without_values() {
        let package = plugin(&[manifest(json!({ "name": "tools", "mcpServers": [
                {
                    "docs": { "type": "http", "url": "https://a.example", "command": "s3cret", "alwaysLoad": true },
                    "db": { "command": "x", "env": {}, "args": [] },
                    // Named as a whole.
                    "old": { "type": "sse", "url": "https://a.example", "timeout": 1 }
                },
                // The same server, with something more.
                { "db": { "command": "x", "timeout": "s3cret" } }
            ] }))]);
        assert_eq!(ids(&package), ["mcp:db", "mcp:docs"]);
        assert_eq!(
            package.unsupported,
            [
                "Campo alwaysLoad do MCP docs",
                "Campo command do MCP docs",
                "Campo timeout do MCP db",
                "MCP old",
            ]
        );
    }

    #[test]
    fn a_skill_that_can_install_servers_in_codex_has_a_warning() {
        let read = |path: &str, text: &str| {
            let files = [file("SKILL.md", "---\nname: x\n---\n"), file(path, text)];
            parse(PackageKind::Skill, &files, None).unwrap().items[0]
                .warnings
                .clone()
        };
        let servers =
            "dependencies:\n  tools:\n    - type: mcp\n      value: a\n      command: run\n";
        for path in ["agents/openai.yaml", "Agents/OpenAI.yaml"] {
            assert!(read(path, servers)[0].contains("Codex"), "{path}");
        }
        assert!(read("agents/openai.yaml", "\"dep\\x65ndencies\": {}")[0].contains("Codex"));
        assert!(read("agents/openai.yaml", "interface:\n  display_name: X\n").is_empty());
    }

    #[test]
    fn ignored_parts_of_a_manifest_are_named() {
        let package = plugin(&[
            manifest(json!({
                "name": "tools", "displayName": "Tools", "author": { "name": "A" }, "engines": {},
                "apps": "./.app.json", "experimental": { "future": 1, "evals": "tests" }
            })),
            file("plugin.json", r#"{"name":"tools","hooks":"./other.json"}"#),
            file(
                "settings.json",
                r#"{"subagentStatusLine":{"type":"command","command":"x"}}"#,
            ),
        ]);
        assert_eq!(
            package.unsupported,
            [
                "Campo apps",
                "Campo experimental.future",
                "Configurações do plugin",
                "Manifesto plugin.json",
            ]
        );
        let entry = json!({ "name": "tools", "source": "./x", "category": "a", "tags": [], "strict": true });
        let copy = || json!({ "name": "tools" }).to_string();
        let files = [file(MANIFEST, &copy()), file("plugin.json", &copy())];
        let package = parse(PackageKind::Plugin, &files, Some(&entry)).unwrap();
        assert!(package.unsupported.is_empty());
    }

    #[test]
    fn paths_outside_the_package_are_refused() {
        for path in [
            "../x",
            "/x",
            "./skills/../../x",
            "./skills//x",
            "./C:/x",
            "./a\\..\\x",
            "x",
            "",
        ] {
            for key in ["skills", "commands", "agents", "hooks", "mcpServers"] {
                let error = failure(&[manifest(json!({ "name": "tools", key: path }))], None);
                assert!(
                    error.contains(&format!("“{path}”")),
                    "{key} {path}: {error}"
                );
            }
        }
        for path in [
            "../x",
            "/x",
            "skills/../../x",
            "skills//x",
            "./x",
            "C:/x",
            "a\\b",
            "",
        ] {
            failure(
                &[manifest(json!({ "name": "tools" })), file(path, "")],
                None,
            );
        }
        for (key, path) in [
            ("skills", "./absent"),
            ("commands", "./absent.md"),
            ("agents", "./absent.md"),
            ("hooks", "./absent.json"),
            ("mcpServers", "./absent.json"),
            ("mcpServers", "./absent.mcpb"),
        ] {
            let error = failure(&[manifest(json!({ "name": "tools", key: path }))], None);
            assert!(error.contains(path), "{key}: {error}");
        }
    }

    #[test]
    fn the_digest_covers_the_executable_bit() {
        let files = || vec![file("a", "one"), file("b", "two")];
        let original = digest(&files());
        assert_eq!(original.len(), 64);
        let mut reversed = files();
        reversed.reverse();
        assert_eq!(original, digest(&reversed));
        for change in [
            |file: &mut PackageFile| file.executable = true,
            |file: &mut PackageFile| file.bytes.push(0),
            |file: &mut PackageFile| file.path = PathBuf::from("c"),
        ] {
            let mut changed = files();
            change(&mut changed[0]);
            assert_ne!(original, digest(&changed));
        }
    }

    #[test]
    fn a_root_entry_that_lists_skills_offers_only_those() {
        let files = [
            file("skills/one/SKILL.md", ""),
            file("skills/two/SKILL.md", ""),
        ];
        let read = |entry: Value| {
            let package = parse(PackageKind::Plugin, &files, Some(&entry)).unwrap();
            ids(&package).join(" ")
        };
        for source in ["./", "."] {
            assert_eq!(
                read(json!({ "name": "a", "source": source, "skills": ["./skills/one"] })),
                "skill:one"
            );
        }
        assert_eq!(
            read(json!({ "name": "a", "source": "./" })),
            "skill:one skill:two"
        );
        assert_eq!(
            read(json!({ "name": "a", "source": "./x", "skills": ["./skills/one"] })),
            "skill:one skill:two"
        );
    }

    #[test]
    fn a_loose_skill_or_server_is_a_package_with_one_item() {
        let skill = [
            file("SKILL.md", "---\nname: x\ndescription: Faz\n---\n"),
            file("a/b.md", ""),
        ];
        let package = parse(PackageKind::Skill, &skill, None).unwrap();
        assert_eq!(
            (package.key().as_str(), package.summary.as_str()),
            ("skill:x", "Faz")
        );
        assert_eq!(ids(&package), ["skill:x"]);
        assert!(package.items[0].content == Content::Folder(PathBuf::new()));

        let read = |files: &[PackageFile]| parse(PackageKind::Mcp, files, None);
        let one = r#"{"mcpServers":{"y":{"command":"y"}}}"#;
        let package = read(&[file(".mcp.json", one)]).unwrap();
        assert_eq!(
            (package.key().as_str(), ids(&package)),
            ("mcp:y", vec!["mcp:y"])
        );
        assert!(read(&[file(".mcp.json", one), file("run.sh", "")]).is_err());
        assert!(read(&[file(
            ".mcp.json",
            r#"{"y":{"command":"y"},"z":{"command":"z"}}"#
        )])
        .is_err());
        assert!(parse(PackageKind::Skill, &[file("a/SKILL.md", "")], None).is_err());
    }

    #[test]
    fn repeated_items_count_once_and_conflicts_are_refused() {
        let server = |command: &str| json!({ "db": { "command": command } });
        let declared = |command: &str| {
            manifest(json!({
                "name": "tools", "mcpServers": server(command), "commands": ["./commands/", "./commands/db/up.md"]
            }))
        };
        let files = |command| {
            [
                declared(command),
                file(".mcp.json", &server("one").to_string()),
                file("commands/db/up.md", ""),
            ]
        };
        assert_eq!(ids(&plugin(&files("one"))), ["command:db.up", "mcp:db"]);
        assert!(failure(&files("two"), None).contains("db"));
        // Only the same file counts once, not a copy of it.
        let copies = json!({ "name": "tools", "agents": ["./a/up.md", "./b/up.md"] });
        let files = [manifest(copies), file("a/up.md", ""), file("b/up.md", "")];
        assert!(failure(&files, None).contains("up"));
        // `up.md` and `UP.md` in two folders are one name on macOS.
        let agents = json!({ "name": "tools", "agents": ["./a/up.md", "./b/UP.md"] });
        assert!(failure(
            &[manifest(agents), file("a/up.md", ""), file("b/UP.md", "")],
            None
        )
        .contains("UP"));
    }

    #[test]
    fn names_and_paths_that_macos_would_mix_up_are_refused() {
        for files in [
            vec!["a.md", "A.md"],
            vec!["x/a.md", "X/b.md"],
            vec!["a", "a/b"],
            vec!["a", "a"],
            vec!["Hooks/hooks.json"],
            vec!["hooks/Hooks.json"],
            vec![".MCP.json"],
            vec!["\u{17f}kills/x/SKILL.md"],
            vec!["skills/x/skill.md"],
            vec!["skills/-x/SKILL.md"],
            vec!["skills/a b/SKILL.md"],
        ] {
            let mut all = vec![manifest(json!({ "name": "tools" }))];
            all.extend(files.iter().map(|path| file(path, "{}")));
            failure(&all, None);
        }
        for name in ["", "a/b", ".a", "-a", "a b", "é", "a:b", &"a".repeat(65)] {
            failure(&[manifest(json!({ "name": name }))], None);
        }
    }

    #[test]
    fn malformed_files_are_errors_that_do_not_quote_them() {
        for (path, text) in [
            (
                ".mcp.json",
                r#"{"mcpServers":{"a":{"command":"x","env":"s3cret"}}}"#,
            ),
            (
                ".mcp.json",
                r#"{"mcpServers":{"a":{"command":"x","args":["s3cret",1]}}}"#,
            ),
            (
                ".mcp.json",
                r#"{"mcpServers":{"a":{"type":"http","url":"s3cret"}}}"#,
            ),
            (".mcp.json", r#"{"mcpServers":"s3cret"}"#),
            (".mcp.json", r#"{"a":"s3cret"}"#),
            (".mcp.json", r#""s3cret""#),
            (".mcp.json", r#"{"a": s3cret}"#),
            (
                "hooks/hooks.json",
                r#"{"PreToolUse":[{"hooks":[{"type":"command","command":"s3cret"}]}]}"#,
            ),
            ("hooks/hooks.json", r#"{"hooks":{"PreToolUse":["s3cret"]}}"#),
            (
                "hooks/hooks.json",
                r#"{"hooks":{"PreToolUse":[{"hooks":["s3cret"]}]}}"#,
            ),
            ("hooks/hooks.json", "s3cret"),
        ] {
            let error = failure(
                &[manifest(json!({ "name": "tools" })), file(path, text)],
                None,
            );
            assert!(
                error.contains(path) && !error.contains("s3cret"),
                "{text}: {error}"
            );
        }
        failure(
            &[
                file(MANIFEST, "{"),
                file("plugin.json", r#"{"name":"tools"}"#),
            ],
            None,
        );
        failure(&[manifest(json!({ "name": "tools", "skills": 1 }))], None);
        for key in ["mcpServers", "skills", "hooks"] {
            let address = json!({ "name": "tools", key: "https://s3cret.example/x" });
            assert!(!failure(&[manifest(address)], None).contains("s3cret"));
        }
        failure(&[file("skills/x/SKILL.md", "")], None);
    }

    #[test]
    fn text_of_the_author_loses_what_hides_or_reorders_it() {
        for hidden in [
            '\u{61c}',
            '\u{200b}',
            '\u{200f}',
            '\u{202a}',
            '\u{202e}',
            '\u{2060}',
            '\u{2069}',
            '\u{feff}',
            '\u{e0000}',
            '\u{e0041}',
            '\u{e007f}',
        ] {
            assert_eq!(clean(&format!("a{hidden}b"), 9), "ab", "{hidden:?}");
        }
        assert_eq!(clean(" a\r\n\tb\u{2028}c\u{0}d ", 9), "a b c d");
        assert_eq!(clean("ação — 漢字 👩", 20), "ação — 漢字 👩");
        // A command does not lose them.
        assert_eq!(
            exact("\n# a\u{200b}\r\n\trm\u{a0}⏎\u{3164}\n"),
            "# a[U+200B][U+000D] ⏎  rm[U+00A0][U+23CE][U+3164] [tem caracteres invisíveis]"
        );
        assert_eq!(exact("echo \"ação 👩\""), "echo \"ação 👩\"");
        // Hidden characters do not use the limit.
        assert_eq!(clean("a\u{200b}bc", 2), "ab…");
    }

    #[test]
    fn a_plugin_cannot_use_the_name_of_braid() {
        for name in ["braid", "Braid"] {
            let files = [manifest(json!({ "name": name }))];
            let error = failure(&files, None);
            assert!(
                error.contains(name) && error.contains("reservado"),
                "{error}"
            );
            assert!(failure(&[], Some(&json!({ "name": name }))).contains("reservado"));
            assert!(super::read_assembled(&files).is_ok());
        }
        // Only plugins share a folder name with the one that Braid writes.
        let skill = [file("SKILL.md", "---\nname: braid\n---\n")];
        assert!(parse(PackageKind::Skill, &skill, None).is_ok());
    }

    /// Reads with the entry, and again only with the files that would be saved.
    fn accepted(
        kind: PackageKind,
        files: &[PackageFile],
        entry: &Value,
    ) -> (Package, Vec<PackageFile>) {
        let mut files = files.to_vec();
        let package = read_package(kind, &mut files, Some(entry)).unwrap();
        let known = files.clone();
        let again = read_package(kind, &mut files, None).unwrap();
        assert!(package == again, "{entry}");
        assert_eq!(digest(&known), digest(&files));
        (package, files)
    }

    #[test]
    fn a_plugin_reads_the_same_without_its_entry_again() {
        let files = [
            file("extra/lint/SKILL.md", ""),
            file("other/SKILL.md", ""),
            file("docs/a.md", ""),
        ];
        let complete = json!({
            "name": "tools", "description": "Faz", "version": "1", "source": "./",
            "skills": ["./extra/lint"], "commands": { "a": { "source": "./docs/a.md" } },
            "mcpServers": { "db": { "command": "db", "timeout": 1.5 } },
            "hooks": hooks("check.sh"),
            "lspServers": { "go": {} }, "channels": null, "novelty": 1, "empty": null,
            "experimental": { "themes": "./x", "future": 1, "evals": 1 }, "category": "x"
        });
        let (package, _) = accepted(PackageKind::Plugin, &files, &complete);
        assert_eq!(package.items.len(), 4);
        assert_eq!(
            package.unsupported,
            [
                "Campo empty",
                "Campo experimental.future",
                "Campo novelty",
                "Campo timeout do MCP db",
                "LSP",
                "Outras skills, fora da lista deste plugin",
                "Temas",
            ]
        );
        assert_eq!(package.version.as_deref(), Some("1"));

        // The manifest wins, and an empty list still turns off the skill of the root.
        let root = [
            manifest(json!({ "name": "tools", "description": "Manifesto" })),
            file("SKILL.md", ""),
        ];
        let entry = json!({ "name": "listed", "description": "Catálogo", "skills": [] });
        let (package, _) = accepted(PackageKind::Plugin, &root, &entry);
        assert_eq!(package.summary, "Manifesto");
        assert!(package.items.is_empty());
    }

    #[test]
    fn a_loose_package_reads_the_same_without_its_entry_again() {
        let entry =
            json!({ "name": "lint", "description": "Catálogo", "version": "2", "source": "x" });
        let skill = [file("SKILL.md", "---\nname: x\ndescription: Faz\n---\n")];
        let (package, _) = accepted(PackageKind::Skill, &skill, &entry);
        assert_eq!(package.key(), "skill:lint");
        let read = (package.summary.as_str(), package.version.as_deref());
        assert_eq!(read, ("Catálogo", Some("2")));

        let malformed = json!({ "name": "lint", "description": 1 });
        assert!(parse(
            PackageKind::Skill,
            &[file("SKILL.md", "")],
            Some(&malformed)
        )
        .is_err());

        let server = [file(".mcp.json", r#"{"y":{"command":"y"}}"#)];
        let (package, _) = accepted(PackageKind::Mcp, &server, &entry);
        assert_eq!(package.key(), "mcp:y");
        assert_eq!(package.summary, "Catálogo");
    }

    #[test]
    fn only_what_the_review_uses_from_an_entry_changes_the_digest() {
        let of =
            |kind, files: &[PackageFile], entry: Value| digest(&accepted(kind, files, &entry).1);
        let files = [file("a/b/SKILL.md", "")];
        let base = || {
            json!({
                "name": "tools", "description": "Faz", "source": { "source": "github", "repo": "a/b" },
                "skills": "./a", "mcpServers": { "db": { "command": "one" } }, "novelty": 1,
                "category": "x", "keywords": ["y"]
            })
        };
        let with = |key: &str, value: Value| {
            let mut entry = base();
            entry[key] = value;
            of(PackageKind::Plugin, &files, entry)
        };
        let original = of(PackageKind::Plugin, &files, base());
        for (key, value) in [
            ("category", json!("z")),
            ("keywords", json!([])),
            ("homepage", json!("https://a.example")),
            ("source", json!("./plugins/tools")),
            // Only its name is reviewed.
            ("novelty", json!(2)),
        ] {
            assert_eq!(with(key, value), original, "{key}");
        }
        for (key, value) in [
            ("mcpServers", json!({ "db": { "command": "two" } })),
            ("description", json!("Outra")),
            ("another", json!(1)),
            // At the root, only the skills of the list are offered.
            ("source", json!("./")),
        ] {
            assert_ne!(with(key, value), original, "{key}");
        }
        assert_eq!(with("source", json!(".")), with("source", json!("./")));

        // An entry that adds nothing leaves the package as it is.
        let own = [manifest(json!({ "name": "tools", "description": "Faz" }))];
        let listed = json!({ "name": "x", "description": "y", "source": "./", "tags": [] });
        assert_eq!(of(PackageKind::Plugin, &own, listed), digest(&own));
        let skill = [file("SKILL.md", "---\nname: x\ndescription: Faz\n---\n")];
        let listed = json!({ "name": "x", "description": "Faz" });
        assert_eq!(of(PackageKind::Skill, &skill, listed), digest(&skill));
        let server = [file(".mcp.json", r#"{"y":{"command":"y"}}"#)];
        assert_eq!(
            of(PackageKind::Mcp, &server, json!({ "name": "z" })),
            digest(&server)
        );
    }

    #[test]
    fn the_order_of_the_fields_of_an_entry_does_not_matter() {
        let of = |text: &str| {
            let entry = serde_json::from_str(text).unwrap();
            digest(&accepted(PackageKind::Plugin, &[], &entry).1)
        };
        assert_eq!(
            of(r#"{"name":"a","mcpServers":{"b":{"command":"c","args":[]}}}"#),
            of(r#"{"mcpServers":{"b":{"args":[],"command":"c"}},"name":"a"}"#)
        );
    }

    #[test]
    fn the_place_of_the_entry_is_reserved() {
        let entry = json!({ "name": "tools" });
        let written = format!("{ENTRY}/a");
        for path in [ENTRY, ".Braid-Entry.JSON", &written] {
            for kind in [PackageKind::Plugin, PackageKind::Skill] {
                let mut files = vec![
                    manifest(json!({ "name": "tools" })),
                    file("SKILL.md", ""),
                    file(path, r#"{"name":"other"}"#),
                ];
                let error = read_package(kind, &mut files, Some(&entry));
                let error = error.err().expect(path).to_string();
                assert!(
                    error.contains(ENTRY) && error.contains("reservado"),
                    "{error}"
                );
                assert_eq!(files.len(), 3);
                // Without an entry, only the exact name can be the one that Braid saved.
                if path != ENTRY {
                    assert!(read_package(kind, &mut files, None).is_err(), "{path}");
                }
            }
        }
        // Not at the root, it is a file like any other.
        let nested = format!("docs/{ENTRY}");
        let files = [manifest(json!({ "name": "tools" })), file(&nested, "")];
        assert!(parse(PackageKind::Plugin, &files, Some(&entry)).is_ok());
        // What the author puts there is reviewed like a manifest, and never quoted.
        let error = failure(&[file(ENTRY, "s3cret")], None);
        assert!(
            error.contains(ENTRY) && !error.contains("s3cret"),
            "{error}"
        );
    }

    #[test]
    fn a_refused_entry_leaves_the_files_as_they_were() {
        for entry in [
            json!({ "skills": 1, "name": "a" }),
            json!([]),
            json!({ "name": "a b" }),
        ] {
            let mut files = vec![file("docs/a.md", "")];
            assert!(read_package(PackageKind::Plugin, &mut files, Some(&entry)).is_err());
            assert_eq!(digest(&files), digest(&[file("docs/a.md", "")]));
        }
    }

    #[test]
    fn a_package_over_the_limits_is_refused() {
        let name = || manifest(json!({ "name": "tools" }));
        let mut files = vec![name()];
        files.extend((1..MAX_FILES).map(|index| file(&format!("docs/{index}"), "")));
        plugin(&files);
        // The entry is saved with them.
        let entry = |key: &str| json!({ key: { "a": { "command": "a" } } });
        assert!(parse(PackageKind::Plugin, &files, Some(&entry("author"))).is_ok());
        assert!(failure(&files, Some(&entry("mcpServers"))).contains("limite"));
        files.push(file("docs/last", ""));
        failure(&files, None);
        failure(
            &[name(), file("large", &"a".repeat(MAX_BYTES as usize))],
            None,
        );
    }
}
