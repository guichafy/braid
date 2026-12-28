//! Reads public repositories of GitHub. A package comes file by file, always from a commit, and nothing in it
//! is executed. The requests say nothing about the person or the project.

use super::format::inside;
use super::{check_limits, invalid, PackageFile};
use crate::error::{AppError, AppResult};
use futures_util::{stream, StreamExt};
use serde_json::Value;
use std::time::Duration;

pub(super) struct Hosts<'a> {
    pub api: &'a str,
    pub files: &'a str,
}

/// The folder of a package that is the whole repository. Never an empty text, so that a folder that got lost on
/// the way does not bring everything.
pub(crate) const ROOT: &str = ".";

pub(super) const GITHUB: Hosts = Hosts {
    api: "https://api.github.com",
    files: "https://raw.githubusercontent.com",
};

/// A file of the package, before it is downloaded.
struct Listed {
    path: String,
    size: usize,
    executable: bool,
}

pub(crate) fn client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(14))
        .user_agent("Braid-Marketplace")
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| failed())
}

pub(crate) async fn get(client: &reqwest::Client, url: String, limit: usize) -> Option<Vec<u8>> {
    fetch(client, url, limit).await.ok().flatten()
}

/// `None` when the server says that there is nothing there. An error means that nobody knows.
pub(crate) async fn fetch(
    client: &reqwest::Client,
    url: String,
    limit: usize,
) -> AppResult<Option<Vec<u8>>> {
    let mut response = client.get(url).send().await.map_err(|_| failed())?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !response.status().is_success() {
        return Err(failed());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| failed())? {
        if bytes.len() + chunk.len() > limit {
            return Err(failed());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(Some(bytes))
}

/// Every file of a repository. `None` also when GitHub leaves some of them out.
pub(crate) async fn tree(client: &reqwest::Client, source: &str, revision: &str) -> Option<Value> {
    tree_from(client, &GITHUB, source, revision).await.ok()
}

/// The files in `folder` of a public repository, with their executable bit. `source` is `owner/name`, already
/// checked, and what comes back still has to be read as a package.
pub(crate) async fn package(
    client: &reqwest::Client,
    source: &str,
    commit: &str,
    folder: &str,
) -> AppResult<Vec<PackageFile>> {
    package_from(client, &GITHUB, source, commit, folder, &[]).await
}

pub(crate) fn is_commit(value: &str) -> bool {
    value.len() == 40 && value.bytes().all(|c| c.is_ascii_hexdigit())
}

/// A branch or tag that no tool reads as an option, a range or another name for the last commit. `@` and `+` are common
/// in tags. They are safe in the path of an address, and the plus sign is written in another way in a query.
pub(super) fn is_reference(value: &str) -> bool {
    is_plain(&value.replace(['@', '+'], "_"))
        && value != "@"
        && !value.starts_with('-')
        && !value.contains("..")
}

/// The commit that a branch or tag has now, or the last one of the default branch.
pub(super) async fn commit_from(
    client: &reqwest::Client,
    hosts: &Hosts<'_>,
    source: &str,
    reference: Option<&str>,
) -> AppResult<String> {
    let reference = reference.unwrap_or("HEAD");
    if !is_reference(reference) {
        return Err(failed());
    }
    if is_commit(reference) {
        return Ok(reference.to_ascii_lowercase());
    }
    // The list of commits, because the page of a single one also brings its changes.
    let reference = reference.replace('+', "%2B");
    let url = format!("{}/repos/{source}/commits?sha={reference}&per_page=1", hosts.api);
    let found = get(client, url, 512 * 1024).await.ok_or_else(failed)?;
    let found: Value = serde_json::from_slice(&found).map_err(|_| failed())?;
    let commit = found[0]["sha"].as_str().filter(|commit| is_commit(commit));
    commit.map(str::to_owned).ok_or_else(failed)
}

async fn tree_from(
    client: &reqwest::Client,
    hosts: &Hosts<'_>,
    source: &str,
    revision: &str,
) -> AppResult<Value> {
    let url = format!(
        "{}/repos/{source}/git/trees/{revision}?recursive=1",
        hosts.api
    );
    // GitHub stops at 7 MB, and then says that the list is not complete.
    let tree = get(client, url, 8 * 1024 * 1024).await.ok_or_else(failed)?;
    let tree: Value = serde_json::from_slice(&tree).map_err(|_| failed())?;
    if tree["truncated"] == true {
        return Err(invalid(
            "O repositório tem arquivos demais, e o GitHub não lista todos. O Braid não consegue conferir o conteúdo.",
        ));
    }
    let is_complete = tree["truncated"] == false && tree["sha"].as_str().is_some_and(is_commit);
    is_complete.then_some(tree).ok_or_else(failed)
}

/// `without` are folders of the repository that stay out, even inside `folder`.
pub(super) async fn package_from(
    client: &reqwest::Client,
    hosts: &Hosts<'_>,
    source: &str,
    commit: &str,
    folder: &str,
    without: &[&str],
) -> AppResult<Vec<PackageFile>> {
    if !is_commit(commit) || !(folder == ROOT || is_plain(folder)) {
        return Err(failed());
    }
    let tree = tree_from(client, hosts, source, commit).await?;
    if tree["sha"] != commit {
        return Err(failed());
    }
    let prefix = if folder == ROOT { String::new() } else { format!("{folder}/") };
    let prefix = &prefix;
    stream::iter(list(&tree, prefix, without)?)
        .map(|file| async move {
            let url = format!("{}/{source}/{commit}/{prefix}{}", hosts.files, file.path);
            let bytes = get(client, url, file.size)
                .await
                .filter(|bytes| bytes.len() == file.size)
                .ok_or_else(failed)?;
            Ok(PackageFile {
                path: file.path.into(),
                bytes,
                executable: file.executable,
            })
        })
        .buffered(6)
        .collect::<Vec<_>>()
        .await
        .into_iter()
        .collect()
}

/// What is under `prefix`, if all of it can be a package: only regular files, with names that go in a URL as they
/// are.
fn list(tree: &Value, prefix: &str, without: &[&str]) -> AppResult<Vec<Listed>> {
    let (mut files, mut total) = (Vec::new(), 0u64);
    for node in tree["tree"].as_array().ok_or_else(failed)? {
        let whole = node["path"].as_str().unwrap_or_default();
        let Some(path) = whole.strip_prefix(prefix) else {
            continue;
        };
        let is_out = |folder: &&str| whole == *folder || inside(whole, folder).is_some();
        if node["type"] == "tree" || without.iter().any(is_out) {
            continue;
        }
        let executable = match node["mode"].as_str() {
            Some("100644") => false,
            Some("100755") => true,
            _ => {
                return Err(invalid(
                    "O recurso tem um link simbólico, um submódulo ou outro tipo de arquivo que o Braid não aceita.",
                ))
            }
        };
        let size = node["size"].as_u64().ok_or_else(failed)?;
        total = total.checked_add(size).ok_or_else(failed)?;
        check_limits(files.len() + 1, total)?;
        if !is_plain(path) {
            return Err(invalid(
                "O recurso tem um arquivo com nome que o Braid não aceita. Só valem letras sem acento, números, ponto, hífen e sublinhado.",
            ));
        }
        files.push(Listed {
            path: path.to_owned(),
            size: size as usize,
            executable,
        });
    }
    if files.is_empty() {
        return Err(failed());
    }
    Ok(files)
}

pub(super) fn is_plain(path: &str) -> bool {
    path.len() <= 512
        && path.split('/').all(|part| {
            !matches!(part, "" | "." | "..")
                && part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        })
}

/// Also for an offer that is not there any more: the way out is the same.
pub(crate) fn failed() -> AppError {
    invalid("Não foi possível validar o recurso. Em Explorar, use Atualizar online e tente novamente.")
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::design_systems::plugins::{MAX_BYTES, MAX_FILES};
    use axum::{extract::Request, http::StatusCode, Router};
    use serde_json::json;
    use std::collections::BTreeMap;
    use std::sync::{Arc, Mutex};

    pub const COMMIT: &str = "0123456789abcdef0123456789abcdef01234567";

    pub fn blob(path: &str, mode: &str, size: usize) -> Value {
        json!({ "path": path, "mode": mode, "type": "blob", "size": size })
    }

    pub fn tree_of(files: Vec<Value>) -> Value {
        json!({ "sha": COMMIT, "truncated": false, "tree": files })
    }

    /// Answers with `files` by address, and keeps what was asked with its headers.
    pub async fn serve(files: BTreeMap<String, Vec<u8>>) -> (String, Arc<Mutex<Vec<String>>>) {
        let asked = Arc::new(Mutex::new(Vec::new()));
        let (files, seen) = (Arc::new(files), asked.clone());
        let router = Router::new().fallback(move |request: Request| {
            let (files, seen) = (files.clone(), seen.clone());
            async move {
                let address = request.uri().to_string();
                seen.lock()
                    .unwrap()
                    .push(format!("{address} {:?}", request.headers()));
                match files.get(&address) {
                    Some(bytes) => (StatusCode::OK, bytes.clone()),
                    None => (StatusCode::NOT_FOUND, Vec::new()),
                }
            }
        });
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let host = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, router).await });
        (host, asked)
    }

    async fn download(
        tree: &Value,
        files: &[(&str, &str)],
        commit: &str,
        folder: &str,
    ) -> (AppResult<Vec<PackageFile>>, Vec<String>) {
        let mut served: BTreeMap<_, _> = files
            .iter()
            .map(|(path, text)| (format!("/team/tools/{COMMIT}/{path}"), text.as_bytes().to_vec()))
            .collect();
        let address = format!("/repos/team/tools/git/trees/{commit}?recursive=1");
        served.insert(address, tree.to_string().into());
        let (host, asked) = serve(served).await;
        let hosts = Hosts { api: &host, files: &host };
        let result = package_from(&client().unwrap(), &hosts, "team/tools", commit, folder, &[]).await;
        let asked = asked.lock().unwrap().clone();
        (result, asked)
    }

    #[tokio::test]
    async fn downloads_keep_the_executable_bit() {
        let tree = tree_of(vec![
            json!({ "path": "skills/lint", "mode": "040000", "type": "tree" }),
            blob("skills/lint/SKILL.md", "100644", 6),
            blob("skills/lint/scripts/run.sh", "100755", 10),
            // Another skill, whose name only starts the same way.
            blob("skills/lint-more/SKILL.md", "120000", 1),
        ]);
        let files = [
            ("skills/lint/SKILL.md", "# Lint"),
            ("skills/lint/scripts/run.sh", "#!/bin/sh\n"),
        ];
        let (found, asked) = download(&tree, &files, COMMIT, "skills/lint").await;
        let found: Vec<_> = found
            .unwrap()
            .into_iter()
            .map(|it| (it.path.display().to_string(), it.bytes, it.executable))
            .collect();
        assert_eq!(
            found,
            [
                ("SKILL.md".to_owned(), b"# Lint".to_vec(), false),
                ("scripts/run.sh".to_owned(), b"#!/bin/sh\n".to_vec(), true),
            ]
        );
        assert_eq!(asked.len(), 3);
        for request in asked {
            assert!(request.contains("Braid-Marketplace"), "{request}");
            for private in ["cookie", "authorization", "referer", "from"] {
                assert!(!request.contains(&format!("\"{private}\"")), "{request}");
            }
        }
    }

    #[tokio::test]
    async fn a_file_other_than_the_listed_one_is_refused() {
        let tree = tree_of(vec![blob("skills/lint/SKILL.md", "100644", 6)]);
        for text in ["# Lin", "# Lints", ""] {
            let files = [("skills/lint/SKILL.md", text)];
            let (found, _) = download(&tree, &files, COMMIT, "skills/lint").await;
            assert!(found.is_err(), "{text}");
        }
        assert!(download(&tree, &[], COMMIT, "skills/lint").await.0.is_err());
    }

    #[tokio::test]
    async fn only_the_exact_commit_and_a_complete_list_are_accepted() {
        let files = [("skills/lint/SKILL.md", "# Lint")];
        let good = tree_of(vec![blob("skills/lint/SKILL.md", "100644", 6)]);
        assert!(download(&good, &files, COMMIT, "skills/lint").await.0.is_ok());
        for (key, value) in [("sha", json!("f".repeat(40))), ("truncated", json!(true))] {
            let mut other = good.clone();
            other[key] = value;
            assert!(download(&other, &files, COMMIT, "skills/lint").await.0.is_err(), "{key}");
        }
        // Refused before anything is asked.
        for (commit, folder) in [
            ("main", "skills/lint"),
            (&COMMIT[1..], "skills/lint"),
            (COMMIT, ""),
            (COMMIT, "../lint"),
            (COMMIT, "/skills/lint"),
            (COMMIT, "skills/lint?x"),
        ] {
            let (found, asked) = download(&good, &files, commit, folder).await;
            assert!(found.is_err() && asked.is_empty(), "{commit} {folder}");
        }
    }

    #[tokio::test]
    async fn an_incomplete_list_is_refused_with_the_reason() {
        let mut tree = tree_of(vec![blob("skills/lint/SKILL.md", "100644", 6)]);
        tree["truncated"] = true.into();
        let files = [("skills/lint/SKILL.md", "# Lint")];
        let error = download(&tree, &files, COMMIT, "skills/lint").await.0.err().unwrap().to_string();
        assert!(error.contains("arquivos demais"), "{error}");
    }

    #[tokio::test]
    async fn a_branch_or_tag_becomes_a_commit() {
        let commits = json!([{ "sha": COMMIT, "commit": { "message": "x" } }]).to_string();
        let address = |reference: &str| format!("/repos/team/tools/commits?sha={reference}&per_page=1");
        let served = ["HEAD", "releases/v1.5.0"].map(|it| (address(it), commits.clone().into_bytes()));
        let empty = (address("empty"), b"[]".to_vec());
        let wrong = (address("wrong"), br#"[{ "sha": "main" }]"#.to_vec());
        let (host, asked) = serve(served.into_iter().chain([empty, wrong]).collect()).await;
        let (client, hosts) = (client().unwrap(), Hosts { api: &host, files: &host });
        let commit = |reference| commit_from(&client, &hosts, "team/tools", reference);
        assert_eq!(commit(None).await.unwrap(), COMMIT);
        assert_eq!(commit(Some("releases/v1.5.0")).await.unwrap(), COMMIT);
        for missing in ["empty", "wrong", "gone"] {
            assert!(commit(Some(missing)).await.is_err(), "{missing}");
        }
        assert_eq!(asked.lock().unwrap().len(), 5);
        // What packages of a monorepo have. A plus sign alone would be a space there.
        for (tag, address) in [("@team/lint@1.2.3", "@team/lint@1.2.3"), ("v1.0.0+build", "v1.0.0%2Bbuild")] {
            let _ = commit(Some(tag)).await;
            let last = asked.lock().unwrap().pop().unwrap();
            assert!(last.starts_with(&format!("/repos/team/tools/commits?sha={address}&per_page=1 ")), "{last}");
        }
        // One that is a commit already, and what is not a name, ask nothing.
        let same = COMMIT.to_uppercase();
        assert_eq!(commit(Some(&same)).await.unwrap(), COMMIT);
        for refused in ["", "--upload-pack=x", "a..b", "../x", "/main", "a b", "a&x=1", "a%2fb", "a#b", "a?b", "a\nb", "a@{1}", "@", "a%2Bb", "a:b", "a^b", "a~1", "a*", "a\\b", "a//b", "a/"] {
            assert!(commit(Some(refused)).await.is_err(), "{refused}");
        }
        assert_eq!(asked.lock().unwrap().len(), 5);
    }

    #[test]
    fn links_strange_names_and_large_folders_are_refused() {
        let refused = |files: Vec<Value>| list(&tree_of(files), "a/", &[]).is_err();
        assert!(!refused(vec![blob("a/SKILL.md", "100644", 1)]));
        // A link, a submodule and a mode that Git does not write.
        for mode in ["120000", "160000", "100664"] {
            assert!(refused(vec![blob("a/SKILL.md", mode, 1)]), "{mode}");
        }
        for name in ["../b", "b//c", "./b", "b/", "b c", "b%2e", "b\\c", "b:c", "b\u{202e}", "é"] {
            assert!(refused(vec![blob(&format!("a/{name}"), "100644", 1)]), "{name}");
        }
        assert!(refused(vec![blob(&format!("a/{}", "b".repeat(513)), "100644", 1)]));
        assert!(refused(vec![json!({ "path": "a/b", "mode": "100644", "type": "blob" })]));
        assert!(refused(vec![]), "nothing there");

        let many = |count: usize| {
            (0..count).map(|it| blob(&format!("a/{it}"), "100644", 1)).collect::<Vec<_>>()
        };
        assert!(!refused(many(MAX_FILES)));
        assert!(refused(many(MAX_FILES + 1)));
        let half = MAX_BYTES as usize / 2;
        let sizes = |last: usize| vec![blob("a/b", "100644", half), blob("a/c", "100644", last)];
        assert!(!refused(sizes(half)));
        assert!(refused(sizes(half + 1)));
        assert!(refused(vec![
            blob("a/b", "100644", usize::MAX),
            blob("a/c", "100644", usize::MAX)
        ]));
    }
}
