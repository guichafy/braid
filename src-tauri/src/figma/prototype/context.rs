//! What an agent may know about the prototype, in the reach that the person chose for one request.
//!
//! The request and MCP use this same description. It never carries `source`, other raw Kiwi fields or
//! addresses. Everything written in the file is data, so it is shortened and always leaves as JSON.

use super::{find_in, guid_to_string, page_screens, screens, PrototypeLink, EDITABLE, TIMEOUT};
use crate::figma::ir_outline::one_line;
use crate::figma::parser::{find_node, FigNode, ParsedFigDocument, RgbaColor};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

/// Longest name or value, in characters.
const TEXT: usize = 80;
/// Actions and values described in one link.
const STEPS: usize = 64;
/// Levels of conditions and of expressions that the player accepts.
const CONDITIONS: usize = 16;
const EXPRESSIONS: usize = 24;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Reach {
    /// The attached layer and what is inside it.
    #[default]
    Selection,
    /// The document of the attached layer.
    File,
}

/// What one request of Tarefas may read, decided by the app and never by the agent.
#[derive(Debug, Clone)]
pub struct Grant {
    pub doc_id: String,
    pub node_id: String,
    pub reach: Reach,
}

/// The grant of the request in progress. Empty between requests.
pub type Gate = Arc<Mutex<Option<Grant>>>;

impl Grant {
    pub fn covers(&self, doc: &ParsedFigDocument, node_id: &str) -> bool {
        doc.id == self.doc_id
            && (self.reach == Reach::File
                || find_node(doc, &self.node_id)
                    .is_some_and(|root| find_in(root, node_id).is_some()))
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Prototype {
    #[serde(skip)]
    pub reach: Reach,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub flows: Vec<Value>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub screens: Vec<Screen>,
    #[serde(skip_serializing_if = "is_zero")]
    pub omitted_flows: usize,
    #[serde(skip_serializing_if = "is_zero")]
    pub omitted_links: usize,
    #[serde(skip_serializing_if = "is_zero")]
    pub omitted_scrolling: usize,
    /// How many of the first `screens` have the attached layer, or are inside it.
    #[serde(skip)]
    own: usize,
}

/// A screen, or the attached layer when it is only a part of one.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Screen {
    pub node_id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub links: Vec<Value>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub scrolling: Vec<Value>,
}

fn is_zero(count: &usize) -> bool {
    *count == 0
}

impl Prototype {
    pub fn is_empty(&self) -> bool {
        self.flows.is_empty() && self.screens.is_empty()
    }

