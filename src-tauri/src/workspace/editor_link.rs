//! Opens a file of the project in the code editor of the person. Editors take the file and the
//! line in an address of their own, so no command line is written here.
use crate::acp::files::scoped_entry;
use crate::error::{AppError, AppResult};
use crate::ManagedAppState;
use serde::Deserialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum CodeEditor {
    Vscode,
    Cursor,
    Zed,
    Webstorm,
}

pub(crate) fn editor_url(
    editor: CodeEditor,
    path: &Path,
    line: Option<u32>,
    column: Option<u32>,
) -> AppResult<String> {
    if !path.is_absolute() || line == Some(0) || column == Some(0) {
        return Err(AppError::InvalidInput("Informe um arquivo e uma posição a partir de 1.".into()));
    }
    let scheme = match editor {
        CodeEditor::Vscode => "vscode",
        CodeEditor::Cursor => "cursor",
        CodeEditor::Zed => "zed",
        CodeEditor::Webstorm => {
            let mut url = format!("webstorm://open?file={}", encode(path, false));
            if let Some(line) = line {
                url += &format!("&line={line}");
                if let Some(column) = column {
                    url += &format!("&column={column}");
                }
            }
            return Ok(url);
        }
    };
    let mut url = format!("{scheme}://file{}", encode(path, true));
    // Alone, a column would be read as the line.
    if let Some(line) = line {
        url += &format!(":{line}");
        if let Some(column) = column {
            url += &format!(":{column}");
        }
    }
    Ok(url)
}

