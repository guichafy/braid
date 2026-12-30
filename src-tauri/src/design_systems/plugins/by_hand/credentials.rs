//! Finds what looks like a credential in the arguments of a server. They are shown in the review and in the list, and
//! any program of the computer can read the ones of another. It guesses: a miss shows what the person typed to
//! themselves, and a mistake stops them, so the usual paths, ids and limits have to pass.

use crate::design_systems::plugins::format::fold;
use regex::Regex;
use std::sync::LazyLock;

pub(crate) const HIDE: &str = "Guarde credenciais em Variáveis. Argumentos ficam visíveis na revisão.";

/// Shorter ones look like a version, a date or a name.
const MIN_RANDOM: usize = 32;
/// Such as SHA-1. Shorter ones are usually ids.
const MIN_HEX: usize = 40;

/// Whether one of them has a credential, by its form or by the option that it is for.
pub(in crate::design_systems::plugins) fn has_credential(args: &[String]) -> bool {
    let mut option: Option<&str> = None;
    args.iter().any(|arg| {
        let is_option = arg.starts_with('-') && !arg.starts_with("-----");
        let name = option.take().filter(|_| !is_option);
        // Such as `--no-token`, which has no value.
        let is_option = is_option && !arg.starts_with("--no-");
        if is_option && !arg.contains(['=', ':', ' ']) {
            option = Some(arg);
        }
        let own = arg.split_once('=').map(|(name, _)| name).or(name);
        name.is_some_and(|name| gives_secret(name, arg))
            // Both in one line, as in the instructions of the author.
            || (is_option && arg.split_once(char::is_whitespace).is_some_and(|(name, value)| gives_secret(name, value)))
            || is_credential_text(arg)
            || pairs(arg).any(|(name, value)| gives_secret(name, value))
            || (!own.is_some_and(is_id) && !is_path(arg) && has_random(arg))
    })
}

/// The forms that a service gives to its own tokens, a header and an address with a login.
pub(super) fn is_credential_text(text: &str) -> bool {
    static KNOWN: LazyLock<Regex> = LazyLock::new(|| {
        let tokens = [
            r"sk-[\w-]{16,}", r"(?:sk|rk|pk)_(?:live|test)_\w{8,}", r"gh[pousr]_\w{20,}", r"github_pat_\w{16,}", r"glpat-[\w-]{16,}",
            r"xox[a-z]-[\w-]{10,}", r"xapp-[\w-]{10,}", r"(?:AKIA|ASIA)[0-9A-Z]{16}", r"AIza[\w-]{30,}", r"ya29\.[\w-]{10,}",
            r"fig[a-z]_[\w-]{16,}", r"npm_[A-Za-z0-9]{30,}", r"pypi-[\w-]{30,}", r"hf_[A-Za-z0-9]{20,}", r"lin_(?:api|oauth)_\w{16,}",
            r"ntn_\w{20,}", r"secret_[A-Za-z0-9]{30,}", r"dop_v1_[0-9a-f]{20,}", r"tvly-[\w-]{16,}", r"ctx7sk-[\w-]{16,}",
            r"SG\.[\w-]{16,}\.[\w-]+", r"eyJ[\w-]{8,}\.[\w-]{8,}\.", r"sbp_\w{20,}", r"pat\w{14}\.\w{20,}",
        ];
        let tokens = tokens.join("|");
        Regex::new(&format!(
            r"(?:^|[^A-Za-z0-9])(?-u:{tokens})|(?i:\bbearer\s+\S)|(?i:https?://[^/\s?#@]+@)|://[^/\s?#:@]*:[^/\s@]+@|-----BEGIN [A-Z ]*PRIVATE KEY"
        ))
        .unwrap()
    });
    KNOWN.is_match(text)
}

/// Each `name=value` and `name: value`, also inside another one, as in the query of an address or in a header.
fn pairs(arg: &str) -> impl Iterator<Item = (&str, &str)> {
    static NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"([A-Za-z][\w.-]*)\s*[=:]\s*").unwrap());
    NAME.captures_iter(arg).map(move |found| {
        let value = &arg[found.get(0).unwrap().end()..];
        (found.get(1).unwrap().as_str(), value.split(['&', ';', ' ']).next().unwrap_or_default())
    })
}

/// The words of `--apiKey`, `API_KEY` and `api.key`.
fn words(name: &str) -> Vec<String> {
    static HUMP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"([a-z0-9])([A-Z])").unwrap());
    let name = HUMP.replace_all(name, "$1-$2");
    name.split(['-', '_', '.']).filter(|word| !word.is_empty()).map(fold).collect()
}

/// The last word tells what the value is: `--token-file` has a path, and `--max-tokens` a number.
fn gives_secret(name: &str, value: &str) -> bool {
    // The caller checks the declaration. A literal beside the reference still needs inspection.
    if value.strip_prefix("${").and_then(|rest| rest.strip_suffix('}')).is_some_and(super::is_variable) {
        return false;
    }
    const SECRETS: [&str; 13] = [
        "token", "secret", "password", "passwd", "passphrase", "pwd", "pass", "pat", "bearer", "credential", "credentials", "authorization", "cookie",
    ];
    const KEYS: [&str; 6] = ["apikey", "accesskey", "secretkey", "privatekey", "authkey", "accountkey"];
    const NOTHING: [&str; 8] = ["", "true", "false", "yes", "no", "none", "null", "undefined"];
    let words = words(name);
    let Some(last) = words.last() else {
        return false;
    };
    let is_limit = words.iter().any(|word| ["max", "min", "num", "count"].contains(&&**word));
    let is_file = last.starts_with("credential") && is_path(value);
    let is_secret = SECRETS.contains(&&**last) || KEYS.iter().any(|key| words.concat().ends_with(key));
    is_secret && !is_limit && !is_file && !NOTHING.contains(&&*fold(value.trim()))
}

/// What an option with this name has is long and random, and is not a secret.
fn is_id(name: &str) -> bool {
    const IDS: [&str; 12] =
        ["id", "ids", "uuid", "guid", "ref", "sha", "commit", "rev", "revision", "digest", "hash", "checksum"];
    words(name).last().is_some_and(|last| IDS.contains(&&**last))
}

fn is_path(text: &str) -> bool {
    text.starts_with(['/', '.', '~']) || text.contains('\\')
}

fn has_random(text: &str) -> bool {
    let is_address = text.contains("://");
    let parts = text.split(|c: char| c.is_whitespace() || "=&?:,;@#\"'".contains(c) || (is_address && c == '/'));
    parts.into_iter().any(is_random)
}

/// Letters and digits that change of kind too often for a word, as no name does.
fn is_random(text: &str) -> bool {
    let is_kept = |c: char| c.is_ascii_alphanumeric() || "+/_-".contains(c);
    if text.len() < MIN_RANDOM || !text.chars().all(is_kept) {
        return false;
    }
    let has = |is: fn(&u8) -> bool| text.as_bytes().iter().any(is);
    if !has(u8::is_ascii_digit) || !has(u8::is_ascii_alphabetic) {
        return false;
    }
    if text.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-') {
        // With hyphens it is a UUID.
        return text.len() >= MIN_HEX && !text.contains('-');
    }
    let kind = |c: u8| match c {
        b'0'..=b'9' => 1,
        b'a'..=b'z' => 2,
        b'A'..=b'Z' => 3,
        _ => 0,
    };
    let kinds: Vec<_> = text.bytes().map(kind).collect();
    let changes = kinds.windows(2).filter(|pair| pair[0] != pair[1] && !pair.contains(&0)).count();
    changes * 10 >= text.len() * 3
}
