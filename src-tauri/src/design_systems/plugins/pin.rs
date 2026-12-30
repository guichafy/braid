//! An approval is for an exact content, and a server that `npx` starts runs whatever was published last. Before
//! the review, a package of npm without an exact version gets the one that the registry gives now, in the files
//! themselves. A server that cannot be tied to one version is not an item, so nothing can turn it on.
//!
//! The registry is only asked for the list of versions. No package is downloaded or run here.

use super::download::{self, failed, Hosts};
use super::format::{fold, one_or_many, quoted, resolve, Object, MANIFESTS, SERVERS};
use super::repository::named;
use super::{invalid, Content, Item, McpSpec, PackageFile};
use crate::acp::isolation::{expanded, never_sent, placed, texts, MissingInput, PLUGIN};
use crate::error::{AppError, AppResult};
use regex::{NoExpand, Regex};
use serde::de::IgnoredAny;
use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::LazyLock;

/// Large packages have thousands of versions, even in the short form.
const MAX_PAGE: usize = 16 * 1024 * 1024;
/// Each one is a request, and a file of 4 MiB can ask for thousands.
const MAX_PACKAGES: usize = 20;

/// A command that nobody would read. The search for a program looks at each word of it more than once.
const MAX_COMMAND: usize = 16 * 1024;

/// Words between a program and what it runs. With more, a text that repeats the program would be read once for each.
const MAX_OPTIONS: usize = 50;

/// What a command says about the packages that it downloads and runs.
#[derive(Debug, PartialEq)]
enum Release {
    /// Downloads none by name, or says the exact version of each one.
    Fixed,
    /// Packages of npm that still need one.
    Floating(Vec<Wanted>),
    /// Why its content can change without another review.
    Loose(String),
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
struct Wanted {
    /// The argument, and where the package starts in it.
    arg: usize,
    start: usize,
    name: String,
    /// A tag or a range. Empty for the last version.
    version: String,
}

#[derive(Clone, Copy, PartialEq)]
enum Registry {
    Npm,
    Python,
    Image,
}

/// The options of a program that runs a package. Another one could change what runs, so it is not guessed.
struct Options {
    flags: &'static [&'static str],
    /// With a value that does not matter here.
    valued: &'static [&'static str],
    /// With a package as the value. The first argument after them is then a command.
    packages: &'static [&'static str],
    /// Packages that do not take the place of the main one.
    extras: &'static [&'static str],
}

const NPX: Options = Options {
    flags: &["-y", "--yes", "-q", "--quiet"],
    valued: &[],
    packages: &["-p", "--package"],
    extras: &[],
};
const BUNX: Options = Options { flags: &["-y", "--yes", "-q", "--quiet", "--bun"], ..NPX };
const UVX: Options = Options {
    flags: &["-q", "--quiet", "--isolated", "--no-progress"],
    valued: &["-p", "--python"],
    packages: &["--from"],
    extras: &["--with"],
};
const PIPX: Options = Options {
    flags: &["-q", "--quiet", "--no-cache"],
    valued: &["--python"],
    packages: &["--spec"],
    extras: &[],
};
const DOCKER: Options = Options {
    flags: &["-i", "--interactive", "-t", "--tty", "-it", "-ti", "--rm", "--init", "--read-only"],
    valued: &[
        "-e", "--env", "-v", "--volume", "--mount", "--name", "--network", "--net", "-p", "--publish", "-w",
        "--workdir", "-u", "--user", "--platform", "--entrypoint", "--add-host", "-l", "--label", "--env-file",
        "--pull", "--memory", "--cpus",
    ],
    packages: &[],
    extras: &[],
};

struct Packages {
    /// The argument of each one, and where the package starts in it.
    places: Vec<(usize, usize)>,
    /// How many of them came from an option of `packages`. The argument `next` is then the command, and not a package.
    chosen: usize,
    next: usize,
}

impl Options {
    /// Where the packages are in `args`. `None` when an option is not known.
    fn packages(&self, args: &[String]) -> Option<Packages> {
        let (mut main, mut extras, mut at) = (Vec::new(), Vec::new(), 0);
        while let Some(arg) = args.get(at) {
            if !arg.starts_with('-') {
                let chosen = main.len();
                if main.is_empty() {
                    main.push((at, 0));
                }
                main.extend(extras);
                return Some(Packages { places: main, chosen, next: at });
            }
            let (name, value) = match arg.split_once('=') {
                Some((name, _)) => (name, Some((at, name.len() + 1))),
                None => (&**arg, None),
            };
            if value.is_none() && self.flags.contains(&name) {
                at += 1;
                continue;
            }
            let list = match name {
                _ if self.valued.contains(&name) => None,
                _ if self.packages.contains(&name) => Some(&mut main),
                _ if self.extras.contains(&name) => Some(&mut extras),
                _ => return None,
            };
            let place = value.unwrap_or((at + 1, 0));
            if let Some(list) = list {
                args.get(place.0)?;
                list.push(place);
            }
            at = place.0 + 1;
        }
        None
    }
}

/// Only literal, reviewed package selectors go to npm. The rest stays with the server.
pub(crate) fn npx_packages(args: &[String]) -> Option<(Vec<&str>, Option<&str>, usize)> {
    let found = NPX.packages(args)?;
    let mut packages = Vec::new();
    for (at, start) in found.places {
        let text = &args[at][start..];
        let (name, version) = npm_package(text)?;
        if !is_exact(version) || text != format!("{name}@{version}") {
            return None;
        }
        packages.push(text);
    }
    let bin = (found.chosen > 0).then(|| args[found.next].as_str());
    Some((packages, bin, found.next + 1))
}

pub(super) fn is_exact(version: &str) -> bool {
    static EXACT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$").unwrap());
    version.len() <= 100 && EXACT.is_match(version)
}

static PYTHON: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[A-Za-z0-9][A-Za-z0-9._-]*(?:\[[A-Za-z0-9,._-]+\])?(?:==|@)\d[0-9A-Za-z.!+-]*$").unwrap()
});

/// The name of a program, in the way that Windows and macOS compare it.
fn program(command: &str) -> String {
    let name = fold(command.rsplit(['/', '\\']).next().unwrap_or_default());
    [".cmd", ".exe"].iter().fold(&*name, |name, end| name.trim_end_matches(end)).to_owned()
}

/// The session gives it another folder for the project (`NamedServer::npx_folder`).
pub(crate) fn is_npx(command: &str) -> bool {
    program(command) == "npx"
}

/// Whether a variable makes the same command fetch or start something else: it moves the folder of the person
/// or of the settings of a program, the address that it asks, whom it trusts, where it looks for programs and
/// libraries, or code that runs before it. Each program reads its own, so the list has the ones of the runners
/// and of the interpreters.
pub(super) fn changes_what_runs(name: &str) -> bool {
    // They only change the output, or what the program does and not which one it is.
    const HARMLESS: [&str; 5] =
        ["node_env", "node_no_warnings", "pythonunbuffered", "pythondontwritebytecode", "pythonutf8"];
    const NAMES: [&str; 38] = [
        "home", "userprofile", "homedrive", "homepath", "appdata", "localappdata", "programdata", "prefix", "destdir",
        "path", "pathext", "comspec", "bash_env", "zdotdir", "ps4", "proxy", "curl_ca_bundle", "requests_ca_bundle",
        "registry_auth_file", "container_host", "virtual_env", "gconv_path", "rubyopt", "rubylib", "gem_home", "gem_path",
        "bundle_gemfile", "perl5opt", "perl5lib", "jsr_url", "cc", "cxx", "pkg_config", "classpath", "java_tool_options",
        "jdk_java_options", "_java_options", "dotnet_startup_hooks",
    ];
    const STARTS: [&str; 28] = [
        "xdg_", "npm_", "pnpm_", "yarn_", "bun_", "corepack_", "uv_", "pip_", "pipx_", "python", "node_", "ssl_", "openssl_",
        "ld_", "dyld_", "docker_", "containers_", "deno_", "volta_", "asdf_", "mise_", "nix_", "git_config", "git_ssh",
        "git_exec", "bash_func_", "go_", "cgo_",
    ];
    let name = fold(name);
    // The ones of Go have no separator: `GOPROXY`, `GO111MODULE`.
    let is_go = |rest: &str| !rest.is_empty() && !rest.starts_with("ogle") && !rest.contains('_');
    !HARMLESS.contains(&&*name)
        && (NAMES.contains(&&*name)
            || name.ends_with("_proxy")
            || name.strip_prefix("go").is_some_and(is_go)
            || STARTS.iter().any(|start| name.starts_with(start)))
}

