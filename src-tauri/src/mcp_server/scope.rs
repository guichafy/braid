//! The live bridge chooses the area. A request cannot change it by sending
//! a different tool argument or by attaching a document from the other area.
use super::{
    resolve_cross_file_references, DocumentRole, ParsedFigDocument, Value, WorkspaceState,
};
use regex::Regex;
use std::{path::Path, sync::LazyLock};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum CanvasScope {
    Design,
    Presentation,
}

/// Keep in sync with isPresentation in src/agent/slideFrames.ts.
fn slide_name(name: &str) -> bool {
    static DECK: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(?:\.slides|^(?:apresentação|apresentacao|slides)(?: ?[0-9]+)?)\.fig$")
            .unwrap()
    });
    DECK.is_match(name)
}

fn is_deck(doc: &ParsedFigDocument, root: Option<&Path>) -> bool {
    let path = doc.file_path.as_deref().map(Path::new);
    let name = path
        .and_then(Path::file_name)
        .and_then(|n| n.to_str())
        .unwrap_or(&doc.name);
    if doc.role == DocumentRole::DesignSystem || name.to_lowercase().ends_with(".ds.fig") {
        return false;
    }
    slide_name(name)
        || root
            .zip(path)
            .and_then(|(root, path)| path.strip_prefix(root).ok())
            .and_then(Path::parent)
            .is_some_and(|folder| {
                folder.iter().any(|part| {
                    matches!(
                        part.to_string_lossy().to_lowercase().as_str(),
                        "apresentacoes" | "apresentações"
                    )
                })
            })
}

impl CanvasScope {
    fn permits(self, ws: &WorkspaceState, tool: &str, args: &Value) -> bool {
        let slides = self == Self::Presentation;
        match tool {
            "create_document" => {
                let name = args["name"].as_str().unwrap_or("AgentScreen.fig");
                // create_blank_document appends ".fig" unless that exact suffix
                // is already present. Check both the preset and the resulting name.
                if slides {
                    name.ends_with(".fig") && name.to_ascii_lowercase().ends_with(".slides.fig")
                } else {
                    let name = name.trim();
                    args["preset"] != "slides"
                        && !slide_name(name)
                        && !slide_name(&format!("{name}.fig"))
                }
            }
            "apply_shadcn_theme" => !slides,
            "upsert_variables" | "upsert_screen" | "upsert_component" | "save_fig_document"
                if slides =>
            {
                false
            }
            _ => {
                let Some(id) = args["docId"].as_str() else {
                    return false;
                };
                if slides
                    && tool == "undo_last_batch"
                    && ws
                        .history
                        .by_doc
                        .get(id)
                        .and_then(|h| h.undo_stack.last())
                        .is_some_and(|step| step.theme_step.is_some())
                {
                    return false;
                }
                ws.documents
                    .iter()
                    .find(|doc| doc.id == id)
                    .is_some_and(|doc| is_deck(doc, ws.target_repo_path.as_deref()) == slides)
            }
        }
    }

    pub(super) fn edit(
        self,
        ws: &mut WorkspaceState,
        tool: &str,
        args: &Value,
        run: impl FnOnce(&mut WorkspaceState) -> Result<(String, bool), String>,
    ) -> Result<(String, bool), String> {
        if tool == "conversion_status" {
            return run(ws);
        }
        if !self.permits(ws, tool, args) {
            return Err(match self {
                Self::Design => "Design can edit design documents only. Use Presentation for slides.",
                Self::Presentation => "Presentation can edit slide documents only. Create a .slides.fig document to begin.",
            }.into());
        }

        // Components, variables and theme edits normally follow into other
        // documents and their undo histories. Keep them readable as libraries,
        // but discard all propagated edits outside the active area.
        let mut protected = Vec::new();
        for (index, doc) in ws.documents.iter_mut().enumerate() {
            if is_deck(doc, ws.target_repo_path.as_deref()) != (self == Self::Presentation) {
                let history = ws.history.by_doc.remove(&doc.id);
                let images = std::mem::take(&mut doc.images);
                let mut original = doc.clone();
                original.images = images;
                protected.push((index, original, history));
            }
        }
        let result = run(ws);
        if matches!(result, Ok((_, true))) {
            resolve_cross_file_references(&mut ws.documents);
        }
        for (index, doc, history) in protected {
            ws.history.by_doc.remove(&doc.id);
            if let Some(history) = history {
                ws.history.by_doc.insert(doc.id.clone(), history);
            }
            ws.documents[index] = doc;
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::editor::create_blank_document;
    use serde_json::json;

    #[test]
    fn presentation_names_and_folders_are_relative_to_the_open_project() {
        let mut doc = create_blank_document("Slides.fig".into(), DocumentRole::Screen, None);
        let root = Some(Path::new("/projects/Apresentacoes/Nexo"));
        assert!(is_deck(&doc, root));
        for path in [
            "Pitch.SLIDES.fig",
            "Apresentação 2.fig",
            "Apresentacao3.fig",
            "Slides 5.fig",
            "apresentações/deck.fig",
            "design/Apresentacoes/Plano.fig",
        ] {
            doc.file_path = Some(format!("/projects/Apresentacoes/Nexo/{path}"));
            assert!(is_deck(&doc, root), "{path}");
        }
        for path in [
            "Home.fig",
            "Slides de componentes.fig",
            "apresentacoes/Library.ds.fig",
        ] {
            doc.file_path = Some(format!("/projects/Apresentacoes/Nexo/{path}"));
            assert!(!is_deck(&doc, root), "{path}");
        }
        doc.file_path = None;
        doc.role = DocumentRole::DesignSystem;
        assert!(!is_deck(&doc, root));
    }

    #[test]
    fn a_canvas_change_cannot_propagate_into_the_other_areas_undo_history() {
        let mut ws = WorkspaceState::empty();
        let design = create_blank_document("Site.fig".into(), DocumentRole::Screen, None);
        let deck = create_blank_document("Deck.slides.fig".into(), DocumentRole::Screen, None);
        let id = design.id.clone();
        let target = json!({"docId":deck.id});
        ws.documents.extend([design, deck]);
        ws.history
            .get_or_create(&id)
            .last_ai_node_ids
            .push("before".into());
        CanvasScope::Presentation
            .edit(&mut ws, "update_node", &target, |ws| {
                ws.documents[0].name = "propagated".into();
                ws.history.get_or_create(&id).last_ai_node_ids = vec!["propagated".into()];
                ws.documents[1].name = "Done.slides.fig".into();
                Ok((String::new(), true))
            })
            .unwrap();
        assert_eq!(ws.documents[0].name, "Site.fig");
        assert_eq!(ws.history.by_doc[&id].last_ai_node_ids, ["before"]);
        assert_eq!(ws.documents[1].name, "Done.slides.fig");
    }
}
