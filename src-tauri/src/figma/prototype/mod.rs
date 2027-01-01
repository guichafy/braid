//! Prototype links between screens (`prototypeInteractions`) and flow starting points.
//!
//! - Every link keeps its original Kiwi interaction in `source`. Only the fields of a link the
//!   editor understands (`EDITABLE`) are patched, so overlays, conditionals and custom
//!   springs created in Figma survive edits, duplication and copies. The panel edits lists of
//!   actions (`STATEFUL`) in `source` itself, and only the actions that changed are checked.
//! - An `INSTANCE` always repeats its resolved links, `inherited` or not. Only an override of the
//!   component root makes them its own, so inherited links must never become an override. Links of
//!   the layers of an instance only exist as overrides. An override entry may hold just the fields
//!   that differ from the component, and `isDeleted` turns a link off.
//! - Older files keep a single link in fields of the layer itself (`LEGACY_*`). It is read only when
//!   the layer has no `prototypeInteractions`, has no ID, and stays in those fields until it is edited.

pub mod context;

use crate::editor::ops::{find_node_mut, NodePatch};
use crate::error::{AppError, AppResult};
use crate::figma::kiwi::{encode_message, DefKind, KiwiSchema};
use crate::figma::parser::{find_node, is_instance_layer, FigNode, ParsedFigDocument, RgbaColor};
use crate::figma::roundtrip::{schema_enum_supports, schema_message_has_field};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrototypeLink {
    /// Empty until the editor stores a new link.
    #[serde(default)]
    pub id: String,
    /// Kiwi `InteractionType`, such as `ON_CLICK`.
    pub trigger: String,
    /// One of `EDITABLE`. Any other value names a preserved Figma action.
    pub action: String,
    #[serde(default)]
    pub destination_id: Option<String>,
    /// Kiwi `TransitionType`.
    pub transition: String,
    pub duration_ms: f64,
    /// Kiwi `EasingType`.
    pub easing: String,
    /// Wait of an `AFTER_TIMEOUT` link. `None` is the default of Figma.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<f64>,
    /// JavaScript key codes of an `ON_KEY_DOWN` link, modifiers included. Always read from `source`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub key_codes: Vec<u32>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub inherited: bool,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub source: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowStart {
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// Fractional order among the flows of a page.
    #[serde(default)]
    pub position: String,
}

/// Kiwi settings, flattened into the layer sent to the player. The panel edits how a layer scrolls and
/// how a screen opens as an overlay. The others are read-only.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackSettings {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scroll_direction: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scroll_behavior: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scroll_offset: Option<ScrollOffset>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub overlay_position_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub overlay_background_interaction: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub overlay_background_appearance: Option<Box<OverlayBackgroundAppearance>>,
    /// Only in pages. Not a Kiwi field, so saving leaves the original values alone.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub presentation: Option<Box<Presentation>>,
    /// Variable ID, or the raw value, by layer field. `bound_variables` has names, which collections can repeat.
    /// It is not a Kiwi field, so it is never saved.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub variable_bindings: BTreeMap<String, Value>,
}

/// How the file asks to present the screens of a page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Presentation {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub device: Option<PresentationDevice>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background: Option<RgbaColor>,
    /// Where files from before the flows start.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_screen_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PresentationDevice {
    /// Kiwi `PrototypeDeviceType`, never `NONE`.
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preset: Option<String>,
    /// Size as saved. The rotation is not applied to it.
    pub width: f64,
    pub height: f64,
    /// Kiwi `DeviceRotation`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rotation: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScrollOffset {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayBackgroundAppearance {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background_color: Option<RgbaColor>,
    #[serde(flatten)]
    extra: Map<String, Value>,
}

impl PlaybackSettings {
    /// Take from the component what the file does not say about an instance.
    pub(super) fn complete(&mut self, component: &Self) {
        for (own, base) in [
            (&mut self.scroll_direction, &component.scroll_direction), (&mut self.scroll_behavior, &component.scroll_behavior),
            (&mut self.overlay_position_type, &component.overlay_position_type),
            (&mut self.overlay_background_interaction, &component.overlay_background_interaction),
        ] {
            if own.is_none() {
                own.clone_from(base);
            }
        }
        self.scroll_offset = self.scroll_offset.take().or_else(|| component.scroll_offset.clone());
        self.overlay_background_appearance = self.overlay_background_appearance.take()
            .or_else(|| component.overlay_background_appearance.clone());
    }
}

/// Validate the playback settings of a patch, which `ops.rs` applies. An unknown value would keep the file from being saved.
pub(crate) fn check_settings(doc: &ParsedFigDocument, node_id: &str, patch: &NodePatch) -> AppResult<()> {
    let overlay = patch.overlay_position_type.is_some() || patch.overlay_background_interaction.is_some()
        || patch.overlay_background_appearance.is_some();
    if !overlay && patch.scroll_direction.is_none() && patch.scroll_behavior.is_none() {
        return Ok(());
    }
    let background = patch.overlay_background_appearance.as_ref().and_then(|appearance| appearance.background_type.as_deref());
    let known = [
        (patch.scroll_direction.as_deref(), &["NONE", "HORIZONTAL", "VERTICAL", "BOTH"][..]),
        (patch.scroll_behavior.as_deref(), &["SCROLLS", "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME", "STICKY_SCROLLS"]),
        (patch.overlay_position_type.as_deref(), &[
            "CENTER", "TOP_LEFT", "TOP_CENTER", "TOP_RIGHT", "BOTTOM_LEFT", "BOTTOM_CENTER", "BOTTOM_RIGHT", "MANUAL",
        ]),
        (patch.overlay_background_interaction.as_deref(), &["NONE", "CLOSE_ON_CLICK_OUTSIDE"]),
        (background, &["NONE", "SOLID_COLOR"]),
    ].iter().all(|(value, values)| value.is_none_or(|value| values.contains(&value)));
    let kind = find_node(doc, node_id).map(|node| node.node_type.as_str()).unwrap_or_default();
    Err(AppError::InvalidInput(if !known {
        "Escolha uma das opções de rolagem ou de overlay."
    } else if kind == "CANVAS" || patch.scroll_direction.is_some() && !matches!(kind, "FRAME" | "SYMBOL" | "INSTANCE") {
        "Só um frame pode rolar o próprio conteúdo."
    } else if overlay && !screens(doc).iter().any(|screen| screen.id == node_id) {
        "Só uma tela pode abrir como overlay."
    } else {
        return Ok(());
    }.into()))
}

pub(crate) const SWAP_STATE: &str = "SWAP_STATE";
const EDITABLE: [&str; 7] = ["NAVIGATE", "BACK", SWAP_STATE, "OVERLAY", "SWAP", "CLOSE", "SCROLL_TO"];
/// Links that change variables, choose between branches or run more than one action.
const STATEFUL: [&str; 4] = ["SET_VARIABLE", "SET_VARIABLE_MODE", "CONDITIONAL", "MULTIPLE"];
/// Actions in each list and conditions inside each other, the same limits of `executeActions` in `prototypeState.ts`.
const MAX_ACTIONS: usize = 128;
const MAX_CONDITIONS: usize = 16;
/// Triggers that end with the gesture, so they can only show another variant for a moment.
const TEMPORARY: [&str; 2] = ["ON_HOVER", "ON_PRESS"];
const TRIGGERS: [&str; 6] = ["ON_CLICK", "DRAG", "MOUSE_ENTER", "MOUSE_LEAVE", "MOUSE_DOWN", "MOUSE_UP"];
const TIMEOUT: &str = "AFTER_TIMEOUT";
const KEY_DOWN: &str = "ON_KEY_DOWN";

