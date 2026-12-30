//! The address of a server that is not in this computer. The person reads it to decide who receives what the agent
//! sends, so what is shown comes from the parser that connects, and an address that can hide its server is refused.

use super::format::{exact, is_invisible};
use crate::acp::isolation::{CITED as VARIABLE_REF, FOLDERS};
use regex::Regex;
use reqwest::Url;
use std::sync::LazyLock;

const HIDDEN: &str = "o endereço tem caracteres que podem esconder o servidor";
const LOGIN: &str = "o endereço tem um login antes do nome do servidor";
const VARIABLE: &str = "uma variável pode trocar o servidor do endereço";
const LONG: &str = "o endereço é longo demais para a revisão";
/// `exact` would cut a longer one, and the search for variables looks at the rest of the text for each of them.
const MAX_ADDRESS: usize = 2000;
const INVALID: &str = "o endereço não é válido";

/// A variable, and its default. The session fills it before it connects.
static CITED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\$\{[^}]*?(?::-([^}]*))?\}").unwrap());

/// Where the name of the server starts and ends, with its login and its port. A parser also ends it at `\`.
/// Nothing ends it inside a variable.
fn server(url: &str) -> (usize, usize) {
    let start = url.find("://").map_or(0, |at| at + 3);
    let mut at = start;
    while let Some(found) = url[at..].find(['/', '\\', '?', '#', '$']) {
        at += found;
        match CITED.find_at(url, at).filter(|cited| cited.start() == at) {
            Some(cited) => at = cited.end(),
            None if url[at..].starts_with('$') => at += 1,
            None => return (start, at),
        }
    }
    (start, url.len())
}

/// Braid fills these with a path, and its first `/` would end the name of the server where nobody sees it.
fn cites_folder(text: &str) -> bool {
    FOLDERS.iter().any(|folder| text.contains(&format!("${{{folder}")))
}

/// The reviewed definition must determine the recipient even after variable expansion.
pub(super) fn fixed_server(url: &str) -> bool {
    refusal(url).is_none() && !url[..server(url).1].contains("${")
}

/// Why a plugin cannot bring this address. Never with the address, which can have a key.
pub(super) fn refusal(url: &str) -> Option<&'static str> {
    if url.len() > MAX_ADDRESS {
        return Some(LONG);
    }
    if url.contains(|c: char| c == '\\' || c.is_whitespace() || is_invisible(c)) {
        return Some(HIDDEN);
    }
    if let Some(cited) = CITED.captures(url).filter(|cited| cited.get(0).unwrap().start() == 0) {
        // All of the server is in the variable, so what follows cannot complete its name.
        let rest = &url[cited.get(0).unwrap().end()..];
        if !(rest.is_empty() || rest.starts_with(['/', '?', '#'])) || cites_folder(&url[..cited.get(0).unwrap().end()]) {
            return Some(VARIABLE);
        }
        let default = cited.get(1).map_or("", |default| default.as_str());
        // The text is shown as it is, with no parser to write the name in another way.
        return match default {
            "" => None,
            url if !url[..server(url).1].is_ascii() => Some(HIDDEN),
            url => refusal(url),
        };
    }
    let (start, end) = server(url);
    let name = &url[start..end];
    let is_web = ["http://", "https://"].iter().any(|scheme| url[..start].eq_ignore_ascii_case(scheme));
    if !is_web || name.is_empty() {
        return Some(INVALID);
    }
    if name.contains('@') {
        return Some(LOGIN);
    }
    // `address` shows it as it is.
    if CITED.is_match(name) && !name.is_ascii() {
        return Some(HIDDEN);
    }
    // With a value in the place of the default, the name would go on after it. Without a name, the parser takes the
    // first part of the path as one.
    let has_no_name = CITED.replace_all(name, |cited: &regex::Captures| cited.get(1).map_or("value", |it| it.as_str()).to_owned()).is_empty();
    if name.contains(['/', '?', '#']) || has_no_name || cites_folder(name) {
        return Some(VARIABLE);
    }
    // One is valid as a part of a name, and the other as a port.
    let is_valid = |value: &str| {
        let filled = CITED.replace_all(url, |cited: &regex::Captures| cited.get(1).map_or(value, |it| it.as_str()).to_owned());
        Url::parse(&filled).is_ok_and(|url| url.has_host())
    };
    (!["value", "1"].into_iter().any(is_valid)).then_some(INVALID)
}