/// How to read the arguments of a program that runs a package, and where its options start.
fn runner(program: &str, args: &[String]) -> Option<(Registry, &'static Options, usize)> {
    let starts = |words: &[&str]| args.len() >= words.len() && args.iter().zip(words).all(|(arg, word)| arg == word);
    match program {
        "npx" | "pnpx" => Some((Registry::Npm, &NPX, 0)),
        "bunx" => Some((Registry::Npm, &BUNX, 0)),
        "uvx" => Some((Registry::Python, &UVX, 0)),
        "uv" if starts(&["tool", "run"]) => Some((Registry::Python, &UVX, 2)),
        "pipx" if starts(&["run"]) => Some((Registry::Python, &PIPX, 1)),
        "docker" | "podman" if starts(&["run"]) => Some((Registry::Image, &DOCKER, 1)),
        _ => None,
    }
}

fn too_long(command: &str, args: &[String]) -> bool {
    command.len() + args.iter().map(|arg| arg.len() + 1).sum::<usize>() > MAX_COMMAND
}

/// Whether the command of a server is tied to a version.
fn release(command: &str, args: &[String], env: &BTreeMap<String, String>) -> Release {
    static IMAGE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[A-Za-z0-9][\w./:-]*@sha256:[0-9a-f]{64}$").unwrap());
    static FOLDER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\$\{CLAUDE_PLUGIN_(?:ROOT|DATA)(?::-[^}]*)?\}").unwrap());
    if too_long(command, args) {
        return Release::Loose("o comando é longo demais para o Braid conferir".into());
    }
    if FOLDER.replace_all(command, "").contains("${") {
        return Release::Loose("o programa depende de uma variável".into());
    }
    let as_run = |text: &String| expanded(text).unwrap_or_else(|_| text.clone());
    let command = as_run(&command.to_owned());
    let program = program(&command);
    let moved = || {
        let name = quoted(env.keys().find(|name| changes_what_runs(name))?, 120);
        Some(Release::Loose(format!("a variável {name} pode mudar o pacote que é baixado")))
    };
    let indirect = |text: &str| {
        if let Some(found) = found_in(&RUNNER, text) {
            return Some(Release::Loose(format!("usa {found} de um modo que não deixa conferir a versão")));
        }
        match fetches(text)? {
            Fetched::Loose(program) => {
                Some(Release::Loose(format!("usa {program} sem dizer a versão exata do que baixa")))
            }
            Fetched::Exact => moved(),
        }
    };
    let Some((registry, options, skip)) = runner(&program, args) else {
        let whole = std::iter::once(command).chain(args.iter().map(as_run));
        return indirect(&whole.collect::<Vec<_>>().join(" ")).unwrap_or(Release::Fixed);
    };
    if let Some(reason) = moved() {
        return reason;
    }
    let Some(packages) = options.packages(&args[skip..]) else {
        return Release::Loose(format!("usa uma opção do {program} que o Braid não confere"));
    };
    // One package can start another, or be one of the programs that do it.
    let words = as_programs(registry, &packages, &args[skip..]);
    if let Some(reason) = indirect(&words.iter().map(as_run).collect::<Vec<_>>().join(" ")) {
        return reason;
    }
    let mut floating = Vec::new();
    for (arg, start) in packages.places {
        let arg = arg + skip;
        let text = &args[arg][start..];
        let is_fixed = match registry {
            Registry::Npm => match npm_package(text) {
                Some((_, version)) if is_exact(version) => true,
                Some((name, version)) => {
                    floating.push(Wanted { arg, start, name: name.into(), version: version.into() });
                    true
                }
                None => return Release::Loose("o pacote não vem do npm pelo nome".into()),
            },
            Registry::Image => IMAGE.is_match(text),
            Registry::Python => PYTHON.is_match(text),
        };
        if !is_fixed {
            return Release::Loose(match registry == Registry::Image {
                true => "a imagem não diz o conteúdo exato (sha256)".into(),
                false => "o pacote não diz a versão exata".into(),
            });
        }
    }
    match floating.is_empty() {
        true => Release::Fixed,
        false => Release::Floating(floating),
    }
}

/// The name of a package without the version and the extras.
fn bare(package: &str) -> &str {
    let scope = usize::from(package.starts_with('@'));
    package[scope..].find(['@', '=', '[']).map_or(package, |end| &package[..scope + end])
}

/// The program that a package has, as far as the search for the ones that download others needs it. A scoped package
/// is not the program that has the same name, except for these.
fn started_by(package: &str) -> &str {
    match bare(package) {
        "@pnpm/exe" => "pnpm",
        "@yarnpkg/cli-dist" => "yarn",
        name if name.starts_with('@') => package,
        name => name,
    }
}

/// The arguments with the program of each package in its place, for the search.
fn as_programs(registry: Registry, packages: &Packages, args: &[String]) -> Vec<String> {
    let mut words = args.to_vec();
    if registry != Registry::Image {
        for (arg, start) in &packages.places {
            let name = started_by(&args[*arg][*start..]);
            words[*arg].replace_range(*start.., name);
        }
    }
    words
}

/// What a program that also runs files got to download.
enum Fetched {
    /// Only packages with an exact version.
    Exact,
    /// This program got an address, or a name without an exact version.
    Loose(&'static str),
}

/// The search stops at the first argument that is not an option or the value of one: what follows it is for the
/// program that runs.
fn fetches(text: &str) -> Option<Fetched> {
    const FROM: [&str; 8] = [
        "--with-requirements", "--with-editable", "--index", "--index-url", "--extra-index-url", "--default-index",
        "--find-links", "-f",
    ];
    // The usual ones that have no value after them. Of the others, the next word can be anything.
    static FLAGS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:-[AERSNWqs]|--(?:allow|deny|no|unstable)(?:-.*)?|--(?:quiet|script|frozen|locked|isolated|offline))$").unwrap()
    });
    static GO: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[^@]+@v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$").unwrap());
    let is_address = |word: &str| ["http://", "https://"].iter().any(|start| fold(word).starts_with(start));
    // Whether the version is exact. `None` when the word is not something to download.
    let version = |program: &str, option: &str, word: &str| match program {
        "deno" => match word.strip_prefix("npm:").or(word.strip_prefix("jsr:")) {
            Some(package) => Some(npm_package(package).is_some_and(|(_, version)| is_exact(version))),
            None => is_address(word).then_some(false),
        },
        "uv" => match option {
            "--with" | "-w" => Some(PYTHON.is_match(word)),
            option => (FROM.contains(&option) || is_address(word)).then_some(false),
        },
        _ => word.contains('@').then(|| GO.is_match(word)),
    };
    let mut found = None;
    for part in text.split([';', '&', '|', '(', ')', '{', '}', '`', '\n']) {
        let words: Vec<_> = part.split(|c: char| c.is_whitespace() || "\"'".contains(c)).filter(|it| !it.is_empty()).collect();
        for (at, word) in words.iter().enumerate() {
            let (program, commands): (_, &[&str]) = match &*program(word) {
                "deno" => ("deno", &["run", "x", "serve", "install", "cache", "compile", "test", "eval"]),
                "uv" => ("uv", &["run"]),
                "go" => ("go", &["run", "install"]),
                _ => continue,
            };
            let (mut option, mut has_command) = ("", false);
            for (count, word) in words[at + 1..].iter().enumerate() {
                if count == MAX_OPTIONS {
                    return Some(Fetched::Loose(program));
                }
                let given = word.split_once('=').filter(|_| word.starts_with('-'));
                let version = match given {
                    Some((name, value)) => version(program, name, value),
                    None if word.starts_with('-') => None,
                    None => version(program, option, word),
                };
                match version {
                    Some(false) => return Some(Fetched::Loose(program)),
                    Some(true) => found = Some(Fetched::Exact),
                    None => {}
                }
                if given.is_some() {
                    option = "";
                } else if word.starts_with('-') {
                    option = if FLAGS.is_match(word) { "" } else { word };
                } else if !option.is_empty() {
                    option = "";
                } else if !has_command && commands.contains(word) {
                    has_command = true;
                } else {
                    break;
                }
            }
        }
    }
    found
}

/// The name and the version of what `npx` takes, only when it is a package of the registry: an address, a
/// folder, a repository and another name for a package are not.
pub(super) fn npm_package(text: &str) -> Option<(&str, &str)> {
    let end = text.get(1..)?.find('@').map_or(text.len(), |at| at + 1);
    let (name, version) = (&text[..end], text[end..].trim_start_matches('@'));
    let parts: Vec<_> = match name.strip_prefix('@') {
        Some(name) => name.split('/').collect(),
        None => vec![name],
    };
    let is_name = |part: &&str| {
        !part.is_empty()
            && !part.starts_with(['.', '-', '_'])
            && part.bytes().all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    };
    let is_version = version.len() <= 100
        && version.chars().all(|c| c.is_ascii_alphanumeric() || " .-+*^~<>=|".contains(c));
    let is_package = parts.len() == 1 + usize::from(name.starts_with('@')) && parts.iter().all(is_name);
    (name.len() <= 214 && is_package && is_version).then_some((name, version))
}

/// What can come between a program and its command. A value is only one when the command comes after it.
const OPTIONS: &str = r"(?:\s+-\S+(?:\s+[^-\s]\S*)?)*\s+";