fn guid_to_string(value: &Value) -> Option<String> {
    let session = value["sessionID"].as_u64()?;
    // Figma stores "no destination" as an invalid GUID with every bit set.
    (session != u64::from(u32::MAX)).then(|| Some(format!("{session}:{}", value["localID"].as_u64()?)))?
}

/// Kiwi keeps an ID alone or inside `guid`.
fn id_of(value: &Value) -> Option<String> {
    guid_to_string(value.get("guid").unwrap_or(value))
}

fn guid_from_string(id: &str) -> Option<Value> {
    let (session, local) = id.split_once(':')?;
    Some(json!({ "sessionID": session.parse::<u64>().ok()?, "localID": local.parse::<u64>().ok()? }))
}

pub fn read_links(change: &Value) -> Vec<PrototypeLink> {
    match change[KEY].as_array() {
        Some(items) => items.iter().filter(|item| item["isDeleted"] != true).map(read_link).collect(),
        None => read_legacy(change, &Value::Null).into_iter().collect(),
    }
}

/// Fields of the older link, by the part of an interaction that has them now.
const LEGACY_EVENT: [&str; 4] = ["interactionType", "interactionMaintained", "interactionDuration", "transitionTimeout"];
const LEGACY_ACTION: [&str; 10] = [
    "connectionType", "navigationType", "transitionNodeID", "connectionURL", "transitionType", "transitionDuration",
    "transitionShouldSmartAnimate", "easingType", "transitionPreserveScroll", "overlayRelativePosition",
];
/// Replaced by `navigationType`, so an interaction has no place for it.
const LEGACY_OVERLAY: &str = "destinationIsOverlay";

fn legacy_keys() -> impl Iterator<Item = &'static str> {
    LEGACY_EVENT.into_iter().chain(LEGACY_ACTION).chain([LEGACY_OVERLAY])
}

pub(super) fn is_link_field(key: &str) -> bool {
    key == KEY || legacy_keys().any(|legacy| legacy == key)
}

fn link_fields(fields: &Map<String, Value>) -> Value {
    fields.iter().filter(|(key, _)| is_link_field(key)).map(|(key, value)| (key.clone(), value.clone())).collect::<Map<_, _>>().into()
}

pub(super) fn has_legacy(fields: &Value) -> bool {
    legacy_keys().any(|key| fields.get(key).is_some())
}

pub(super) fn has_links(edit: &Value) -> bool {
    edit.get(KEY).is_some() || has_legacy(edit)
}

/// Whether an override can no longer be read over its component: it completes a link that left, or it is in the
/// older fields, which stop counting when the component moves to the current format.
pub(super) fn loses_component(edit: &Value, component: &[PrototypeLink]) -> bool {
    match edit.get(KEY).and_then(Value::as_array) {
        Some(items) => items.iter().filter(|item| item["isDeleted"] != true && item["id"].is_object())
            .any(|item| component.iter().all(|link| link.source["id"] != item["id"])),
        None => has_legacy(edit),
    }
}

/// The older link in the shape of an interaction. `base` completes an override with the component.
fn read_legacy(change: &Value, base: &Value) -> Option<PrototypeLink> {
    let pick = |keys: &[&str]| -> Map<String, Value> {
        keys.iter().filter_map(|key| Some((key.to_string(), change.get(key)?.clone()))).collect()
    };
    let mut action = pick(&LEGACY_ACTION);
    if let Some(overlay) = change[LEGACY_OVERLAY].as_bool().filter(|_| !action.contains_key("navigationType")) {
        action.insert("navigationType".into(), json!(if overlay { "OVERLAY" } else { "NAVIGATE" }));
    }
    let mut source = merge(base, &json!({ "event": pick(&LEGACY_EVENT), "actions": [action] }));
    let action = source["actions"][0].as_object_mut()?;
    let target = action.get("transitionNodeID").and_then(guid_to_string);
    let connection = action.get("connectionType").and_then(Value::as_str).or(target.is_some().then_some("INTERNAL_NODE"))?;
    match connection {
        "NONE" => return None,
        "INTERNAL_NODE" => {
            target?;
            action.insert("connectionType".into(), json!("INTERNAL_NODE"));
            action.entry("navigationType").or_insert(json!("NAVIGATE"));
        }
        _ => {}
    }
    Some(read_link(&source))
}

/// The older fields of a layer whose only link was read from them and not edited.
fn legacy_fields(links: &[PrototypeLink]) -> Option<Map<String, Value>> {
    let [link] = links else { return None };
    let [action] = link.source["actions"].as_array()?.as_slice() else { return None };
    let (event, action) = (link.source["event"].as_object()?, action.as_object()?);
    if !link.id.is_empty() || !event.keys().all(|key| LEGACY_EVENT.contains(&key.as_str()))
        || !action.keys().all(|key| LEGACY_ACTION.contains(&key.as_str())) {
        return None;
    }
    let mut fields: Map<String, Value> = event.iter().chain(action).map(|(key, value)| (key.clone(), value.clone())).collect();
    if action.get("navigationType") == Some(&json!("OVERLAY")) {
        fields.insert(LEGACY_OVERLAY.into(), json!(true));
    }
    Some(fields)
}

/// Clear the older fields, which hold no second version of an edited link. Returns whether `links`
/// still belong there. An override also turns off what only the link of the `component` sets.
fn write_legacy(fields: &mut Map<String, Value>, links: &[PrototypeLink], component: &[PrototypeLink]) -> bool {
    legacy_keys().for_each(|key| { fields.remove(key); });
    let Some(mut legacy) = legacy_fields(links) else { return false };
    for (key, value) in legacy_fields(component).into_iter().flatten() {
        if key == "transitionNodeID" {
            legacy.entry(key).or_insert_with(nowhere);
        } else if let Some(missing) = when_missing(&key, &value) {
            legacy.entry(key).or_insert(missing);
        }
    }
    fields.remove(KEY);
    fields.extend(legacy);
    true
}

fn nowhere() -> Value {
    json!({ "sessionID": u32::MAX, "localID": u32::MAX })
}

/// Say in the older fields that there is no link.
fn write_no_legacy(fields: &mut Map<String, Value>, schema: &KiwiSchema) {
    fields.insert("transitionNodeID".into(), nowhere());
    if schema_enum_supports(schema, "ConnectionType", "NONE") {
        fields.insert("connectionType".into(), json!("NONE"));
    }
}

/// Say on an instance that it has none of the links of its component.
pub(super) fn write_no_links(instance: &mut Map<String, Value>, schema: &KiwiSchema) {
    if !supports(schema, KEY) {
        write_no_legacy(instance, schema);
    } else if !instance.contains_key(KEY) {
        instance.insert(KEY.into(), json!([]));
    }
}

/// The settings that an instance saved with its previous component are not the ones it has now.
pub(super) fn replace_component_settings(change: &mut Map<String, Value>, node: &FigNode, schema: &KiwiSchema) {
    let settings = json!(node.playback);
    for key in ["scrollDirection", "scrollOffset", "overlayPositionType", "overlayBackgroundInteraction", "overlayBackgroundAppearance"] {
        match settings.get(key).filter(|_| supports(schema, key)) {
            Some(value) => change.insert(key.into(), value.clone()),
            None => change.remove(key),
        };
    }
}

fn supports(schema: &KiwiSchema, field: &str) -> bool {
    schema_message_has_field(schema, "NodeChange", field)
}