    /// What fits in `limit` bytes of JSON, counting what stays out. The flows and the other screens only
    /// get what the screen of the attached layer leaves.
    pub fn fit(mut self, limit: usize) -> Self {
        // The names of the lists and of the counters.
        let mut left = limit.saturating_sub(120);
        let mut take = |value: &Value| {
            let size = value.to_string().len() + 1;
            let fits = size <= left;
            left -= if fits { size } else { 0 };
            fits
        };
        let mut flows = std::mem::take(&mut self.flows);
        let own = self.own.min(self.screens.len());
        for at in 0..=self.screens.len() {
            if at == own {
                self.omitted_flows += flows.len();
                self.flows = std::mem::take(&mut flows)
                    .into_iter()
                    .filter(&mut take)
                    .collect();
                self.omitted_flows -= self.flows.len();
            }
            let Some(screen) = self.screens.get_mut(at) else {
                break;
            };
            let (links, scrolling) = (
                std::mem::take(&mut screen.links),
                std::mem::take(&mut screen.scrolling),
            );
            self.omitted_links += links.len();
            self.omitted_scrolling += scrolling.len();
            if take(
                &json!({ "nodeId": screen.node_id, "name": screen.name, "links": [], "scrolling": [] }),
            ) {
                screen.links = links.into_iter().filter(&mut take).collect();
                screen.scrolling = scrolling.into_iter().filter(&mut take).collect();
            }
            self.omitted_links -= screen.links.len();
            self.omitted_scrolling -= screen.scrolling.len();
        }
        self.screens
            .retain(|screen| !screen.links.is_empty() || !screen.scrolling.is_empty());
        self
    }
}

/// The prototype of `root`, or of its whole document, only with the layers that `listed` accepts.
pub fn describe(
    doc: &ParsedFigDocument,
    root: &FigNode,
    reach: Reach,
    listed: impl Fn(&str) -> bool,
) -> Prototype {
    let mut found = Prototype {
        reach,
        ..Default::default()
    };
    let starts: HashSet<_> = starts(doc).iter().map(|screen| &screen.id).collect();
    if starts.is_empty() && !doc.pages.iter().any(has_prototype) {
        return found;
    }
    let mut roots = match (reach, root.node_type.as_str()) {
        (Reach::File, _) => screens(doc),
        (_, "CANVAS" | "SECTION") => page_screens(root),
        _ => vec![root],
    };
    roots.retain(|screen| screen.visible || screen.id == root.id);
    let (mut near, far): (Vec<_>, Vec<_>) = roots.into_iter().partition(|screen| {
        find_in(screen, &root.id).is_some() || find_in(root, &screen.id).is_some()
    });
    // A layer that is loose in the page, or inside a hidden screen.
    if near.is_empty() && !matches!(root.node_type.as_str(), "CANVAS" | "SECTION") {
        near.push(root);
    }
    let own = near.len();
    let file = File::new(doc);
    for (at, top) in near.into_iter().chain(far).enumerate() {
        if starts.contains(&top.id) && listed(&top.id) {
            let flow = top.flow_start.as_ref();
            let name = flow.map(|flow| &flow.name).filter(|name| !name.is_empty());
            let name = text(name.unwrap_or(&top.name));
            let mut start = json!({ "nodeId": top.id, "screen": text(&top.name), "name": name });
            if let Some(flow) = flow.filter(|flow| !flow.description.is_empty()) {
                start["description"] = json!(text(&flow.description));
            }
            found.flows.push(start);
        }
        let mut screen = Screen {
            node_id: top.id.clone(),
            name: text(&top.name),
            links: Vec::new(),
            scrolling: Vec::new(),
        };
        let mut pending = vec![top];
        // The attached layer comes before the rest of its screen, even when another layer hides it.
        if top.id != root.id && find_in(top, &root.id).is_some() {
            pending.push(root);
        }
        while let Some(node) = pending.pop() {
            let children = node.children.iter().rev();
            pending.extend(children.filter(|child| child.visible && child.id != root.id));
            if listed(&node.id) {
                screen.links.extend(
                    node.interactions
                        .iter()
                        .filter_map(|link| file.link(node, link)),
                );
                screen.scrolling.extend(scrolling(node));
            }
        }
        if !screen.links.is_empty() || !screen.scrolling.is_empty() {
            found.screens.push(screen);
            found.own += usize::from(at < own);
        }
    }
    found
}

/// The screens where the player starts. Older files have no flow and keep one in each page. Mirrors `startsOf`
/// in `src/lib/prototype.ts`.
fn starts(doc: &ParsedFigDocument) -> Vec<&FigNode> {
    let mut starts = screens(doc);
    starts.retain(|screen| screen.flow_start.is_some());
    if starts.is_empty() {
        starts.extend(doc.pages.iter().filter_map(|page| {
            let settings = page.playback.presentation.as_ref()?;
            let id = settings.start_screen_id.as_ref()?;
            page_screens(page)
                .into_iter()
                .find(|screen| screen.id == *id)
        }));
    }
    starts
}

fn has_prototype(node: &FigNode) -> bool {
    node.flow_start.is_some()
        || !node.interactions.is_empty()
        || node.children.iter().any(has_prototype)
}

/// Leaves in a copy of the file only which layers have a link, and its trigger, which `lint` reads.
pub(crate) fn conceal(node: &mut FigNode) {
    if let Some(presentation) = &mut node.playback.presentation {
        presentation.start_screen_id = None;
    }
    // Without this, every layer of the copy would be cloned.
    if !has_prototype(node) {
        return;
    }
    node.flow_start = None;
    for link in &mut node.interactions {
        *link = PrototypeLink {
            id: String::new(),
            trigger: std::mem::take(&mut link.trigger),
            action: String::new(),
            destination_id: None,
            transition: String::new(),
            duration_ms: 0.0,
            easing: String::new(),
            timeout_ms: None,
            key_codes: Vec::new(),
            inherited: false,
            source: Value::Null,
        };
    }
    node.children.iter_mut().for_each(conceal);
}

/// Text of the file, without the addresses that `has_address` recognizes.
fn text(value: &str) -> String {
    if has_address(value) {
        "[link]".into()
    } else {
        one_line(value, TEXT)
    }
}

/// `scheme://`, `mailto:`, a word that starts with `www.` or `//`, and `host.tld/`.
fn has_address(value: &str) -> bool {
    let lower = value.to_lowercase();
    let in_host = |c: char| c.is_alphanumeric() || c == '-' || c == '.';
    lower.contains("://")
        || lower.contains("mailto:")
        || lower
            .split(|c| !in_host(c))
            .any(|word| word.starts_with("www."))
        || lower
            .split(|c: char| c.is_whitespace() || "([{<\"'".contains(c))
            .any(|word| word.starts_with("//") && word.len() > 2)
        || value.match_indices('/').any(|(at, _)| {
            let before = &value[..at];
            let port = before.trim_end_matches(|c: char| c.is_ascii_digit());
            let host = port.strip_suffix(':').unwrap_or(before);
            let host = host.rsplit(|c| !in_host(c)).next().unwrap_or_default();
            let Some((name, top)) = host.rsplit_once('.') else {
                return false;
            };
            // `Card.Header/Title` is the name of a component.
            let named = top.starts_with(char::is_uppercase) && top.contains(char::is_lowercase);
            !name.is_empty()
                && top.chars().count() > 1
                && top.chars().all(char::is_alphabetic)
                && !named
        })
}

fn scrolling(node: &FigNode) -> Option<Value> {
    let set = |value: &Option<String>, none: &str| {
        value.as_deref().filter(|value| *value != none).map(text)
    };
    let direction = set(&node.playback.scroll_direction, "NONE");
    let behavior = set(&node.playback.scroll_behavior, "SCROLLS");
    if direction.is_none() && behavior.is_none() {
        return None;
    }
    let mut out = json!({ "nodeId": node.id, "name": text(&node.name) });
    for (key, value) in [("direction", direction), ("behavior", behavior)] {
        if let Some(value) = value {
            out[key] = json!(value);
        }
    }
    Some(out)
}

/// Kiwi keeps an ID alone or inside `guid`.
fn id_of(value: &Value) -> Option<String> {
    guid_to_string(value.get("guid").unwrap_or(value))
}

struct File<'a> {
    doc: &'a ParsedFigDocument,
    /// Variants can be on the internal page, which has no screens.
    nodes: HashMap<&'a str, &'a FigNode>,
    steps: Cell<usize>,
}