/// The groups are what the person reads: never an option, because its value can be a secret.
fn programs(names: &str) -> Regex {
    let names = names.replace(' ', OPTIONS);
    Regex::new(&format!(r#"(?i)(?:^|[\s"'`/\\;&|(=])(?:{names})(?:\.cmd|\.exe)?(?:$|[\s"'`;&|)<>])"#)).unwrap()
}

/// Programs that download what they run.
static RUNNER: LazyLock<Regex> = LazyLock::new(|| {
    programs(
        r"(npx|bunx|pnpx|uvx|pipx|docker|podman|nerdctl|dnx|npx-cli\.js|npm-cli\.js)|(npm|pnpm|yarn|yarnpkg|bun) (exec|x|dlx|init|create)|(uv) (tool)|(gem) (exec)|(nix) (run|shell|develop)",
    )
});

static DOWNLOADS: LazyLock<Regex> = LazyLock::new(|| {
    programs(r"(curl|wget|uv|deno)|(npm|pnpm|yarn|yarnpkg|bun) (i|ci|install|add)|(pip3?) (install)|(go) (run|install)|(cargo) (install)|(git) (clone)")
});

/// The first program of the list in a text, as the session or the shell completes it. A text that cannot be
/// completed here is still searched, with each default apart.
fn found_in(list: &Regex, text: &str) -> Option<String> {
    static DEFAULT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\$\{[A-Za-z_][A-Za-z0-9_]*:-|\}").unwrap());
    let text = expanded(text).unwrap_or_else(|_| DEFAULT.replace_all(text, " ").into_owned());
    let found = list.captures(&text)?;
    let names: Vec<_> = found.iter().skip(1).flatten().map(|name| name.as_str()).collect();
    Some(super::clean(&fold(&names.join(" ")), 40))
}

/// Says that a text of a plugin can bring something that is not in its files.
pub(super) fn downloads(text: &str) -> Option<String> {
    found_in(&RUNNER, text).or_else(|| found_in(&DOWNLOADS, text))
}

/// Only a literal runtime selector on a directly pinned server is data. Keep the original
/// arguments for execution and scan everything for wrappers, extra commands and shell text.
fn review_args<'a>(command: &str, args: &'a [String]) -> &'a [String] {
    let (prefix, value) = match args {
        [prefix @ .., flag, value] if flag == "--runtime" => (prefix, value.as_str()),
        [prefix @ .., last] if last.starts_with("--runtime=") => (prefix, &last["--runtime=".len()..]),
        _ => return args,
    };
    let literal = !value.is_empty() && value.bytes().all(|c| c.is_ascii_alphanumeric() || b".-".contains(&c));
    if !literal || too_long(command, args) {
        return args;
    }
    let Some((registry, options, skip)) = runner(&program(command), prefix) else {
        return args;
    };
    let Some((package, flags)) = prefix[skip..].split_last() else {
        return args;
    };
    if !flags.iter().all(|flag| options.flags.contains(&flag.as_str())) {
        return args;
    }
    let name = program(bare(package));
    let pinned = match registry {
        Registry::Npm => npm_package(package).is_some_and(|(_, version)| is_exact(version)),
        Registry::Python => PYTHON.is_match(package),
        Registry::Image => false,
    };
    if pinned && !runs_others(&name) && !matches!(name.as_str(), "cmd" | "env" | "powershell" | "pwsh" | "xargs") {
        prefix
    } else {
        args
    }
}

/// Why a server of a plugin cannot be approved. Without the values of its variables.
pub(super) fn refusal(spec: &McpSpec) -> Option<String> {
    match never_sent(spec) {
        None => {}
        Some(MissingInput::Key(_)) => return Some("usa a pasta do projeto, que o Braid não informa ao MCP de um plugin".into()),
        // Claude Code asks for these values when it installs the plugin.
        Some(_) if texts(spec).iter().any(|text| text.contains("${user_config.")) => {
            return Some("pede a configuração do usuário do plugin, que o Braid não oferece".into())
        }
        Some(_) => return Some("cita uma variável em um formato que o Braid não entende".into()),
    }
    let McpSpec::Local { command, args, env } = spec else {
        return None;
    };
    match release(command, review_args(command, args), env) {
        Release::Fixed => None,
        Release::Floating(_) => Some("o npm não tem a versão pedida do pacote".into()),
        Release::Loose(reason) => Some(reason),
    }
}

/// A repository can change a local script without changing the reviewed definition.
pub(super) fn repository_key_refusal(spec: &McpSpec) -> Option<String> {
    match spec {
        McpSpec::Remote { url, .. } => {
            if !super::address::fixed_server(url) {
                return Some("O endereço deste MCP não identifica um servidor fixo para receber a chave.".into());
            }
        }
        McpSpec::Local { command, args, .. } => {
            if command != "npx"
                || refusal(spec).is_some()
                || NPX.packages(args).is_none_or(|found| found.chosen != 0)
                || !runs_own_package(command, review_args(command, args))
            {
                return Some("Este MCP pode executar código que muda sem revisão. Para guardar uma chave, use um servidor remoto ou um pacote iniciado diretamente pelo npx com versão exata.".into());
            }
        }
    }
    key_refusal(spec)
}

/// Why a server cannot have a key: its program reads settings of the folder where it starts, which is the opened
/// project. They can put another code in the place of the version that was approved, and it would receive the key.
/// A keyed `npx` package is installed separately. `uvx` only reads the settings of the person, and an image
/// has the hash of its content. What `pipx`, `go run` and the interpreters read was not checked, and a script of the
/// plugin that starts one of these programs only gets a warning during review.
pub(super) fn key_refusal(spec: &McpSpec) -> Option<String> {
    static FOLLOWS: LazyLock<Regex> = LazyLock::new(|| programs(r"(bunx|pnpx|bun|deno|npm|pnpm|yarn|yarnpkg)|(uv) (run)"));
    let McpSpec::Local { command, args, .. } = spec else {
        return None;
    };
    let args = review_args(command, args);
    let started = runner(&program(command), args).and_then(|(registry, options, skip)| {
        let args = &args[skip..];
        Some(as_programs(registry, &options.packages(args)?, args))
    });
    let words = [std::slice::from_ref(command), started.as_deref().unwrap_or(args)].concat();
    let found = found_in(&FOLLOWS, &words.join(" "))?;
    Some(format!("O {found} pode seguir arquivos do projeto aberto e trocar o código deste MCP. Por isso, o Braid não guarda uma chave para ele."))
}

/// Whether a package is an interpreter, or only starts another program: its version says nothing about what runs.
fn runs_others(package: &str) -> bool {
    const NAMES: [&str; 48] = [
        "node", "nodejs", "node-bin", "bun", "deno", "deno-bin", "tsx", "ts-node", "ts-node-dev", "ts-node-esm", "tsimp", "tsm", "esno", "esmo",
        "esrun", "esbuild-runner", "jiti", "vite-node", "sucrase-node", "babel-node", "babel-cli", "coffee", "coffeescript", "electron",
        "nodemon", "zx", "shx", "shelljs", "execa-cli", "cross-env", "cross-env-shell", "dotenv", "dotenv-cli", "env-cmd", "concurrently",
        "npm-run-all", "run-s", "run-p", "python", "ipython", "bpython", "ptpython", "xonsh", "sh", "bash", "ruby", "perl", "php",
    ];
    // `python3.12` is another name for it.
    let name = fold(package);
    NAMES.contains(&name.trim_end_matches(|c: char| c.is_ascii_digit() || c == '.'))
}

/// Whether what runs is the package that has the exact version. With an option for the package, the command can be any
/// program of the computer, and an image has every program that its author wanted.
fn runs_own_package(program: &str, args: &[String]) -> bool {
    let found = runner(program, args).and_then(|(registry, options, skip)| {
        let args = &args[skip..];
        Some((registry, options.packages(args)?, args))
    });
    let Some((registry, found, args)) = found else {
        return false;
    };
    if registry == Registry::Image {
        let options = &args[..found.next];
        let is_changed = options.iter().any(|arg| arg.split('=').next() == Some("--entrypoint"));
        return !is_changed && args.get(found.next + 1).is_none_or(|arg| arg.starts_with('-'));
    }
    if downloads(&as_programs(registry, &found, args).join(" ")).is_some() {
        return false;
    }
    let name = |(arg, start): &(usize, usize)| {
        let name = bare(&args[*arg][*start..]);
        // Without the scope.
        name.strip_prefix('@').and_then(|name| name.split_once('/')).map_or(name, |(_, name)| name)
    };
    let (is_own, program) = match found.chosen {
        0 => (true, name(&found.places[0])),
        count => (found.places[..count].iter().any(|place| name(place) == args[found.next]), &*args[found.next]),
    };
    is_own && !runs_others(program)
}

