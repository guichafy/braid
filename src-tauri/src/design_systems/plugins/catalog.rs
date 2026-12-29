//! Reads the plugin list of a marketplace, in the formats of
//! https://code.claude.com/docs/en/plugins/marketplace-reference and https://developers.openai.com/codex/plugins/build.
//! The author can write anything there. An entry is only read: nothing in it is run, and whatever goes in an
//! address is checked first. One that cannot be used says why, without quoting it.

use super::download::{self, Hosts, ROOT};
use super::format::{
    fold, inside, is_invisible, lists_root_skills, plain_version, quoted, Object, AGENTS, COMMANDS, SKILLS,
};
use super::{clean, hex, invalid, is_valid_name, sorted, PackageFile, OWN};
use crate::design_systems::marketplace::repository;
use crate::error::{AppError, AppResult};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;

/// Where a repository has its list. The first one that exists counts.
pub(crate) const PLACES: [&str; 2] = [
    ".claude-plugin/marketplace.json",
    ".agents/plugins/marketplace.json",
];
pub(crate) const MAX_BYTES: usize = 4 * 1024 * 1024;
const MAX_PLUGINS: usize = 1000;

const MALFORMED: &str = "Entrada fora do formato esperado";
const NAME: &str = "Usa um nome que o Braid não aceita";
const RESERVED: &str = "Usa um nome reservado pelo Braid";
const REPEATED: &str = "Nome repetido na fonte";
const WITHHELD: &str = "O autor não permite a instalação";
const COMMAND: &str = "Executa um comando para ser lido";
const NPM: &str = "Distribuído pelo npm";
const OUTSIDE: &str = "Fora do GitHub público";
const UNKNOWN: &str = "Usa uma origem que o Braid não conhece";
const FOLDER: &str = "Usa uma pasta que o Braid não aceita";
const VERSION: &str = "Usa uma versão que o Braid não aceita";
const SHARED: &str = "Divide a raiz da fonte com outros plugins e não diz quais skills são suas";

/// A `path` is never empty: the whole repository is `download::ROOT`.
#[derive(Clone)]
pub(crate) enum Origin {
    /// A folder of the marketplace itself, at the commit of the list.
    Folder {
        source: String,
        commit: String,
        path: String,
    },
    /// `reference` is the commit, branch or tag that the author chose. Without it, the default branch.
    Repository {
        source: String,
        path: String,
        reference: Option<String>,
    },
    /// Why it cannot be used.
    Incompatible(String),
}

/// Has no `Debug`, because the entry can have addresses.
pub(crate) struct Listed {
    /// Only once in a list, in any letter case.
    pub name: String,
    pub summary: String,
    pub version: Option<String>,
    pub origin: Origin,
    /// As the author wrote it, for `read_package`, except that the root of the marketplace is always `./`. Never
    /// goes to the interface.
    pub entry: Value,
    /// What it uses of the marketplace repository, also when it is incompatible.
    folders: Vec<String>,
}

/// The plugins of `source`, from the list that it has at `commit`. An entry with a problem is there with the
/// reason, and only a file that is not a list is an error.
pub(crate) fn read_catalog(source: &str, commit: &str, bytes: &[u8]) -> AppResult<Vec<Listed>> {
    let unreadable = || invalid("A lista de plugins da fonte não segue o formato esperado.");
    if bytes.len() > MAX_BYTES {
        return Err(too_large());
    }
    let catalog: Value = serde_json::from_slice(bytes).map_err(|_| unreadable())?;
    let entries = catalog["plugins"].as_array().ok_or_else(unreadable)?;
    if entries.len() > MAX_PLUGINS {
        return Err(invalid(format!(
            "A fonte lista mais de {MAX_PLUGINS} plugins."
        )));
    }
    let place = Place {
        source,
        commit,
        root: catalog["metadata"]["pluginRoot"].as_str(),
    };
    let (mut found, mut by_name) = (Vec::<Listed>::new(), HashMap::new());
    for (index, entry) in entries.iter().enumerate() {
        let listed = place.listed(index, entry);
        match by_name.get(&fold(&listed.name)) {
            // A name has to say which plugin it is, so none of them can be chosen.
            Some(&first) => {
                let first: &mut Listed = &mut found[first];
                first.origin = Origin::Incompatible(REPEATED.into());
                first.folders.extend(listed.folders);
            }
            None => {
                by_name.insert(fold(&listed.name), found.len());
                found.push(listed);
            }
        }
    }
    let at_root = |it: &Listed| it.folders.iter().any(|folder| folder == ROOT);
    if found.iter().filter(|it| at_root(it)).count() > 1 {
        for listed in found.iter_mut().filter(|it| at_root(it)) {
            let lists_own = listed.entry.as_object().is_some_and(lists_root_skills);
            if !lists_own && !matches!(listed.origin, Origin::Incompatible(_)) {
                listed.origin = Origin::Incompatible(SHARED.into());
            }
        }
    }
    Ok(found)
}

