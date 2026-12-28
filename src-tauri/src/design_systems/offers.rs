//! What the app itself offers: the official shadcn/ui skill, which comes in its plugin, and the skills and MCP
//! servers that were reviewed for the marketplace. All of them have exact versions, and their names are reserved.

use super::marketplace;
use super::plugins::{download, hex, Approval, Package, PackageFile, PackageKind};
use super::shadcn_cli::refuse;
use crate::error::AppResult;
use include_dir::{include_dir, Dir};
use sha2::{Digest, Sha256};

pub(super) struct SkillSpec {
    pub id: &'static str,
    summary: &'static str,
    /// GitHub repository.
    pub source: &'static str,
    pub commit: &'static str,
    /// Inside `skills/`.
    pub folder: &'static str,
    /// `digest` of the files that were read at that commit.
    pub hash: &'static str,
    /// Security reports of https://skills.sh.
    audit: &'static str,
}

pub(super) struct ServerSpec {
    pub id: &'static str,
    pub source: &'static str,
    pub summary: &'static str,
    pub package: &'static str,
    docs: &'static str,
    warning: Option<&'static str>,
}

impl ServerSpec {
    pub fn version(&self) -> &'static str {
        npm_version(self.package).1
    }
}

static SHADCN: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/marketplace/shadcn");
/// `digest` of that folder, which is `skills/shadcn` of shadcn-ui/ui at 7d685c2bd1f478c9227ccf762c5724d98d15bbcd.
const SHADCN_HASH: &str = "a9a802cd4c02465d2c7595eef4e056934a3a25dc143acfa8f9c5fb3418f82567";

pub(super) static SKILLS: [SkillSpec; 2] = [
    SkillSpec {
        id: "vercel-react-best-practices",
        summary: "Revisa desempenho, carregamento e renderização de aplicações React e Next.js.",
        source: "vercel-labs/agent-skills",
        commit: "18e8440f8e9eebe072fe1617bf19af957e942a97",
        folder: "react-best-practices",
        hash: "7524d94ea263d9a9bba97457903f99de323dc553a542c36361a4cc32f0973794",
        audit: "https://skills.sh/vercel-labs/agent-skills/vercel-react-best-practices",
    },
    SkillSpec {
        id: "web-design-guidelines",
        summary: "Revisa acessibilidade, navegação por teclado e experiência de uso de interfaces web.",
        source: "vercel-labs/agent-skills",
        commit: "18e8440f8e9eebe072fe1617bf19af957e942a97",
        folder: "web-design-guidelines",
        hash: "4ab724b345a8e226d851712306c40e701b2a36c004abac32cac4e8831114cfb7",
        audit: "https://skills.sh/vercel-labs/agent-skills/web-design-guidelines",
    },
];

pub(super) static SERVERS: [ServerSpec; 2] = [
    ServerSpec {
        id: "context7",
        source: "upstash/context7",
        summary: "Busca documentação e exemplos de código para bibliotecas e frameworks.",
        package: "@upstash/context7-mcp@4.9.20",
        docs: "https://github.com/upstash/context7",
        warning: Some("As consultas são enviadas ao Context7. Não inclua dados privados."),
    },
    ServerSpec {
        id: "sequential-thinking",
        source: "modelcontextprotocol/servers",
        summary: "Organiza a resolução de problemas em etapas que o agente pode revisar.",
        package: "@modelcontextprotocol/server-sequential-thinking@2.2.2",
        docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking",
        warning: None,
    },
];

/// No source can offer a resource with one of these names. `shadcn` is what the plugin of the app has.
pub(super) fn is_reserved(id: &str, is_server: bool) -> bool {
    let mut own = SKILLS.iter().map(|it| (it.id, false)).chain(SERVERS.iter().map(|it| (it.id, true)));
    id == "shadcn" || own.any(|it| it == (id, is_server))
}

/// A folder of `skills/` in a source that the app already offers by itself.
pub(super) fn has_folder(source: &str, folder: &str) -> bool {
    (source, folder) == ("shadcn-ui/ui", "shadcn")
        || SKILLS.iter().any(|it| it.source == source && it.folder == folder)
}