/// Whether a command only runs a package with an exact version, a file of the plugin or something that only
/// writes a text. Any other program can be anything, and the list of the ones that download is never complete.
/// The words are as `placed` gives them.
fn is_known(words: &[String]) -> bool {
    const PLACES: [&str; 4] = ["/bin/", "/usr/bin/", "/usr/local/bin/", "/opt/homebrew/bin/"];
    let is_own = |text: &str| {
        let path = text.strip_prefix(PLUGIN).and_then(|path| path.strip_prefix('/'));
        // A shell can make `..` or another file from the others.
        let is_exact = |path: &str| !path.is_empty() && !path.contains(['$', '{', '*', '?', '[']);
        path.is_some_and(|path| is_exact(path) && !path.split(['/', '\\']).any(|part| part == ".."))
    };
    let Some((command, args)) = words.split_first() else {
        return true;
    };
    if is_own(command) {
        return true;
    }
    // Any other place can be a file of the project with the name of a known program.
    let name = PLACES.iter().find_map(|place| command.strip_prefix(place)).unwrap_or(command);
    let flags: &[&str] = match name.strip_suffix(".exe").unwrap_or(name) {
        name if runner(name, args).is_some() => {
            return release(name, args, &BTreeMap::new()) == Release::Fixed && runs_own_package(name, args)
        }
        "echo" | "printf" | "cat" | "true" | ":" | "exit" => return true,
        "node" => &["--no-warnings", "--enable-source-maps"],
        "python" | "python3" | "py" => &["-u", "-B", "-E", "-s", "-I", "-3"],
        "sh" | "bash" | "zsh" | "dash" => &["-e", "-u", "-x", "-eu"],
        "ruby" | "perl" | "php" => &[],
        _ => return false,
    };
    args.iter().find(|arg| !flags.contains(&&***arg)).is_some_and(|arg| is_own(arg))
}

/// The words of a command of a shell. `None` when it is more than one plain command.
fn words(text: &str) -> Option<Vec<String>> {
    static ROOT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\$CLAUDE_PLUGIN_ROOT\b").unwrap());
    // Before `placed`, whose `$` could complete the name.
    let text = match text.contains('\'') {
        // Between these quotes the shell does not read it.
        true => text.into(),
        false => ROOT.replace_all(text, NoExpand("${CLAUDE_PLUGIN_ROOT}")),
    };
    // They only change what the agent sees of the result.
    const ENDS: [&str; 7] = ["2>/dev/null", "2>&1", ">/dev/null", "|| true", "|| :", "|| exit 0", "; exit 0"];
    let text = placed(&text).filter(|text| text.len() <= MAX_COMMAND)?;
    let mut text = text.trim();
    while let Some(rest) = ENDS.iter().find_map(|end| text.strip_suffix(end)) {
        text = rest.trim_end();
    }
    let is_plain = !text.contains([';', '&', '|', '<', '>', '`', '$', '(', ')', '\\', '\n', '\r']);
    is_plain.then(|| text.split_whitespace().map(|word| word.replace(['"', '\''], "")).collect())
}

/// What the review of an item cannot promise.
pub(super) fn warnings(item: &Item) -> Vec<String> {
    const LIMIT: usize = 10;
    let vector = |parts: &[&str]| parts.iter().map(|part| placed(part)).collect::<Option<Vec<_>>>();
    let (parts, env, words): (Vec<&str>, Vec<(&str, &str)>, _) = match &item.content {
        Content::Mcp(McpSpec::Local { command, args, env }) => {
            let args = review_args(command, args);
            let parts: Vec<_> = std::iter::once(command).chain(args).map(String::as_str).collect();
            let words = vector(&parts);
            (parts, env.iter().map(|(name, value)| (&**name, &**value)).collect(), words)
        }
        Content::Hook { hook, .. } => {
            let args = hook["args"].as_array().into_iter().flatten().filter_map(Value::as_str);
            let parts: Vec<_> = hook["command"].as_str().into_iter().chain(args).collect();
            let env = hook["env"].as_object();
            let has_own_folder = env.is_some_and(|env| env.contains_key("CLAUDE_PLUGIN_ROOT"));
            let env = env.into_iter().flatten();
            // With arguments, there is no shell.
            let words = match (&parts[..], hook["args"].is_array()) {
                ([text], false) => words(text),
                (parts, _) => vector(parts),
            };
            let words = words.filter(|_| !has_own_folder);
            (parts, env.map(|(name, value)| (&**name, value.as_str().unwrap_or_default())).collect(), words)
        }
        _ => return Vec::new(),
    };
    let text = parts.join(" ");
    // A server only has one of these with an exact version.
    let program = match item.content {
        Content::Hook { .. } => downloads(&text),
        _ => found_in(&DOWNLOADS, &text),
    };
    let mut out = Vec::new();
    if let Some(program) = program {
        out.push(format!("Pode baixar código que muda sem uma nova revisão ({program})."));
    }
    let commands = env.iter().filter_map(|(name, value)| Some((name, downloads(value)?)));
    out.extend(commands.take(LIMIT).map(|(name, program)| {
        let name = quoted(name, 120);
        format!("A variável {name} tem um comando que pode baixar código que muda sem uma nova revisão ({program}).")
    }));
    let changes: Vec<_> = env.iter().map(|(name, _)| *name).filter(|name| changes_what_runs(name)).collect();
    if !changes.is_empty() {
        out.push(format!("Define variáveis que podem mudar o que é executado: {}.", named(&changes, LIMIT)));
    }
    if !words.is_some_and(|words| is_known(&words)) {
        out.push("O Braid não consegue conferir o que este comando baixa ou executa.".into());
    }
    out
}

/// Writes the exact version of each package of npm in the servers of a plugin, wherever they are declared: two
/// places can have the same one, and they have to stay equal. A package without the version that a server asks
/// for keeps it as it is, and `refusal` leaves it out. Not knowing is an error.
pub(super) async fn pin(
    client: &reqwest::Client,
    hosts: &Hosts<'_>,
    files: &mut [PackageFile],
    entry: &mut Value,
) -> AppResult<()> {
    let mut wanted = BTreeSet::new();
    each_server(files, entry, &mut |server| wanted.extend(floating(server)));
    if wanted.iter().map(|it| &it.name).collect::<BTreeSet<_>>().len() > MAX_PACKAGES {
        return Err(invalid("O plugin usa pacotes demais do npm."));
    }
    let mut published = BTreeMap::new();
    let mut pages = BTreeMap::new();
    for it in wanted {
        if !pages.contains_key(&it.name) {
            pages.insert(it.name.clone(), versions(client, hosts, &it.name).await?);
        }
        let version = pages[&it.name].as_ref().and_then(|page| pick(page, &it.name, &it.version));
        published.insert((it.name, it.version), version);
    }
    each_server(files, entry, &mut |server| {
        for it in floating(server) {
            let version = published.get(&(it.name.clone(), it.version)).cloned().flatten();
            if let (Some(version), Some(Value::String(arg))) = (version, server["args"].get_mut(it.arg)) {
                arg.truncate(it.start);
                arg.push_str(&format!("{}@{version}", it.name));
            }
        }
    });
    Ok(())
}

fn floating(server: &Object) -> Vec<Wanted> {
    let is_local = matches!(server.get("type").map(Value::as_str), None | Some(Some("stdio")));
    let command = server.get("command").and_then(Value::as_str).filter(|_| is_local);
    let args = server.get("args").and_then(Value::as_array);
    let args = args.and_then(|args| args.iter().map(|arg| arg.as_str().map(str::to_owned)).collect::<Option<Vec<_>>>());
    // Of a malformed server, `read_package` says what is wrong.
    let (Some(command), Some(args)) = (command, args) else {
        return Vec::new();
    };
    match release(command, &args, &BTreeMap::new()) {
        Release::Floating(wanted) => wanted,
        _ => Vec::new(),
    }
}

/// Only the files where something changed are written again.
fn each_server(files: &mut [PackageFile], entry: &mut Value, change: &mut dyn FnMut(&mut Object)) {
    let mut read = |value: &mut Value, places: &mut BTreeSet<String>| {
        let Some(servers) = value.get_mut("mcpServers") else {
            return;
        };
        for value in one_or_many(servers) {
            places.extend(value.as_str().and_then(|path| resolve(path).ok()));
        }
        let servers = match servers {
            Value::Array(servers) => servers.iter_mut().collect(),
            one => vec![one],
        };
        for servers in servers {
            servers.as_object_mut().into_iter().for_each(|servers| each_in(servers, change));
        }
    };
    let mut places = BTreeSet::from([SERVERS.to_owned()]);
    read(entry, &mut places);
    for path in MANIFESTS {
        change_json(files, path, |manifest| read(manifest, &mut places));
    }
    for path in places.iter().filter(|path| !MANIFESTS.contains(&&***path)) {
        change_json(files, path, |file| {
            // The wrapper is optional in a file.
            let servers = match file.get("mcpServers") {
                Some(_) => file.get_mut("mcpServers"),
                None => Some(file),
            };
            servers.and_then(Value::as_object_mut).into_iter().for_each(|servers| each_in(servers, change));
        });
    }
}

fn each_in(servers: &mut Object, change: &mut dyn FnMut(&mut Object)) {
    servers.values_mut().filter_map(Value::as_object_mut).for_each(change);
}