/// Whether the schema has every field and value of `value`. Writing an unknown enum value would fail.
fn holds(schema: &KiwiSchema, definition: usize, value: &Value) -> bool {
    let definition = &schema.definitions[definition];
    let nested = |type_id: i32, value: &Value| usize::try_from(type_id).map_or(true, |id| holds(schema, id, value));
    match value {
        Value::Object(fields) => fields.iter().all(|(key, value)| {
            definition.fields.iter().find(|field| &field.name == key).is_some_and(|field| match value {
                Value::Array(items) => items.iter().all(|item| nested(field.type_id, item)),
                _ => nested(field.type_id, value),
            })
        }),
        Value::String(name) => definition.kind != DefKind::Enum || definition.fields.iter().any(|variant| &variant.name == name),
        _ => true,
    }
}

fn holds_setting(schema: &KiwiSchema, key: &str, value: &Value) -> bool {
    schema.find_definition_index("NodeChange").is_some_and(|definition| holds(schema, definition, &json!({ key: value })))
}

/// Whether saving with this schema leaves playback settings or options of the links out.
pub(crate) fn leaves_options_out(doc: &ParsedFigDocument, schema: &KiwiSchema) -> bool {
    fn any(node: &FigNode, schema: &KiwiSchema, interaction: Option<usize>) -> bool {
        // The other settings are never saved.
        let settings = PlaybackSettings { presentation: None, variable_bindings: BTreeMap::new(), ..node.playback.clone() };
        json!(settings).as_object().into_iter().flatten().any(|(key, value)| !holds_setting(schema, key, value))
            || interaction.is_some_and(|definition| node.interactions.iter().any(|link| !holds(schema, definition, &link.source)))
            || node.children.iter().any(|child| any(child, schema, interaction))
    }
    let interaction = schema.find_definition_index("PrototypeInteraction").filter(|_| supports(schema, KEY));
    doc.pages.iter().any(|page| any(page, schema, interaction))
}

/// `links` as the older fields of this schema can hold them. `None` when they do not fit.
fn to_legacy(links: &[PrototypeLink], schema: &KiwiSchema) -> Option<Vec<PrototypeLink>> {
    let links: Vec<_> = own(links).into_iter().map(|link| {
        let mut source = link_value(&link);
        source.as_object_mut().expect("an interaction is an object").remove("id");
        PrototypeLink { id: String::new(), source, ..link }
    }).collect();
    let fields = schema.definitions.iter().find(|d| d.name == "NodeChange").map(|d| d.fields.as_slice()).unwrap_or_default();
    let fits = |(key, value): (&String, &Value)| match fields.iter().find(|f| &f.name == key) {
        Some(field) => {
            let kind = usize::try_from(field.type_id).ok().and_then(|id| schema.definitions.get(id));
            // A number is a value of the file that its own schema does not name.
            value.is_number() || kind.is_none_or(|d| d.kind != DefKind::Enum || d.fields.iter().any(|variant| *value == variant.name))
        }
        // What the other fields already say in a schema from before these ones.
        None => match key.as_str() {
            "connectionType" => value == "INTERNAL_NODE",
            "navigationType" => value == "NAVIGATE" || value == "OVERLAY" && supports(schema, LEGACY_OVERLAY),
            key => key == LEGACY_OVERLAY,
        },
    };
    (links.is_empty() || legacy_fields(&links).is_some_and(|legacy| legacy.iter().all(fits))).then_some(links)
}

/// `links` as this schema can hold them. `None` leaves the saved ones as they are.
fn savable(links: &[PrototypeLink], schema: &KiwiSchema) -> Option<Vec<PrototypeLink>> {
    if !supports(schema, KEY) {
        return to_legacy(links, schema);
    }
    // A list of actions only makes sense whole. In the others, a value that the schema does not know would keep the file from being saved.
    let known = |link: &PrototypeLink| if STATEFUL.contains(&link.action.as_str()) {
        let mut source = link.source.clone();
        // It is newer than the lists. Without it, Figma follows the older rule.
        source.as_object_mut().map(|fields| fields.remove(STATE_RULE));
        schema.find_definition_index("PrototypeInteraction").is_some_and(|definition| holds(schema, definition, &source))
    } else {
        encode_message(schema, "PrototypeInteraction", &link_value(link)).is_ok()
    };
    links.iter().all(known).then(|| own(links))
}

/// Whether the file can keep `links`. Without interactions in its schema, it has one link per layer.
pub(super) fn fits(links: &[PrototypeLink], schema: &KiwiSchema) -> bool {
    savable(links, schema).is_some()
}

/// Whether saving with this schema leaves links of the document out.
pub(crate) fn leaves_links_out(doc: &ParsedFigDocument, schema: &KiwiSchema) -> bool {
    fn any(node: &FigNode, schema: &KiwiSchema) -> bool {
        !fits(&node.interactions, schema) || node.children.iter().any(|child| any(child, schema))
    }
    !supports(schema, KEY) && doc.pages.iter().any(|page| any(page, schema))
}

/// An older link takes the ID of the one it replaces when the `component` is in the current format,
/// where only links with the same ID replace each other.
pub(super) fn adopt(links: &[PrototypeLink], component: &[PrototypeLink]) -> Vec<PrototypeLink> {
    let mut links = links.to_vec();
    if let ([link], Some(replaced)) = (links.as_mut_slice(), component.first().filter(|link| !link.id.is_empty())) {
        if link.id.is_empty() && link.source.is_object() {
            link.id.clone_from(&replaced.id);
            link.source["id"] = guid_from_string(&link.id).unwrap_or_default();
        }
    }
    links
}

/// Playback can choose any branch. Keep all reachable variants available without evaluating
/// variables here. Direct links may have been edited since their original Kiwi action was read.
pub(crate) fn visit_swap_targets(link: &PrototypeLink, visit: &mut impl FnMut(&str)) {
    fn actions(source: &Value, depth: usize, visit: &mut impl FnMut(&str)) {
        let Some(items) = source["actions"].as_array().filter(|items| items.len() <= MAX_ACTIONS) else { return };
        for action in items {
            match action["connectionType"].as_str() {
                Some("INTERNAL_NODE") if action["navigationType"] == SWAP_STATE => {
                    let target = &action["transitionNodeID"];
                    if let Some(id) = guid_to_string(target.get("guid").unwrap_or(target)) {
                        visit(&id);
                    }
                }
                Some("CONDITIONAL") if depth < MAX_CONDITIONS => {
                    if let Some(branches) = action["conditionalActions"].as_array().filter(|b| b.len() <= MAX_ACTIONS) {
                        for branch in branches {
                            actions(branch, depth + 1, visit);
                        }
                    }
                }
                _ => {}
            }
        }
    }
    match link.action.as_str() {
        SWAP_STATE => {
            if let Some(id) = &link.destination_id {
                visit(id);
            }
        }
        "MULTIPLE" | "CONDITIONAL" => actions(&link.source, 0, visit),
        _ => {}
    }
}

/// Keys of a keyboard link. Codes that make no sense discard the list, or the rest would be another shortcut.
fn read_key_codes(event: &Value) -> Vec<u32> {
    let key = &event["keyTrigger"];
    if event["interactionType"] != KEY_DOWN || key["triggerDevice"].as_str().is_some_and(|device| device != "KEYBOARD") {
        return Vec::new();
    }
    let codes = key["keyCodes"].as_array().into_iter().flatten();
    codes.map(|code| code.as_u64()?.try_into().ok()).collect::<Option<_>>().unwrap_or_default()
}