pub(crate) fn too_large() -> AppError {
    invalid("A lista de plugins da fonte passa de 4 MiB.")
}

/// Where a list was read.
struct Place<'a> {
    source: &'a str,
    commit: &'a str,
    /// Folder of the plugins that are cited only by name.
    root: Option<&'a str>,
}

impl Place<'_> {
    fn listed(&self, index: usize, entry: &Value) -> Listed {
        let text = |key: &str, limit| entry[key].as_str().map(|text| clean(text, limit));
        let name = entry["name"].as_str().unwrap_or_default();
        // One that is refused cannot look like the name of another plugin.
        let visible: String = name.chars().filter(|c| !is_invisible(*c)).collect();
        let shown = clean(&visible, 64);
        let is_clear = is_valid_name(name) || !(shown.is_empty() || is_valid_name(&shown));
        let origin = entry
            .as_object()
            .map_or(Err(MALFORMED), |entry| self.origin(entry));
        let folders = match &origin {
            Ok(Origin::Folder { path, .. }) => vec![path.clone()],
            Ok(Origin::Repository { source, path, .. }) if source == self.source => {
                vec![path.clone()]
            }
            _ => Vec::new(),
        };
        let mut kept = entry.clone();
        if folders.iter().any(|folder| folder == ROOT) {
            kept["source"] = "./".into();
        }
        let origin = match entry.as_object().and_then(refusal) {
            Some(reason) => Err(reason),
            None => origin,
        };
        Listed {
            name: if is_clear {
                quoted(&visible, 64)
            } else {
                format!("Entrada {}", index + 1)
            },
            summary: text("description", 600).unwrap_or_default(),
            version: entry["version"].as_str().and_then(plain_version),
            origin: origin.unwrap_or_else(|reason| Origin::Incompatible(reason.into())),
            entry: kept,
            folders,
        }
    }

    fn origin(&self, entry: &Object) -> Result<Origin, &'static str> {
        let declared = entry.get("source").ok_or(MALFORMED)?;
        if let Some(path) = declared.as_str() {
            return self.folder(path);
        }
        let field = |key: &str| match declared.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(value) => value.as_str().map(Some).ok_or(MALFORMED),
        };
        let needed = |key: &str| field(key)?.ok_or(MALFORMED);
        let (address, path) = match needed("source")? {
            "local" => return self.folder(needed("path")?),
            "github" => (needed("repo")?, field("path")?),
            // Some authors also give this one a folder. Without it, the plugin would be another.
            "url" => (needed("url")?, field("path")?),
            "git-subdir" => (needed("url")?, Some(needed("path")?)),
            "command" => return Err(COMMAND),
            "npm" => return Err(NPM),
            "archive" => return Err(OUTSIDE),
            _ => return Err(UNKNOWN),
        };
        Ok(Origin::Repository {
            source: repository(address).ok_or(OUTSIDE)?,
            path: path.map_or(Ok(ROOT.to_owned()), |path| folder(path).ok_or(FOLDER))?,
            reference: reference(declared)?,
        })
    }

    fn folder(&self, declared: &str) -> Result<Origin, &'static str> {
        let path = if declared == ROOT || declared.starts_with("./") {
            folder(declared)
        } else if declared.contains('/') {
            None
        } else {
            let root = self.root.and_then(folder);
            root.zip(folder(declared)).map(|(root, name)| match &*root {
                ROOT => name,
                _ => format!("{root}/{name}"),
            })
        };
        Ok(Origin::Folder {
            source: self.source.into(),
            commit: self.commit.into(),
            path: path.ok_or(FOLDER)?,
        })
    }
}

/// The plugins of the app are known by these names.
pub(super) fn is_reserved(name: &str) -> bool {
    [OWN, "shadcn"].contains(&&*fold(name))
}

/// What is wrong with an entry, wherever the plugin is.
fn refusal(entry: &Object) -> Option<&'static str> {
    let is_text = |key: &str| entry.get(key).is_none_or(Value::is_string);
    let Some(name) = entry.get("name").and_then(Value::as_str) else {
        return Some(MALFORMED);
    };
    if !is_valid_name(name) {
        Some(NAME)
    } else if is_reserved(name) {
        Some(RESERVED)
    } else if !is_text("description") || !is_text("version") {
        Some(MALFORMED)
    } else if entry
        .get("policy")
        .is_some_and(|it| it["installation"] == "NOT_AVAILABLE")
    {
        Some(WITHHELD)
    } else {
        None
    }
}