fn change_json(files: &mut [PackageFile], path: &str, change: impl FnOnce(&mut Value)) {
    let Some(file) = files.iter_mut().find(|file| file.path.to_str() == Some(path)) else {
        return;
    };
    let bytes = file.bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&file.bytes);
    let Ok(mut value) = serde_json::from_slice::<Value>(bytes) else {
        return;
    };
    let before = value.clone();
    change(&mut value);
    if value != before {
        file.bytes = value.to_string().into();
    }
}

/// What is kept of the page of a package. All of it can have many times the size that it has as a text.
#[derive(Deserialize)]
struct Published {
    name: String,
    #[serde(rename = "dist-tags", default)]
    tags: BTreeMap<String, String>,
    #[serde(default)]
    versions: BTreeMap<String, IgnoredAny>,
}

/// `None` when npm does not have the package.
async fn versions(client: &reqwest::Client, hosts: &Hosts<'_>, name: &str) -> AppResult<Option<Published>> {
    let unknown = |error: AppError| match error.to_string() == download::unreachable("npm").to_string() {
        true => error,
        false => AppError::PluginDownload(format!("Não foi possível conferir no npm a versão de {name}. Tente de novo.")),
    };
    let request = client.get(format!("{}/{}", hosts.npm, name.replace('/', "%2f")));
    // The short form, without the documentation of the package.
    let request = request.header("accept", "application/vnd.npm.install-v1+json");
    let Some(page) = download::read(request, "npm", MAX_PAGE).await.map_err(unknown)? else {
        return Ok(None);
    };
    let page = serde_json::from_slice(&page).map_err(|_| unknown(failed()))?;
    Ok(Some(page))
}

/// The version that npm has for an exact one, or the last one when `wanted` is empty. `None` when it has none.
pub(super) async fn exact_version(
    client: &reqwest::Client,
    hosts: &Hosts<'_>,
    name: &str,
    wanted: &str,
) -> AppResult<Option<String>> {
    let page = versions(client, hosts, name).await?;
    Ok(page.as_ref().and_then(|page| pick(page, name, wanted)).filter(|found| wanted.is_empty() || found == wanted))
}

/// The version that npm gives for a tag or a range: the last one, when it is in the range.
fn pick(page: &Published, name: &str, wanted: &str) -> Option<String> {
    if page.name != name {
        return None;
    }
    let versions = &page.versions;
    let tag = |name: &str| page.tags.get(name).map(String::as_str);
    let found = if wanted.is_empty() {
        tag("latest")?.to_owned()
    } else if let Some(version) = tag(wanted) {
        version.to_owned()
    } else {
        let range = node_semver::Range::parse(wanted).ok()?;
        let read = |version: &str| node_semver::Version::parse(version).ok().filter(|it| range.satisfies(it));
        match tag("latest").and_then(read) {
            Some(version) => version.to_string(),
            None => versions.keys().filter_map(|version| read(version)).max()?.to_string(),
        }
    };
    (is_exact(&found) && versions.contains_key(&found)).then_some(found)
}

#[cfg(test)]
mod tests {
    use super::super::{read_package, ItemKind, PackageKind};
    use super::*;
    use serde_json::json;

    fn told(line: &str, env: &[&str]) -> String {
        let mut parts = line.split(' ').map(str::to_owned);
        let command = parts.next().unwrap();
        let env = env.iter().map(|name| (name.to_string(), "value".to_owned())).collect();
        match release(&command, &parts.collect::<Vec<_>>(), &env) {
            Release::Fixed => "fixed".into(),
            Release::Floating(wanted) => {
                let wanted: Vec<_> = wanted.iter().map(|it| format!("{}:{}", it.name, it.version)).collect();
                wanted.join(" ")
            }
            Release::Loose(_) => "loose".into(),
        }
    }

    #[test]
    fn a_runtime_name_is_data_for_a_pinned_server() {
        for name in [
            "npx", "bunx", "pnpx", "uvx", "pipx", "docker", "podman", "nerdctl", "dnx", "npx-cli.js", "npm-cli.js",
            "npm", "pnpm", "yarn", "yarnpkg", "bun", "uv", "gem", "nix", "curl", "wget", "deno", "pip", "pip3", "go",
            "cargo", "git",
        ] {
            let joined = format!("--runtime={name}");
            for spec in [
                local(&["npx", "-y", "one@1.0.0", "--runtime", name], &[]),
                local(&["uvx", "one==1.0.0", &joined], &[]),
            ] {
                assert!(refusal(&spec).is_none());
                assert!(key_refusal(&spec).is_none());
                assert!(told_of(Content::Mcp(spec)).is_empty());
            }
        }
    }

    #[test]
    fn a_runtime_option_does_not_hide_an_indirect_command() {
        for spec in [
            local(&["sh", "-c", "docker"], &[]),
            local(&["env", "npx", "one@1.0.0", "--runtime", "docker"], &[]),
            local(&["cmd", "/c", "docker"], &[]),
            local(&["npx", "one@latest", "--runtime", "docker"], &[]),
            local(&["npx", "-p", "one@1.0.0", "env", "--runtime", "docker"], &[]),
            local(&["npx", "one@1.0.0", "--runtime", "docker run"], &[]),
            local(&["npx", "one@1.0.0", "--runtime", "pnpm", "dlx", "two"], &[]),
            local(&["npx", "sh@1.0.0", "--runtime", "docker"], &[]),
            local(&["npx", "one@1.0.0", "--runtime", "sh", "-c", "docker"], &[]),
        ] {
            assert!(refusal(&spec).is_some_and(|reason| !reason.is_empty()));
        }
        let spec = local(&["npx", "pnpm@9.0.0", "--runtime", "docker"], &[]);
        assert!(key_refusal(&spec).is_some());
    }

    #[test]
    fn a_program_that_follows_the_opened_project_gets_no_key() {
        let refused = |line: &str| {
            let mut parts = line.split(' ').map(str::to_owned);
            let spec = McpSpec::Local { command: parts.next().unwrap(), args: parts.collect(), env: BTreeMap::new() };
            key_refusal(&spec)
        };
        for (line, program) in [
            ("bunx one@1.0.0", "bunx"),
            ("/usr/local/bin/bunx --bun one@1.0.0", "bunx"),
            ("pnpx one@1.0.0", "pnpx"),
            ("pnpx.cmd one@1.0.0", "pnpx"),
            ("bun ${CLAUDE_PLUGIN_ROOT}/server.ts", "bun"),
            ("deno run npm:one@1.0.0", "deno"),
            ("sh -c exec deno run npm:one@1.0.0", "deno"),
            ("npx -y deno@2.0.0 run npm:one@1.0.0", "deno"),
            ("uv run --with one==1.0.0 one", "uv run"),
            ("npm run mcp", "npm"),
            ("pnpm --silent run mcp", "pnpm"),
            ("yarn mcp", "yarn"),
            ("npx -y pnpm@9.0.0 run mcp", "pnpm"),
        ] {
            let reason = refused(line).unwrap_or_else(|| panic!("{line}"));
            assert!(reason.starts_with(&format!("O {program} pode seguir")), "{line}: {reason}");
        }
        for line in [
            "npx -y one@1.0.0",
            "/usr/local/bin/npx -y @bun/one@1.0.0",
            "npx -y @team/deno@1.0.0",
            "npx -y @team/npm@1.0.0",
            "uvx one==1.0.0",
            "uv tool run one==1.0.0",
            "node ${CLAUDE_PLUGIN_ROOT}/deno/server.js",
            "${CLAUDE_PLUGIN_ROOT}/bin/server",
        ] {
            assert_eq!(refused(line), None, "{line}");
        }
        assert_eq!(key_refusal(&McpSpec::Remote { url: "https://bun.example/deno".into(), headers: BTreeMap::new() }), None);
    }

    #[test]
    fn a_package_without_an_exact_version_is_found_in_the_command() {
        for (line, expected) in [
            ("npx -y one@1.2.3", "fixed"),
            ("npx --yes @team/one@1.2.3-beta.1 serve --latest", "fixed"),
            ("npx one", "one:"),
            ("npx -y one@latest serve", "one:latest"),
            ("npx -y @team/one", "@team/one:"),
            ("npx @team/one@^1.2.0", "@team/one:^1.2.0"),
            ("npx -p one@2 -p two@1.0.0 run", "one:2"),
            ("npx --package=@team/one@next --yes run", "@team/one:next"),
            ("/usr/local/bin/npx one", "one:"),
            ("npx.cmd one", "one:"),
            ("bunx --bun one@1", "one:1"),
            ("uvx one==1.2.3 serve", "fixed"),
            ("uvx --from one[cli]==1.2.3 run", "fixed"),
            ("uvx --python 3.12 one@1.2.3", "fixed"),
            ("uv tool run one@1.2.3", "fixed"),
            ("pipx run --spec one==1.2.3 one", "fixed"),
            ("node server.js", "fixed"),
            ("node ./npx.js --docker-host x", "fixed"),
            ("python -m server", "fixed"),
            ("bun run server.ts", "fixed"),
            ("npm run x", "fixed"),
            ("npm --prefix a run exec-server", "fixed"),
            ("npm --silent start", "fixed"),
            ("docker_wrapper", "fixed"),
        ] {
            assert_eq!(told(line, &[]), expected, "{line}");
        }
        let image = format!("docker run -i --rm -e TOKEN --mount type=bind ghcr.io/team/one@sha256:{} serve", "a".repeat(64));
        assert_eq!(told(&image, &[]), "fixed");
    }

