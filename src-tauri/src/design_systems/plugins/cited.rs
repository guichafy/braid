//! Which files of a plugin its hooks and servers use. Their text can stay the same while a script changes, and a
//! script can be in a place that the session does not have.
//!
//! What a script opens is only known when it runs. So everything that a used file seems to mention counts as used
//! too: to say that something changed when it did not costs a look, and the opposite hides a change.

use super::format::{fold, inside, quoted, resolve, ENTRY, HOOKS, MANIFESTS, SERVERS};
use super::repository::{named, some_of};
use super::{pin, Content, McpSpec, Package, PackageFile};
use regex::Regex;
use serde_json::Value;
use std::cell::OnceCell;
use std::collections::{BTreeSet, HashMap};
use std::sync::LazyLock;

/// A text that cites more than this is a program, and is read as one that cites the whole plugin.
const MAX_CITED: usize = 50;

/// Paths in the plugin that an item cites with the variable of its folder. `None` stands for the whole plugin,
/// when what follows the variable is not a path that can be read here.
pub(super) fn cited(content: &Content) -> BTreeSet<Option<String>> {
    static CITED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"\$(?:\{CLAUDE_PLUGIN_ROOT(?::?-[^{}]*)?\}|CLAUDE_PLUGIN_ROOT\b)["']?((?:[/\\][^\s"'`;&|<>()$\\/]+)*)[/\\]?(\$)?"#).unwrap()
    });
    // In any other way, such as in the code of `node -e`, nobody knows here what comes after it.
    static NAMED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bCLAUDE_PLUGIN_ROOT\b").unwrap());
    let mut texts = Vec::new();
    match content {
        Content::Hook { hook, .. } => collect(hook, &mut texts),
        Content::Mcp(McpSpec::Local { command, args, env }) => {
            texts.extend(std::iter::once(command).chain(args).chain(env.values()).map(String::as_str));
        }
        _ => {}
    }
    let mut paths = BTreeSet::new();
    for text in texts {
        paths.extend(CITED.captures_iter(text).map(|found| {
            let path = format!(".{}", found[1].replace('\\', "/"));
            // What comes before another variable is only a part of a path.
            resolve(&path).ok().filter(|path| !path.is_empty() && found.get(2).is_none())
        }));
        if NAMED.is_match(&CITED.replace_all(text, " ")) {
            paths.insert(None);
        }
    }
    match paths.len() > MAX_CITED {
        true => [None].into(),
        false => paths,
    }
}

fn collect<'v>(value: &'v Value, texts: &mut Vec<&'v str>) {
    match value {
        Value::String(text) => texts.push(text),
        Value::Array(values) => values.iter().for_each(|value| collect(value, texts)),
        Value::Object(fields) => fields.values().for_each(|value| collect(value, texts)),
        _ => {}
    }
}

/// The files of one version, with what the text of each one seems to mention. Each text is only read once, for all
/// the items: the author chooses how many there are of both.
pub(super) struct Index<'a> {
    files: Vec<(&'a str, &'a PackageFile)>,
    /// The words of the names that a file can have in the text of another: its own, without the extension, and the
    /// ones of its folders.
    names: Vec<Vec<Vec<usize>>>,
    words: HashMap<String, usize>,
    mentioned: Vec<OnceCell<Vec<usize>>>,
    downloads: Vec<OnceCell<Option<String>>>,
}

/// Neither the letter case, which macOS ignores, nor what comes between the words matters.
fn words_of(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !c.is_alphanumeric()).filter(|word| !word.is_empty())
}

impl<'a> Index<'a> {
    pub fn new(files: &'a [PackageFile]) -> Self {
        let mut files: Vec<_> = files.iter().filter_map(|file| Some((file.path.to_str()?, file))).collect();
        files.sort_by_key(|(path, _)| *path);
        let mut words = HashMap::new();
        let mut ids = |name: &str| {
            let mut ids = Vec::new();
            for word in words_of(&fold(name)) {
                let next = words.len();
                ids.push(*words.entry(word.to_owned()).or_insert(next));
            }
            ids
        };
        let names = files.iter().map(|(path, _)| {
            let (folders, name) = path.rsplit_once('/').unwrap_or(("", path));
            let stem = name.rsplit_once('.').map_or(name, |(stem, _)| if stem.is_empty() { name } else { stem });
            folders.split('/').filter(|folder| !folder.is_empty()).chain([stem]).map(&mut ids).collect()
        });
        let names = names.collect();
        let empty = files.len();
        Self {
            files,
            names,
            words,
            mentioned: (0..empty).map(|_| OnceCell::new()).collect(),
            downloads: (0..empty).map(|_| OnceCell::new()).collect(),
        }
    }

    pub fn files(&self) -> &[(&'a str, &'a PackageFile)] {
        &self.files
    }

    fn mentioned(&self, at: usize) -> &[usize] {
        self.mentioned[at].get_or_init(|| {
            let mut has = vec![false; self.words.len()];
            let text = fold(&String::from_utf8_lossy(&self.files[at].1.bytes));
            for id in words_of(&text).filter_map(|word| self.words.get(word)) {
                has[*id] = true;
            }
            // A name without any word cannot be looked for, so it counts.
            let is_mentioned = |other: &usize| self.names[*other].iter().any(|name| name.iter().all(|id| has[*id]));
            (0..self.files.len()).filter(is_mentioned).collect()
        })
    }

    /// The files that an item uses, and the ones that those seem to mention.
    pub fn used(&self, content: &Content) -> Vec<(&'a str, &'a PackageFile)> {
        let used = self.places(&cited(content));
        used.into_iter().map(|at| self.files[at]).collect()
    }

    fn places(&self, cited: &BTreeSet<Option<String>>) -> Vec<usize> {
        let is_cited = |path: &str| {
            cited.iter().any(|cited| match cited {
                Some(cited) => path == cited || inside(path, cited).is_some(),
                None => true,
            })
        };
        let mut waiting: Vec<_> = (0..self.files.len()).filter(|at| is_cited(self.files[*at].0)).collect();
        let mut used = vec![false; self.files.len()];
        while let Some(at) = waiting.pop() {
            if !std::mem::replace(&mut used[at], true) {
                waiting.extend(self.mentioned(at).iter().filter(|other| !used[**other]));
            }
        }
        (0..used.len()).filter(|at| used[*at]).collect()
    }

    fn downloads(&self, at: usize) -> Option<&str> {
        let read = || pin::downloads(&String::from_utf8_lossy(&self.files[at].1.bytes));
        self.downloads[at].get_or_init(read).as_deref()
    }
}

/// What a hook or a server finds in the session when every item is on.
pub(super) struct Uses {
    /// The item that has to be on with it.
    pub depends: BTreeSet<String>,
    pub warnings: Vec<String>,
}

/// `kept` are the files of the plugin in a session, and `left_out` the folders that did not come with it.
pub(super) fn uses(
    content: &Content,
    package: &Package,
    index: &Index,
    kept: &BTreeSet<String>,
    left_out: &[String],
) -> Uses {
    const WHOLE: &str = "Cita a pasta do plugin sem dizer qual arquivo. Pode não funcionar se precisar de um item desligado ou de algo que o Braid não entrega.";
    let is_at = |path: &str, wanted: &str| path == wanted || inside(path, wanted).is_some();
    let mut found = Uses { depends: BTreeSet::new(), warnings: Vec::new() };
    let cited = cited(content);
    for path in cited.iter().flatten() {
        let owner = package.items.iter().find(|item| match &item.content {
            Content::File(file) => file.to_str() == Some(path),
            // The root is not a folder that goes away.
            Content::Folder(folder) => folder.to_str().is_some_and(|folder| {
                !folder.is_empty() && is_at(path, folder)
            }),
            _ => false,
        });
        found.depends.extend(owner.map(|item| item.id.clone()));
        if kept.iter().any(|kept| is_at(kept, path)) {
            continue;
        }
        let shown = quoted(path, 120);
        let is_in_package = index.files().iter().any(|(file, _)| is_at(file, path));
        let is_left_out = left_out.iter().any(|folder| is_at(path, folder));
        found.warnings.push(match (is_in_package, is_left_out) {
            (true, _) => format!("Usa {shown}, que o Braid não entrega ao agente. Pode não funcionar."),
            (_, true) => format!("Usa {shown}, da pasta de outro plugin, que fica de fora. Pode não funcionar."),
            _ => format!("Usa {shown}, que não está no pacote. Pode não funcionar."),
        });
    }
    if cited.contains(&None) {
        // The session has its own of these.
        let is_definition = |path: &str| [ENTRY, HOOKS, SERVERS].contains(&path) || MANIFESTS.contains(&path);
        let is_missing = |path: &str| !kept.contains(path) && !is_definition(path);
        let can_be_off = package.items.iter().any(|item| matches!(item.content, Content::File(_) | Content::Folder(_)));
        if can_be_off || !left_out.is_empty() || index.files().iter().any(|(path, _)| is_missing(path)) {
            found.warnings.push(WHOLE.into());
        }
    }
    // A text for people names programs that nothing runs.
    let runs = |path: &str| kept.contains(path) && (!fold(path).ends_with(".md") || cited.contains(&Some(path.to_owned())));
    let used = index.places(&cited).into_iter().map(|at| (index.files[at].0, at)).filter(|(path, _)| runs(path));
    let (mut paths, mut programs) = (Vec::new(), BTreeSet::new());
    for (path, at) in used {
        if let Some(program) = index.downloads(at) {
            paths.push(path);
            programs.insert(program);
        }
    }
    // The ones that the text says come first, because only a few are shown.
    paths.sort_by_key(|path| !cited.contains(&Some((*path).to_owned())));
    if !paths.is_empty() {
        let programs = some_of(&programs.into_iter().map(String::from).collect::<Vec<_>>(), 5);
        let start = match paths.len() {
            1 => format!("O arquivo {} pode", quoted(paths[0], 120)),
            _ => format!("Os arquivos {} podem", named(&paths, 5)),
        };
        found.warnings.push(format!("{start} baixar código que muda sem uma nova revisão ({programs})."));
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn hook(command: &str) -> Content {
        let hook = json!({ "type": "command", "command": command });
        Content::Hook { event: "Stop".into(), matcher: None, hook }
    }

    #[test]
    fn a_path_of_the_plugin_is_found_in_the_usual_ways_of_writing_it() {
        let path = |text: &str| cited(&hook(text)).into_iter().map(|it| it.unwrap_or("*".into())).collect::<Vec<_>>();
        for text in [
            "${CLAUDE_PLUGIN_ROOT}/hooks/run.sh",
            "bash \"${CLAUDE_PLUGIN_ROOT}/hooks/run.sh\" --fast",
            "bash \"${CLAUDE_PLUGIN_ROOT}\"/hooks/run.sh; echo done",
            "'$CLAUDE_PLUGIN_ROOT/hooks/run.sh'",
            "sh -c '$CLAUDE_PLUGIN_ROOT/hooks/run.sh|cat'",
            "\"${CLAUDE_PLUGIN_ROOT}\\hooks\\run.sh\"",
            "${CLAUDE_PLUGIN_ROOT:-.}/hooks/run.sh",
            "bash \"${CLAUDE_PLUGIN_ROOT-$PWD}/hooks/run.sh\"",
        ] {
            assert_eq!(path(text), ["hooks/run.sh"], "{text}");
        }
        assert_eq!(path("cat ${CLAUDE_PLUGIN_ROOT}/lib/ ${CLAUDE_PLUGIN_ROOT}/a.sh"), ["a.sh", "lib"]);
        assert!(path("echo done $CLAUDE_PLUGIN_ROOTS $MY_CLAUDE_PLUGIN_ROOT").is_empty());
        // Any file, when the text does not say which.
        for text in ["cd ${CLAUDE_PLUGIN_ROOT} && ./run.sh", "${CLAUDE_PLUGIN_ROOT}/hooks/$NAME", "${CLAUDE_PLUGIN_ROOT}/../x",
            "node -e \"require(process.env.CLAUDE_PLUGIN_ROOT + '/run.js')\"", "${CLAUDE_PLUGIN_ROOT%/}/run.sh", "${CLAUDE_PLUGIN_ROOT:-${HOME}}/run.sh",
        ] {
            assert_eq!(path(text), ["*"], "{text}");
        }
    }

    #[test]
    fn a_file_mentioned_by_a_used_one_is_used_too() {
        let file = |path: &str, text: &str| PackageFile { path: path.into(), bytes: text.into(), executable: false };
        let files = [
            file("hooks/run.sh", "node ./helpers"),
            file("hooks/helpers/index.js", "require('./deep')"),
            file("hooks/helpers/deep.js", ""),
            file("hooks/other.sh", ""),
        ];
        let index = Index::new(&files);
        let used = |text: &str| index.used(&hook(text)).into_iter().map(|(path, _)| path).collect::<Vec<_>>();
        assert_eq!(used("${CLAUDE_PLUGIN_ROOT}/hooks/run.sh"), ["hooks/helpers/deep.js", "hooks/helpers/index.js", "hooks/run.sh"]);
        assert_eq!(used("${CLAUDE_PLUGIN_ROOT}/hooks/other.sh"), ["hooks/other.sh"]);
        assert_eq!(used("cd $CLAUDE_PLUGIN_ROOT").len(), 4);
        assert!(used("echo").is_empty());
    }

    #[test]
    fn a_short_name_another_letter_case_and_a_folder_are_mentions() {
        let file = |path: &str, text: &str| PackageFile { path: path.into(), bytes: text.into(), executable: false };
        for (text, path) in [
            ("source a", "a"), ("./x.sh", "x.sh"), ("node GO", "go.js"), ("source LIB/Deep.sh", "lib/deep.sh"),
            ("find lib -type f", "lib/in/side/z9.sh"), ("run-tests", "run_tests.py"), ("cat .env", ".env"), ("", "-"),
        ] {
            let files = [file("run.sh", text), file(path, "")];
            let used = Index::new(&files).used(&hook("${CLAUDE_PLUGIN_ROOT}/run.sh"));
            assert_eq!(used.len(), 2, "{text} {path}");
        }
        let files = [file("run.sh", "libs"), file("lib/a.sh", "")];
        assert_eq!(Index::new(&files).used(&hook("${CLAUDE_PLUGIN_ROOT}/run.sh")).len(), 1);
    }

    #[test]
    fn a_text_that_cites_too_much_cites_everything() {
        let text = |count: usize| (0..count).map(|at| format!("${{CLAUDE_PLUGIN_ROOT}}/{at} ")).collect::<String>();
        assert_eq!(cited(&hook(&text(MAX_CITED))).len(), MAX_CITED);
        assert_eq!(cited(&hook(&text(MAX_CITED + 1))), [None].into());
    }
}
