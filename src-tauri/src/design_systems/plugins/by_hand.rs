//! What the person adds without a marketplace: a server of npm, one in another computer, or a skill or plugin of a
//! public repository. It goes through the same review as a plugin of a source (`review`), and nothing is saved before
//! the person agrees.
//!
//! Only names of variables and headers come here, never a value: it is given later, in the row of the server. What the
//! person typed can still be a key that went to the wrong field, so no error repeats it, except the name of what is
//! already installed.

mod credentials;

use super::address;
use super::catalog::{folder, is_reserved};
use super::download::{self, failed, is_commit, Hosts, ROOT};
use super::format::{fold, is_invisible, RESERVED, SERVERS};
use super::store::{Approval, ByHand, Origin};
use super::{is_valid_name, pin, Content, McpSpec, Package, PackageFile, PackageKind};
use crate::acp::isolation::FOLDERS;
use crate::design_systems::{marketplace, offers};
use crate::error::AppError;
pub(super) use credentials::has_credential;
use credentials::{is_credential_text, HIDE};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};

/// Each one is a field in the row of the server.
const MAX_NAMES: usize = 20;
const MAX_ARGS: usize = 50;
/// Before the name of npm in `Approval::source`. No repository or address starts like this.
const NPM: &str = "npm:";

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(crate) enum CustomInput {
    /// `package` can have an exact version, as in `name@1.2.3`.
    Npm { package: String, args: Vec<String>, variables: Vec<String> },
    Remote { name: String, url: String, headers: Vec<String> },
    Skill { repository: String, path: String },
    Plugin { repository: String, path: String },
}

/// Why the review was not done, with the field of the form that has to change.
#[derive(Debug, Serialize)]
pub(crate) struct Refused {
    field: Option<&'static str>,
    message: String,
    retry: bool,
}

impl From<AppError> for Refused {
    fn from(error: AppError) -> Self {
        let retry = matches!(error, AppError::PluginDownload(_));
        Self { field: None, message: super::repository::reason::<()>(Err(error)), retry }
    }
}

type Checked<T> = Result<T, Refused>;

fn refused<T>(field: &'static str, message: impl Into<String>) -> Checked<T> {
    Err(Refused { retry: false, field: Some(field), message: message.into() })
}

/// What was asked for, after the checks that need nobody else.
pub(super) enum Wanted {
    Npm { name: String, version: String, args: Vec<String>, variables: Vec<String> },
    Remote { name: String, url: String, headers: Vec<String> },
    Repository { kind: PackageKind, source: String, folder: String },
}

/// What is ready for the review. The approval still has no digest.
pub(super) struct Found {
    pub kind: PackageKind,
    pub files: Vec<PackageFile>,
    pub approval: Approval,
}

pub(super) fn check(input: CustomInput) -> Checked<Wanted> {
    match input {
        CustomInput::Npm { package, args, variables } => {
            let Some((name, version)) = pin::npm_package(package.trim()) else {
                return refused("package", "Informe o nome de um pacote do npm, como @equipe/mcp ou mcp-docs@1.2.3. Endereços, pastas e opções não são aceitos.");
            };
            if is_credential_text(name) || is_credential_text(version) {
                return refused("package", "Este texto parece uma chave. Informe só o nome do pacote. A chave é pedida depois da instalação.");
            }
            if !version.is_empty() && !pin::is_exact(version) {
                return refused("package", "Informe a versão exata, como 1.2.3, ou só o nome para usar a última.");
            }
            check_args(&args, &variables)?;
            check_variables(&variables)?;
            Ok(Wanted::Npm { name: name.into(), version: version.into(), args, variables })
        }
        CustomInput::Remote { name, url, headers } => {
            let name = name.trim();
            if !is_valid_name(name) {
                return refused("name", "Use até 64 letras sem acento, números, ponto, hífen ou sublinhado, sem espaços. O nome começa com letra, número ou sublinhado.");
            }
            // It goes to the repository.
            if is_credential_text(name) {
                return refused("name", "Este texto parece uma chave. Escolha um nome para o MCP. A chave é pedida depois da instalação.");
            }
            if is_reserved_server(name) {
                return refused("name", "Este nome é reservado pelo Braid. Escolha outro.");
            }
            let url = remote_address(url.trim()).or_else(|reason| refused("url", reason))?;
            check_headers(&headers)?;
            Ok(Wanted::Remote { name: name.into(), url, headers })
        }
        CustomInput::Skill { repository, path } => check_repository(PackageKind::Skill, &repository, &path),
        CustomInput::Plugin { repository, path } => check_repository(PackageKind::Plugin, &repository, &path),
    }
}

