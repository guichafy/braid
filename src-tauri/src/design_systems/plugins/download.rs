//! Reads public repositories of GitHub. A package comes file by file, always from a commit, and nothing in it
//! is executed. The requests say nothing about the person or the project.

use super::{check_limits, invalid, PackageFile};
use crate::error::{AppError, AppResult};
use futures_util::{stream, StreamExt};
use serde_json::Value;
use std::time::Duration;

struct Hosts<'a> {
    api: &'a str,
    files: &'a str,
}

const GITHUB: Hosts = Hosts {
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
    let mut response = client.get(url).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > limit {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    Some(bytes)
}

/// Every file of a repository. `None` also when GitHub leaves some of them out.
pub(crate) async fn tree(client: &reqwest::Client, source: &str, revision: &str) -> Option<Value> {
    tree_from(client, &GITHUB, source, revision).await
}

/// The files in `folder` of a public repository, with their executable bit. `source` is `owner/name`, already
/// checked, and what comes back still has to be read as a package.
pub(crate) async fn package(
    client: &reqwest::Client,
    source: &str,
    commit: &str,
    folder: &str,
) -> AppResult<Vec<PackageFile>> {
    package_from(client, &GITHUB, source, commit, folder).await
}

pub(crate) fn is_commit(value: &str) -> bool {
    value.len() == 40 && value.bytes().all(|c| c.is_ascii_hexdigit())
}

async fn tree_from(
    client: &reqwest::Client,
    hosts: &Hosts<'_>,
    source: &str,
    revision: &str,
) -> Option<Value> {
    let url = format!(
        "{}/repos/{source}/git/trees/{revision}?recursive=1",
        hosts.api
    );
    let tree: Value = serde_json::from_slice(&get(client, url, 6 * 1024 * 1024).await?).ok()?;
    (tree["truncated"] == false && is_commit(tree["sha"].as_str()?)).then_some(tree)
}

async fn package_from(
    client: &reqwest::Client,
    hosts: &Hosts<'_>,
    source: &str,
    commit: &str,
    folder: &str,
) -> AppResult<Vec<PackageFile>> {
    if !is_commit(commit) || !is_plain(folder) {
        return Err(failed());
    }
    let tree = tree_from(client, hosts, source, commit)
        .await
        .filter(|tree| tree["sha"] == commit)
        .ok_or_else(failed)?;
    stream::iter(list(&tree, folder)?)
        .map(|file| async move {
            let url = format!("{}/{source}/{commit}/{folder}/{}", hosts.files, file.path);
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

/// What `folder` has, if all of it can be a package: only regular files, with names that go in a URL as they are.
fn list(tree: &Value, folder: &str) -> AppResult<Vec<Listed>> {
    let prefix = format!("{folder}/");
    let (mut files, mut total) = (Vec::new(), 0u64);
    for node in tree["tree"].as_array().ok_or_else(failed)? {
        let Some(path) = node["path"].as_str().and_then(|p| p.strip_prefix(&prefix)) else {
            continue;
        };
        if node["type"] == "tree" {
            continue;
        }
        let executable = match node["mode"].as_str() {
            Some("100644") => false,
            Some("100755") => true,
            _ => return Err(failed()),
        };
        let size = node["size"].as_u64().ok_or_else(failed)?;
        total = total.checked_add(size).ok_or_else(failed)?;
        check_limits(files.len() + 1, total)?;
        if !is_plain(path) {
            return Err(failed());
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

fn is_plain(path: &str) -> bool {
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
mod tests {
    use super::*;
    use crate::design_systems::plugins::{MAX_BYTES, MAX_FILES};
    use axum::{extract::Request, http::StatusCode, Router};
    use serde_json::json;
    use std::collections::BTreeMap;
    use std::sync::{Arc, Mutex};

    const COMMIT: &str = "0123456789abcdef0123456789abcdef01234567";

    fn blob(path: &str, mode: &str, size: usize) -> Value {
        json!({ "path": path, "mode": mode, "type": "blob", "size": size })
    }

    fn tree_of(files: Vec<Value>) -> Value {
        json!({ "sha": COMMIT, "truncated": false, "tree": files })
    }

    /// Answers with `files` by address, and keeps what was asked with its headers.
    async fn serve(files: BTreeMap<String, Vec<u8>>) -> (String, Arc<Mutex<Vec<String>>>) {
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
        let result = package_from(&client().unwrap(), &hosts, "team/tools", commit, folder).await;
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

    #[test]
    fn links_strange_names_and_large_folders_are_refused() {
        let refused = |files: Vec<Value>| list(&tree_of(files), "a").is_err();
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
