//! What Braid needs to talk to GitHub: the name of a repository, the token and the API.

use crate::design_systems::plugins::clean;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};

pub(crate) mod account;
pub(crate) mod api;
pub(crate) mod connection;

/// Checked names, so that an address made from them is always of github.com. Only `parse` makes one. Saved as
/// `owner/name`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub(crate) struct Repo {
    owner: String,
    name: String,
}

impl Repo {
    /// From `owner/name`, or from an https or ssh address of github.com. The text can come from a project that
    /// someone else made.
    pub(crate) fn parse(text: &str) -> Option<Self> {
        let path = [
            "https://github.com/",
            "git@github.com:",
            "ssh://git@github.com/",
        ]
        .iter()
        .find_map(|start| text.strip_prefix(start))
        .unwrap_or(text);
        let (owner, name) = path.split_once('/')?;
        let name = name.strip_suffix(".git").unwrap_or(name);
        // The name of a managed user has `_` before the one of the company.
        let is_letter = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
        let is_word = |part: &str| !part.is_empty() && part.bytes().all(is_letter);
        let is_owner = owner.len() <= 39 && owner.split('-').all(is_word);
        // GitHub has no name with `.git` at the end, and what is saved would be read without it.
        let is_name = (1..=100).contains(&name.len())
            && name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            && !matches!(name, "." | "..")
            && !name.starts_with('-')
            && !name.ends_with(".git");
        (is_owner && is_name).then(|| Self {
            owner: owner.to_owned(),
            name: name.to_owned(),
        })
    }

    /// Its path in the API.
    pub(crate) fn path(&self) -> String {
        format!("repos/{}/{}", self.owner, self.name)
    }

    pub(crate) fn address(&self) -> String {
        format!("https://github.com/{}/{}.git", self.owner, self.name)
    }
}

impl TryFrom<String> for Repo {
    type Error = &'static str;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        Self::parse(&text).ok_or("not a repository of GitHub")
    }
}

impl From<Repo> for String {
    fn from(repo: Repo) -> Self {
        format!("{}/{}", repo.owner, repo.name)
    }
}

/// Neither `Debug` nor `Serialize`, so that no log, file or answer gets it by accident.
pub(crate) struct Token(String);

impl Token {
    pub(crate) fn new(text: String) -> Option<Self> {
        let text = text.trim();
        let is_one_word = !text.is_empty() && text.bytes().all(|c| c.is_ascii_graphic());
        is_one_word.then(|| Self(text.to_owned()))
    }

    pub(crate) fn as_str(&self) -> &str {
        &self.0
    }

    /// How Git sends it.
    pub(crate) fn login(&self) -> String {
        STANDARD.encode(format!("x-access-token:{}", self.0))
    }

    /// What GitHub said, as one short line of plain text without the token.
    pub(crate) fn hidden_in(&self, text: &str) -> String {
        // Cleaned before, because a hidden character can split the token, and cut after, because a cut can leave
        // the start of it.
        let text = clean(text, usize::MAX)
            .replace(self.as_str(), "[oculto]")
            .replace(&self.login(), "[oculto]");
        clean(&text, 300)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_repository_is_read_from_the_addresses_git_keeps() {
        for text in [
            "my-team/my.app_1-x",
            "https://github.com/my-team/my.app_1-x",
            "https://github.com/my-team/my.app_1-x.git",
            "git@github.com:my-team/my.app_1-x",
            "git@github.com:my-team/my.app_1-x.git",
            "ssh://git@github.com/my-team/my.app_1-x",
            "ssh://git@github.com/my-team/my.app_1-x.git",
        ] {
            let repo = Repo::parse(text).expect(text);
            assert_eq!(
                repo.address(),
                "https://github.com/my-team/my.app_1-x.git",
                "{text}"
            );
            assert_eq!(json!(repo), "my-team/my.app_1-x");
            assert_eq!(serde_json::from_value::<Repo>(json!(repo)).unwrap(), repo);
        }
        let managed = Repo::parse("octo_corp/app").expect("a managed user");
        assert_eq!(managed.address(), "https://github.com/octo_corp/app.git");
        assert!(Repo::parse(&format!("{}/{}", "a".repeat(39), "b".repeat(100))).is_some());
    }

    #[test]
    fn another_server_or_a_strange_name_is_not_a_repository() {
        let long_owner = format!("{}/b", "a".repeat(40));
        let long_name = format!("a/{}", "b".repeat(101));
        for text in [
            // Another server, or something that hides it.
            "https://gitlab.com/a/b",
            "https://github.com.evil.dev/a/b",
            "https://evil.dev/github.com/a/b",
            "https://github.com@evil.dev/a/b",
            "git@github.com.evil.dev:a/b",
            "git@evil.dev:github.com/a",
            "ssh://git@evil.dev/a/b",
            "http://github.com/a/b",
            "file:///a/b",
            "ext::sh -c a/b",
            // A login, a port, a query or a fragment.
            "https://user@github.com/a/b",
            "https://git@github.com/a/b",
            "https://user:key@github.com/a/b",
            "https://github.com:443/a/b",
            "https://github.com/a/b?c=d",
            "https://github.com/a/b#c",
            "other@github.com:a/b",
            "ssh://github.com/a/b",
            "ssh://git:key@github.com/a/b",
            "ssh://git@github.com:22/a/b",
            // Not one owner and one name.
            "",
            "a",
            "a/",
            "/b",
            "a/b/c",
            "a/../b",
            "https://github.com//a/b",
            "git@github.com:/a/b",
            "https://github.com/https://github.com/a/b",
            // Names that GitHub does not give.
            "-x/y",
            "x-/y",
            "x--x/y",
            "x.x/y",
            "á/y",
            "x/-y",
            "x/.",
            "x/..",
            "x/.git",
            "x/..git",
            "x/...git",
            "x/y.git.git",
            "x/ç",
            "x/y z",
            "x/y%2Fz",
            "x/y\\z",
            "x/y\n",
            " x/y",
            &long_owner,
            &long_name,
        ] {
            assert_eq!(Repo::parse(text), None, "{text:?}");
            assert!(
                serde_json::from_value::<Repo>(json!(text)).is_err(),
                "{text:?}"
            );
        }
    }

    #[test]
    fn a_token_is_one_word() {
        let token = |text: &str| Token::new(text.to_owned());
        assert_eq!(token(" gho_Ab1\n").unwrap().as_str(), "gho_Ab1");
        for text in ["", " \n", "gho_a b", "gho_a\nb", "gho_a\0b", "gho_á"] {
            assert!(token(text).is_none(), "{text:?}");
        }
    }
}