fn read_link(source: &Value) -> PrototypeLink {
    let actions = source["actions"].as_array().map(Vec::as_slice).unwrap_or_default();
    let action = actions.first().unwrap_or(&Value::Null);
    let destination = guid_to_string(&action["transitionNodeID"]);
    let kind = match (actions.len(), action["connectionType"].as_str()) {
        (0, _) => "NONE",
        (1, Some("INTERNAL_NODE")) => action["navigationType"].as_str().unwrap_or("NAVIGATE"),
        (1, None) if destination.is_some() => action["navigationType"].as_str().unwrap_or("NAVIGATE"),
        (1, connection) => connection.unwrap_or("NONE"),
        _ => "MULTIPLE",
    };
    let text = |value: &Value, fallback: &str| value.as_str().unwrap_or(fallback).to_owned();
    PrototypeLink {
        id: guid_to_string(&source["id"]).unwrap_or_default(),
        timeout_ms: source["event"]["transitionTimeout"].as_f64()
            .filter(|_| source["event"]["interactionType"] == TIMEOUT)
            .map(|seconds| (seconds * 1000.0).round()),
        key_codes: read_key_codes(&source["event"]),
        trigger: text(&source["event"]["interactionType"], "ON_CLICK"),
        action: kind.to_owned(),
        destination_id: destination,
        transition: text(&action["transitionType"], "INSTANT_TRANSITION"),
        // Kiwi stores f32 seconds. Rounding hides the noise of the conversion.
        duration_ms: (action["transitionDuration"].as_f64().unwrap_or(0.3) * 1000.0).round(),
        easing: text(&action["easingType"], "OUT_CUBIC"),
        inherited: false,
        source: source.clone(),
    }
}

pub fn read_flow(change: &Value) -> Option<FlowStart> {
    let start = change["prototypeStartingPoint"].as_object()?;
    let text = |key: &str| start.get(key).and_then(Value::as_str).unwrap_or_default().to_owned();
    Some(FlowStart { name: text("name"), description: text("description"), position: text("position") })
}

/// Largest side of a device, the same limit of the images that the CLI exports.
const MAX_DEVICE: f64 = 16_384.0;

/// Presentation settings of a page. Each one is read alone, so a bad value does not hide the others.
pub fn read_presentation(change: &Value) -> Option<Box<Presentation>> {
    if change["type"] != "CANVAS" {
        return None;
    }
    let saved = &change["prototypeDevice"];
    let text = |key: &str| saved[key].as_str().filter(|text| !text.is_empty()).map(str::to_owned);
    let side = |axis: &str| saved["size"][axis].as_f64().filter(|side| (1.0..=MAX_DEVICE).contains(side));
    let device = text("type").filter(|kind| kind != "NONE").zip(side("x").zip(side("y"))).map(|(kind, (width, height))| {
        PresentationDevice { kind, preset: text("presetIdentifier"), width, height, rotation: text("rotation") }
    });
    let background = RgbaColor::deserialize(&change["prototypeBackgroundColor"]).ok();
    let start_screen_id = guid_to_string(&change["prototypeStartNodeID"]);
    (device.is_some() || background.is_some() || start_screen_id.is_some())
        .then(|| Box::new(Presentation { device, background, start_screen_id }))
}

/// Copies of a component's links, marked so that saving leaves them in the component.
pub(crate) fn inherit(links: &[PrototypeLink]) -> Vec<PrototypeLink> {
    links.iter().cloned().map(|link| PrototypeLink { inherited: true, ..link }).collect()
}

pub(crate) fn set_inherited(node: &mut FigNode, inherited: bool) {
    for link in &mut node.interactions {
        link.inherited = inherited;
    }
    for child in &mut node.children {
        set_inherited(child, inherited);
    }
}

const KEY: &str = "prototypeInteractions";
/// Which rule a link follows for the scroll and the variants of the screens. `keepsState` in `src/lib/prototype.ts` reads it.
const STATE_RULE: &str = "stateManagementVersion";

fn own(links: &[PrototypeLink]) -> Vec<PrototypeLink> {
    links.iter().cloned().map(|link| PrototypeLink { inherited: false, ..link }).collect()
}

fn merge(base: &Value, change: &Value) -> Value {
    match (base, change) {
        (Value::Object(base), Value::Object(change)) => {
            let mut out = base.clone();
            for (key, value) in change {
                let merged = match (key.as_str(), base.get(key), value) {
                    ("actions", Some(Value::Array(old)), Value::Array(new)) => Value::Array(
                        new.iter().enumerate().map(|(i, item)| merge(old.get(i).unwrap_or(&Value::Null), item)).collect(),
                    ),
                    (_, Some(old), _) => merge(old, value),
                    _ => value.clone(),
                };
                out.insert(key.clone(), merged);
            }
            Value::Object(out)
        }
        _ => change.clone(),
    }
}

/// What an action does and the ID it does it to, when it has one.
fn aim(action: &Value) -> (&str, Option<String>) {
    match action["connectionType"].as_str() {
        None | Some("INTERNAL_NODE") => (action["navigationType"].as_str().unwrap_or("NAVIGATE"), id_of(&action["transitionNodeID"])),
        Some("SET_VARIABLE") => ("SET_VARIABLE", id_of(&action["targetVariable"]["id"]).or_else(|| id_of(&action["targetVariableID"]))),
        Some("SET_VARIABLE_MODE") => ("SET_VARIABLE_MODE", id_of(&action["targetVariableSetID"])),
        Some(other) => (other, None),
    }
}

/// Whether an action of an override is another one, and not a change in the action of the component in its place.
fn is_another(old: &Value, new: &Value) -> bool {
    let says = |key: &str| new.get(key).is_some();
    if !says("connectionType") && !says("navigationType") && (!says("transitionNodeID") || !old["transitionNodeID"].is_null()) {
        return false;
    }
    let ((was, from), (now, to)) = (aim(old), aim(new));
    // An entry with only the type of a navigation leaves the destination to the component.
    let whole = to.is_some() || new["connectionType"].as_str().is_some_and(|kind| kind != "INTERNAL_NODE");
    whole && was != now || to.is_some() && from != to
}

/// The part of a link that an override entry leaves to the component. Each field comes whole from one of them,
/// because playback would read what is left of an old value before the new one.
fn left_to_component(link: &Value, edit: &Value) -> Value {
    let mut link = link.clone();
    let actions = link.get_mut("actions").and_then(Value::as_array_mut).into_iter().flatten();
    for (old, new) in actions.zip(edit["actions"].as_array().into_iter().flatten()) {
        if is_another(old, new) {
            *old = Value::Null;
        }
        let Some(old) = old.as_object_mut() else { continue };
        let says = |key: &str| new.get(key).is_some();
        old.retain(|key, _| !says(key));
        // The same data in the current field and in the older one.
        for (field, older) in [("targetVariable", "targetVariableID"), ("targetVariableData", "targetVariableValue")] {
            if says(field) || says(older) {
                old.remove(field);
                old.remove(older);
            }
        }
        // An entry with only the branches still needs the conditions that older files keep beside them.
        if says("conditionalActions") && says("connectionType") {
            old.remove("conditions");
        }
    }
    link
}

/// What `read_link` and playback understand when an action does not have a field that the component has.
fn when_missing(key: &str, component: &Value) -> Option<Value> {
    Some(match key {
        "transitionType" => json!("INSTANT_TRANSITION"),
        "transitionDuration" => json!(0.3),
        "easingType" => json!("OUT_CUBIC"),
        "overlayRelativePosition" | "extraScrollOffset" => json!({ "x": 0.0, "y": 0.0 }),
        _ if component == true => json!(false),
        _ => return None,
    })
}