fn check_repository(kind: PackageKind, repository: &str, path: &str) -> Checked<Wanted> {
    let Some(source) = marketplace::repository(repository) else {
        return refused("repository", "Informe um repositório público no formato autor/repositório ou um link do GitHub.");
    };
    let path = path.trim();
    let folder = if path.is_empty() { Some(ROOT.to_owned()) } else { folder(path) };
    let Some(folder) = folder else {
        return refused("path", "Informe a pasta a partir da raiz do repositório, como skills/revisao. Só valem letras sem acento, números, ponto, hífen e sublinhado.");
    };
    Ok(Wanted::Repository { kind, source, folder })
}

/// Only names declared by this server, with no defaults or nested substitutions.
fn declared_references(args: &[String], declared: impl Fn(&str) -> bool) -> bool {
    args.iter().all(|arg| {
        arg.split("${").skip(1).all(|part| {
            part.split_once('}').is_some_and(|(name, _)| is_variable(name) && declared(name))
        })
    })
}

fn check_args(args: &[String], variables: &[String]) -> Checked<()> {
    if args.len() > MAX_ARGS {
        return refused("args", format!("Use até {MAX_ARGS} argumentos."));
    }
    if args.iter().any(|arg| arg.contains(|c: char| c.is_control() || is_invisible(c))) {
        return refused("args", "Os argumentos não podem ter caracteres invisíveis. Escreva um por linha.");
    }
    if !declared_references(args, |name| variables.iter().any(|variable| variable == name)) {
        return refused("args", "Use apenas nomes informados em Variáveis, entre chaves e com o sinal de dólar antes delas.");
    }
    if has_credential(args) {
        return refused("args", HIDE);
    }
    Ok(())
}

/// The names that a program can have for a variable, on any system.
fn is_variable(name: &str) -> bool {
    name.len() <= 100
        && name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
        && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
}

fn check_variables(names: &[String]) -> Checked<()> {
    if names.len() > MAX_NAMES {
        return refused("variables", format!("Use até {MAX_NAMES} variáveis."));
    }
    if !names.iter().all(|name| is_variable(name)) || names.iter().any(|name| is_credential_text(name)) {
        return refused("variables", "Informe só os nomes, como API_KEY, com letras sem acento, números e sublinhado. O valor é pedido depois da instalação.");
    }
    if has_repeated(names) {
        return refused("variables", "Uma das variáveis está repetida.");
    }
    if names.iter().any(|name| pin::changes_what_runs(name)) {
        return refused("variables", "Uma das variáveis pode mudar o que o npx baixa ou executa, como HOME, PATH, NODE_OPTIONS e as que começam com npm_. Retire-a.");
    }
    // Braid fills these, so nobody would be asked for them.
    if names.iter().any(|name| FOLDERS.contains(&&**name)) {
        return refused("variables", "Uma das variáveis tem um nome que o Braid usa para as pastas de um plugin. Retire-a.");
    }
    Ok(())
}

fn check_headers(names: &[String]) -> Checked<()> {
    if names.len() > MAX_NAMES {
        return refused("headers", format!("Use até {MAX_NAMES} cabeçalhos."));
    }
    if !names.iter().all(|name| is_header(name)) || names.iter().any(|name| is_credential_text(name)) {
        return refused("headers", "Informe só os nomes, como Authorization, sem espaços nem acentos. O valor é pedido depois da instalação.");
    }
    if has_repeated(names) {
        return refused("headers", "Um dos cabeçalhos está repetido. Maiúsculas e minúsculas não contam.");
    }
    Ok(())
}

/// A token of HTTP.
fn is_header(name: &str) -> bool {
    (1..=100).contains(&name.len()) && name.bytes().all(|c| c.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&c))
}

fn has_repeated(names: &[String]) -> bool {
    let all: BTreeSet<_> = names.iter().map(|name| fold(name)).collect();
    all.len() < names.len()
}