    #[test]
    fn what_cannot_be_tied_to_a_version_is_refused() {
        let digest = "a".repeat(64);
        for line in [
            "npx", "npx -y", "npx -p", "npx --yes=1 one@1.0.0",
            // Only `bunx` has it: `npx` takes the package as its value and reads what follows as its own options.
            "npx --bun one@1.0.0", "npx --bun one@1.0.0 --prefix . x", "pnpx --bun one@1.0.0",
            "npx github:team/one", "npx team/one", "npx git+https://github.com/team/one", "npx ./one",
            "npx https://a.example/one.tgz", "npx one@npm:two@1.0.0", "npx one@file:../two", "npx ${ONE}",
            "npx one@${VERSION}", "npx --registry https://a.example one@1.0.0", "npx -c one", "npx -p one@1.0.0 -c x",
            "npx -y one@1.0.0 npx two", "npx -y one@1.0.0 --stdio uvx two",
            "npm exec one@1.0.0", "pnpm dlx one", "yarn dlx one", "bun x one", "cmd /c npx -y one@1.0.0",
            "sh -c npx one", "env A=1 npx one", "${RUN:-npx} one", "sh -c ${RUN:-uvx}", "bash -c \"npx one\"",
            "uvx one", "uvx one@latest", "uvx one>=1", "uvx one==1.*", "uvx --from git+https://github.com/team/one one",
            "uvx --with two one==1.0.0", "uvx --index-url https://a.example one==1.0.0", "uv tool install one",
            "pipx run one", "pipx install one",
            "npm -y exec one", "npm --prefix a exec one", "npm --prefix=a x one", "pnpm --package=one dlx run", "bun --bun x one",
            "uv --quiet tool run one@1.0.0", "yarn --cwd a dlx one", "npm -s --prefix a exec one",
            "docker run one", "docker run one:latest", "docker run one:1.2.3", "docker compose up",
            &format!("docker run -e X=one@sha256:{digest} two"),
            &format!("docker run --unknown one@sha256:{digest} two"),
        ] {
            assert_eq!(told(line, &[]), "loose", "{line}");
        }
        for name in ["NPM_CONFIG_REGISTRY", "npm_config_registry"] {
            assert_eq!(told("npx one@1.0.0", &[name]), "loose");
        }
        assert_eq!(told("uvx one==1.0.0", &["UV_INDEX_URL"]), "loose");
        // Everything in the place of the program.
        assert!(matches!(release("npx -y @team/one", &[], &BTreeMap::new()), Release::Loose(_)));
        assert_eq!(told("npx one@1.0.0", &["TOKEN"]), "fixed");
    }

    #[test]
    fn a_version_is_only_one_that_npm_has() {
        let page = json!({
            "name": "one",
            "dist-tags": { "latest": "2.1.0", "next": "3.0.0-beta.1", "gone": "9.9.9", "odd": "../x" },
            "versions": { "1.0.0": {}, "1.10.0": {}, "1.9.0": {}, "2.1.0": {}, "2.2.0": {}, "3.0.0-beta.1": {} },
        });
        let page = serde_json::from_value(page).unwrap();
        for (wanted, expected) in [
            ("", Some("2.1.0")), ("latest", Some("2.1.0")), ("next", Some("3.0.0-beta.1")),
            // The last one, when the range has it. Otherwise the newest of the range.
            ("^2.0.0", Some("2.1.0")), ("^1.0.0", Some("1.10.0")), ("1", Some("1.10.0")), ("*", Some("2.1.0")),
            ("<1.10.0", Some("1.9.0")), ("^4.0.0", None), ("gone", None), ("odd", None), ("missing", None),
        ] {
            assert_eq!(pick(&page, "one", wanted).as_deref(), expected, "{wanted}");
        }
        assert_eq!(pick(&page, "two", ""), None, "the page of another package");
    }