/// The exact reviewed upstream tree comes with the app, so that its plugin never depends on the network.
pub(super) fn official_files() -> AppResult<Vec<PackageFile>> {
    fn collect(dir: &Dir<'_>, files: &mut Vec<PackageFile>) {
        for file in dir.files() {
            files.push(PackageFile {
                path: file.path().to_owned(),
                bytes: file.contents().to_vec(),
                executable: false,
            });
        }
        for child in dir.dirs() {
            collect(child, files);
        }
    }
    let mut files = Vec::new();
    collect(&SHADCN, &mut files);
    if digest(&files) != SHADCN_HASH {
        return refuse("A skill incluída não corresponde à versão oficial do catálogo.");
    }
    Ok(files)
}

/// What the app itself offers in the catalog, besides its plugin.
pub(super) fn offers() -> impl Iterator<Item = marketplace::Item> {
    let skills = SKILLS.iter().map(|skill| marketplace::Item {
        id: skill.id.into(),
        source: skill.source.into(),
        version: skill.commit.into(),
        summary: skill.summary.into(),
        package: None,
        docs: format!("https://github.com/{}/tree/main/skills/{}", skill.source, skill.folder),
        audit: Some(skill.audit.into()),
        warning: None,
        server: false,
        pinned: false,
        active: false,
    });
    let servers = SERVERS.iter().map(|server| marketplace::Item {
        id: server.id.into(),
        source: server.source.into(),
        version: server.version().into(),
        summary: server.summary.into(),
        package: Some(server.package.into()),
        docs: server.docs.into(),
        audit: None,
        warning: server.warning.map(Into::into),
        server: true,
        pinned: false,
        active: false,
    });
    skills.chain(servers)
}

fn npm_version(package: &str) -> (&str, &str) {
    package.rsplit_once('@').unwrap_or((package, ""))
}

/// An approval of something that the app offers, in this version or in another one.
pub(super) fn is_offered(approval: &Approval, saved: &Package) -> bool {
    match saved.kind {
        PackageKind::Skill => {
            SKILLS.iter().any(|skill| skill.id == saved.name && skill.source == approval.source)
                && download::is_commit(&approval.version)
        }
        PackageKind::Mcp => marketplace::npm_package(saved).is_some_and(|package| {
            let (name, version) = npm_version(package);
            let offered = SERVERS.iter().any(|server| {
                server.id == saved.name
                    && server.source == approval.source
                    && npm_version(server.package).0 == name
            });
            offered && marketplace::version(version) && version == approval.version
        }),
        _ => false,
    }
}

/// Covers every path and content, but not the executable bit: the hashes above were read like this.
pub(super) fn digest(files: &[PackageFile]) -> String {
    let mut named: Vec<_> = files
        .iter()
        .map(|file| (file.path.to_string_lossy().replace('\\', "/"), &file.bytes))
        .collect();
    named.sort();
    let mut hash = Sha256::new();
    for (name, bytes) in named {
        hash.update(Sha256::digest(name.as_bytes()));
        hash.update(Sha256::digest(bytes));
    }
    hex(&hash.finalize())
}

#[cfg(test)]
mod tests {
    use super::super::plugins::commands::tests::file;
    use super::*;

    #[test]
    fn the_official_skill_is_the_one_that_was_reviewed() {
        assert_eq!(official_files().unwrap().len(), 22);
    }

    #[test]
    fn the_digest_covers_names_and_contents() {
        let one = digest(&[file("SKILL.md", "a"), file("rules/b.md", "b")]);
        assert_eq!(one, digest(&[file("rules/b.md", "b"), file("SKILL.md", "a")]));
        for other in [
            vec![file("SKILL.md", "a")],
            vec![file("SKILL.md", "a"), file("rules/c.md", "b")],
            vec![file("SKILL.md", "ab"), file("rules/b.md", "")],
        ] {
            assert_ne!(one, digest(&other));
        }
    }

    #[tokio::test]
    async fn live_skills_match_what_was_reviewed() {
        if std::env::var_os("BRAID_TEST_MARKETPLACE").is_none() {
            return;
        }
        for skill in &SKILLS {
            let folder = format!("skills/{}", skill.folder);
            let client = download::client().unwrap();
            let files = download::package(&client, skill.source, skill.commit, &folder).await.unwrap();
            assert_eq!(digest(&files), skill.hash, "{}", skill.id);
        }
    }
}