/// The address as the connection reads it. The error never has it.
fn remote_address(url: &str) -> Result<String, String> {
    let hidden = |url: &str| address::refusal(url).map(|reason| format!("Confira o endereço: {reason}."));
    if url.is_empty() {
        return Err("Informe o endereço do servidor, como https://exemplo.com/mcp.".into());
    }
    if url.contains(['$', '{', '}']) {
        return Err("O endereço não pode ter variáveis.".into());
    }
    let parsed = Url::parse(url).ok();
    let Some(parsed) = parsed.filter(|it| it.scheme() == "https" && it.has_host()) else {
        return Err("Informe um endereço que comece com https://.".into());
    };
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("O endereço não pode ter usuário nem senha. Use um cabeçalho para a chave.".into());
    }
    // Also when nothing comes after `?` or `#`.
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("O endereço não pode ter “?” nem “#”. Use um cabeçalho para a chave.".into());
    }
    // As it was typed, because the parser takes some of what can hide a server.
    let url_read = String::from(parsed);
    match hidden(url).or_else(|| hidden(&url_read)) {
        Some(reason) => Err(reason),
        None => Ok(url_read),
    }
}

fn is_reserved_server(name: &str) -> bool {
    is_reserved(name) || RESERVED.contains(&&*fold(name)) || offers::is_reserved(&fold(name), true)
}

/// How the agent calls the server of a package. Many authors only call theirs `mcp`.
fn server_name(package: &str) -> String {
    match package.strip_prefix('@').and_then(|name| name.split_once('/')) {
        Some((scope, name)) if ["mcp", "server", "mcp-server"].contains(&&*fold(name)) => format!("{scope}-{name}"),
        Some((_, name)) => name.into(),
        None => package.into(),
    }
}

/// The variable that has the whole value of each header. With the prefix, none has the name of a variable that the agent
/// can already have, whose value would go to this server.
fn header_variables(names: &[String]) -> Vec<(String, String)> {
    let mut used = BTreeSet::new();
    let named = names.iter().map(|header| {
        let plain: String = header.chars().map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_uppercase() } else { '_' }).collect();
        let first = format!("HEADER_{plain}");
        let mut name = first.clone();
        let mut at = 2;
        while !used.insert(name.clone()) {
            name = format!("{first}_{at}");
            at += 1;
        }
        (header.clone(), name)
    });
    named.collect()
}

/// Asks npm or GitHub for what is still missing, and writes the package as it will be saved.
pub(super) async fn find(client: &reqwest::Client, hosts: &Hosts<'_>, wanted: Wanted) -> Checked<Found> {
    match wanted {
        Wanted::Npm { name, version, args, variables } => {
            let version = pin::exact_version(client, hosts, &name, &version).await.map_err(|error| {
                match error.to_string() == download::unreachable("npm").to_string() {
                    true => error.into(),
                    // The one of a plugin has the name, which here is what the person typed.
                    false => Refused { retry: false, field: Some("package"), message: "Não foi possível conferir este pacote no npm. Tente de novo.".into() },
                }
            })?;
            let Some(version) = version else {
                return refused("package", "O npm não tem este pacote, ou não tem esta versão dele. Confira o nome.");
            };
            let server = server_name(&name);
            if !is_valid_name(&server) {
                return refused("package", "O nome do pacote é longo demais para o Braid.");
            }
            if is_reserved_server(&server) {
                return refused("package", "O MCP deste pacote teria um nome reservado pelo Braid.");
            }
            let args = [vec!["--yes".into(), format!("{name}@{version}")], args].concat();
            let env: BTreeMap<_, _> = variables.into_iter().map(|name| (name.clone(), format!("${{{name}}}"))).collect();
            let spec = McpSpec::Local { command: "npx".into(), args: args.clone(), env: env.clone() };
            if let Some(reason) = pin::refusal(&spec) {
                return Err(Refused { retry: false, field: None, message: format!("Este MCP não é compatível: {reason}.") });
            }
            let mut definition = json!({ "command": "npx", "args": args });
            if !env.is_empty() {
                definition["env"] = json!(env);
            }
            let approval = Approval { source: format!("{NPM}{name}"), version, by_hand: Some(ByHand::Npm), ..Default::default() };
            Ok(server_package(&server, definition, approval))
        }
        Wanted::Remote { name, url, headers } => {
            let mut definition = json!({ "type": "http", "url": url });
            if !headers.is_empty() {
                let headers = header_variables(&headers).into_iter();
                let headers: Map<_, _> = headers.map(|(header, name)| (header, format!("${{{name}}}").into())).collect();
                definition["headers"] = headers.into();
            }
            let approval = Approval { source: url, by_hand: Some(ByHand::Remote), ..Default::default() };
            Ok(server_package(&name, definition, approval))
        }
        Wanted::Repository { kind, source, folder } => {
            // A general failure talks about **Explorar**, and here it is about what the person typed.
            let told = |error: AppError, field, message: &str| match error.to_string() == failed().to_string() {
                true => Refused { retry: false, field: Some(field), message: message.into() },
                false => error.into(),
            };
            let commit = download::commit_from(client, hosts, &source, None).await;
            let commit = commit.map_err(|error| {
                told(error, "repository", "Este repositório não foi encontrado no GitHub. Confira o nome e se ele é público.")
            })?;
            let found = download::package_from(client, hosts, &source, &commit, &folder, &[]).await;
            let found = found.map_err(|error| {
                told(error, "path", "O Braid não conseguiu ler esta pasta do repositório. Confira se ela existe e tente de novo.")
            })?;
            let origin = Origin { repository: source.clone(), path: folder, commit: commit.clone(), ..Default::default() };
            let by_hand = Some(ByHand::Repository(origin));
            Ok(Found { kind, files: found.files, approval: Approval { source, version: commit, by_hand, ..Default::default() } })
        }
    }
}