/// An entry is read over the component, so say what its actions do not have and the component does.
fn turn_off_the_rest(item: &mut Value, component: &Value) {
    let rest = left_to_component(component, item);
    let actions = item["actions"].as_array_mut().into_iter().flatten();
    for (action, old) in actions.zip(rest["actions"].as_array().into_iter().flatten()) {
        for (key, value) in old.as_object().into_iter().flatten() {
            if let Some(missing) = when_missing(key, value) {
                action[key] = missing;
            }
        }
    }
}

/// Whether an override changes the links. Its older fields only count over an older component.
pub(super) fn changes_links(component: &[PrototypeLink], edit: &Value) -> bool {
    edit.get(KEY).is_some() || component.iter().all(|link| link.id.is_empty()) && has_legacy(edit)
}

/// Links of an override, completed with the fields it leaves to the component.
pub(super) fn resolve(component: &[PrototypeLink], edit: &Value) -> Vec<PrototypeLink> {
    if edit.get(KEY).is_none() {
        let base = component.first().map_or(&Value::Null, |link| &link.source);
        return read_legacy(edit, base).into_iter().collect();
    }
    edit[KEY].as_array().into_iter().flatten().filter(|item| item["isDeleted"] != true).map(|item| {
        let base = component.iter().find(|link| link.source["id"] == item["id"]);
        read_link(&base.map_or_else(|| item.clone(), |link| merge(&left_to_component(&link.source, item), item)))
    }).collect()
}

/// Key of a component or of one of its layers in the override paths of an instance.
fn override_key(change: &Value) -> &Value {
    change.get("overrideKey").unwrap_or(&change["guid"])
}

fn root_override<'a>(instance: &'a Value, component: &Value) -> &'a Value {
    let edits = instance["symbolData"]["symbolOverrides"].as_array();
    let key = override_key(component);
    edits.into_iter().flatten()
        .find(|edit| edit["guidPath"]["guids"].as_array().is_some_and(|path| path.len() == 1 && &path[0] == key))
        .unwrap_or(&Value::Null)
}

pub(super) fn read_instance_links(instance: &Value, component: &Value) -> Vec<PrototypeLink> {
    let base = read_links(component);
    let edit = root_override(instance, component);
    if !changes_links(&base, edit) {
        // The list on the instance is only a copy, and it may be older than the component. An older
        // link cannot be a copy when the component never had one.
        let alone = base.is_empty() && component.get(KEY).is_none() && instance.get(KEY).is_none();
        return if alone { read_links(instance) } else { inherit(&base) };
    }
    if instance.get(KEY).is_some() { read_links(instance) } else { resolve(&base, edit) }
}

/// Bring the links of a layer into its override, leaving it alone when they already match.
pub(super) fn write_override(edit: &mut Map<String, Value>, component: &[PrototypeLink], links: &[PrototypeLink], schema: &KiwiSchema) {
    let lists = supports(schema, KEY);
    let base = savable(component, schema).unwrap_or_default();
    let follows = !links.is_empty() && links.iter().all(|link| link.inherited);
    // Links that do not fit leave the saved ones as they are.
    let Some(next) = (if follows { Some(base.clone()) } else { savable(links, schema) }) else { return };
    let entry = link_fields(edit);
    let current = if changes_links(&base, &entry) { resolve(&base, &entry) } else { base.clone() };
    // Figma does not keep the same order in both places.
    let same = |a: &[PrototypeLink], b: &[PrototypeLink]| a.len() == b.len() && a.iter().all(|link| b.contains(link));
    if same(&current, &next) {
        return;
    }
    let follows = same(&next, &base);
    // The older fields say nothing over a component that already has a list.
    let older = !follows && base.iter().all(|link| link.id.is_empty());
    if write_legacy(edit, if older { &next } else { &[] }, &base) {
        return;
    }
    if follows {
        edit.remove(KEY);
        return;
    }
    if !lists {
        write_no_legacy(edit, schema);
        return;
    }
    let mut items: Vec<Value> = next.iter().map(link_value).collect();
    for item in &mut items {
        if let Some(link) = base.iter().find(|link| link.source["id"] == item["id"]) {
            turn_off_the_rest(item, &link.source);
        }
    }
    let deleted = entry[KEY].as_array().into_iter().flatten().filter(|item| item["isDeleted"] == true).cloned();
    // An older link has no ID to turn off. The list alone already replaces it.
    let disabled = base.iter().filter(|link| !link.id.is_empty()).map(link_value).map(|mut item| {
        item["isDeleted"] = json!(true);
        item
    });
    for item in deleted.chain(disabled) {
        if !items.iter().any(|kept| kept["id"] == item["id"]) {
            items.push(item);
        }
    }
    edit.insert(KEY.into(), Value::Array(items));
}

/// Repeat the own links of each instance in the override of its component root, which is where
/// Figma resolves them from. Include only instances with their current links already written.
pub(super) fn sync_root_overrides(changes: &mut [Value], schema: &KiwiSchema, includes: impl Fn(&str) -> bool) {
    let components: HashMap<String, (Value, Vec<PrototypeLink>)> = changes.iter().filter(|c| c["type"] == "SYMBOL")
        .filter_map(|c| Some((guid_to_string(&c["guid"])?, (json!({ "guid": override_key(c) }), read_links(c))))).collect();
    for change in changes.iter_mut().filter(|c| c["type"] == "INSTANCE") {
        if !guid_to_string(&change["guid"]).is_some_and(|id| includes(&id)) {
            continue;
        }
        let Some((component, base)) = guid_to_string(&change["symbolData"]["symbolID"]).and_then(|id| components.get(&id)) else {
            continue;
        };
        let edit = root_override(change, component);
        let links = if change.get(KEY).is_some() || has_legacy(change) && (has_legacy(edit) || !base.is_empty()) {
            read_links(change)
        } else if has_legacy(edit) || edit.get(KEY).is_some() {
            // Every edit repeats the links on the instance, so without them it has no link.
            Vec::new()
        } else {
            inherit(base)
        };
        let mut edit = edit.as_object().cloned()
            .unwrap_or_else(|| Map::from_iter([("guidPath".into(), json!({ "guids": [component["guid"]] }))]));
        write_override(&mut edit, base, &links, schema);
        let data = &mut change["symbolData"];
        if !data["symbolOverrides"].is_array() {
            data["symbolOverrides"] = json!([]);
        }
        let edits = data["symbolOverrides"].as_array_mut().unwrap();
        let place = edits.iter().position(|item| item["guidPath"] == edit["guidPath"]);
        match (place, edit.len() > 1) {
            (Some(i), true) => edits[i] = Value::Object(edit),
            (Some(i), false) => {
                edits.remove(i);
            }
            (None, true) => edits.insert(0, Value::Object(edit)),
            (None, false) => {}
        }
    }
}