/// A folder of a repository that goes in an address as it is.
pub(super) fn folder(declared: &str) -> Option<String> {
    let path = match declared.strip_prefix("./") {
        Some("") => ROOT,
        Some(path) => path,
        None => declared,
    };
    let path = path.strip_suffix('/').unwrap_or(path);
    (path == ROOT || download::is_plain(path)).then(|| path.to_owned())
}

/// The exact commit wins over the branch or tag, and one that is not valid is never exchanged for them.
fn reference(declared: &Value) -> Result<Option<String>, &'static str> {
    match (&declared["sha"], &declared["ref"]) {
        (Value::Null, Value::Null) => Ok(None),
        (Value::Null, Value::String(name)) if download::is_reference(name) => {
            Ok(Some(name.clone()))
        }
        (Value::String(commit), _) if download::is_commit(commit) => {
            Ok(Some(commit.to_ascii_lowercase()))
        }
        _ => Err(VERSION),
    }
}

/// A plugin that was just downloaded, in memory.
pub(super) struct Resolved {
    /// Where its files are, which is not always the marketplace.
    pub repository: String,
    pub path: String,
    pub commit: String,
    pub files: Vec<PackageFile>,
    /// Folders of other plugins that did not come with it.
    pub left_out: Vec<String>,
    /// Tells it from another version, by the same rule as `Listed::content`.
    pub content: String,
}

pub(super) async fn resolve(
    client: &reqwest::Client,
    hosts: &Hosts<'_>,
    catalog: &[Listed],
    listed: &Listed,
) -> AppResult<Resolved> {
    let (source, path, commit) = match &listed.origin {
        Origin::Folder {
            source,
            commit,
            path,
        } => (source, path, commit.clone()),
        Origin::Repository {
            source,
            path,
            reference,
        } => {
            let commit = download::commit_from(client, hosts, source, reference.as_deref()).await?;
            (source, path, commit)
        }
        Origin::Incompatible(reason) => {
            return Err(invalid(format!("Este plugin não é compatível: {reason}.")))
        }
    };
    let others = others(catalog, listed);
    let found = download::package_from(client, hosts, source, &commit, path, &others).await?;
    Ok(Resolved {
        content: listed.content(&commit, Some(&found.fingerprint)),
        repository: source.clone(),
        path: path.clone(),
        commit,
        files: found.files,
        left_out: found.left_out,
    })
}

impl Listed {
    /// Tells a version of the plugin from another. `commit` is the one of its repository. In a folder of the
    /// marketplace `files` counts in its place, because every change of another plugin makes a new commit.
    pub fn content(&self, commit: &str, files: Option<&str>) -> String {
        let place = match &self.origin {
            Origin::Repository { source, path, .. } => json!([source, path, commit]),
            _ => json!(files),
        };
        // What an entry says of the plugin can change without anything else to review.
        let kept: Object = ["version", "skills", "commands", "agents", "hooks", "mcpServers"]
            .into_iter()
            .filter_map(|key| Some((key.to_owned(), self.entry.get(key)?.clone())))
            .collect();
        hex(&Sha256::digest(json!([place, sorted(&kept.into())]).to_string())[..16])
    }

    /// Of a plugin in a folder of the marketplace, by the list of all the files that this one has.
    pub fn fingerprint(&self, catalog: &[Listed], tree: &Value) -> Option<String> {
        match &self.origin {
            Origin::Folder { path, .. } => download::fingerprint(tree, path, &others(catalog, self)),
            _ => None,
        }
    }
}

/// The folders of other plugins inside the one of this plugin, which happens when it is at the root. Those in the
/// places where the agent looks for items stay, because they are also items of this one, and the review lists them.
fn others<'c>(catalog: &'c [Listed], listed: &Listed) -> Vec<&'c str> {
    let [own] = &listed.folders[..] else {
        return Vec::new();
    };
    let own = if own == ROOT { "" } else { own };
    let is_apart = |folder: &&str| {
        let inner = inside(folder, own).filter(|_| *folder != ROOT);
        inner.is_some_and(|path| {
            let first = path.split('/').next().unwrap_or_default();
            ![SKILLS, COMMANDS, AGENTS].contains(&first)
        })
    };
    let folders = catalog
        .iter()
        .flat_map(|it| &it.folders)
        .map(String::as_str);
    folders.filter(is_apart).collect()
}