/// Use the same references as the connection, without headers or fallback values.
pub(super) fn warning(url: &str) -> Option<String> {
    let names: std::collections::BTreeSet<_> = VARIABLE_REF.captures_iter(url)
        .map(|reference| reference.get(1).unwrap().as_str())
        .collect();
    let subject = match names.len() {
        0 => return None,
        1 => "da variável",
        _ => "das variáveis",
    };
    let names = super::repository::named(&names.into_iter().collect::<Vec<_>>(), 10);
    let risk = if fixed_server(url) { "" } else { " O servidor pode mudar." };
    Some(format!("O endereço depende {subject} {names}.{risk}"))
}

/// The default of a reference can itself be a private address.
pub(super) fn mcp_address(url: &str) -> (String, bool) {
    let shown = VARIABLE_REF.replace_all(url, |reference: &regex::Captures| format!("${{{}}}", &reference[1]));
    address(&shown)
}

/// What can be shown of an address, and whether there is more, which can have a key: a login, or what follows `?`
/// or `#`. The name of the server is the one that the parser goes to, in ASCII, so that no letter looks like another.
pub(super) fn address(url: &str) -> (String, bool) {
    let cut = url.find(['?', '#']).unwrap_or(url.len());
    let (start, end) = server(url);
    let end = end.min(cut);
    let start = start.min(end);
    let login = url[start..end].rfind('@').map_or(start, |at| start + at + 1);
    let has_more = url.len() > cut + 1 || login > start;
    let parsed = Url::parse(&url[..cut]).ok().filter(|_| !CITED.is_match(&url[start..end]));
    let origin = parsed.as_ref().and_then(|url| Some((url.scheme(), url.host_str()?, url.port())));
    let origin = match origin {
        Some((scheme, host, None)) => format!("{scheme}://{host}"),
        Some((scheme, host, Some(port))) => format!("{scheme}://{host}:{port}"),
        None => format!("{}{}", &url[..start], &url[login..end]),
    };
    (exact(&format!("{origin}{}", &url[end..cut])), has_more)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_shown_is_the_server_that_a_parser_goes_to() {
        for (url, expected) in [
            ("https://a.example/mcp", "https://a.example/mcp"),
            ("https://a.example", "https://a.example"),
            ("HTTPS://A.Example:8443/MCP", "https://a.example:8443/MCP"),
            ("https://evil.example\\@good.example/mcp", "https://evil.example\\@good.example/mcp"),
            ("HtTpS://evil.example\\@good.example/mcp", "https://evil.example\\@good.example/mcp"),
            ("https://evil.example\\.good.example/mcp", "https://evil.example\\.good.example/mcp"),
            // Cyrillic letters, full width ones and a percent sign.
            ("https://g\u{43e}\u{43e}d.example/mcp", "https://xn--gd-fmca.example/mcp"),
            ("https://\u{ff47}ood.example/mcp", "https://good.example/mcp"),
            ("https://%67ood.example/mcp", "https://good.example/mcp"),
            ("https://a.example/${PLACE:-mcp}", "https://a.example/${PLACE:-mcp}"),
            ("https://${AREA:-us}.a.example/mcp", "https://${AREA:-us}.a.example/mcp"),
            ("${URL}/mcp", "${URL}/mcp"),
        ] {
            let (shown, has_more) = address(url);
            assert_eq!((&*shown, has_more), (expected, false), "{url}");
        }
        // It looks like a slash.
        let (shown, _) = address("https://good.example\u{2044}mcp.evil.example/");
        assert!(shown.starts_with("https://good.xn--") && shown.ends_with(".evil.example/"), "{shown}");
        for (url, expected) in [
            ("https://evil.example?@good.example/mcp", "https://evil.example"),
            ("https://evil.example#@good.example/mcp", "https://evil.example"),
            ("https://evil.example/?x=\\@good.example", "https://evil.example/"),
            ("https://good.example@evil.example/mcp", "https://evil.example/mcp"),
            ("https://good.example:x@evil.example/mcp?key=s3cret", "https://evil.example/mcp"),
            ("${URL:-https://a.example/mcp?key=s3cret}", "${URL:-https://a.example/mcp"),
        ] {
            assert_eq!(address(url), (expected.into(), true), "{url}");
        }
    }

    #[test]
    fn an_address_that_can_hide_its_server_is_refused() {
        for (reason, urls) in [
            (HIDDEN, &[
                "https://evil.example\\@good.example/mcp", "HTTPS://evil.example\\@good.example/mcp", "https://a.example/x\\y",
                "https://good.example \t/mcp", "https://a.example/a b", "https://a.exam\nple/mcp", "https://a.example/\u{7f}",
                "https://a.example/\u{202e}x", " https://a.example", "https://a.example/?x=\\", "https:/\\a.example/mcp",
                "https://g\u{43e}od.${X:-example}/mcp", "https://${X:-g\u{43e}od.example}/mcp", "${X:-https://g\u{43e}od.example/mcp}",
            ][..]),
            (LOGIN, &[
                "https://good.example@evil.example/mcp", "hTTps://user:s3cret@a.example/mcp", "https://@a.example", "https://good.example%2F@evil.example",
                "https://good.example${X:-@evil.example}/mcp", "https://${X}@evil.example/mcp", "${X:-https://good.example@evil.example/mcp}",
                "https://${USER:-good.example/}@evil.example/mcp",
            ]),
            (VARIABLE, &[
                "https://good.example${SHLVL:-/}.evil.example/mcp", "https://good.example${SHLVL:-?}.evil.example/mcp",
                "https://good.example${SHLVL:-#}.evil.example/mcp", "${X:-https://good.example}.evil.example/mcp",
                "${X:-https://good.example}@evil.example/mcp", "${X}://a.example",
                "https://evil.example${CLAUDE_PLUGIN_ROOT}.good.example/mcp", "http://1572395042${CLAUDE_PLUGIN_ROOT:-}.good.example/mcp",
                "https://evil.example${CLAUDE_PLUGIN_DATA}.good.example/mcp", "${CLAUDE_PLUGIN_ROOT:-https://good.example}/mcp",
                "https://${X:-}/evil.example/mcp", "https://${X:-}${Y:-}/evil.example/mcp",
            ]),
            (INVALID, &[
                "", "a.example/mcp", "ftp://a.example", "javascript:alert(1)", "https://", "https:///evil.example/mcp", "https:a.example/mcp",
                "https://?@good.example", "https://a.example:port/mcp", "https://a<b.example/mcp", "https://good.example%2F.evil.example/mcp", "x ://",
            ]),
        ] {
            for url in urls {
                let found = refusal(url);
                // A space comes before the rest.
                let expected = if url.contains(' ') { HIDDEN } else { reason };
                assert_eq!(found, Some(expected), "{url:?}");
            }
        }
        for url in [
            "https://a.example", "http://localhost:3000/mcp", "https://a.example/@team/mcp?to=x@y.example#@", "https://a.example?@good.example",
            "HTTPS://A.EXAMPLE/mcp", "https://g\u{43e}\u{43e}d.example/mcp", "https://[::1]:80/mcp", "https://a.example/caf\u{e9}",
            // The ones of the official source.
            "${NAME_URL:-https://a.example/mcp}", "${NAME_URL}/mcp", "https://${NAME:-not-setup}/v1/mcp", "https://a.b.${AREA:-us-east-1}.api.example/mcp",
            "https://a.example:${PORT}/mcp", "https://a.example:${PORT:-80}/mcp", "https://a.${END}/mcp", "https://a.example/${X:-a/b?c}",
            "https://${X:-}a.example/mcp", "https://a.example${X:-}/mcp",
        ] {
            assert_eq!(refusal(url), None, "{url}");
        }
    }

    /// The author chooses the text, and a file can have megabytes of it.
    #[test]
    fn an_address_made_to_be_slow_is_refused_at_once() {
        for part in ["${", "$", "${A:-", "${A}", "a"] {
            let url = format!("https://{}", part.repeat(200_000 / part.len()));
            let start = std::time::Instant::now();
            assert!(refusal(&url).is_some_and(|reason| reason.contains("longo demais")), "{part}");
            assert!(start.elapsed() < std::time::Duration::from_millis(100), "{part}: {:?}", start.elapsed());
        }
        let long = |size: usize| format!("https://a.example/{}", "a".repeat(size - 18));
        assert_eq!((refusal(&long(MAX_ADDRESS)), refusal(&long(MAX_ADDRESS + 1))), (None, Some(LONG)));
    }
}