fn link_value(link: &PrototypeLink) -> Value {
    let mut out = if link.source.is_object() {
        link.source.clone()
    } else {
        // As the links made in Figma since May 2023, where each screen keeps its scroll and its variants.
        json!({ STATE_RULE: 1, "event": { "interactionType": link.trigger }, "actions": [{}] })
    };
    if let Some(id) = guid_from_string(&link.id) {
        out["id"] = id;
    }
    let before = read_link(&out);
    let is_new = link.source.is_null();
    if is_new || (&before.trigger, before.timeout_ms) != (&link.trigger, link.timeout_ms) {
        out["event"]["interactionType"] = json!(link.trigger);
        out["event"].as_object_mut().expect("a prototype event is an object").remove("transitionTimeout");
        if let Some(wait) = link.timeout_ms.filter(|_| link.trigger == TIMEOUT) {
            out["event"]["transitionTimeout"] = json!(wait / 1000.0);
        }
    }
    if !EDITABLE.contains(&link.action.as_str()) {
        return out;
    }
    let action = &mut out["actions"][0];
    if is_new || (&before.action, &before.destination_id) != (&link.action, &link.destination_id) {
        let fields = action.as_object_mut().expect("a prototype action is an object");
        fields.remove("transitionNodeID");
        fields.remove("navigationType");
        let destination = link.destination_id.as_deref().and_then(guid_from_string);
        if matches!(link.action.as_str(), "BACK" | "CLOSE") {
            fields.insert("connectionType".into(), json!(link.action));
        } else {
            fields.insert("connectionType".into(), json!("INTERNAL_NODE"));
            fields.insert("navigationType".into(), json!(link.action));
            if let Some(id) = destination {
                fields.insert("transitionNodeID".into(), id);
            }
        }
    }
    if is_new || before.transition != link.transition {
        action["transitionType"] = json!(link.transition);
        // This flag would override the transition the person has just chosen.
        action.as_object_mut().unwrap().remove("transitionShouldSmartAnimate");
    }
    if is_new || before.duration_ms != link.duration_ms {
        action["transitionDuration"] = json!(link.duration_ms / 1000.0);
    }
    if is_new || before.easing != link.easing {
        action["easingType"] = json!(link.easing);
        action.as_object_mut().unwrap().remove("easingFunction");
    }
    out
}

/// Bring the links and the flow of `node` into its `NodeChange`, leaving it alone when they match.
pub(super) fn write(change: &mut Map<String, Value>, node: &FigNode, schema: &KiwiSchema) {
    // An instance takes from its component what its own change does not say. `bind` compares both.
    let follows = change.get("type").is_some_and(|kind| kind == "INSTANCE")
        && node.instance_ref.as_ref().is_some_and(|link| link.resolution == "local");
    write_settings(change, follows.then_some(&node.playback), &node.playback, schema);
    write_links(change, &node.interactions, schema);
    if supports(schema, "prototypeStartingPoint") {
        let saved = change.get("prototypeStartingPoint").cloned().unwrap_or_default();
        match &node.flow_start {
            None => {
                change.remove("prototypeStartingPoint");
            }
            Some(flow) if read_flow(&json!({ "prototypeStartingPoint": saved })).as_ref() != Some(flow) => {
                change.insert("prototypeStartingPoint".into(), json!(flow));
            }
            Some(_) => {}
        }
    }
}

/// Bring the settings of a layer into its change or override, except the ones that `base` already gives it.
pub(super) fn write_settings(change: &mut Map<String, Value>, base: Option<&PlaybackSettings>, own: &PlaybackSettings, schema: &KiwiSchema) {
    let base = json!(base);
    for (key, value) in json!(own).as_object().into_iter().flatten().filter(|(key, value)| holds_setting(schema, key, value)) {
        if change.get(key).unwrap_or(&base[key]) != value {
            change.insert(key.clone(), value.clone());
        }
    }
}

/// The saved links stay when the edited ones do not fit.
pub(super) fn write_links(change: &mut Map<String, Value>, links: &[PrototypeLink], schema: &KiwiSchema) {
    let lists = supports(schema, KEY);
    let Some(own) = savable(links, schema) else { return };
    let saved = link_fields(change);
    if read_links(&saved) == own || write_legacy(change, &own, &[]) {
        return;
    }
    if !lists {
        write_no_legacy(change, schema);
        return;
    }
    let mut items: Vec<Value> = own.iter().map(link_value).collect();
    // Deleted entries are Figma's own history. The editor never shows them.
    items.extend(saved[KEY].as_array().into_iter().flatten().filter(|item| item["isDeleted"] == true).cloned());
    change.insert(KEY.into(), Value::Array(items));
}

/// Rewrite every destination inside raw interactions, including nested conditional actions.
pub(super) fn remap_value(value: &mut Value, target: &impl Fn(&str) -> Option<Value>) {
    match value {
        Value::Object(fields) => {
            for (key, field) in fields {
                if key == "transitionNodeID" {
                    if let Some(id) = guid_to_string(field).and_then(|id| target(&id)) {
                        *field = id;
                    }
                } else {
                    remap_value(field, target);
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|item| remap_value(item, target)),
        _ => {}
    }
}

/// Point the links of a copied tree to the copied layers and give each link its own ID.
/// Inherited links still belong to the component, so changing them would make them own links.
pub(crate) fn remap(node: &mut FigNode, ids: &HashMap<String, String>, next: &mut u64) {
    for link in node.interactions.iter_mut().filter(|link| !link.inherited) {
        link.id = format!("1:{next}");
        *next += 1;
        if let Some(id) = link.destination_id.as_ref().and_then(|id| ids.get(id)) {
            link.destination_id = Some(id.clone());
        }
        remap_value(&mut link.source, &|id| guid_from_string(ids.get(id)?));
        if link.source.is_object() {
            link.source["id"] = guid_from_string(&link.id).unwrap_or_default();
        }
    }
    for child in &mut node.children {
        remap(child, ids, next);
    }
}

/// Remove links to layers that were not copied. Their GUID may belong to an unrelated layer in
/// the file that receives the paste.
pub(super) fn keep_copied_destinations(changes: &mut [Value]) {
    let copied: HashSet<String> = changes.iter().filter_map(|c| guid_to_string(&c["guid"])).collect();
    fn leaves(value: &Value, copied: &HashSet<String>) -> bool {
        match value {
            Value::Object(fields) => fields.iter().any(|(key, field)| match key.as_str() {
                "transitionNodeID" => guid_to_string(field).is_some_and(|id| !copied.contains(&id)),
                _ => leaves(field, copied),
            }),
            Value::Array(items) => items.iter().any(|item| leaves(item, copied)),
            _ => false,
        }
    }
    let filter = |change: &mut Value| {
        if guid_to_string(&change["transitionNodeID"]).is_some_and(|id| !copied.contains(&id)) {
            write_legacy(change.as_object_mut().unwrap(), &[], &[]);
        }
        let Some(items) = change.get_mut("prototypeInteractions").and_then(Value::as_array_mut) else { return };
        items.retain(|item| !leaves(item, &copied));
        if items.is_empty() {
            change.as_object_mut().unwrap().remove("prototypeInteractions");
        }
    };
    for change in changes {
        filter(change);
        if let Some(edits) = change.get_mut("symbolData").and_then(|d| d.get_mut("symbolOverrides")).and_then(Value::as_array_mut) {
            edits.iter_mut().for_each(filter);
        }
    }
}

/// The variables and collections that raw Kiwi data uses. Its other IDs are of layers, links and modes.
fn references(value: &Value, out: &mut HashSet<String>) {
    const KEYS: [&str; 6] = [
        "alias", "targetVariable", "targetVariableID", "targetVariableSetID", "variableSetTargetExtensionId", "variableSetID",
    ];
    match value {
        Value::Object(fields) => {
            // The second argument is a mode, in the place of a variable.
            let of_mode = fields.get("expressionFunction").is_some_and(|name| name == "VAR_MODE_LOOKUP");
            for (key, field) in fields {
                match key.as_str() {
                    key if KEYS.contains(&key) => out.extend(id_of(field.get("id").unwrap_or(field))),
                    "expressionArguments" if of_mode => references(&field[0], out),
                    _ => references(field, out),
                }
            }
        }
        Value::Array(items) => items.iter().for_each(|item| references(item, out)),
        _ => {}
    }
}

/// Remove the variables that no copied link uses, directly or as the value of another one.
/// An action that changes the mode of a collection reaches all its variables.
pub(super) fn keep_used_variables(changes: &mut Vec<Value>) {
    let mut used = HashSet::new();
    for change in changes.iter() {
        references(&change[KEY], &mut used);
        change["symbolData"]["symbolOverrides"].as_array().into_iter().flatten().for_each(|edit| references(&edit[KEY], &mut used));
    }
    let set_of = |change: &Value| guid_to_string(&change["variableSetID"]["guid"]);
    let own: Vec<String> = changes.iter().filter(|c| c["type"] == "VARIABLE" && set_of(c).is_some_and(|set| used.contains(&set)))
        .filter_map(|c| guid_to_string(&c["guid"])).collect();
    used.extend(own);
    loop {
        let before = used.len();
        for change in changes.iter().filter(|c| c["type"] == "VARIABLE") {
            if guid_to_string(&change["guid"]).is_some_and(|id| used.contains(&id)) {
                references(change, &mut used);
            }
        }
        if used.len() == before {
            break;
        }
    }
    changes.retain(|c| c["type"] != "VARIABLE" && c["type"] != "VARIABLE_SET" || guid_to_string(&c["guid"]).is_some_and(|id| used.contains(&id)));
}

/// Whether a link of the layer, or of one inside it, uses variables.
pub(super) fn uses_variables(node: &FigNode) -> bool {
    let mut used = HashSet::new();
    node.interactions.iter().for_each(|link| references(&link.source, &mut used));
    !used.is_empty() || node.children.iter().any(uses_variables)
}

/// Top-level frames, including the ones organized in sections, in canvas order.
pub fn screens(doc: &ParsedFigDocument) -> Vec<&FigNode> {
    doc.pages.iter().flat_map(page_screens).collect()
}

fn page_screens(page: &FigNode) -> Vec<&FigNode> {
    fn collect<'a>(parent: &'a FigNode, out: &mut Vec<&'a FigNode>) {
        for node in &parent.children {
            match node.node_type.as_str() {
                "SECTION" => collect(node, out),
                "FRAME" | "SYMBOL" | "INSTANCE" => out.push(node),
                _ => {}
            }
        }
    }
    let mut out = Vec::new();
    collect(page, &mut out);
    out
}

/// Equal as data. The interface sends 1.0 back as 1.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        (Value::Array(a), Value::Array(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b)),
        (Value::Object(a), Value::Object(b)) => a.len() == b.len() && a.iter().all(|(key, a)| b.get(key).is_some_and(|b| same(a, b))),
        _ => a == b,
    }
}