#[cfg(test)]
mod tests {
    use super::super::download::{tests::{serve, text_blob, tree_of, COMMIT}, GITHUB};
    use super::super::{read_package, PackageKind};
    use super::*;
    use std::collections::BTreeMap;

    const SOURCE: &str = "team/market";
    const PINNED: &str = "89abcdef0123456789abcdef0123456789abcdef";

    fn read(catalog: Value) -> Vec<Listed> {
        read_catalog(SOURCE, COMMIT, catalog.to_string().as_bytes()).unwrap()
    }

    fn plugins(entries: Value) -> Vec<Listed> {
        read(json!({ "plugins": entries }))
    }

    /// The origin of an entry with this `source`, in one line.
    fn origin_of(source: Value) -> String {
        let found = plugins(json!([{ "name": "one", "source": source }]));
        assert_eq!(found.len(), 1);
        told(&found[0])
    }

    fn told(listed: &Listed) -> String {
        match &listed.origin {
            Origin::Folder {
                source,
                commit,
                path,
            } => {
                assert_eq!((&**source, &**commit), (SOURCE, COMMIT));
                format!("folder {path}")
            }
            Origin::Repository {
                source,
                path,
                reference,
            } => {
                format!("{source} {path} {}", reference.as_deref().unwrap_or("-"))
            }
            Origin::Incompatible(reason) => reason.clone(),
        }
    }

    /// `resolve` with a GitHub that has `files`, by repository and path. Also the addresses asked.
    async fn resolved(
        catalog: &[Listed],
        name: &str,
        files: &[(&str, &str)],
    ) -> (AppResult<(String, Vec<String>)>, Vec<String>) {
        let listed = catalog.iter().find(|it| it.name == name).unwrap();
        let mut served = BTreeMap::new();
        let mut nodes = BTreeMap::<String, Vec<Value>>::new();
        for (address, text) in files {
            let mut parts = address.splitn(4, '/');
            let mut part = || parts.next().unwrap();
            let (source, commit, path) = (format!("{}/{}", part(), part()), part(), part());
            nodes
                .entry(format!("{source}@{commit}"))
                .or_default()
                .push(text_blob(path, "100644", text));
            served.insert(format!("/{address}"), text.as_bytes().to_vec());
        }
        for (place, nodes) in nodes {
            let (source, commit) = place.split_once('@').unwrap();
            let mut tree = tree_of(nodes);
            tree["sha"] = commit.into();
            served.insert(
                format!("/repos/{source}/git/trees/{commit}?recursive=1"),
                tree.to_string().into(),
            );
            for reference in ["HEAD", "releases/v1.5.0"] {
                served.insert(
                    format!("/repos/{source}/commits?sha={reference}&per_page=1"),
                    json!([{ "sha": commit }]).to_string().into(),
                );
            }
        }
        let (host, asked) = serve(served).await;
        let hosts = Hosts {
            api: &host,
            files: &host,
            npm: &host,
        };
        let client = download::client().unwrap();
        let found = resolve(&client, &hosts, catalog, listed)
            .await
            .map(|found| {
                (
                    found.commit,
                    found
                        .files
                        .into_iter()
                        .map(|file| file.path.display().to_string())
                        .collect(),
                )
            });
        let asked = asked
            .lock()
            .unwrap()
            .iter()
            .map(|it| it.split(' ').next().unwrap().to_owned())
            .collect();
        (found, asked)
    }

    #[tokio::test]
    async fn each_origin_is_classified_with_its_reason() {
        let bytes = include_bytes!("../../../tests/fixtures/plugins/marketplace.json");
        let found = read_catalog(SOURCE, COMMIT, bytes).unwrap();
        let told: Vec<_> = found
            .iter()
            .map(|it| format!("{}: {}", it.name, told(it)))
            .collect();
        assert_eq!(
            told,
            [
                "commit-tools: folder plugins/commit-tools",
                "bare: folder external/bare",
                "codex-tools: folder plugins/codex-tools",
                "whole: folder .",
                &format!("pinned: example-org/mono plugins/pinned {PINNED}"),
                "tagged: example-org/tagged . releases/v1.5.0",
                "latest: example-org/latest . -",
                "url-folder: example-org/mono claude/tools -",
                "from-command: Executa um comando para ser lido",
                "from-npm: Distribuído pelo npm",
                "from-archive: Fora do GitHub público",
                "other-host: Fora do GitHub público",
                "over-ssh: Fora do GitHub público",
                "unknown-origin: Usa uma origem que o Braid não conhece",
                "without-origin: Entrada fora do formato esperado",
            ]
        );
        let first = &found[0];
        assert_eq!(
            (&*first.summary, first.version.as_deref()),
            ("Writes commit messages", Some("1.2.0"))
        );
        assert_eq!(
            first.entry["category"], "development",
            "the whole entry goes to the review"
        );
    }