fn server_package(name: &str, definition: Value, approval: Approval) -> Found {
    let servers = json!({ "mcpServers": { name: definition } });
    let file = PackageFile { path: SERVERS.into(), bytes: servers.to_string().into(), executable: false };
    Found { kind: PackageKind::Mcp, files: vec![file], approval }
}

/// What is wrong with the files of a repository, which is almost always the folder.
pub(super) fn unread(kind: PackageKind, error: AppError) -> Refused {
    let reason = super::repository::reason::<()>(Err(error));
    let hint = match kind {
        PackageKind::Plugin => " Se o repositório tem uma lista de plugins, adicione-o como Fonte.",
        _ => " Confira a pasta.",
    };
    Refused { retry: false, field: Some("path"), message: format!("{reason}{hint}") }
}

/// Whether what was saved still has the form that the review gave to it: the saved data does not prove it. What only
/// guesses, or changes with what the app offers, is not here, because it would take away what the person approved.
pub(super) fn accepts(approval: &Approval, saved: &Package) -> bool {
    let is_own = |names: &BTreeMap<String, String>| {
        names.values().all(|value| value.strip_prefix("${").and_then(|it| it.strip_suffix('}')).is_some_and(is_variable))
    };
    let spec = match (&saved.items[..], saved.kind) {
        ([item], PackageKind::Mcp) => match &item.content {
            Content::Mcp(spec) => Some(spec),
            _ => None,
        },
        _ => None,
    };
    match (&approval.by_hand, spec) {
        (Some(ByHand::Repository(origin)), None) => {
            matches!(saved.kind, PackageKind::Skill | PackageKind::Plugin)
                && marketplace::is_public(&approval.source)
                && origin.repository == approval.source
                && is_commit(&origin.commit)
        }
        (Some(ByHand::Npm), Some(spec @ McpSpec::Local { command, args, env })) => {
            let [yes, package, rest @ ..] = &args[..] else {
                return false;
            };
            let is_same = pin::npm_package(package).is_some_and(|(name, version)| {
                pin::is_exact(version)
                    && approval.source == format!("{NPM}{name}")
                    && approval.version == version
                    && saved.name == server_name(name)
            });
            is_same
                && command == "npx"
                && yes == "--yes"
                && declared_references(rest, |name| env.contains_key(name) && !FOLDERS.contains(&name))
                && is_own(env)
                && env.iter().all(|(name, value)| *value == format!("${{{name}}}"))
                && pin::refusal(spec).is_none()
        }
        (Some(ByHand::Remote), Some(McpSpec::Remote { url, headers })) => {
            *url == approval.source && remote_address(url).as_ref() == Ok(url) && headers.keys().all(|name| is_header(name)) && is_own(headers)
        }
        _ => false,
    }
}

/// The page of a package of npm, from what was approved.
pub(super) fn npm_page(approval: &Approval) -> Option<String> {
    let name = approval.source.strip_prefix(NPM)?;
    let (name, _) = pin::npm_package(name).filter(|(_, version)| version.is_empty())?;
    pin::is_exact(&approval.version).then(|| format!("https://www.npmjs.com/package/{name}/v/{}", approval.version))
}

/// Whether two approvals are of the same thing, added by hand. The name of a server in another computer is of the
/// person, so two of them can have one address.
pub(super) fn is_same(one: &Approval, other: &Approval) -> bool {
    let is_same = match (&one.by_hand, &other.by_hand) {
        (Some(ByHand::Npm), Some(ByHand::Npm)) | (Some(ByHand::Remote), Some(ByHand::Remote)) => true,
        (Some(ByHand::Repository(one)), Some(ByHand::Repository(other))) => one.path == other.path,
        _ => false,
    };
    is_same && one.source == other.source
}

#[cfg(test)]
mod tests;