/// Options that the panel edits in the Kiwi action itself. One of another type would keep the file from being saved.
fn has_valid_options(action: &Value) -> bool {
    let number = |value: &Value| value.as_f64().is_some_and(|number| (number as f32).is_finite());
    ["overlayRelativePosition", "extraScrollOffset"].iter()
        .all(|key| action.get(key).is_none_or(|point| point.is_object() && number(&point["x"]) && number(&point["y"])))
        && ["transitionPreserveScroll", "transitionResetScrollPosition"].iter()
            .all(|key| action.get(key).is_none_or(Value::is_boolean))
}

/// Every action of an interaction, in all its branches.
fn all_actions<'a>(source: &'a Value, out: &mut Vec<&'a Value>) {
    for action in source["actions"].as_array().into_iter().flatten() {
        out.push(action);
        action["conditionalActions"].as_array().into_iter().flatten().for_each(|branch| all_actions(branch, out));
    }
}

const INVALID: &str = "As opções desta ligação não são válidas.";

/// Check a list of actions from the interface. What is also in `saved` came from the file and stays as it is, an
/// action or only a part of one, even when this version does not know it.
fn check_actions(
    list: &Value, depth: usize, saved: &[&Value], schema: &KiwiSchema, reaches: &impl Fn(&str, Option<&str>) -> bool,
) -> Result<(), &'static str> {
    let items = list.as_array().ok_or(INVALID)?;
    if items.len() > MAX_ACTIONS || depth > MAX_CONDITIONS {
        return Err("Uma ligação aceita até 128 ações em cada lista e 16 condições uma dentro da outra.");
    }
    let is_saved_condition = |condition: &Value| saved.iter().any(|old| {
        let inside = old["conditionalActions"].as_array().into_iter().flatten().map(|branch| &branch["condition"]);
        inside.chain(old["conditions"].as_array().into_iter().flatten()).any(|old| same(old, condition))
    });
    for action in items.iter().filter(|action| !saved.iter().any(|old| same(old, action))) {
        let mut alone = action.clone();
        match action["connectionType"].as_str().ok_or(INVALID)? {
            "INTERNAL_NODE" => {
                let kind = action["navigationType"].as_str().unwrap_or("NAVIGATE");
                let to = &action["transitionNodeID"];
                let kept = !to.is_null() && saved.iter().any(|old| old["navigationType"] == action["navigationType"] && same(&old["transitionNodeID"], to));
                if !kept && !reaches(kind, guid_to_string(to).as_deref()) {
                    return Err(no_destination(kind));
                }
            }
            "CONDITIONAL" => {
                let branches = alone["conditionalActions"].as_array_mut().filter(|b| (1..=MAX_ACTIONS).contains(&b.len())).ok_or(INVALID)?;
                for branch in branches {
                    let branch = branch.as_object_mut().ok_or(INVALID)?;
                    check_actions(&branch.remove("actions").unwrap_or(json!([])), depth + 1, saved, schema, reaches)?;
                    if branch.get("condition").is_some_and(is_saved_condition) {
                        branch.remove("condition");
                    }
                }
            }
            "BACK" | "CLOSE" | "SET_VARIABLE" | "SET_VARIABLE_MODE" => {}
            _ => return Err(INVALID),
        }
        let fields = alone.as_object_mut().ok_or(INVALID)?;
        if let Some(beside) = fields.get_mut("conditions").and_then(Value::as_array_mut) {
            beside.retain(|condition| !is_saved_condition(condition));
        }
        fields.retain(|key, value| !saved.iter().any(|old| old.get(key).is_some_and(|old| same(old, value))));
        // What cannot be written now would keep the whole file from being saved later.
        if !has_valid_options(action) || encode_message(schema, "PrototypeAction", &alone).is_err() {
            return Err(INVALID);
        }
    }
    Ok(())
}

fn no_destination(action: &str) -> &'static str {
    match action {
        SWAP_STATE => "Escolha uma variante do mesmo componente como destino da ligação.",
        "SCROLL_TO" => "Escolha uma camada da mesma tela como destino da rolagem.",
        "CLOSE" => "Fechar overlay não aceita destino.",
        _ => "Escolha uma tela desta página como destino da ligação.",
    }
}