impl<'a> File<'a> {
    fn new(doc: &'a ParsedFigDocument) -> Self {
        let mut nodes = HashMap::new();
        let mut pending: Vec<&FigNode> = doc.internal_sets.iter().chain(doc.pages.iter()).collect();
        while let Some(node) = pending.pop() {
            nodes.insert(node.id.as_str(), node);
            pending.extend(&node.children);
        }
        Self {
            doc,
            nodes,
            steps: Cell::new(0),
        }
    }

    fn step(&self) -> bool {
        let left = self.steps.get();
        self.steps.set(left.saturating_sub(1));
        left > 0
    }

    fn link(&self, node: &FigNode, link: &PrototypeLink) -> Option<Value> {
        self.steps.set(STEPS);
        // The person may have edited a simple link after its raw action was read.
        let actions = if EDITABLE.contains(&link.action.as_str()) {
            vec![self.navigation(
                &link.action,
                link.destination_id.as_deref(),
                &link.source["actions"][0],
            )]
        } else {
            self.actions(&link.source["actions"], 0)
        };
        if actions.is_empty() {
            return None;
        }
        let mut out = json!({ "nodeId": node.id, "name": text(&node.name), "trigger": text(&link.trigger), "actions": actions });
        if link.trigger == TIMEOUT {
            // What Figma waits when the file says nothing.
            out["waitMs"] = json!(link.timeout_ms.unwrap_or(800.0));
        }
        if !link.key_codes.is_empty() {
            out["keyCodes"] = json!(link.key_codes);
        }
        Some(out)
    }