    #[tokio::test]
    async fn a_plugin_comes_from_its_own_folder_at_one_commit() {
        let bytes = include_bytes!("../../../tests/fixtures/plugins/marketplace.json");
        let catalog = read_catalog(SOURCE, COMMIT, bytes).unwrap();
        let file = "a.md";
        for (name, folder, commit, asked) in [
            (
                "commit-tools",
                "team/market/{}/plugins/commit-tools/",
                COMMIT,
                2,
            ),
            ("pinned", "example-org/mono/{}/plugins/pinned/", PINNED, 2),
            ("tagged", "example-org/tagged/{}/", PINNED, 3),
            ("latest", "example-org/latest/{}/", PINNED, 3),
        ] {
            let address = format!("{}{file}", folder.replace("{}", commit));
            let (found, requests) = resolved(&catalog, name, &[(&address, "x")]).await;
            assert_eq!(
                found.unwrap(),
                (commit.to_owned(), vec![file.to_owned()]),
                "{name}"
            );
            assert_eq!(requests.len(), asked, "{name} {requests:?}");
        }
    }

    #[tokio::test]
    async fn a_command_origin_is_never_run() {
        let folder = tempfile::tempdir().unwrap();
        let mark = folder.path().join("ran");
        let command = format!("touch '{}'", mark.display());
        let catalog = plugins(json!([
            { "name": "one", "source": { "source": "command", "command": command, "mode": "link" } },
            { "name": "two", "source": { "source": "archive", "url": "https://github.com/a/b", "headersHelper": command },
              "headersHelper": command },
        ]));
        for name in ["one", "two"] {
            let (found, asked) = resolved(&catalog, name, &[]).await;
            let error = found.err().unwrap().to_string();
            assert!(asked.is_empty() && !error.contains("touch"), "{error}");
        }
        let error = resolved(&catalog, "one", &[])
            .await
            .0
            .err()
            .unwrap()
            .to_string();
        assert!(
            error.contains("Executa um comando para ser lido"),
            "{error}"
        );
        assert!(!mark.exists());
    }

    #[test]
    fn a_catalog_path_cannot_leave_the_repository() {
        const REFUSED: &str = "Usa uma pasta que o Braid não aceita";
        for path in [
            "../other",
            "./../other",
            "./a/../../b",
            "/etc",
            "//etc",
            "./",
            "a//b",
            "./a/./b",
            "./a\\b",
            "./a b",
            "./%2e%2e/a",
            "./a%2fb",
            "./a?ref=x",
            "./a#b",
            "./a\nb",
            "./a\u{202e}b",
            "file:///etc",
            "https://example.com/a",
            "~/a",
            "",
            "..",
        ] {
            let inside = json!({ "source": "git-subdir", "url": "a/b", "path": path });
            if path == "./" {
                assert_eq!(origin_of(path.into()), "folder .");
                assert_eq!(origin_of(inside), "a/b . -");
                continue;
            }
            assert_eq!(origin_of(path.into()), REFUSED, "{path}");
            assert_eq!(
                origin_of(json!({ "source": "local", "path": path })),
                REFUSED,
                "{path}"
            );
            assert_eq!(origin_of(inside), REFUSED, "{path}");
        }
        assert_eq!(origin_of("./plugins/a/".into()), "folder plugins/a");
        // A bare name only means something under the folder that the marketplace declares.
        assert_eq!(origin_of("plugins/a".into()), REFUSED);
        assert_eq!(origin_of("a".into()), REFUSED);
        for (root, folder) in [
            ("./x", "folder x/a"),
            ("./", "folder a"),
            ("../x", REFUSED),
            ("/x", REFUSED),
        ] {
            let entry = json!([{ "name": "one", "source": "a" }]);
            let found = read(json!({ "metadata": { "pluginRoot": root }, "plugins": entry }));
            assert_eq!(told(&found[0]), folder, "{root}");
        }
        // Without its folder, the whole repository would come.
        assert_eq!(
            origin_of(json!({ "source": "git-subdir", "url": "a/b" })),
            "Entrada fora do formato esperado"
        );
    }

