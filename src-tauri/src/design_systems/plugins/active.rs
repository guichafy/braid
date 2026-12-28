//! Which items of the approved packages a project uses. Nothing here touches the disk, so the screen
//! and the session get the same answer from the same data.

use super::store::Approval;
use super::{ItemKind, Package};
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// What the repository saves for a customized profile: package key → ids of the items turned off.
/// It is not trusted, so it only names things. `packages` has no default: a value saved before it
/// existed must fail to parse instead of reading as an empty customization.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    pub packages: BTreeMap<String, Vec<String>>,
}

/// A value of another version of the app follows the default, instead of stopping the whole file.
pub(crate) fn lenient_choice<'de, D: Deserializer<'de>>(
    value: D,
) -> Result<Option<Choice>, D::Error> {
    let value = serde_json::Value::deserialize(value)?;
    Ok(serde_json::from_value(value).ok())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ItemState {
    On,
    Off,
    Review,
    Unsent,
    NeedsKey,
}

pub(crate) struct Known {
    pub package: Package,
    /// The saved files still match the digest.
    pub intact: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Resolved {
    pub key: String,
    pub items: Vec<(String, ItemState)>,
    pub known: bool,
}

/// `approvals` come from the default, or from the project when `choice` exists.
pub(crate) fn resolve(
    connected: bool,
    choice: Option<&Choice>,
    approvals: &BTreeMap<String, Approval>,
    known: &BTreeMap<String, Known>,
) -> Vec<Resolved> {
    let keys: Vec<&String> = match choice {
        Some(choice) => choice.packages.keys().collect(),
        None => approvals.keys().collect(),
    };
    let mut servers = BTreeSet::new();
    keys.into_iter()
        .map(|key| {
            let Some(Known { package, intact }) = known.get(key) else {
                return Resolved {
                    key: key.clone(),
                    items: Vec::new(),
                    known: false,
                };
            };
            let approval = approvals.get(key);
            let turned_off = choice.and_then(|choice| choice.packages.get(key));
            let items = package
                .items
                .iter()
                .map(|item| {
                    let approved = approval.is_some_and(|it| it.on.contains(&item.id));
                    let mut state = if !connected {
                        ItemState::Unsent
                    } else if !intact {
                        ItemState::Review
                    } else if turned_off.is_some_and(|off| off.contains(&item.id)) {
                        ItemState::Off
                    } else if approved {
                        ItemState::On
                    } else if choice.is_some() {
                        // The repository does not list it as off, but nobody here approved it.
                        ItemState::Review
                    } else {
                        ItemState::Off
                    };
                    // Keys come in order, so the first package that delivers a server keeps its name.
                    if state == ItemState::On
                        && item.kind == ItemKind::Mcp
                        && !servers.insert(item.name.as_str())
                    {
                        state = ItemState::Off;
                    }
                    (item.id.clone(), state)
                })
                .collect();
            Resolved {
                key: key.clone(),
                items,
                known: true,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::super::{Content, Item, McpSpec, PackageKind};
    use super::ItemState::{Off, On, Review, Unsent};
    use super::*;

    fn item(kind: ItemKind, id: &str, name: &str) -> Item {
        let content = match kind {
            ItemKind::Mcp => Content::Mcp(McpSpec::Local {
                command: "server".into(),
                args: Vec::new(),
                env: BTreeMap::new(),
            }),
            _ => Content::Folder(Default::default()),
        };
        Item {
            id: id.into(),
            kind,
            name: name.into(),
            summary: String::new(),
            warnings: Vec::new(),
            content,
        }
    }

    fn skill(name: &str) -> Item {
        item(ItemKind::Skill, &format!("skill:{name}"), name)
    }

    fn mcp(name: &str) -> Item {
        item(ItemKind::Mcp, &format!("mcp:{name}"), name)
    }

    fn known(intact: bool, items: Vec<Item>) -> Known {
        Known {
            package: Package {
                kind: PackageKind::Plugin,
                name: "package".into(),
                summary: String::new(),
                version: None,
                items,
                unsupported: Vec::new(),
            },
            intact,
        }
    }

    fn packages<const N: usize>(list: [(&str, Known); N]) -> BTreeMap<String, Known> {
        list.into_iter().map(|(key, it)| (key.into(), it)).collect()
    }

    fn approvals(list: &[(&str, &[&str])]) -> BTreeMap<String, Approval> {
        list.iter()
            .map(|(key, on)| {
                let approval = Approval {
                    on: on.iter().map(|id| id.to_string()).collect(),
                    ..Approval::default()
                };
                (key.to_string(), approval)
            })
            .collect()
    }

    fn choice(list: &[(&str, &[&str])]) -> Choice {
        Choice {
            packages: list
                .iter()
                .map(|(key, off)| {
                    let off = off.iter().map(|id| id.to_string()).collect();
                    (key.to_string(), off)
                })
                .collect(),
        }
    }

    fn found(key: &str, items: &[(&str, ItemState)]) -> Resolved {
        Resolved {
            key: key.into(),
            items: items
                .iter()
                .map(|(id, state)| (id.to_string(), *state))
                .collect(),
            known: true,
        }
    }

    fn unknown(key: &str) -> Resolved {
        Resolved {
            key: key.into(),
            items: Vec::new(),
            known: false,
        }
    }

    #[test]
    fn a_project_that_is_not_connected_receives_nothing() {
        let known = packages([
            ("plugin:a", known(true, vec![skill("z"), skill("b")])),
            ("plugin:b", known(false, vec![mcp("docs")])),
        ]);
        let approvals = approvals(&[
            ("plugin:a", &["skill:z"]),
            ("plugin:b", &["mcp:docs"]),
            ("plugin:c", &[]),
        ]);
        let expected = vec![
            found("plugin:a", &[("skill:z", Unsent), ("skill:b", Unsent)]),
            found("plugin:b", &[("mcp:docs", Unsent)]),
            unknown("plugin:c"),
        ];
        assert_eq!(resolve(false, None, &approvals, &known), expected);
        let custom = choice(&[
            ("plugin:a", &["skill:b"]),
            ("plugin:b", &[]),
            ("plugin:c", &[]),
        ]);
        assert_eq!(resolve(false, Some(&custom), &approvals, &known), expected);
    }

    #[test]
    fn a_package_this_computer_does_not_know_has_no_items() {
        let known = packages([("plugin:uncited", known(true, vec![skill("a")]))]);
        let approvals = approvals(&[("plugin:uncited", &["skill:a"]), ("plugin:gone", &["x"])]);
        let custom = choice(&[("skill:missing", &[]), ("plugin:gone", &[])]);
        assert_eq!(
            resolve(true, Some(&custom), &approvals, &known),
            vec![unknown("plugin:gone"), unknown("skill:missing")]
        );
    }

    #[test]
    fn a_package_whose_files_changed_needs_review() {
        let known = packages([("plugin:a", known(false, vec![skill("on"), skill("off")]))]);
        let approvals = approvals(&[("plugin:a", &["skill:on"])]);
        let expected = vec![found(
            "plugin:a",
            &[("skill:on", Review), ("skill:off", Review)],
        )];
        assert_eq!(resolve(true, None, &approvals, &known), expected);
        let custom = choice(&[("plugin:a", &["skill:off"])]);
        assert_eq!(resolve(true, Some(&custom), &approvals, &known), expected);
    }

    #[test]
    fn a_project_that_follows_the_default_uses_what_the_default_turns_on() {
        let known = packages([
            ("plugin:b", known(true, vec![skill("z"), skill("a")])),
            ("plugin:a", known(true, vec![skill("c")])),
            ("plugin:unlisted", known(true, vec![skill("d")])),
        ]);
        let approvals = approvals(&[("plugin:b", &["skill:a", "skill:gone"]), ("plugin:a", &[])]);
        assert_eq!(
            resolve(true, None, &approvals, &known),
            vec![
                found("plugin:a", &[("skill:c", Off)]),
                found("plugin:b", &[("skill:z", Off), ("skill:a", On)]),
            ]
        );
    }

    #[test]
    fn an_item_turned_off_by_the_repository_is_off() {
        let known = packages([("plugin:a", known(true, vec![skill("a"), skill("b")]))]);
        let approvals = approvals(&[("plugin:a", &["skill:a"])]);
        let custom = choice(&[("plugin:a", &["skill:a", "skill:b", "skill:gone"])]);
        assert_eq!(
            resolve(true, Some(&custom), &approvals, &known),
            vec![found("plugin:a", &[("skill:a", Off), ("skill:b", Off)])]
        );
    }

    #[test]
    fn a_customized_project_uses_what_it_approved() {
        let known = packages([
            ("plugin:a", known(true, vec![skill("a")])),
            ("plugin:uncited", known(true, vec![skill("b")])),
        ]);
        let approvals = approvals(&[
            ("plugin:a", &["skill:a", "skill:gone"]),
            ("plugin:uncited", &["skill:b"]),
        ]);
        let custom = choice(&[("plugin:a", &[])]);
        assert_eq!(
            resolve(true, Some(&custom), &approvals, &known),
            vec![found("plugin:a", &[("skill:a", On)])]
        );
    }

    #[test]
    fn a_cited_item_without_approval_needs_review() {
        let known = packages([
            ("plugin:a", known(true, vec![skill("a"), skill("b")])),
            ("plugin:new", known(true, vec![skill("c"), skill("d")])),
        ]);
        let approvals = approvals(&[("plugin:a", &["skill:a"])]);
        let custom = choice(&[("plugin:a", &[]), ("plugin:new", &["skill:d"])]);
        assert_eq!(
            resolve(true, Some(&custom), &approvals, &known),
            vec![
                found("plugin:a", &[("skill:a", On), ("skill:b", Review)]),
                found("plugin:new", &[("skill:c", Review), ("skill:d", Off)]),
            ]
        );
    }

    #[test]
    fn a_hook_turned_on_by_the_repository_needs_review() {
        let hook = item(ItemKind::Hook, "hook:PreToolUse:1", "PreToolUse");
        let known = packages([("plugin:a", known(true, vec![skill("a"), hook]))]);
        let approvals = approvals(&[("plugin:a", &["skill:a"])]);
        // The person turned the hook off; the repository no longer lists it as off.
        let custom = choice(&[("plugin:a", &[])]);
        assert_eq!(
            resolve(true, Some(&custom), &approvals, &known),
            vec![found(
                "plugin:a",
                &[("skill:a", On), ("hook:PreToolUse:1", Review)]
            )]
        );
    }

    #[test]
    fn one_server_wins_when_two_packages_share_its_name() {
        let known = packages([
            // Not approved, so it does not take the name.
            ("mcp:docs", known(true, vec![mcp("docs")])),
            ("plugin:a", known(true, vec![mcp("docs")])),
            (
                "plugin:b",
                known(true, vec![skill("docs"), mcp("docs"), mcp("Docs")]),
            ),
        ]);
        let approvals = approvals(&[
            ("plugin:a", &["mcp:docs"]),
            ("plugin:b", &["skill:docs", "mcp:docs", "mcp:Docs"]),
        ]);
        let custom = choice(&[("mcp:docs", &[]), ("plugin:a", &[]), ("plugin:b", &[])]);
        assert_eq!(
            resolve(true, Some(&custom), &approvals, &known),
            vec![
                found("mcp:docs", &[("mcp:docs", Review)]),
                found("plugin:a", &[("mcp:docs", On)]),
                found(
                    "plugin:b",
                    &[("skill:docs", On), ("mcp:docs", Off), ("mcp:Docs", On)]
                ),
            ]
        );
    }

    #[test]
    fn a_choice_without_packages_is_not_read() {
        let custom = choice(&[("plugin:a", &["skill:a"])]);
        let saved = serde_json::json!({ "packages": { "plugin:a": ["skill:a"] } });
        assert_eq!(serde_json::to_value(&custom).unwrap(), saved);
        assert_eq!(serde_json::from_value::<Choice>(saved).unwrap(), custom);
        assert!(serde_json::from_value::<Choice>(serde_json::json!({})).is_err());
    }
}
