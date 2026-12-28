//! What an update has that the approved version did not have. An item can run what no text of it says, so what is not
//! explained by an item is told by its file: an empty answer means that nothing in the package changed.

use super::cited::{cited, Index};
use super::format::{inside, shown, ENTRY};
use super::{Content, Item, ItemKind, Package, PackageFile};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

pub(super) const MAX_SHOWN_FILES: usize = 100;

#[derive(Debug, Serialize)]
pub(super) struct Changes {
    pub items: Vec<ChangedItem>,
    /// The first ones that no item above explains, and how many there are. The ones of an item that is gone are here.
    pub files: Vec<ChangedFile>,
    pub total: usize,
    #[serde(skip)]
    pub removed: Vec<Removed>,
}

#[derive(Debug, Serialize)]
pub(super) struct ChangedItem {
    pub id: String,
    pub change: Change,
}

#[derive(Debug, Serialize)]
pub(super) struct ChangedFile {
    pub path: String,
    pub change: Change,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Change {
    New,
    Edited,
    Removed,
}

/// An item that was on and does not exist anymore.
#[derive(Debug, Serialize)]
pub(super) struct Removed {
    pub kind: &'static str,
    pub name: String,
}

/// What was on and is not in `new`, when the files of the old version were lost.
pub(super) fn gone(new: &Package, old: &Package, on: &BTreeSet<String>) -> Vec<Removed> {
    let has = |id: &str| new.items.iter().any(|item| item.id == id);
    let gone = old.items.iter().filter(|item| on.contains(&item.id) && !has(&item.id));
    // Of a hook there is only the id, which is the event and the digest.
    let event = |name: String| name.split(':').next().unwrap_or_default().to_owned();
    let gone = gone.map(removed).map(|it| match it.kind == ItemKind::Hook.id() {
        true => Removed { name: event(it.name), ..it },
        false => it,
    });
    gone.collect()
}

fn removed(item: &Item) -> Removed {
    Removed { kind: item.kind.id(), name: item.name.clone() }
}

/// `on` has the ids of what was on in the old version.
pub(super) fn changed(new: (&Package, &Index), old: (&Package, &Index), on: &BTreeSet<String>) -> Changes {
    let known: BTreeMap<_, _> = old.0.items.iter().map(|item| (&*item.id, item)).collect();
    let has: BTreeSet<_> = new.0.items.iter().map(|item| &*item.id).collect();
    let mut gone: Vec<_> = old.0.items.iter().filter(|item| !has.contains(&*item.id)).collect();
    let mut items = Vec::new();
    let mut explained = BTreeSet::new();
    for item in &new.0.items {
        let before = known.get(&*item.id).copied().or_else(|| replaced(item, &mut gone, on));
        if before.is_some_and(|before| is_same((item, new.1), (before, old.1))) {
            continue;
        }
        explained.extend(own_files(item, new.1));
        explained.extend(before.into_iter().flat_map(|before| own_files(before, old.1)));
        let change = if before.is_some() { Change::Edited } else { Change::New };
        items.push(ChangedItem { id: item.id.clone(), change });
    }
    gone.retain(|item| on.contains(&item.id));
    let mut files = other_files(new.1, old.1);
    files.retain(|(path, _)| !explained.contains(path));
    let total = files.len();
    files.truncate(MAX_SHOWN_FILES);
    let files = files.into_iter().map(|(path, change)| {
        // Braid writes it, so the person would look for it in vain.
        let path = if path == ENTRY { "Entrada do plugin no marketplace".into() } else { shown(path) };
        ChangedFile { path, change }
    });
    Changes {
        items,
        files: files.collect(),
        total,
        removed: gone.into_iter().map(removed).collect(),
    }
}

/// A hook has no name, because its id is its content. One that is gone and one that is new in the same event are an
/// edited hook, once for each. The ones that were off go first, so that what the person loses is never hidden.
fn replaced<'a>(new: &Item, gone: &mut Vec<&'a Item>, on: &BTreeSet<String>) -> Option<&'a Item> {
    let Content::Hook { matcher, .. } = &new.content else {
        return None;
    };
    let same = gone.iter().enumerate().filter(|(_, old)| old.kind == ItemKind::Hook && old.name == new.name);
    let has_matcher = |old: &Item| matches!(&old.content, Content::Hook { matcher: old, .. } if old == matcher);
    let (at, _) = same.min_by_key(|(_, old)| (on.contains(&old.id), !has_matcher(old)))?;
    Some(gone.remove(at))
}

fn is_same(new: (&Item, &Index), old: (&Item, &Index)) -> bool {
    let (now, before) = (files_of(new.0, new.1), files_of(old.0, old.1));
    new.0.content == old.0.content
        && now.len() == before.len()
        && now.iter().zip(&before).all(|(new, old)| new.0 == old.0 && has_same_content(new.1, old.1))
}

fn has_same_content(new: &PackageFile, old: &PackageFile) -> bool {
    new.bytes == old.bytes && new.executable == old.executable
}

fn files_of<'a>(item: &Item, index: &Index<'a>) -> Vec<(&'a str, &'a PackageFile)> {
    if matches!(item.content, Content::Hook { .. } | Content::Mcp(_)) {
        return index.used(&item.content);
    }
    let own = own_files(item, index);
    index.files().iter().copied().filter(|(path, _)| own.contains(path)).collect()
}

/// The files whose change is the change of this item. What a script may open is not here, because nobody knows it, nor
/// is the file that defines hooks and servers, because each one is only a part of it.
fn own_files<'a>(item: &Item, index: &Index<'a>) -> BTreeSet<&'a str> {
    let cited = cited(&item.content);
    let is_own = |path: &str| match &item.content {
        Content::File(file) => file.to_str() == Some(path),
        Content::Folder(folder) => match folder.to_str() {
            // The rest of the package is in it too.
            Some("") => path == "SKILL.md",
            folder => folder.is_some_and(|folder| inside(path, folder).is_some()),
        },
        _ => cited.iter().flatten().any(|cited| cited == path),
    };
    index.files().iter().map(|(path, _)| *path).filter(|path| is_own(path)).collect()
}

fn other_files<'a>(new: &Index<'a>, old: &Index<'a>) -> Vec<(&'a str, Change)> {
    let before: BTreeMap<_, _> = old.files().iter().copied().collect();
    let now: BTreeMap<_, _> = new.files().iter().copied().collect();
    let paths: BTreeSet<_> = before.keys().chain(now.keys()).copied().collect();
    let change = |path: &str| match (before.get(path), now.get(path)) {
        (Some(old), Some(new)) if has_same_content(new, old) => None,
        (Some(_), Some(_)) => Some(Change::Edited),
        (None, _) => Some(Change::New),
        (_, None) => Some(Change::Removed),
    };
    paths.into_iter().filter_map(|path| Some((path, change(path)?))).collect()
}