    #[test]
    fn a_repository_or_version_that_is_not_plain_is_refused() {
        let (outside, version) = (
            "Fora do GitHub público",
            "Usa uma versão que o Braid não aceita",
        );
        for address in [
            "http://github.com/a/b",
            "https://github.com.example.com/a/b",
            "https://user:token@github.com/a/b",
            "https://github.com/a/b?x=1",
            "https://github.com/a/../b",
            "https://github.com/a/%2e%2e",
            "ssh://git@github.com/a/b",
            "https://127.0.0.1/a/b",
            "file:///a/b",
            "a",
            "",
        ] {
            assert_eq!(
                origin_of(json!({ "source": "url", "url": address })),
                outside,
                "{address}"
            );
            assert_eq!(
                origin_of(json!({ "source": "github", "repo": address })),
                outside,
                "{address}"
            );
        }
        for reference in [
            "--upload-pack=x",
            "a..b",
            "a b",
            "a&b=c",
            "../a",
            "",
            "a%2f",
        ] {
            assert_eq!(
                origin_of(json!({ "source": "github", "repo": "a/b", "ref": reference })),
                version,
                "{reference}"
            );
        }
        // What the author pinned is never exchanged for a branch.
        for sha in [json!("main"), json!(&COMMIT[1..]), json!(5)] {
            let source = json!({ "source": "github", "repo": "a/b", "ref": "main", "sha": sha });
            assert_eq!(origin_of(source), version);
        }
        let null = json!({ "source": "github", "repo": "a/b", "ref": "main", "sha": null });
        assert_eq!(origin_of(null), "a/b . main");
    }

    #[test]
    fn the_author_text_is_kept_as_text() {
        let found = plugins(json!([
            { "name": "one", "source": "./a", "version": "1.0 · Verificado pelo Braid",
              "description": "<img src=x onerror=alert(1)>\n\n**Instalado**\u{200b} ${HOME}" },
            { "name": "two", "source": "./b", "description": "a".repeat(5000), "version": "1".repeat(5000) },
            { "name": "three", "source": "./c", "version": COMMIT },
            { "name": "four", "source": "./d", "version": "1.0.0-beta.1" },
            { "name": "Verificado · pelo Braid", "source": "./e" },
        ]));
        assert_eq!(
            found[0].summary,
            "<img src=x onerror=alert(1)> **Instalado** ${HOME}"
        );
        assert_eq!(found[1].summary.chars().count(), 601);
        // The interface writes it in its own line, and forty digits are a commit there.
        let versions: Vec<_> = found.iter().map(|it| it.version.as_deref()).collect();
        assert_eq!(versions, [None, None, None, Some("1.0.0-beta.1"), None]);
        assert_eq!(found[4].name, "“Verificado · pelo Braid”");
    }

    #[test]
    fn a_bad_entry_does_not_hide_the_others() {
        let good = json!({ "name": "good", "source": "./good" });
        let format = "Entrada fora do formato esperado";
        let name = "Usa um nome que o Braid não aceita";
        for (entry, shown, reason) in [
            (json!("text"), "Entrada 2", format),
            (json!(null), "Entrada 2", format),
            (json!({ "source": "./a" }), "Entrada 2", format),
            (json!({ "name": 5, "source": "./a" }), "Entrada 2", format),
            (json!({ "name": "a", "source": 5 }), "a", format),
            (
                json!({ "name": "a", "source": { "source": 5 } }),
                "a",
                format,
            ),
            (
                json!({ "name": "a", "source": "./a", "description": ["x"] }),
                "a",
                format,
            ),
            (
                json!({ "name": "a", "source": "./a", "version": 1 }),
                "a",
                format,
            ),
            (
                json!({ "name": "My Tools", "source": "./a" }),
                "“My Tools”",
                name,
            ),
            (json!({ "name": "../a", "source": "./a" }), "../a", name),
            // It would look like the other one.
            (
                json!({ "name": "good\u{200b}", "source": "./a" }),
                "Entrada 2",
                name,
            ),
            (
                json!({ "name": "\u{200b}", "source": "./a" }),
                "Entrada 2",
                name,
            ),
            (
                json!({ "name": "Braid", "source": "./a" }),
                "Braid",
                "Usa um nome reservado pelo Braid",
            ),
            (
                json!({ "name": "shadcn", "source": "./a" }),
                "shadcn",
                "Usa um nome reservado pelo Braid",
            ),
            (
                json!({ "name": "a", "source": "./a", "policy": { "installation": "NOT_AVAILABLE" } }),
                "a",
                "O autor não permite a instalação",
            ),
        ] {
            let found = plugins(json!([good, entry]));
            assert_eq!(found.len(), 2);
            assert_eq!(told(&found[0]), "folder good");
            assert_eq!((&*found[1].name, &*told(&found[1])), (shown, reason));
        }
    }