    fn actions(&self, items: &Value, depth: usize) -> Vec<Value> {
        let items = items.as_array().map(Vec::as_slice).unwrap_or_default();
        let mut out = Vec::new();
        for (at, item) in items.iter().enumerate() {
            if depth > CONDITIONS || !self.step() {
                out.push(json!({ "omitted": items.len() - at }));
                break;
            }
            out.extend(self.action(item, depth));
        }
        out
    }

    fn action(&self, action: &Value, depth: usize) -> Option<Value> {
        let target = id_of(&action["transitionNodeID"]);
        Some(match action["connectionType"].as_str() {
            Some("NONE") => return None,
            None if target.is_none() => return None,
            None | Some("INTERNAL_NODE") => self.navigation(
                action["navigationType"].as_str().unwrap_or("NAVIGATE"),
                target.as_deref(),
                action,
            ),
            Some("URL") => json!({ "action": "OPEN_LINK" }),
            Some("SET_VARIABLE") => {
                let variable = id_of(&action["targetVariable"]["id"])
                    .or_else(|| id_of(&action["targetVariableID"]));
                let value = action
                    .get("targetVariableData")
                    .unwrap_or(&action["targetVariableValue"]);
                json!({ "action": "SET_VARIABLE", "variable": self.variable(variable), "value": self.value(value, 0) })
            }
            Some("SET_VARIABLE_MODE") => {
                let (set, mode) = (
                    id_of(&action["targetVariableSetID"]),
                    id_of(&action["targetVariableModeID"]),
                );
                let collection = self
                    .doc
                    .variable_collections
                    .iter()
                    .find(|item| Some(&item.id) == set.as_ref());
                let known = collection.and_then(|item| {
                    item.modes
                        .iter()
                        .find(|item| Some(&item.mode_id) == mode.as_ref())
                });
                json!({
                    "action": "SET_VARIABLE_MODE",
                    "collection": named(collection.map(|item| item.name.as_str()), set.as_deref()),
                    "mode": named(known.map(|item| item.name.as_str()), mode.as_deref()),
                })
            }
            Some("CONDITIONAL") => {
                let branches = action["conditionalActions"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .take(STEPS)
                    .enumerate();
                let branches: Vec<_> = branches.map(|(at, branch)| {
                    let test = branch.get("condition").unwrap_or(&action["conditions"][at]);
                    let test = if test.is_null() { "else".into() } else { self.value(test, 0) };
                    json!({ "if": test, "actions": self.actions(&branch["actions"], depth + 1) })
                }).collect();
                json!({ "action": "CONDITIONAL", "branches": branches })
            }
            Some(other) => json!({ "action": text(other) }),
        })
    }

    fn navigation(&self, kind: &str, target: Option<&str>, action: &Value) -> Value {
        let mut out = json!({ "action": text(kind) });
        let Some(id) = target else { return out };
        out["to"] = json!(id);
        let Some(node) = self.nodes.get(id) else {
            return out;
        };
        out["toName"] = json!(text(&node.name));
        if matches!(kind, "OVERLAY" | "SWAP") {
            let settings = &node.playback;
            let position = settings
                .overlay_position_type
                .as_deref()
                .unwrap_or("CENTER");
            let mut overlay = json!({
                "position": text(position),
                "closesOutside": settings.overlay_background_interaction.as_deref() == Some("CLOSE_ON_CLICK_OUTSIDE"),
            });
            // From the corner of the layer that has the link.
            if position == "MANUAL" {
                for axis in ["x", "y"] {
                    overlay[axis] = json!(action["overlayRelativePosition"][axis]
                        .as_f64()
                        .unwrap_or(0.0)
                        .round());
                }
            }
            let background = settings
                .overlay_background_appearance
                .as_ref()
                .filter(|look| look.background_type.as_deref() == Some("SOLID_COLOR"));
            if let Some(color) = background.and_then(|look| look.background_color.as_ref()) {
                overlay["background"] = json!(color.to_hex());
            }
            out["overlay"] = overlay;
        }
        out
    }

    fn variable(&self, id: Option<String>) -> String {
        let known = self
            .doc
            .variables
            .iter()
            .find(|variable| Some(&variable.id) == id.as_ref());
        named(known.map(|variable| variable.name.as_str()), id.as_deref())
    }

    /// A value or a condition, such as `EQUALS(Plan #7:1, "pro")`. Nothing here is evaluated.
    fn value(&self, raw: &Value, depth: usize) -> String {
        if depth > EXPRESSIONS || !self.step() {
            return "…".into();
        }
        let data = raw.get("value").unwrap_or(raw);
        if let Some(alias) = data.get("alias") {
            return self.variable(id_of(alias));
        }
        if let Some(color) = data.get("colorValue") {
            return RgbaColor::deserialize(color).map_or("?".into(), |color| color.to_hex());
        }
        if let Some(text) = data["textValue"].as_str() {
            return json!(self::text(text)).to_string();
        }
        if let Some(number) = data["floatValue"].as_f64() {
            // Kiwi stores f32, and f64 would show the noise of the conversion.
            return (number as f32).to_string();
        }
        if let Some(flag) = data["boolValue"].as_bool() {
            return flag.to_string();
        }
        let call = &data["expressionValue"];
        let Some(name) = call["expressionFunction"].as_str() else {
            return "?".into();
        };
        let values = call["expressionArguments"]
            .as_array()
            .into_iter()
            .flatten()
            .take(3);
        format!(
            "{}({})",
            text(name),
            values
                .map(|value| self.value(value, depth + 1))
                .collect::<Vec<_>>()
                .join(", ")
        )
    }
}

/// The ID goes along because collections repeat names.
fn named(name: Option<&str>, id: Option<&str>) -> String {
    match (name, id) {
        (Some(name), Some(id)) => format!("{} #{id}", text(name)),
        (_, Some(id)) => format!("#{id}"),
        _ => "?".into(),
    }
}

/// The button `2:18` of the sample opens the screen `9:1`, which goes back. The screen of the button starts a flow.
/// Answers the ID of the document and the one of that screen.
#[cfg(test)]
pub(crate) fn link_sample(doc: &mut ParsedFigDocument) -> (String, String) {
    use crate::editor::ops::find_node_mut;
    let link = |action: &str, to: Option<&str>| -> PrototypeLink {
        serde_json::from_value(json!({
            "trigger": "ON_CLICK", "action": action, "destinationId": to, "transition": "DISSOLVE", "durationMs": 300,
            "easing": "OUT_CUBIC", "source": { "actions": [{ "connectionURL": "https://example.com/PRIVATE" }] },
        })).unwrap()
    };
    let page = &mut doc.pages[0];
    let mut pix = page.children[0].clone();
    (pix.id, pix.name, pix.children) = ("9:1".into(), "Pix".into(), Vec::new());
    pix.interactions = vec![link("BACK", None)];
    let screen = &mut page.children[0];
    screen.flow_start = Some(super::FlowStart {
        name: "Pagamento".into(),
        description: String::new(),
        position: "!".into(),
    });
    let screen = screen.id.clone();
    page.children.push(pix);
    find_node_mut(doc, "2:18").unwrap().interactions = vec![link("NAVIGATE", Some("9:1"))];
    (doc.id.clone(), screen)
}

#[cfg(test)]
mod tests;