/// Every byte that is not plain text in an address, so that no name can end the path or add to it.
fn encode(path: &Path, keep_slashes: bool) -> String {
    let bytes = path.as_os_str().as_encoded_bytes();
    let mut encoded = String::with_capacity(bytes.len() + 8);
    let bytes = if cfg!(windows) {
        encoded.push_str(if keep_slashes { "/" } else { "" });
        bytes.strip_prefix(br"\\?\").unwrap_or(bytes)
    } else {
        bytes
    };
    for byte in bytes {
        match byte {
            b'\\' if cfg!(windows) => encoded.push_str(if keep_slashes { "/" } else { "%2F" }),
            b'/' if keep_slashes => encoded.push('/'),
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => encoded.push(char::from(*byte)),
            _ => encoded += &format!("%{byte:02X}"),
        }
    }
    encoded
}

/// The real path of a file of the project. What it lacks, or keeps to itself, is missing alike.
pub(crate) fn project_file(repo: &Path, relative: &str) -> AppResult<PathBuf> {
    let missing = || AppError::ProjectFileMissing;
    if Path::new(relative).is_absolute() {
        return Err(missing());
    }
    let path = scoped_entry(repo, relative).map_err(|_| missing())?;
    // The folder of the project is a real path when it is chosen. Reject one that was replaced.
    if !path.starts_with(repo) || !path.is_file() {
        return Err(missing());
    }
    path.canonicalize().map_err(|_| missing())
}

/// Works during a turn of the agent, which it neither waits for nor holds.
#[tauri::command]
pub(crate) async fn open_in_editor(
    editor: CodeEditor,
    path: String,
    line: Option<u32>,
    column: Option<u32>,
    app: AppHandle,
    state: State<'_, ManagedAppState>,
) -> AppResult<()> {
    let repo = state.workspace.lock().target_repo_path.clone().ok_or(AppError::ProjectFileMissing)?;
    let open = move || {
        let url = editor_url(editor, &project_file(&repo, &path)?, line, column)?;
        // The error of the system has the whole address, which goes neither to the interface nor to a log.
        app.opener().open_url(url, None::<&str>).map_err(|_| AppError::EditorUnavailable)
    };
    tokio::task::spawn_blocking(open).await.map_err(|_| AppError::EditorUnavailable)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const EDITORS: [CodeEditor; 4] =
        [CodeEditor::Vscode, CodeEditor::Cursor, CodeEditor::Zed, CodeEditor::Webstorm];

    fn url(editor: CodeEditor, path: &str, line: Option<u32>, column: Option<u32>) -> String {
        editor_url(editor, Path::new(path), line, column).unwrap()
    }

    #[cfg(unix)]
    #[test]
    fn writes_the_address_of_each_editor() {
        let all = |path, line, column| EDITORS.map(|editor| url(editor, path, line, column));
        assert_eq!(all("/p/a b.tsx", Some(4), Some(7)), [
            "vscode://file/p/a%20b.tsx:4:7",
            "cursor://file/p/a%20b.tsx:4:7",
            "zed://file/p/a%20b.tsx:4:7",
            "webstorm://open?file=%2Fp%2Fa%20b.tsx&line=4&column=7",
        ]);
        assert_eq!(all("/p/a.tsx", Some(4), None), [
            "vscode://file/p/a.tsx:4",
            "cursor://file/p/a.tsx:4",
            "zed://file/p/a.tsx:4",
            "webstorm://open?file=%2Fp%2Fa.tsx&line=4",
        ]);
        let file_only = [
            "vscode://file/p/a.tsx",
            "cursor://file/p/a.tsx",
            "zed://file/p/a.tsx",
            "webstorm://open?file=%2Fp%2Fa.tsx",
        ];
        assert_eq!(all("/p/a.tsx", None, None), file_only);
        // Alone, a column would be read as the line.
        assert_eq!(all("/p/a.tsx", None, Some(7)), file_only);
    }

    #[cfg(unix)]
    #[test]
    fn keeps_every_character_of_a_name_inside_the_path() {
        for (name, encoded) in [
            ("a#b", "a%23b"),
            ("100%", "100%25"),
            ("%20", "%2520"),
            ("a?b", "a%3Fb"),
            ("a&line=9", "a%26line%3D9"),
            ("ação é", "a%C3%A7%C3%A3o%20%C3%A9"),
            ("a:12:3", "a%3A12%3A3"),
            ("a\"'\\\n<+;", "a%22%27%5C%0A%3C%2B%3B"),
            ("[id]_($x)@~-.b", "%5Bid%5D_%28%24x%29%40~-.b"),
        ] {
            let path = format!("/p/{name}/c.tsx");
            assert_eq!(url(CodeEditor::Vscode, &path, Some(2), None), format!("vscode://file/p/{encoded}/c.tsx:2"));
            assert_eq!(url(CodeEditor::Webstorm, &path, Some(2), None),
                format!("webstorm://open?file=%2Fp%2F{encoded}%2Fc.tsx&line=2"));
        }
    }

    #[cfg(windows)]
    #[test]
    fn writes_a_windows_path_as_the_editors_read_it() {
        for path in [r"C:\p\a b.tsx", r"\\?\C:\p\a b.tsx"] {
            assert_eq!(url(CodeEditor::Vscode, path, Some(4), None), "vscode://file/C%3A/p/a%20b.tsx:4");
        }
    }

    #[test]
    fn refuses_a_position_before_the_first_and_a_relative_path() {
        let path = std::env::temp_dir();
        for editor in EDITORS {
            assert!(editor_url(editor, &path, Some(0), None).is_err());
            assert!(editor_url(editor, &path, Some(1), Some(0)).is_err());
            assert!(editor_url(editor, Path::new("a.tsx"), None, None).is_err());
        }
    }

    #[test]
    fn knows_only_the_four_editors() {
        let read = |name: &str| serde_json::from_value::<CodeEditor>(name.into());
        assert_eq!(["vscode", "cursor", "zed", "webstorm"].map(|name| read(name).unwrap()), EDITORS);
        for name in ["", "Vscode", "file", "vscode://file"] {
            assert!(read(name).is_err(), "{name}");
        }
    }

    #[test]
    fn finds_a_file_of_the_project_by_its_real_path() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().canonicalize().unwrap().join("Ação com espaço");
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(root.join("src/A.tsx"), "").unwrap();
        let real = root.join("src").join("A.tsx");
        for relative in ["src/A.tsx", "./src/A.tsx", "src/./A.tsx"] {
            assert_eq!(project_file(&root, relative).unwrap(), real, "{relative}");
        }
    }

    #[test]
    fn refuses_paths_outside_the_project() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().canonicalize().unwrap().join("project");
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir(root.join(".git")).unwrap();
        fs::write(folder.path().join("x"), "").unwrap();
        fs::write(root.join("src/A.tsx"), "").unwrap();
        fs::write(root.join(".git/config"), "").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(folder.path().join("x"), root.join("link.tsx")).unwrap();
            std::os::unix::fs::symlink(folder.path(), root.join("out")).unwrap();
        }
        let absolute = |path: PathBuf| path.to_str().unwrap().to_owned();
        for relative in [
            "../x", "src/../../x", "src/../src/A.tsx", "link.tsx", "out/x", ".git/config",
            "", ".", "src", "src/Missing.tsx", "src/A.tsx:4",
            &absolute(folder.path().join("x")), &absolute(root.join("src/A.tsx")),
        ] {
            let refusal = project_file(&root, relative).unwrap_err().to_string();
            assert_eq!(refusal, "O arquivo não foi encontrado neste projeto.", "{relative}");
        }
        #[cfg(unix)]
        {
            let linked = folder.path().join("linked");
            std::os::unix::fs::symlink(&root, &linked).unwrap();
            assert!(project_file(&linked, "src/A.tsx").is_err());
        }
    }
}