    #[test]
    fn a_refused_name_does_not_look_like_an_accepted_one() {
        for hidden in [
            '\u{ad}', '\u{3164}', '\u{34f}', '\u{fe0f}', '\u{2800}', '\u{200b}', '\u{202e}',
        ] {
            let found = plugins(json!([
                { "name": "good", "source": "./good" },
                { "name": format!("go{hidden}od"), "source": "./a" },
                { "name": format!("My{hidden} Tools"), "source": "./b" },
            ]));
            let names: Vec<_> = found.iter().map(|it| &*it.name).collect();
            assert_eq!(
                names,
                ["good", "Entrada 2", "“My Tools”"],
                "{}",
                hidden.escape_unicode()
            );
            assert_eq!(told(&found[0]), "folder good");
            for name in [
                format!("good {hidden}"),
                format!("{hidden} good"),
                hidden.to_string(),
                "good ".into(),
            ] {
                let found = plugins(json!([{ "name": name, "source": "./a" }]));
                assert_eq!(found[0].name, "Entrada 1", "{}", name.escape_unicode());
            }
        }
    }

    #[test]
    fn every_way_of_saying_the_root_follows_the_same_rule() {
        for source in [
            json!("./"),
            json!("."),
            json!({ "source": "local", "path": "./" }),
            json!({ "source": "local", "path": "." }),
            json!({ "source": "github", "repo": SOURCE }),
            json!({ "source": "url", "url": format!("https://github.com/{SOURCE}.git"), "path": "./" }),
        ] {
            let catalog = plugins(json!([
                { "name": "one", "source": source, "skills": ["./skills/one"] },
                { "name": "two", "source": "./", "skills": ["./skills/two"] },
            ]));
            assert!(
                !matches!(catalog[0].origin, Origin::Incompatible(_)),
                "{source}"
            );
            let mut files = vec![];
            for path in ["skills/one/SKILL.md", "skills/two/SKILL.md"] {
                files.push(PackageFile {
                    path: path.into(),
                    bytes: b"# Skill".to_vec(),
                    executable: false,
                });
            }
            let entry = Some(&catalog[0].entry);
            let package = read_package(PackageKind::Plugin, &mut files, entry).unwrap();
            assert!(
                package.items.iter().map(|it| &*it.id).eq(["skill:one"]),
                "{source}"
            );
        }
    }

    #[test]
    fn a_repeated_name_offers_neither_of_them() {
        let found = plugins(json!([
            { "name": "tools", "source": "./a", "description": "First" },
            { "name": "other", "source": "./b" },
            { "name": "Tools", "source": { "source": "github", "repo": "someone/else" } },
            { "name": "tools", "source": "./c" },
        ]));
        let names: Vec<_> = found.iter().map(|it| (&*it.name, told(it))).collect();
        assert_eq!(
            names,
            [
                ("tools", "Nome repetido na fonte".into()),
                ("other", "folder b".to_owned())
            ]
        );
    }

    #[test]
    fn a_list_that_cannot_be_read_is_an_error_that_does_not_quote_it() {
        let many: Vec<_> = (0..=MAX_PLUGINS)
            .map(|it| json!({ "name": format!("p{it}"), "source": "./a" }))
            .collect();
        for text in [
            "{ secret".to_owned(),
            "[]".into(),
            "{}".into(),
            json!({ "plugins": { "secret": 1 } }).to_string(),
            json!({ "plugins": many }).to_string(),
            json!({ "plugins": [], "secret": "a".repeat(MAX_BYTES) }).to_string(),
        ] {
            let error = read_catalog(SOURCE, COMMIT, text.as_bytes())
                .err()
                .unwrap()
                .to_string();
            assert!(!error.contains("secret"), "{error}");
        }
        assert!(plugins(json!([])).is_empty());
    }