/// Validate and store the links and the flow of one layer. Nothing changes on error.
pub(crate) fn update(
    doc: &mut ParsedFigDocument,
    node_id: &str,
    links: Option<&[PrototypeLink]>,
    flow: Option<&FlowStart>,
) -> AppResult<()> {
    let node = find_node(doc, node_id)
        .ok_or_else(|| AppError::NotFound(format!("Node '{node_id}' not found")))?;
    let screens = screens(doc);
    let is_screen = |id: &str| screens.iter().any(|screen| screen.id == id);
    // Figma only connects screens of the same page.
    let nearby = doc.pages.iter().find(|page| find_in(page, node_id).is_some()).map(page_screens).unwrap_or_default();
    let is_target = |id: &str| nearby.iter().any(|screen| screen.id == id);
    let is_scroll_target = |id: &str| {
        !is_instance_layer(id) && nearby.iter().any(|screen| {
            screen.id != id && find_in(screen, node_id).is_some() && find_in(screen, id).is_some()
        })
    };

    let variants = variants_around(doc, node_id);
    let reaches = |action: &str, to: Option<&str>| match action {
        "NAVIGATE" | "OVERLAY" | "SWAP" => to.is_some_and(is_target),
        "SCROLL_TO" => to.is_some_and(is_scroll_target),
        SWAP_STATE => to.is_some_and(|id| variants.contains(id)),
        "CLOSE" => to.is_none(),
        "BACK" => true,
        _ => false,
    };

    let mut stored = None;
    if let Some(links) = links {
        if node.node_type == "CANVAS" {
            return Err(AppError::InvalidInput("Escolha uma camada para criar a ligação.".into()));
        }
        let mut list = links.to_vec();
        for link in &mut list {
            if let Some(old) = node.interactions.iter().find(|old| old.id == link.id && same(&old.source, &link.source)) {
                link.source.clone_from(&old.source);
            }
        }
        // A link that was already broken must not block edits to the others.
        for link in list.iter().filter(|link| !node.interactions.contains(link)) {
            // An older link has no ID, but its source tells it apart from a new one.
            let known = node.interactions.iter().find(|old| {
                old.id == link.id && (!link.id.is_empty() || old.source.is_object() && old.source == link.source)
            });
            let editable = EDITABLE.contains(&link.action.as_str());
            let same_target = known.is_some_and(|old| {
                (&old.action, &old.destination_id) == (&link.action, &link.destination_id) && (editable || old.source == link.source)
            });
            let actions = link.source["actions"].as_array().map(Vec::as_slice).unwrap_or_default();
            if !(link.source.is_null() || link.source.is_object() && (link.source["event"].is_null() || link.source["event"].is_object())) {
                return Err(AppError::InvalidInput(INVALID.into()));
            } else if !same_target && !editable {
                let mut saved = Vec::new();
                node.interactions.iter().for_each(|old| all_actions(&old.source, &mut saved));
                let schema = crate::figma::sample::build_figma_compatible_schema();
                let checked = if actions.is_empty() { Err(INVALID) } else { check_actions(&link.source["actions"], 0, &saved, &schema, &reaches) };
                checked.map_err(|message| AppError::InvalidInput(message.into()))?;
            } else if !same_target && !reaches(&link.action, link.destination_id.as_deref()) {
                return Err(AppError::InvalidInput(no_destination(&link.action).into()));
            } else if editable && (actions.len() > 1 || !actions.iter().all(|action| action.is_object() && has_valid_options(action))) {
                return Err(AppError::InvalidInput(INVALID.into()));
            }
            let trigger = link.trigger.as_str();
            let valid = known.is_some_and(|old| old.trigger == link.trigger && (old.action == link.action || !TEMPORARY.contains(&trigger)))
                || TRIGGERS.contains(&trigger)
                || (TEMPORARY.contains(&trigger) && link.action == SWAP_STATE)
                || (trigger == TIMEOUT && (is_screen(node_id) || node.node_type == "SYMBOL"));
            if !valid {
                return Err(AppError::InvalidInput("Este gatilho não pode ser usado nesta camada ou com esta ação.".into()));
            }
        }
        let mut next = crate::editor::ops::next_local_counter_pub(doc);
        for link in &mut list {
            if link.id.is_empty() {
                link.id = format!("1:{next}");
                next += 1;
            } else if node.interactions.contains(link) {
                continue;
            }
            link.duration_ms = link.duration_ms.clamp(0.0, 10_000.0).round();
            link.timeout_ms = link.timeout_ms.filter(|_| link.trigger == TIMEOUT).map(|wait| wait.clamp(0.0, 60_000.0).round());
            // The player and the panel read the other options from the interaction, so it has to follow the edit.
            *link = PrototypeLink { inherited: link.inherited, ..read_link(&link_value(link)) };
        }
        if list.is_empty() {
            list = component_links(doc, node);
        } else if !list.iter().all(|link| link.inherited) {
            // In Figma, the first own link replaces the whole list of the component.
            list.iter_mut().for_each(|link| link.inherited = false);
        }
        stored = Some(list);
    }

    let mut start = None;
    if let Some(flow) = flow {
        if !is_screen(node_id) {
            return Err(AppError::InvalidInput("Um fluxo só pode começar em uma tela.".into()));
        }
        let name = flow.name.trim();
        if name.is_empty() {
            return Err(AppError::InvalidInput("Dê um nome ao fluxo.".into()));
        }
        let mut flow = FlowStart { name: name.to_owned(), ..flow.clone() };
        if flow.position.is_empty() {
            let last = screens.iter().filter_map(|s| s.flow_start.as_ref()).map(|f| f.position.as_str()).max();
            flow.position = format!("{}O", last.unwrap_or_default());
        }
        start = Some(flow);
    }

    let node = find_node_mut(doc, node_id).expect("the layer was found above");
    if let Some(links) = stored {
        node.interactions = links;
    }
    if start.is_some() {
        node.flow_start = start;
    }
    Ok(())
}

fn find_in<'a>(node: &'a FigNode, id: &str) -> Option<&'a FigNode> {
    if node.id == id { return Some(node); }
    node.children.iter().find_map(|child| find_in(child, id))
}

/// Variants of every component set that contains the layer, directly or through an instance.
fn variants_around<'a>(doc: &'a ParsedFigDocument, id: &str) -> HashSet<&'a str> {
    fn trail<'a>(node: &'a FigNode, id: &str, out: &mut Vec<&'a FigNode>) -> bool {
        out.push(node);
        if node.id == id || node.children.iter().any(|child| trail(child, id, out)) {
            return true;
        }
        out.pop();
        false
    }
    let roots = || doc.pages.iter().chain(&doc.internal_sets);
    let mut layers = Vec::new();
    let _ = roots().any(|root| trail(root, id, &mut layers));
    let components: HashSet<&str> = layers.iter().filter_map(|node| match node.node_type.as_str() {
        "SYMBOL" => Some(node.id.as_str()),
        _ => node.instance_ref.as_ref()?.symbol_id.as_deref(),
    }).collect();
    let mut found = HashSet::new();
    let mut pending: Vec<&FigNode> = roots().collect();
    while let Some(node) = pending.pop() {
        if node.is_component_set && node.children.iter().any(|child| components.contains(child.id.as_str())) {
            found.extend(node.children.iter().filter(|child| child.node_type == "SYMBOL").map(|child| child.id.as_str()));
        }
        pending.extend(&node.children);
    }
    found
}

fn component_links(doc: &ParsedFigDocument, node: &FigNode) -> Vec<PrototypeLink> {
    let id = node.instance_ref.as_ref().filter(|_| node.node_type == "INSTANCE").and_then(|r| r.symbol_id.as_deref());
    let master = id.and_then(|id| doc.pages.iter().chain(&doc.internal_sets).find_map(|root| find_in(root, id)));
    master.map(|master| inherit(&master.interactions)).unwrap_or_default()
}

#[cfg(test)]
mod tests;