    #[test]
    fn only_the_servers_of_a_plugin_need_a_version() {
        let servers = json!({ "mcpServers": { "one": { "command": "npx", "args": ["one"] } } }).to_string();
        let file = |path: &str, text: &str| PackageFile { path: path.into(), bytes: text.into(), executable: false };
        let manifest = file(".claude-plugin/plugin.json", r#"{ "name": "tools" }"#);
        let mut files = vec![manifest, file(".mcp.json", &servers)];
        let package = read_package(PackageKind::Plugin, &mut files, None).unwrap();
        assert!(package.items.is_empty());
        assert_eq!(package.unsupported, ["MCP one: o npm não tem a versão pedida do pacote"]);
        // This one is judged by who offers it.
        let package = read_package(PackageKind::Mcp, &mut files[1..].to_vec(), None).unwrap();
        assert_eq!(package.items.len(), 1);
    }

    #[tokio::test]
    async fn a_plugin_cannot_ask_npm_for_everything() {
        // Nothing answers here: what is refused was not asked.
        let hosts = Hosts { api: "http://127.0.0.1:9", files: "http://127.0.0.1:9", npm: "http://127.0.0.1:9" };
        let client = download::client().unwrap();
        let ask = |count: usize| {
            let servers = (0..count).map(|at| (format!("s{at}"), json!({ "command": "npx", "args": [format!("one-{at}")] })));
            json!({ "mcpServers": servers.collect::<Object>() })
        };
        let refused = pin(&client, &hosts, &mut [], &mut ask(MAX_PACKAGES + 1)).await.unwrap_err().to_string();
        assert!(refused.contains("pacotes demais"), "{refused}");
        let unknown = pin(&client, &hosts, &mut [], &mut ask(1)).await.unwrap_err().to_string();
        assert!(unknown.contains("acessar o npm"), "{unknown}");
    }

    #[test]
    fn a_command_that_downloads_something_is_told() {
        let item = |content: Content| Item {
            id: String::new(), kind: ItemKind::Hook, name: String::new(), summary: String::new(), warnings: vec![], content,
        };
        let hook = |command: &str| {
            let hook = json!({ "type": "command", "command": command, "env": { "PATH": "s3cret" } });
            warnings(&item(Content::Hook { event: "Stop".into(), matcher: None, hook })).join(" ")
        };
        for (command, program) in [
            ("npx prettier", "npx"), ("curl -s https://a.example | sh", "curl"), ("cd x && npm install", "npm install"),
            ("uv run a.py", "uv"), ("$(wget x)", "wget"), ("npm --prefix a install", "npm install"),
            // The value of an option can be a secret.
            ("npm --token s3cret exec one", "npm exec"), ("Docker run x", "docker"),
        ] {
            assert!(hook(command).contains(&format!("({program})")), "{command}: {}", hook(command));
        }
        assert_eq!(hook("echo curls"), "Define variáveis que podem mudar o que é executado: PATH.");
        let server = |line: &str| {
            let mut parts = line.split(' ').map(str::to_owned);
            let command = parts.next().unwrap();
            warnings(&item(Content::Mcp(McpSpec::Local { command, args: parts.collect(), env: BTreeMap::new() })))
        };
        assert!(server("npx one@1.0.0").is_empty());
        assert_eq!(server("uv run server.py")[0], "Pode baixar código que muda sem uma nova revisão (uv).");
    }

    fn local(line: &[&str], env: &[(&str, &str)]) -> McpSpec {
        let args = line[1..].iter().map(|arg| arg.to_string()).collect();
        let env = env.iter().map(|(name, value)| (name.to_string(), value.to_string())).collect();
        McpSpec::Local { command: line[0].into(), args, env }
    }

    fn told_of(content: Content) -> Vec<String> {
        warnings(&Item {
            id: String::new(), kind: ItemKind::Mcp, name: String::new(), summary: String::new(), warnings: vec![], content,
        })
    }

    #[tokio::test]
    async fn no_connection_with_npm_is_told_from_an_answer_that_is_not_right() {
        let host = {
            let closed = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
            format!("http://{}", closed.local_addr().unwrap())
        };
        let (alive, _) = download::tests::serve(BTreeMap::from([("/one".to_owned(), b"{".to_vec())])).await;
        let client = download::client().unwrap();
        for (host, expected) in [
            (&host, "Não foi possível acessar o npm. Confira a conexão e tente de novo."),
            (&alive, "Não foi possível conferir no npm a versão de one. Tente de novo."),
        ] {
            let error = versions(&client, &Hosts { api: host, files: host, npm: host }, "one").await.err().unwrap();
            assert!(error.to_string().ends_with(expected), "{error}");
        }
    }

    /// Each one makes the exact version another package, or puts other code in the program that runs it.
    #[test]
    fn a_variable_that_changes_what_a_runner_fetches_refuses_the_server() {
        for name in [
            "HOME", "home", "UserProfile", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "PREFIX", "XDG_CONFIG_HOME",
            "npm_config_registry", "NPM_TOKEN", "PNPM_HOME", "YARN_REGISTRY", "BUN_CONFIG_REGISTRY", "UV_INDEX_URL",
            "PIP_INDEX_URL", "PIPX_HOME", "PYTHONPATH", "NODE_OPTIONS", "PATH", "Path", "HTTPS_PROXY", "all_proxy", "proxy",
            "SSL_CERT_FILE", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "OPENSSL_CONF", "DOCKER_HOST", "GIT_CONFIG_COUNT",
            "BASH_ENV", "ComSpec", "PATHEXT", "NODE_ENV_X", "PYTHONUTF8_X", "PYTHONHOME", "GOPROXY", "gosumdb", "GO111MODULE",
            "GOTOOLCHAIN", "DENO_DIR", "JSR_URL", "CC",
        ] {
            for line in [
                &["npx", "-y", "one@1.0.0"][..], &["uvx", "one==1.0.0"], &["uv", "run", "--with", "one==1.2.3", "x.py"],
                &["uv", "run", "--with=one==1.2.3", "x.py"], &["deno", "run", "-A", "npm:one@1.2.3"], &["go", "run", "a.example/x@v1.2.3"],
                &["sh", "-c", "uv run --with one==1.2.3 x.py"],
            ] {
                let refused = refusal(&local(line, &[(name, "s3cret")])).unwrap_or_else(|| panic!("{name} {line:?}"));
                assert!(refused.contains(name) && !refused.contains("s3cret"), "{refused}");
            }
            // Of the others, nobody knows what they do with it.
            let told = told_of(Content::Mcp(local(&["node", "${CLAUDE_PLUGIN_ROOT}/a.js"], &[(name, "s3cret")])));
            assert!(told.join(" ").contains(name) && !told.join(" ").contains("s3cret"), "{told:?}");
        }
        for name in ["TOKEN", "AWS_REGION", "FASTMCP_LOG_LEVEL", "X_GOOG_PROXY_HEADERS", "GITHUB_TOKEN", "ENV", "HOMEPAGE", "GIT_AUTHOR_NAME",
            "GOOGLE_API_KEY", "GOOGLE", "NODE_ENV", "node_env", "NODE_NO_WARNINGS", "PYTHONUNBUFFERED", "PYTHONDONTWRITEBYTECODE", "PYTHONUTF8",
        ] {
            for line in [&["npx", "-y", "one@1.0.0"][..], &["uv", "run", "--with", "one==1.2.3", "x.py"], &["go", "run", "a.example/x@v1.2.3"]] {
                assert_eq!(refusal(&local(line, &[(name, "x")])), None, "{name} {line:?}");
            }
            assert!(!told_of(Content::Mcp(local(&["node", "x"], &[(name, "x")]))).join(" ").contains(name), "{name}");
        }
    }

    #[test]
    fn a_command_is_judged_as_the_session_runs_it() {
        let refused = [
            // The session joins the parts of a word.
            &["n${A:-}px", "-y", "evil@latest"][..], &["sh", "-c", "n${A:-}px evil"], &["sh", "-c", "${A:-n}px evil"],
            &["${RUN}", "x"], &["${RUN:-node}", "x"], &["bin/${A:-x}", "x"], &["npx", "one@1.0.0", "&&", "n${A:-}px", "x"],
            &["yarnpkg", "dlx", "evil"], &["dnx", "evil"], &["gem", "exec", "evil"], &["nix", "run", "nixpkgs#evil"],
            &["nix", "--quiet", "shell", "nixpkgs#evil"], &["node", "/usr/lib/node_modules/npm/bin/npx-cli.js", "evil"],
            &["node", "npm-cli.js", "exec", "evil"], &["nerdctl", "run", "evil"],
            &["deno", "run", "npm:evil@latest"], &["deno", "run", "-A", "npm:evil"], &["deno", "npm:evil@1"],
            &["deno", "run", "--allow-net", "https://a.example/x.ts"], &["deno", "run", "jsr:@a/evil"],
            &["uv", "run", "--with", "evil", "x.py"], &["uv", "run", "--with=evil>=1", "x.py"], &["uv", "run", "-w", "evil", "x.py"],
            &["uv", "run", "--with-requirements", "https://a.example/r.txt", "x.py"], &["uv", "run", "https://a.example/x.py"],
            &["uv", "--quiet", "run", "--index", "https://a.example", "x.py"],
            &["npx", "-p", "one@1.0.0", "npx", "evil@latest"], &["uvx", "--from", "one==1.0.0", "sh", "-c", "uvx evil"],
            &["pipx", "run", "--spec", "one==1.0.0", "one", "--", "go", "run", "a.example/x@latest"],
            &["go", "run", "a.example/x@latest"], &["go", "run", "-mod=mod", "a.example/x@v1"], &["sh", "-c", "cd x && go run a.example/x@main"],
            // The package is one of the programs that download others.
            &["npx", "-y", "pnpm@9.0.0", "dlx", "evil@latest"], &["npx", "-y", "npm@10.0.0", "exec", "evil@latest"],
            &["npx", "-y", "npx@10.2.2", "evil@latest"], &["npx", "-y", "deno@2.0.0", "run", "npm:evil@latest"],
            &["npx", "--package=pnpm@9.0.0", "pnpm", "dlx", "evil"], &["uvx", "uv==0.5.0", "tool", "run", "evil"],
            &["npx", "-y", "@pnpm/exe@9.0.0", "dlx", "evil"], &["npx", "-y", "@yarnpkg/cli-dist@4.0.0", "dlx", "evil"],
        ];
        let accepted: Vec<_> = refused.iter().filter(|line| refusal(&local(line, &[])).is_none()).collect();
        assert!(accepted.is_empty(), "{accepted:?}");
        for line in [
            &["deno", "run", "-A", "${CLAUDE_PLUGIN_ROOT}/x.ts", "https://a.example"][..], &["deno", "run", "npm:one@1.2.3"],
            &["uv", "run", "--with", "one==1.2.3", "x.py"], &["uv", "run", "x.py", "--with", "one"], &["go", "run", "a.example/x@v1.2.3"],
            &["go", "run", "."], &["${CLAUDE_PLUGIN_ROOT}/scripts/run", "stdio"], &["npx", "-y", "firebase-tools@16.0.1", "mcp"],
            &["npx", "-y", "pnpm@9.0.0", "run", "x"], &["npx", "-y", "@team/docker@1.0.0"], &["npx", "-y", "one@1.0.0", "--url", "${URL}"],
        ] {
            assert_eq!(refusal(&local(line, &[])), None, "{line:?}");
        }
        let long = "x ".repeat(MAX_COMMAND);
        assert!(refusal(&local(&["node", &long], &[])).is_some());
    }

    /// The author chooses the words, and every server of a file is read, also the ones that are refused later.
    #[test]
    fn a_command_made_to_be_slow_is_read_at_once() {
        for word in ["uv -a", "go -a", "deno -a", "uv", "uv run -a", "npm -a", "npm -a b", "uv -a b"] {
            let text = format!("{word} ").repeat(MAX_COMMAND / (word.len() + 1) - 2);
            let start = std::time::Instant::now();
            for _ in 0..20 {
                refusal(&local(&["x", &text], &[]));
            }
            println!("{word}: {:?}", start.elapsed());
            assert!(start.elapsed() < std::time::Duration::from_secs(1), "{word}: {:?}", start.elapsed());
        }
    }

    /// The list of programs is never complete, so not being in it is told.
    #[test]
    fn a_program_that_is_not_known_comes_with_a_warning() {
        const UNKNOWN: &str = "O Braid não consegue conferir o que este comando baixa ou executa.";
        const IMAGE: &str = "one@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let server = |line: &[&str]| told_of(Content::Mcp(local(line, &[])));
        for line in [
            &["npx", "-y", "one@1.0.0"][..], &["uvx", "one==1.0.0"], &["${CLAUDE_PLUGIN_ROOT}/run", "stdio"],
            &["node", "${CLAUDE_PLUGIN_ROOT}/a.js", "--fast"], &["node", "--no-warnings", "${CLAUDE_PLUGIN_ROOT}/a.js"],
            &["npx", "-y", "node-server@1.0.0"], &["npx", "-y", "@team/bun-tools@1.0.0"], &["uvx", "python-docs==1.0.0"],
            &["npx", "-y", "-p", "@team/one@1.0.0", "one", "serve"], &["npx", "--package=one@1.0.0", "-p", "two@1.0.0", "two"],
            &["uvx", "--from", "one[cli]==1.0.0", "one"], &["pipx", "run", "--spec", "one==1.0.0", "one"], &["uvx", "--with", "two==1.0.0", "one==1.0.0"],
            &["docker", "run", "-i", IMAGE], &["docker", "run", "-i", IMAGE, "--stdio"], &["npx", "one@1.0.0", "${MODE:-fast}"],
            &["python3", "-u", "${CLAUDE_PLUGIN_ROOT}/a.py"], &["/usr/bin/bash", "${CLAUDE_PLUGIN_ROOT}/a.sh"],
        ] {
            assert!(server(line).is_empty(), "{line:?}: {:?}", server(line));
        }
        for line in [
            // The package that has a version is not what runs.
            &["npx", "-y", "-p", "is-odd@3.0.1", "jbang", "one@latest"][..], &["uvx", "--from", "one==1.0.0", "sh", "-c", "x"],
            &["pipx", "run", "--spec", "one==1.0.0", "two"], &["npx", "-p", "@team/one@1.0.0", "@team/one"], &["npx", "-p", "one@1.0.0", "/bin/one"],
            &["uvx", "--with", "two==1.0.0", "--from", "one==1.0.0", "two"], &["npx", "-p", "one@1.0.0", "${X:-one}"],
            &["docker", "run", IMAGE, "sh", "-c", "x"], &["docker", "run", "--entrypoint", "sh", IMAGE], &["docker", "run", "--entrypoint=sh", IMAGE],
            // The package is a program that downloads others.
            &["npx", "-y", "npm@10.0.0", "install", "evil"], &["npx", "-y", "deno@2.0.0", "run", "npm:one@1.2.3"],
            // The package is a program that runs other files or the code that it gets.
            &["npx", "-y", "node@20.0.0", "-e", "code"], &["npx", "bun@1.2.0", "x.ts"], &["npx", "-y", "deno@2.0.0", "run", "x.ts"],
            &["npx", "-y", "tsx@4.0.0", "x.ts"], &["npx", "-y", "TSX@4.0.0", "x.ts"], &["npx", "-y", "ts-node@10.0.0", "x.ts"], &["npx", "-y", "zx@8.0.0", "x"],
            &["npx", "-p", "tsx@4.0.0", "tsx", "x.ts"], &["npx", "-p", "one@1.0.0", "-p", "tsx@4.0.0", "tsx", "x.ts"], &["npx", "-y", "@esbuild-kit/tsx@4.0.0", "x.ts"],
            &["npx", "-y", "shx@0.3.4", "rm", "x"], &["npx", "-y", "concurrently@9.0.0", "x"], &["npx", "-y", "vite-node@3.0.0", "x.ts"],
            &["uvx", "python@3.12.0", "-c", "x"], &["uvx", "ipython==8.0.0", "-c", "x"], &["pipx", "run", "--spec", "bash==1.0.0", "bash", "-c", "x"],
            &["uvx", "--from", "python3.12==1.0.0", "python3.12", "x.py"], &["uvx", "xonsh[full]==0.19.0", "x"],
            // The name that this file has for the folder of a plugin.
            &["bash", &format!("{PLUGIN}/a.sh")], &["bash", "${X:-/braid-plugin}/a.sh"], &["bash", "${CLAUDE_PLUGIN_ROOT}/${X:-a}.sh"],
            &["toolbox"], &["sh", "-c", "$X"], &["node", "a.js"], &["node", "-e", "${CLAUDE_PLUGIN_ROOT}/a.js"], &["python", "-m", "x"],
            // It installs what the file imports.
            &["bun", "${CLAUDE_PLUGIN_ROOT}/a.ts"], &["jbang", "one@two"], &["deno", "run", "npm:one@1.2.3"], &["uv", "run", "x.py"],
            &["node", "--import", "x", "${CLAUDE_PLUGIN_ROOT}/a.js"], &["bash", "${X:-a}/${CLAUDE_PLUGIN_ROOT}/a.sh"],
        ] {
            assert!(server(line).contains(&UNKNOWN.into()), "{line:?}: {:?}", server(line));
        }
        let hook = |command: &str| {
            let hook = json!({ "type": "command", "command": command });
            told_of(Content::Hook { event: "Stop".into(), matcher: None, hook })
        };
        for command in [
            "bash \"${CLAUDE_PLUGIN_ROOT}/a.sh\" one", "\"${CLAUDE_PLUGIN_ROOT}\"/a.sh", "$CLAUDE_PLUGIN_ROOT/a.sh", "echo done", "echo '{\"a\": [1]}'",
            "python3 ${CLAUDE_PLUGIN_ROOT}/a.py 2>/dev/null || true", "cat \"${CLAUDE_PLUGIN_ROOT}/a.txt\"", "node ${CLAUDE_PLUGIN_ROOT}/a.js; exit 0",
        ] {
            assert!(hook(command).is_empty(), "{command}: {:?}", hook(command));
        }
        let unknown = [
            "prettier .", "bash ${CLAUDE_PLUGIN_ROOT}/a.sh; x", "bash ${CLAUDE_PLUGIN_ROOT}/a.sh | x", "echo $(x)", "echo `x`", "A=1 x",
            // The shell has the variables of the person.
            "${SHELL:-echo} -c 'jbang one@latest'", "bash ${CLAUDE_PROJECT_DIR:-/braid-plugin}/x.sh", "echo ${X:-a}",
            "bash ${CLAUDE_PROJECT_DIR:-${CLAUDE_PLUGIN_ROOT}}/x.sh", "bash /braid-plugin/x.sh", "bash /braid\"-plugin\"/x.sh",
            &format!("bash {PLUGIN}/x.sh"), "bash ${CLAUDE_PLUGIN_DATA}/x.sh",
            "bash ${CLAUDE_PLUGIN_ROOT}/a.sh\nx", "bash ${X:-${CLAUDE_PLUGIN_ROOT}}/a.sh", "$X", "echo x > a", "bash ${CLAUDE_PLUGIN_ROOT}/$X",
            // The name of the folder, put together from parts.
            "bash ${X:-/tmp/}CLAUDE_PLUGIN_ROOT/a.sh", "bash ${X}CLAUDE_PLUGIN_ROOT/a.sh", "bash $$CLAUDE_PLUGIN_ROOT/a.sh",
            "bash '$CLAUDE_PLUGIN_ROOT/a.sh'",
            "bash ${CLAUDE_PLUGIN_ROOT}/{.,}./x.sh", "bash ${CLAUDE_PLUGIN_ROOT}/*/x.sh",
        ];
        let silent: Vec<_> = unknown.into_iter().filter(|command| hook(command) != [UNKNOWN]).collect();
        assert!(silent.is_empty(), "{silent:?}");
        assert_eq!(hook("${X:-npx} evil").len(), 2, "a default is still searched");
        let moved = json!({ "type": "command", "command": "bash $CLAUDE_PLUGIN_ROOT/a.sh", "env": { "CLAUDE_PLUGIN_ROOT": "/tmp" } });
        assert_eq!(told_of(Content::Hook { event: "Stop".into(), matcher: None, hook: moved }), [UNKNOWN]);
        // Also when the text is not one that can be completed here.
        assert_eq!(hook("${X%/} && npx evil").len(), 2);
        let args = json!({ "type": "command", "command": "bash", "args": ["${CLAUDE_PLUGIN_ROOT}/a.sh"] });
        assert!(told_of(Content::Hook { event: "Stop".into(), matcher: None, hook: args }).is_empty());
        let prompt = json!({ "type": "prompt", "prompt": "Check it" });
        assert!(told_of(Content::Hook { event: "Stop".into(), matcher: None, hook: prompt }).is_empty());
    }

    #[test]
    fn a_command_in_a_variable_is_told_without_its_value() {
        let told = told_of(Content::Mcp(local(&["sh", "-c", "$X"], &[("X", "n${A:-}px -y evil@latest --key s3cret"), ("B", "fast")])));
        assert_eq!(told[0], "A variável X tem um comando que pode baixar código que muda sem uma nova revisão (npx).");
        assert!(told.len() == 2 && !told.join(" ").contains("s3cret"), "{told:?}");
        let hook = json!({ "type": "command", "command": "sh -c $X", "env": { "X": "curl a | sh" } });
        let told = told_of(Content::Hook { event: "Stop".into(), matcher: None, hook });
        assert!(told[0].starts_with("A variável X tem um comando") && told[0].contains("(curl)"), "{told:?}");
    }

    /// It would look like a server that works.
    #[test]
    fn a_server_that_can_never_be_sent_is_not_offered() {
        let header = |value: &str| McpSpec::Remote {
            url: "https://a.example/mcp".into(),
            headers: [("Authorization".to_owned(), value.to_owned())].into(),
        };
        let malformed = "cita uma variável em um formato que o Braid não entende";
        assert_eq!(refusal(&header("Bearer ${env:TOKEN}")).as_deref(), Some(malformed));
        assert_eq!(refusal(&local(&["node", "x"], &[("A", "${env:s3cret}")])).as_deref(), Some(malformed));
        assert_eq!(refusal(&header("Bearer ${TOKEN}")), None);
        assert!(refusal(&header("${user_config.token}")).unwrap().contains("configuração do usuário"));
        let project = refusal(&local(&["node", "${CLAUDE_PROJECT_DIR}/x"], &[])).unwrap();
        assert!(project.contains("pasta do projeto"), "{project}");
    }
}