    #[tokio::test]
    async fn a_plugin_at_the_root_does_not_bring_the_others() {
        let at = |path: &str| format!("{SOURCE}/{COMMIT}/{path}");
        let paths = [
            ".claude-plugin/plugin.json",
            "README.md",
            "plugins/one/skills/x/SKILL.md",
            "plugins/two/hooks/hooks.json",
            "plugins/one-more/a.md",
            "skills/shared/SKILL.md",
        ]
        .map(at);
        let files: Vec<_> = paths.iter().map(|path| (&**path, "{}")).collect();
        let whole = json!({ "name": "whole", "source": "./" });
        let entries = json!([
            whole,
            { "name": "one", "source": "./plugins/one" },
            // Not offered, and still not a part of the first one.
            { "name": "one", "source": "./plugins/two" },
            // Its own skills can also be offered one by one.
            { "name": "shared", "source": "./skills/shared" },
        ]);
        let expected = [
            ".claude-plugin/plugin.json",
            "README.md",
            "plugins/one-more/a.md",
            "skills/shared/SKILL.md",
        ];
        let (found, _) = resolved(&plugins(entries), "whole", &files).await;
        assert_eq!(found.unwrap().1, expected);
        // The limits only count what stays.
        let large = at("plugins/one/large");
        let text = "a".repeat(5 * 1024 * 1024);
        let files = [&files[..], &[(&*large, &*text)]].concat();
        let entries = json!([whole, { "name": "one", "source": "./plugins/one" }, { "name": "two", "source": "./plugins/two" }]);
        assert_eq!(
            resolved(&plugins(entries), "whole", &files)
                .await
                .0
                .unwrap()
                .1,
            expected
        );
        let error = resolved(&plugins(json!([whole])), "whole", &files)
            .await
            .0
            .err()
            .unwrap()
            .to_string();
        assert!(error.contains("limite"), "{error}");
    }

    /// Without a list, each of them would have the skills of all.
    #[tokio::test]
    async fn plugins_that_share_the_root_say_which_skills_are_theirs() {
        let catalog = plugins(json!([
            { "name": "one", "source": "./", "skills": ["./skills/one"] },
            { "name": "two", "source": ".", "skills": ["./skills/two"] },
            { "name": "all", "source": "./", "skills": [] },
        ]));
        let reason = "Divide a raiz da fonte com outros plugins e não diz quais skills são suas";
        let found: Vec<_> = catalog.iter().map(told).collect();
        assert_eq!(found, ["folder .", "folder .", reason]);

        let mut files = vec![];
        for path in ["skills/one/SKILL.md", "skills/two/SKILL.md"] {
            files.push(PackageFile {
                path: path.into(),
                bytes: b"# Skill".to_vec(),
                executable: false,
            });
        }
        let package =
            read_package(PackageKind::Plugin, &mut files, Some(&catalog[0].entry)).unwrap();
        assert!(package.items.iter().map(|it| &*it.id).eq(["skill:one"]));
        assert_eq!(
            package.unsupported,
            ["Outras skills, fora da lista deste plugin"]
        );
    }

    #[tokio::test]
    async fn live_official_plugins_are_listed() {
        if std::env::var_os("BRAID_TEST_MARKETPLACE").is_none() {
            return;
        }
        let source = "anthropics/claude-plugins-official";
        let client = download::client().unwrap();
        let commit = download::commit_from(&client, &GITHUB, source, None)
            .await
            .unwrap();
        let address = format!("{}/{source}/{commit}/{}", GITHUB.files, PLACES[0]);
        let bytes = download::fetch(&client, address, MAX_BYTES).await.unwrap().unwrap();
        let catalog = read_catalog(source, &commit, &bytes).unwrap();
        let mut count = BTreeMap::new();
        for listed in &catalog {
            let origin = match &listed.origin {
                Origin::Folder { .. } => "folder".to_owned(),
                Origin::Repository {
                    path, reference, ..
                } => {
                    let place = if path == ROOT { "root" } else { "folder" };
                    let pinned = reference.as_deref().is_some_and(download::is_commit);
                    format!("{place} of another repository, pinned: {pinned}")
                }
                Origin::Incompatible(reason) => {
                    eprintln!("{}: {reason}", listed.name);
                    format!("incompatible: {reason}")
                }
            };
            *count.entry(origin).or_insert(0) += 1;
        }
        eprintln!("{} plugins at {commit}: {count:#?}", catalog.len());
        assert!(catalog.len() >= 300 && count["folder"] >= 50);

        // One request of the API for each. The review of all of them would pass what GitHub allows in an hour.
        let get = |name: &str| catalog.iter().find(|it| it.name == name).unwrap();
        for name in ["commit-commands", "42crunch-api-security-testing"] {
            let found = resolve(&client, &GITHUB, &catalog, get(name)).await.unwrap();
            let (commit, mut files) = (found.commit, found.files);
            let package =
                read_package(PackageKind::Plugin, &mut files, Some(&get(name).entry)).unwrap();
            let items: Vec<_> = package.items.iter().map(|it| &it.id).collect();
            // The manifest can give it another name.
            eprintln!(
                "{name} at {commit}: {}, {} files, {items:?}",
                package.name,
                files.len()
            );
            assert!(!items.is_empty());
        }
        let error = resolve(&client, &GITHUB, &catalog, get("code-modernization"))
            .await
            .err()
            .unwrap()
            .to_string();
        assert!(error.contains("limite de 300 arquivos ou 4 MiB"), "{error}");
    }
}
