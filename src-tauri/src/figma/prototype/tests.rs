use super::*;
use crate::editor::{
    components::{detach_instance, instantiate_symbol_in_doc, switch_instance_variant},
    create_blank_document, execute_transaction,
    history::EditorHistoryStore,
    ops::{find_node_mut, EditorOp, NodePatch},
    undo_document, TransactionRequest,
};
use crate::figma::parser::{
    find_node, parse_fig_bytes_with_archive, parse_figma_clipboard, DocumentRole, RawFigArchive,
};
use crate::figma::roundtrip::{export_nodes_to_figma_clipboard, export_workspace_clipboard, serialize_document_to_fig_bytes};
use serde_json::json;
use std::collections::HashSet;

const HOME: &str = "20:100";
const PIX: &str = "20:200";

fn open(bytes: &[u8]) -> (ParsedFigDocument, RawFigArchive) {
    parse_fig_bytes_with_archive(bytes, None, "Fluxo.fig".into(), DocumentRole::Screen).unwrap()
}

fn sample() -> (ParsedFigDocument, RawFigArchive) {
    open(include_bytes!("../../../tests/fixtures/figma/laranjapay.fig"))
}

/// The third screen of the sample, brought to the page of the others so that they can link to it.
const RECEIPT: &str = "20:300";

fn on_one_page() -> (ParsedFigDocument, RawFigArchive) {
    let (mut doc, raw) = sample();
    let page = doc.pages.iter().find(|p| p.children.iter().any(|c| c.id == HOME)).unwrap().id.clone();
    apply(&mut doc, vec![EditorOp::ReparentNode { node_id: RECEIPT.into(), new_parent_id: page, index: None }]).unwrap();
    (doc, raw)
}

/// Reopen the sample after adding raw Figma fields to one node.
fn with_raw(id: &str, fields: Value) -> (ParsedFigDocument, RawFigArchive) {
    let (doc, mut raw) = sample();
    let node = raw_node(&mut raw, id);
    for (key, value) in fields.as_object().unwrap() {
        node[key] = value.clone();
    }
    open(&save(&doc, Some(&raw), &[]))
}

fn raw_node<'a>(raw: &'a mut RawFigArchive, id: &str) -> &'a mut Value {
    let (session, local) = id.split_once(':').unwrap();
    raw.raw_message["nodeChanges"].as_array_mut().unwrap().iter_mut()
        .find(|n| n["guid"]["sessionID"].to_string() == session && n["guid"]["localID"].to_string() == local)
        .unwrap()
}

fn save(doc: &ParsedFigDocument, raw: Option<&RawFigArchive>, edited: &[String]) -> Vec<u8> {
    let edited: HashSet<_> = edited.iter().cloned().collect();
    serialize_document_to_fig_bytes(doc, raw, &edited, &HashSet::new()).unwrap()
}

fn apply(doc: &mut ParsedFigDocument, ops: Vec<EditorOp>) -> AppResult<Vec<String>> {
    let request = TransactionRequest {
        doc_id: doc.id.clone(), label: "Protótipo".into(), source: "user".into(), coalesce_key: None, ops,
    };
    execute_transaction(doc, &mut EditorHistoryStore::default(), &request).map(|r| r.outcome.mutated_node_ids)
}

fn links(id: &str, links: Vec<PrototypeLink>) -> EditorOp {
    EditorOp::UpdateNode {
        node_id: id.into(), patch: NodePatch { interactions: Some(links), ..Default::default() },
    }
}

fn navigate(to: &str) -> PrototypeLink {
    PrototypeLink {
        id: String::new(), trigger: "ON_CLICK".into(), action: "NAVIGATE".into(),
        destination_id: Some(to.into()), transition: "PUSH_FROM_RIGHT".into(), duration_ms: 250.0,
        easing: "INOUT_CUBIC".into(), timeout_ms: None, key_codes: Vec::new(), inherited: false, source: Value::Null,
    }
}

fn back() -> PrototypeLink {
    PrototypeLink { action: "BACK".into(), destination_id: None, transition: "INSTANT_TRANSITION".into(), ..navigate("") }
}

fn guid(id: &str) -> Value {
    let (session, local) = id.split_once(':').unwrap();
    json!({ "sessionID": session.parse::<u64>().unwrap(), "localID": local.parse::<u64>().unwrap() })
}

fn raw_link(action: Value) -> Value {
    json!({ "prototypeInteractions": [{
        "id": guid("7:70"), "event": { "interactionType": "ON_CLICK" }, "actions": [action],
    }] })
}

fn child(doc: &ParsedFigDocument, screen: &str) -> String {
    find_node(doc, screen).unwrap().children[0].id.clone()
}

/// First instance of a component set and its main component.
fn instance(doc: &ParsedFigDocument) -> &FigNode {
    find_node(doc, "20:210").unwrap()
}

#[test]
fn editing_a_legacy_instance_writes_its_role_under_the_current_plugin_id() {
    let (doc, mut raw) = sample();
    assert_eq!(instance(&doc).node_type, "INSTANCE");
    let id = instance(&doc).id.clone();
    let entries = &mut raw_node(&mut raw, &id)["pluginData"];
    let foreign = json!({ "pluginID": "other", "key": "role", "value": "foreign" });
    entries.as_array_mut().unwrap().push(foreign.clone());

    let (_, mut saved) = open(&save(&doc, Some(&raw), &[id.clone()]));
    let entries = raw_node(&mut saved, &id)["pluginData"].as_array().unwrap();
    assert!(entries.contains(&foreign));
    let roles: Vec<_> = entries.iter().filter(|e| e["key"] == "role" && e["pluginID"] != "other").collect();
    assert_eq!(roles.len(), 1);
    assert_eq!(roles[0]["pluginID"], "braid");
    assert_eq!(roles[0]["value"], "INSTANCE");
}

#[test]
fn reads_figma_links_in_milliseconds_and_the_flow_name() {
    let (doc, _) = with_raw("20:110", raw_link(json!({
        "transitionNodeID": guid(PIX), "connectionType": "INTERNAL_NODE", "navigationType": "NAVIGATE",
        "transitionType": "DISSOLVE", "transitionDuration": 0.3, "easingType": "OUT_CUBIC",
    })));
    let link = &find_node(&doc, "20:110").unwrap().interactions[0];
    assert_eq!((link.id.as_str(), link.trigger.as_str(), link.action.as_str()), ("7:70", "ON_CLICK", "NAVIGATE"));
    assert_eq!(link.destination_id.as_deref(), Some(PIX));
    assert_eq!((link.transition.as_str(), link.duration_ms, link.easing.as_str()), ("DISSOLVE", 300.0, "OUT_CUBIC"));

    let (doc, _) = with_raw(HOME, json!({ "prototypeStartingPoint": { "name": "Pix", "description": "Envio", "position": "!" } }));
    let flow = find_node(&doc, HOME).unwrap().flow_start.clone().unwrap();
    assert_eq!((flow.name.as_str(), flow.description.as_str(), flow.position.as_str()), ("Pix", "Envio", "!"));
}

#[test]
fn scroll_and_overlay_properties_reach_playback_and_survive_copying() {
    let fields = json!({
        "scrollDirection": "BOTH", "scrollBehavior": "STICKY_SCROLLS",
        "scrollOffset": { "x": 8.0, "y": 36.0 },
        "overlayPositionType": "MANUAL", "overlayBackgroundInteraction": "CLOSE_ON_CLICK_OUTSIDE",
        "overlayBackgroundAppearance": {
            "backgroundType": "SOLID_COLOR", "backgroundColor": { "r": 0.25, "g": 0.0, "b": 1.0, "a": 0.5 }
        }
    });
    let (mut doc, raw) = with_raw(HOME, fields.clone());
    let check = |node: &FigNode| {
        let sent = json!(node.shell());
        for (key, value) in fields.as_object().unwrap() {
            assert_eq!(&sent[key], value, "{key}");
        }
    };
    check(find_node(&doc, HOME).unwrap());
    assert!(json!(find_node(&doc, PIX).unwrap()).get("overlayPositionType").is_none());
    let html = export_nodes_to_figma_clipboard(&doc, &[HOME.into()], None).unwrap().html;
    let pasted = parse_figma_clipboard(&html, None).unwrap();
    check(find_node(&pasted, HOME).unwrap());

    let mut edited = apply(&mut doc, vec![EditorOp::DuplicateNodes {
        node_ids: vec![HOME.into()], offset_x: None, offset_y: None,
    }]).unwrap();
    edited.extend(apply(&mut doc, vec![fade(HOME)]).unwrap());
    let (saved, _) = open(&save(&doc, Some(&raw), &edited));
    check(find_node(&saved, HOME).unwrap());
    check(find_node(&saved, &edited[0]).unwrap());
}

#[test]
fn overlay_and_scroll_actions_use_their_kiwi_connection_types_after_saving() {
    let (mut doc, raw) = sample();
    let target = child(&doc, HOME);
    let edited = apply(&mut doc, vec![links(HOME, vec![
        PrototypeLink { action: "OVERLAY".into(), ..navigate(PIX) },
        PrototypeLink { action: "SWAP".into(), ..navigate(PIX) },
        PrototypeLink { action: "CLOSE".into(), ..back() },
        PrototypeLink { action: "SCROLL_TO".into(), ..navigate(&target) },
    ])]).unwrap();
    let (saved, _) = open(&save(&doc, Some(&raw), &edited));
    let links = &find_node(&saved, HOME).unwrap().interactions;
    assert_eq!(links.len(), 4);
    for (index, action, to) in [(0, "OVERLAY", PIX), (1, "SWAP", PIX), (3, "SCROLL_TO", target.as_str())] {
        assert_eq!(links[index].action, action);
        assert_eq!(links[index].destination_id.as_deref(), Some(to));
        assert_eq!(links[index].source["actions"][0]["connectionType"], "INTERNAL_NODE");
    }
    let close = &links[2].source["actions"][0];
    assert_eq!(close["connectionType"], "CLOSE");
    assert!(close.get("navigationType").is_none() && close.get("transitionNodeID").is_none());
}

#[test]
fn editing_overlay_and_scroll_links_keeps_offsets_and_scroll_flags() {
    let (doc, _) = sample();
    let home = find_node(&doc, HOME).unwrap();
    let (from, to) = (&home.children[0].id, &home.children[1].id);
    let mut fields = raw_link(json!({
        "connectionType": "INTERNAL_NODE", "navigationType": "OVERLAY", "transitionNodeID": guid(PIX),
        "overlayRelativePosition": { "x": -8.0, "y": 5.0 }, "transitionPreserveScroll": true,
    }));
    fields["prototypeInteractions"].as_array_mut().unwrap().push(json!({
        "id": guid("7:71"), "event": { "interactionType": "ON_CLICK" },
        "actions": [{ "connectionType": "INTERNAL_NODE", "navigationType": "SCROLL_TO",
            "extraScrollOffset": { "x": 0.0, "y": -32.0 }, "transitionResetScrollPosition": false }],
    }));
    let (mut doc, raw) = with_raw(from, fields);
    let mut next = find_node(&doc, from).unwrap().interactions.clone();
    next[0].action = "SWAP".into();
    next[1].destination_id = Some(to.clone());
    let edited = apply(&mut doc, vec![links(from, next)]).unwrap();
    let (saved, _) = open(&save(&doc, Some(&raw), &edited));
    let links = &find_node(&saved, from).unwrap().interactions;
    assert_eq!(links[0].action, "SWAP");
    assert_eq!(links[0].source["actions"][0]["overlayRelativePosition"], json!({ "x": -8.0, "y": 5.0 }));
    assert_eq!(links[0].source["actions"][0]["transitionPreserveScroll"], true);
    assert_eq!(links[1].destination_id.as_ref(), Some(to));
    assert_eq!(links[1].source["actions"][0]["extraScrollOffset"], json!({ "x": 0.0, "y": -32.0 }));
    assert_eq!(links[1].source["actions"][0]["transitionResetScrollPosition"], false);
}

#[test]
fn deleted_figma_links_are_hidden_and_empty_destinations_are_not_ids() {
    let mut fields = raw_link(json!({ "connectionType": "BACK" }));
    fields["prototypeInteractions"][0]["isDeleted"] = json!(true);
    let (doc, _) = with_raw("20:110", fields);
    assert!(find_node(&doc, "20:110").unwrap().interactions.is_empty());
    // Figma writes the invalid GUID when no destination was chosen.
    let none = json!({ "sessionID": 4294967295u32, "localID": 4294967295u32 });
    let (doc, _) = with_raw("20:110", raw_link(json!({ "connectionType": "INTERNAL_NODE", "transitionNodeID": none })));
    assert_eq!(find_node(&doc, "20:110").unwrap().interactions[0].destination_id, None);
}

#[test]
fn new_links_and_flows_survive_saving_new_and_imported_files() {
    let (imported, raw) = sample();
    let mut blank = create_blank_document("Novo.fig".into(), DocumentRole::Screen, Some("mobile"));
    let first = blank.pages[0].children[0].id.clone();
    apply(&mut blank, vec![EditorOp::DuplicateNodes { node_ids: vec![first.clone()], offset_x: None, offset_y: None }]).unwrap();
    let second = blank.pages[0].children[1].id.clone();
    for (mut doc, raw, from, to) in [
        (imported, Some(raw), HOME.to_string(), PIX.to_string()), (blank, None, first, second),
    ] {
        let edited = apply(&mut doc, vec![
            links(&from, vec![navigate(&to)]), links(&to, vec![back()]),
            EditorOp::UpdateNode { node_id: from.clone(), patch: NodePatch {
                flow_start: Some(FlowStart { name: "Principal".into(), description: String::new(), position: String::new() }),
                ..Default::default()
            } },
        ]).unwrap();
        let (saved, _) = open(&save(&doc, raw.as_ref(), &edited));
        let start = find_node(&saved, &from).unwrap();
        let link = &start.interactions[0];
        assert!(!link.id.is_empty());
        assert_eq!((link.action.as_str(), link.destination_id.as_deref()), ("NAVIGATE", Some(to.as_str())));
        assert_eq!((link.transition.as_str(), link.duration_ms, link.easing.as_str()), ("PUSH_FROM_RIGHT", 250.0, "INOUT_CUBIC"));
        let flow = start.flow_start.as_ref().unwrap();
        assert_eq!(flow.name, "Principal");
        assert!(!flow.position.is_empty());
        assert_eq!(find_node(&saved, &to).unwrap().interactions[0].action, "BACK");
    }
}

#[test]
fn editing_a_link_keeps_the_figma_fields_the_editor_does_not_show() {
    let mut fields = raw_link(json!({
        "transitionNodeID": guid(PIX), "connectionType": "INTERNAL_NODE", "navigationType": "NAVIGATE",
        "transitionType": "DISSOLVE", "transitionDuration": 0.3, "easingType": "CUSTOM_CUBIC",
        "easingFunction": [0.1, 0.2, 0.3, 1.0], "transitionPreserveScroll": true,
    }));
    fields["prototypeInteractions"].as_array_mut().unwrap().push(json!({
        "id": guid("7:71"), "event": { "interactionType": "ON_HOVER" },
        "actions": [{ "connectionType": "INTERNAL_NODE", "navigationType": "OVERLAY", "transitionNodeID": guid(PIX) }],
    }));
    let (mut doc, raw) = with_raw("20:110", fields);
    let mut next = find_node(&doc, "20:110").unwrap().interactions.clone();
    assert_eq!(next[1].action, "OVERLAY");
    let overlay = next[1].source.clone();
    next[0].duration_ms = 600.0;
    let edited = apply(&mut doc, vec![links("20:110", next)]).unwrap();
    let (_, mut raw) = open(&save(&doc, Some(&raw), &edited));
    let saved = &raw_node(&mut raw, "20:110")["prototypeInteractions"];
    let action = &saved[0]["actions"][0];
    assert_eq!(action["transitionPreserveScroll"], true);
    assert_eq!(action["easingFunction"].as_array().unwrap().len(), 4);
    assert!((action["transitionDuration"].as_f64().unwrap() - 0.6).abs() < 1e-6);
    assert_eq!(saved[1], overlay);
}

#[test]
fn removing_every_link_and_the_flow_clears_the_saved_file() {
    let mut fields = raw_link(json!({ "connectionType": "BACK" }));
    fields["prototypeStartingPoint"] = json!({ "name": "Pix", "position": "!" });
    let (mut doc, raw) = with_raw(HOME, fields);
    let edited = apply(&mut doc, vec![EditorOp::UpdateNode { node_id: HOME.into(), patch: NodePatch {
        interactions: Some(vec![]), clear_flow_start: true, ..Default::default()
    } }]).unwrap();
    let (saved, _) = open(&save(&doc, Some(&raw), &edited));
    let home = find_node(&saved, HOME).unwrap();
    assert!(home.interactions.is_empty());
    assert_eq!(home.flow_start, None);
}

#[test]
fn duplicated_screens_link_to_each_other_with_new_ids_and_no_second_flow() {
    let (mut doc, raw) = on_one_page();
    let (a, b) = (child(&doc, HOME), child(&doc, PIX));
    let screen3 = RECEIPT;
    apply(&mut doc, vec![
        links(&a, vec![navigate(PIX)]), links(&b, vec![navigate(screen3), back()]),
        EditorOp::UpdateNode { node_id: HOME.into(), patch: NodePatch {
            flow_start: Some(FlowStart { name: "Pix".into(), description: String::new(), position: String::new() }),
            ..Default::default()
        } },
    ]).unwrap();
    let edited = apply(&mut doc, vec![EditorOp::DuplicateNodes {
        node_ids: vec![HOME.into(), PIX.into()], offset_x: None, offset_y: None,
    }]).unwrap();
    let (saved, _) = open(&save(&doc, Some(&raw), &edited));
    let (home, pix) = (find_node(&saved, &edited[0]).unwrap(), find_node(&saved, &edited[1]).unwrap());
    let first = &home.children[0].interactions[0];
    assert_eq!(first.destination_id.as_deref(), Some(edited[1].as_str()));
    assert_ne!(first.id, find_node(&doc, &a).unwrap().interactions[0].id);
    // A destination outside the copied screens stays the same.
    assert_eq!(pix.children[0].interactions[0].destination_id.as_deref(), Some(screen3));
    assert_eq!(pix.children[0].interactions[1].action, "BACK");
    assert_eq!(home.flow_start, None);
}

#[test]
fn clipboard_keeps_links_between_copied_screens_and_drops_the_others() {
    let (mut doc, raw) = on_one_page();
    let (a, b) = (child(&doc, HOME), child(&doc, PIX));
    apply(&mut doc, vec![links(&a, vec![navigate(PIX)]), links(&b, vec![navigate(RECEIPT), back()])]).unwrap();
    let html = export_nodes_to_figma_clipboard(&doc, &[HOME.into(), PIX.into()], Some(&raw)).unwrap().html;
    let pasted = parse_figma_clipboard(&html, None).unwrap();
    assert_eq!(find_node(&pasted, &a).unwrap().interactions[0].destination_id.as_deref(), Some(PIX));
    // The number could belong to an unrelated layer in the file that receives the paste.
    let kept: Vec<_> = find_node(&pasted, &b).unwrap().interactions.iter().map(|l| l.action.as_str()).collect();
    assert_eq!(kept, ["BACK"]);
}

#[test]
fn undo_restores_the_previous_links() {
    let (mut doc, _) = sample();
    let mut history = EditorHistoryStore::default();
    let request = TransactionRequest {
        doc_id: doc.id.clone(), label: "Ligar".into(), source: "user".into(), coalesce_key: None,
        ops: vec![links(HOME, vec![navigate(PIX)])],
    };
    execute_transaction(&mut doc, &mut history, &request).unwrap();
    assert_eq!(find_node(&doc, HOME).unwrap().interactions.len(), 1);
    undo_document(&mut doc, &mut history).unwrap();
    assert!(find_node(&doc, HOME).unwrap().interactions.is_empty());
}

#[test]
fn rejects_missing_destinations_nested_layers_and_unknown_actions_without_changing_the_document() {
    let (mut doc, _) = sample();
    let nested = child(&doc, PIX);
    let unknown = PrototypeLink { action: "UNKNOWN".into(), ..navigate(PIX) };
    let empty = PrototypeLink { destination_id: None, ..navigate(PIX) };
    for bad in [navigate("9:999"), navigate(&nested), unknown, empty] {
        assert!(apply(&mut doc, vec![links(HOME, vec![bad])]).is_err());
        assert!(find_node(&doc, HOME).unwrap().interactions.is_empty());
    }
    for (action, target) in [
        ("OVERLAY", nested.as_str()), ("SWAP", RECEIPT), ("CLOSE", PIX),
        ("SCROLL_TO", HOME), ("SCROLL_TO", nested.as_str()), ("SCROLL_TO", "9:999"),
    ] {
        let bad = PrototypeLink { action: action.into(), ..navigate(target) };
        assert!(apply(&mut doc, vec![links(HOME, vec![bad])]).is_err(), "{action} to {target}");
        assert!(find_node(&doc, HOME).unwrap().interactions.is_empty());
    }
    let flow = FlowStart { name: "Pix".into(), description: String::new(), position: String::new() };
    let nested_flow = EditorOp::UpdateNode { node_id: nested, patch: NodePatch { flow_start: Some(flow), ..Default::default() } };
    assert!(apply(&mut doc, vec![nested_flow]).is_err());
}

#[test]
fn scrolling_cannot_target_a_virtual_instance_layer_that_has_no_saved_guid() {
    let (mut doc, _) = native();
    let target = instance(&doc).children[0].id.clone();
    let scroll = PrototypeLink { action: "SCROLL_TO".into(), ..navigate(&target) };
    assert!(apply(&mut doc, vec![links(PIX, vec![scroll])]).is_err());
}

#[test]
fn a_link_to_a_deleted_screen_does_not_block_other_edits() {
    let (mut doc, _) = sample();
    apply(&mut doc, vec![links(HOME, vec![navigate(PIX)])]).unwrap();
    apply(&mut doc, vec![EditorOp::DeleteNodes { node_ids: vec![PIX.into()] }]).unwrap();
    let mut next = find_node(&doc, HOME).unwrap().interactions.clone();
    next.push(back());
    apply(&mut doc, vec![links(HOME, next)]).unwrap();
    assert_eq!(find_node(&doc, HOME).unwrap().interactions.len(), 2);
}

#[test]
fn instances_follow_their_component_until_they_get_their_own_links() {
    let (mut doc, _) = on_one_page();
    let symbol = {
        let mut node = find_node(&doc, "20:110").unwrap().clone();
        node.id = "50:1".into();
        node.node_type = "SYMBOL".into();
        node.interactions = vec![PrototypeLink { id: "50:9".into(), ..navigate(PIX) }];
        node.children.clear();
        node
    };
    doc.pages[0].children.push(symbol.clone());
    let source = doc.id.clone();
    let id = instantiate_symbol_in_doc(&mut doc, HOME, &symbol, &source, 0.0, 0.0).unwrap();
    assert!(find_node(&doc, &id).unwrap().interactions[0].inherited);

    let own = PrototypeLink { inherited: true, ..navigate(RECEIPT) };
    apply(&mut doc, vec![links(&id, vec![own, PrototypeLink { inherited: false, ..back() }])]).unwrap();
    assert!(find_node(&doc, &id).unwrap().interactions.iter().all(|l| !l.inherited));
    apply(&mut doc, vec![links(&id, vec![])]).unwrap();
    let restored = &find_node(&doc, &id).unwrap().interactions;
    assert_eq!((restored.len(), restored[0].inherited), (1, true));

    detach_instance(&mut doc, &id).unwrap();
    assert!(!find_node(&doc, &id).unwrap().interactions[0].inherited);
}

#[test]
fn figma_instances_inherit_and_override_links_through_a_save() {
    let (doc, raw) = sample();
    // The clipboard export turns the sample into native instances with a component set.
    let ids = [HOME.to_string(), PIX.to_string()];
    let ds = crate::figma::showcase::generate_showcase_ds_fig().unwrap();
    let (library, _) = parse_fig_bytes_with_archive(&ds, None, "DS".into(), DocumentRole::DesignSystem).unwrap();
    let html = export_workspace_clipboard(&doc, &ids, Some(&raw), &[library]).unwrap().html;
    let (doc, mut raw) = crate::figma::parser::parse_figma_clipboard_with_archive(&html, None).unwrap();
    let master = instance(&doc).instance_ref.as_ref().unwrap().symbol_id.clone().unwrap();
    raw_node(&mut raw, &master)["prototypeInteractions"] = raw_link(json!({
        "connectionType": "INTERNAL_NODE", "transitionNodeID": guid(HOME),
    }))["prototypeInteractions"].clone();
    let (mut opened, raw) = open(&save(&doc, Some(&raw), &[]));
    let link = &instance(&opened).interactions[0];
    assert_eq!((link.destination_id.as_deref(), link.inherited), (Some(HOME), true));

    // Any other edit must not freeze the inherited link on the instance.
    let id = instance(&opened).id.clone();
    let edited = apply(&mut opened, vec![EditorOp::UpdateNode {
        node_id: id.clone(), patch: NodePatch { opacity: Some(0.5), ..Default::default() },
    }]).unwrap();
    let (same, mut after) = open(&save(&opened, Some(&raw), &edited));
    assert!(instance(&same).interactions[0].inherited);
    let root = override_key(&mut after, &master);
    assert!(at(&overrides(&mut after, &id), &root).get("prototypeInteractions").is_none());

    // Own links on the instance and on one of its layers.
    let label = instance(&opened).children[0].id.clone();
    let edited = apply(&mut opened, vec![links(&id, vec![back()]), links(&label, vec![navigate(HOME)])]).unwrap();
    let (saved, _) = open(&save(&opened, Some(&raw), &edited));
    assert_eq!(instance(&saved).interactions[0].action, "BACK");
    assert!(!instance(&saved).interactions[0].inherited);
    let inner = &instance(&saved).children[0].interactions[0];
    assert_eq!((inner.destination_id.as_deref(), inner.inherited), (Some(HOME), false));
}

#[test]
fn switching_variants_keeps_the_links_of_the_instance() {
    let (app, _) = sample();
    let ds = crate::figma::showcase::generate_showcase_ds_fig().unwrap();
    let (library, _) = parse_fig_bytes_with_archive(&ds, None, "DS".into(), DocumentRole::DesignSystem).unwrap();
    let mut docs = [app, library];
    apply(&mut docs[0], vec![links("20:210", vec![navigate(HOME)])]).unwrap();
    switch_instance_variant(&mut docs, 0, "20:210", &HashMap::from([
        ("variant".into(), "Danger".into()), ("size".into(), "md".into()),
    ])).unwrap();
    assert_eq!(find_node_mut(&mut docs[0], "20:210").unwrap().interactions[0].destination_id.as_deref(), Some(HOME));
}

/// The exact operations sent by `PrototypePanel.tsx` and `App.tsx`. The interface tests simulate
/// the backend, so this is the check that both sides agree on the format.
#[test]
fn accepts_the_operations_sent_by_the_interface() {
    let (mut doc, _) = sample();
    let page = doc.pages.iter().find(|p| p.children.iter().any(|c| c.id == HOME)).unwrap().id.clone();
    let mut run = |ops: Value| {
        let request: TransactionRequest = serde_json::from_value(json!({
            "docId": doc.id, "label": "Protótipo", "source": "user", "ops": ops
        })).unwrap();
        execute_transaction(&mut doc, &mut EditorHistoryStore::default(), &request).unwrap().outcome
    };

    let created = run(json!([{ "op": "create_node", "parentId": page, "spec": {
        "nodeType": "FRAME", "name": "Tela 7", "x": 2820, "y": 0, "width": 390, "height": 700, "clipsContent": true,
        "fills": [{ "paintType": "SOLID", "visible": true, "opacity": 1, "color": { "r": 1, "g": 1, "b": 1, "a": 1 },
            "imageHash": null, "boundVariable": null }]
    } }])).primary_selected_id.unwrap();
    run(json!([{ "op": "update_node", "nodeId": HOME, "patch": { "interactions": [{
        "id": "", "trigger": "ON_CLICK", "action": "NAVIGATE", "destinationId": created,
        "transition": "INSTANT_TRANSITION", "durationMs": 300, "easing": "OUT_CUBIC", "inherited": false
    }] } }]));
    run(json!([{ "op": "update_node", "nodeId": HOME, "patch": { "flowStart": { "name": "Fluxo 1" } } }]));
    let copy = run(json!([{ "op": "duplicate_nodes", "nodeIds": [HOME], "offsetX": 900, "offsetY": 0 }]))
        .primary_selected_id.unwrap();
    run(json!([{ "op": "update_node", "nodeId": HOME, "patch": { "clearFlowStart": true } }]));
    run(json!([{ "op": "update_node", "nodeId": created, "patch": { "overlayBackgroundAppearance": {
        "backgroundType": "SOLID_COLOR", "backgroundColor": { "r": 0, "g": 0, "b": 0, "a": 0.25 }
    } } }]));

    let ids: Vec<_> = screens(&doc).iter().map(|s| s.id.clone()).collect();
    assert!(ids.contains(&created) && ids.contains(&copy));
    let copied = find_node(&doc, &copy).unwrap();
    assert_eq!(copied.interactions[0].destination_id.as_deref(), Some(created.as_str()));
    assert_eq!(find_node(&doc, HOME).unwrap().flow_start, None);
    let sent = serde_json::to_value(copied).unwrap();
    assert_eq!(sent["interactions"][0]["durationMs"], 300.0);
}

/// The sample with native instances and their component set, as Figma saves them.
fn native() -> (ParsedFigDocument, RawFigArchive) {
    let (doc, raw) = sample();
    let ds = crate::figma::showcase::generate_showcase_ds_fig().unwrap();
    let (library, _) = parse_fig_bytes_with_archive(&ds, None, "DS".into(), DocumentRole::DesignSystem).unwrap();
    let html = export_workspace_clipboard(&doc, &[HOME.into(), PIX.into()], Some(&raw), &[library]).unwrap().html;
    crate::figma::parser::parse_figma_clipboard_with_archive(&html, None).unwrap()
}

/// The same file with the component set on the page of the screens, where it can be edited.
fn native_with_set() -> (ParsedFigDocument, RawFigArchive) {
    let (doc, mut raw) = native();
    let (_, master, ..) = family(&doc, &raw);
    let set = guid_to_string(&raw_node(&mut raw, &master)["parentIndex"]["guid"]).unwrap();
    let page = doc.pages.iter().find(|p| find_in(p, &instance(&doc).id).is_some()).unwrap().id.clone();
    raw_node(&mut raw, &set)["parentIndex"]["guid"] = guid(&page);
    open(&save(&doc, Some(&raw), &[]))
}

fn to_variant(id: &str, trigger: &str) -> PrototypeLink {
    PrototypeLink { action: "SWAP_STATE".into(), trigger: trigger.into(), transition: "DISSOLVE".into(), ..navigate(id) }
}

#[test]
fn editing_navigation_and_variant_swaps_round_trips_smart_animate_and_springs() {
    let (doc, mut raw) = native_with_set();
    let (_, master, other, _) = family(&doc, &raw);
    let cases = [
        (HOME, "NAVIGATE", PIX, "GENTLE_SPRING"),
        (master.as_str(), "SWAP_STATE", other.as_str(), "SPRING_PRESET_TWO"),
    ];
    for (id, (host, action, to, _)) in ["60:1", "60:2"].into_iter().zip(cases) {
        let mut source = swap(id, to);
        let fields = &mut source["actions"][0];
        fields["navigationType"] = json!(action);
        fields["transitionType"] = json!("DISSOLVE");
        fields["transitionShouldSmartAnimate"] = json!(false);
        fields["easingType"] = json!("CUSTOM_CUBIC");
        fields["easingFunction"] = json!([0.25, 0.0, 0.75, 1.0]);
        raw_node(&mut raw, host)["prototypeInteractions"] = json!([source]);
    }
    let (mut opened, raw) = open(&save(&doc, Some(&raw), &[]));
    let ops = cases.map(|(host, _, _, easing)| {
        let mut link = find_node(&opened, host).unwrap().interactions[0].clone();
        link.transition = "SMART_ANIMATE".into();
        link.easing = easing.into();
        links(host, vec![link])
    });
    let edited = apply(&mut opened, ops.into()).unwrap();
    let (saved, _) = open(&save(&opened, Some(&raw), &edited));
    for (host, action, to, easing) in cases {
        let link = &find_node(&saved, host).unwrap().interactions[0];
        assert_eq!(link.action, action);
        assert_eq!(link.destination_id.as_deref(), Some(to));
        assert_eq!(link.transition, "SMART_ANIMATE");
        assert_eq!(link.easing, easing);
        let fields = &link.source["actions"][0];
        assert!(fields.get("transitionShouldSmartAnimate").is_none());
        assert!(fields.get("easingFunction").is_none());
    }
}

#[test]
fn a_variant_swap_with_its_trigger_and_interval_survives_a_save() {
    let (mut doc, raw) = native_with_set();
    let (_, master, other, layer) = family(&doc, &raw);
    let wait = PrototypeLink { timeout_ms: Some(4000.0), ..to_variant(&other, "AFTER_TIMEOUT") };
    let mut edited = apply(&mut doc, vec![links(&master, vec![wait]), links(&layer, vec![to_variant(&other, "ON_HOVER")])]).unwrap();
    edited.push(master.clone());
    let (mut opened, mut raw) = open(&save(&doc, Some(&raw), &edited));
    let saved = &raw_node(&mut raw, &master)["prototypeInteractions"][0];
    assert_eq!(saved["event"], json!({ "interactionType": "AFTER_TIMEOUT", "transitionTimeout": 4.0 }));
    assert_eq!(saved["actions"][0]["navigationType"], "SWAP_STATE");
    assert_eq!(saved["actions"][0]["transitionNodeID"], guid(&other));
    let link = find_node(&opened, &master).unwrap().interactions[0].clone();
    assert_eq!((link.trigger.as_str(), link.timeout_ms, link.destination_id.as_deref()), ("AFTER_TIMEOUT", Some(4000.0), Some(other.as_str())));
    assert_eq!(find_node(&opened, &layer).unwrap().interactions[0].trigger, "ON_HOVER");

    let edited = apply(&mut opened, vec![links(&master, vec![PrototypeLink { timeout_ms: Some(1500.0), ..link.clone() }])]).unwrap();
    let (mut opened, mut raw) = open(&save(&opened, Some(&raw), &edited));
    assert_eq!(raw_node(&mut raw, &master)["prototypeInteractions"][0]["event"]["transitionTimeout"], 1.5);
    let link = find_node(&opened, &master).unwrap().interactions[0].clone();
    let edited = apply(&mut opened, vec![links(&master, vec![PrototypeLink { trigger: "ON_CLICK".into(), timeout_ms: None, ..link }])]).unwrap();
    let (_, mut raw) = open(&save(&opened, Some(&raw), &edited));
    assert_eq!(raw_node(&mut raw, &master)["prototypeInteractions"][0]["event"], json!({ "interactionType": "ON_CLICK" }));
}

#[test]
fn a_swap_only_accepts_variants_of_the_components_around_the_layer() {
    let (mut doc, raw) = native_with_set();
    let (id, master, other, layer) = family(&doc, &raw);
    for host in [&id, &master, &layer] {
        apply(&mut doc, vec![links(host, vec![to_variant(&other, "ON_CLICK")])]).unwrap();
    }
    let inner = find_node(&doc, &id).unwrap().children[0].id.clone();
    apply(&mut doc, vec![links(&inner, vec![to_variant(&other, "DRAG")])]).unwrap();
    let screen = crate::figma::prototype::screens(&doc).iter().find(|s| find_in(s, &id).is_some()).unwrap().id.clone();
    for (host, bad) in [
        (&screen, to_variant(&other, "ON_CLICK")),
        (&id, to_variant(&screen, "ON_CLICK")),
        (&id, to_variant("9:999", "ON_CLICK")),
        (&id, to_variant(&other, "ON_KEY_DOWN")),
        (&layer, to_variant(&other, "AFTER_TIMEOUT")),
        (&id, PrototypeLink { trigger: "ON_HOVER".into(), ..back() }),
    ] {
        let before = doc.clone();
        assert!(apply(&mut doc, vec![links(host, vec![bad.clone()])]).is_err(), "{bad:?}");
        assert_eq!(find_node(&doc, host).unwrap().interactions, find_node(&before, host).unwrap().interactions);
    }
}

#[test]
fn an_instance_keeps_the_timer_of_its_component_when_the_link_gets_another_action() {
    for (trigger, accepted) in [("AFTER_TIMEOUT", true), ("ON_HOVER", false)] {
        let (mut doc, raw) = native_with_set();
        let (id, master, other, _) = family(&doc, &raw);
        let wait = PrototypeLink { timeout_ms: Some(4000.0).filter(|_| accepted), ..to_variant(&other, trigger) };
        let mut edited = apply(&mut doc, vec![links(&master, vec![wait])]).unwrap();
        edited.push(master);
        let (mut doc, _) = open(&save(&doc, Some(&raw), &edited));
        let link = link_of(&doc, &id);
        assert!(link.inherited);
        let both = sequence(Some(&link), vec![link.source["actions"][0].clone(), json!({ "connectionType": "BACK" })]);
        assert_eq!(apply(&mut doc, vec![links(&id, vec![both])]).is_ok(), accepted, "{trigger}");
        if accepted {
            let link = link_of(&doc, &id);
            assert_eq!((link.trigger.as_str(), link.action.as_str(), link.timeout_ms), (trigger, "MULTIPLE", Some(4000.0)));
        }
    }
}

/// GUIDs of an instance, its component, another variant and the first layer of the component.
fn family(doc: &ParsedFigDocument, raw: &RawFigArchive) -> (String, String, String, String) {
    let id = instance(doc).id.clone();
    let master = instance(doc).instance_ref.as_ref().unwrap().symbol_id.clone().unwrap();
    let changes = raw.raw_message["nodeChanges"].as_array().unwrap();
    let find = |test: &dyn Fn(&Value) -> bool| guid_to_string(&changes.iter().find(|c| test(c)).unwrap()["guid"]).unwrap();
    let set = &changes.iter().find(|c| c["guid"] == guid(&master)).unwrap()["parentIndex"]["guid"];
    let other = find(&|c| c["type"] == "SYMBOL" && &c["parentIndex"]["guid"] == set && c["guid"] != guid(&master));
    let layer = find(&|c| c["parentIndex"]["guid"] == guid(&master));
    (id, master, other, layer)
}

fn override_key(raw: &mut RawFigArchive, id: &str) -> Value {
    raw_node(raw, id).get("overrideKey").cloned().unwrap_or_else(|| guid(id))
}

fn swap(id: &str, to: &str) -> Value {
    json!({
        "id": guid(id), "isDeleted": false, "stateManagementVersion": 1, "event": { "interactionType": "ON_CLICK" },
        "actions": [{ "connectionType": "INTERNAL_NODE", "navigationType": "SWAP_STATE", "transitionNodeID": guid(to),
            "transitionType": "SMART_ANIMATE", "transitionDuration": 0.5, "easingType": "OUT_CUBIC" }]
    })
}

fn deleted(mut link: Value) -> Value {
    link["isDeleted"] = json!(true);
    link
}

fn overrides(raw: &mut RawFigArchive, id: &str) -> Vec<Value> {
    raw_node(raw, id)["symbolData"]["symbolOverrides"].as_array().cloned().unwrap_or_default()
}

fn at<'a>(edits: &'a [Value], key: &Value) -> &'a Value {
    edits.iter().find(|e| e["guidPath"]["guids"] == json!([key])).unwrap_or(&Value::Null)
}

fn fade(id: &str) -> EditorOp {
    EditorOp::UpdateNode { node_id: id.into(), patch: NodePatch { opacity: Some(0.5), ..Default::default() } }
}

#[test]
fn editing_an_instance_keeps_every_override_figma_saved() {
    let (doc, mut raw) = native();
    let (id, master, other, layer) = family(&doc, &raw);
    let (root, inner) = (override_key(&mut raw, &master), override_key(&mut raw, &layer));
    let own = json!([swap("60:1", &other), deleted(swap("60:2", &other))]);
    let node = raw_node(&mut raw, &id);
    node["prototypeInteractions"] = json!([own[0]]);
    node["name"] = json!("Botão"); // Figma keeps both names equal
    node["symbolData"]["symbolOverrides"] = json!([
        { "guidPath": { "guids": [root] }, "name": "Botão", "prototypeInteractions": own },
        { "guidPath": { "guids": [inner] }, "prototypeInteractions": [deleted(swap("60:3", &other))] },
        { "guidPath": { "guids": [inner, guid("70:1")] }, "name": "Camada de outra instância", "visible": false },
    ]);
    let (mut opened, mut raw) = open(&save(&doc, Some(&raw), &[]));
    let before = overrides(&mut raw, &id);
    let edited = apply(&mut opened, vec![fade(&id)]).unwrap();
    let (_, mut after) = open(&save(&opened, Some(&raw), &edited));
    let after = overrides(&mut after, &id);
    for edit in &before {
        let saved = after.iter().find(|e| e["guidPath"] == edit["guidPath"]).expect("the override is still there");
        for (key, value) in edit.as_object().unwrap() {
            assert_eq!(&saved[key], value, "{key}");
        }
    }
}

#[test]
fn overrides_that_only_change_one_field_are_read_over_the_component() {
    let (doc, mut raw) = native();
    let (id, _, other, layer) = family(&doc, &raw);
    let inner = override_key(&mut raw, &layer);
    raw_node(&mut raw, &layer)["prototypeInteractions"] = json!([swap("60:1", &other)]);
    raw_node(&mut raw, &id)["symbolData"]["symbolOverrides"] = json!([{ "guidPath": { "guids": [inner] },
        "prototypeInteractions": [{ "id": guid("60:1"), "isDeleted": false, "actions": [{ "transitionDuration": 0.25 }] }] }]);
    let (opened, _) = open(&save(&doc, Some(&raw), &[]));
    let link = &instance(&opened).children[0].interactions[0];
    assert_eq!((link.action.as_str(), link.transition.as_str(), link.duration_ms), ("SWAP_STATE", "SMART_ANIMATE", 250.0));
    assert_eq!((link.destination_id.as_deref(), link.inherited), (Some(other.as_str()), false));
}

#[test]
fn a_copy_of_the_component_links_on_the_instance_is_still_inherited() {
    let (doc, mut raw) = native();
    let (id, master, other, _) = family(&doc, &raw);
    let list = json!([swap("60:1", &other)]);
    raw_node(&mut raw, &master)["prototypeInteractions"] = list.clone();
    raw_node(&mut raw, &id)["prototypeInteractions"] = list.clone();
    let (mut opened, raw) = open(&save(&doc, Some(&raw), &[]));
    assert!(instance(&opened).interactions[0].inherited);
    let edited = apply(&mut opened, vec![fade(&id)]).unwrap();
    let (_, mut after) = open(&save(&opened, Some(&raw), &edited));
    let was = raw_node(&mut raw.clone(), &id)["prototypeInteractions"].clone();
    assert_eq!(raw_node(&mut after, &id)["prototypeInteractions"], was);
}

#[test]
fn an_outdated_copy_of_the_component_links_does_not_become_an_own_link() {
    let (doc, mut raw) = native();
    let (id, master, other, _) = family(&doc, &raw);
    raw_node(&mut raw, &master)["prototypeInteractions"] = json!([swap("60:2", &other)]);
    raw_node(&mut raw, &id)["prototypeInteractions"] = json!([swap("60:1", &other)]);
    let (opened, _) = open(&save(&doc, Some(&raw), &[]));
    let link = &instance(&opened).interactions[0];
    assert_eq!((link.id.as_str(), link.inherited), ("60:2", true));
}

#[test]
fn own_links_of_an_instance_survive_in_a_file_that_never_came_from_figma() {
    let (mut doc, _) = on_one_page();
    let mut symbol = find_node(&doc, "20:110").unwrap().clone();
    symbol.id = "50:1".into();
    symbol.node_type = "SYMBOL".into();
    symbol.instance_ref = None;
    symbol.children.clear();
    let page = doc.pages.iter().position(|p| p.children.iter().any(|c| c.id == HOME)).unwrap();
    doc.pages[page].children.push(symbol.clone());
    let source = doc.id.clone();
    let id = instantiate_symbol_in_doc(&mut doc, HOME, &symbol, &source, 0.0, 0.0).unwrap();
    apply(&mut doc, vec![links(&id, vec![navigate(PIX)])]).unwrap();
    let (saved, _) = open(&save(&doc, None, &[]));
    let link = &find_node(&saved, &id).unwrap().interactions[0];
    assert_eq!((link.destination_id.as_deref(), link.inherited), (Some(PIX), false));
}

#[test]
fn own_links_of_an_instance_are_saved_where_figma_resolves_them() {
    let (doc, mut raw) = native();
    let (id, master, other, layer) = family(&doc, &raw);
    let (root, inner) = (override_key(&mut raw, &master), override_key(&mut raw, &layer));
    raw_node(&mut raw, &master)["prototypeInteractions"] = json!([swap("60:1", &other)]);
    raw_node(&mut raw, &layer)["prototypeInteractions"] = json!([swap("60:2", &other)]);
    let (mut opened, raw) = open(&save(&doc, Some(&raw), &[]));
    let label = instance(&opened).children[0].id.clone();
    let edited = apply(&mut opened, vec![links(&id, vec![back()]), links(&label, vec![])]).unwrap();
    let (saved, mut after) = open(&save(&opened, Some(&raw), &edited));

    let edits = overrides(&mut after, &id);
    let list = at(&edits, &root)["prototypeInteractions"].as_array().unwrap();
    let state: Vec<_> = list.iter().map(|l| (l["actions"][0]["connectionType"].clone(), l["isDeleted"] == true)).collect();
    // The link of the component is turned off explicitly, as Figma does.
    assert_eq!(state, [(json!("BACK"), false), (json!("INTERNAL_NODE"), true)]);
    assert_eq!(at(&edits, &inner)["prototypeInteractions"][0]["isDeleted"], true);
    assert_eq!(instance(&saved).interactions.len(), 1);
    assert!(instance(&saved).children[0].interactions.is_empty());

    // Going back to the component clears the override.
    let mut saved = saved;
    let edited = apply(&mut saved, vec![links(&id, vec![])]).unwrap();
    let (restored, mut raw) = open(&save(&saved, Some(&after), &edited));
    assert!(instance(&restored).interactions[0].inherited);
    assert!(at(&overrides(&mut raw, &id), &root).get("prototypeInteractions").is_none());
}

#[test]
fn copied_and_duplicated_instances_keep_their_own_links() {
    let (doc, raw) = native();
    let (id, _, other, _) = family(&doc, &raw);
    let mut doc = doc;
    let label = instance(&doc).children[0].id.clone();
    let to_variant = read_link(&swap("60:1", &other));
    let screen = screens(&doc).into_iter().find(|s| find_node_in(s, &id)).unwrap().id.clone();
    find_node_mut(&mut doc, &id).unwrap().interactions = vec![to_variant];
    let edited = apply(&mut doc, vec![links(&label, vec![back()])]).unwrap();

    let html = export_nodes_to_figma_clipboard(&doc, &[id.clone()], Some(&raw)).unwrap().html;
    let (pasted, pasted_raw) = crate::figma::parser::parse_figma_clipboard_with_archive(&html, None).unwrap();
    let target = instance(&pasted).interactions[0].destination_id.clone().unwrap();
    let variant = pasted_raw.raw_message["nodeChanges"].as_array().unwrap().iter()
        .find(|c| c["guid"] == guid(&target)).expect("the variant travels with the instance");
    assert_eq!(variant["type"], "SYMBOL");
    assert_eq!(instance(&pasted).children[0].interactions[0].action, "BACK");

    let copy = apply(&mut doc, vec![EditorOp::DuplicateNodes {
        node_ids: vec![screen], offset_x: Some(900.0), offset_y: None,
    }]).unwrap();
    let edited: Vec<_> = edited.into_iter().chain(copy.clone()).chain([id]).collect();
    let (saved, _) = open(&save(&doc, Some(&raw), &edited));
    fn count(node: &FigNode) -> usize { node.interactions.len() + node.children.iter().map(count).sum::<usize>() }
    assert_eq!(count(find_node(&saved, &copy[0]).unwrap()), 2);
}

fn find_node_in(node: &FigNode, id: &str) -> bool {
    node.id == id || node.children.iter().any(|child| find_node_in(child, id))
}

#[test]
fn a_link_cannot_leave_its_page_because_figma_would_not_accept_it() {
    let (mut doc, _) = sample();
    let page = doc.pages.iter().position(|p| p.children.iter().any(|c| c.id == HOME)).unwrap();
    let mut far = find_node(&doc, PIX).unwrap().clone();
    far.id = "90:1".into();
    far.children.clear();
    let other = (page + 1) % doc.pages.len();
    doc.pages[other].children.push(far);
    assert!(apply(&mut doc, vec![links(HOME, vec![navigate("90:1")])]).is_err());
    assert!(apply(&mut doc, vec![links(HOME, vec![navigate(PIX)])]).is_ok());
}

#[test]
fn editing_a_field_saved_as_an_override_updates_the_override() {
    let (doc, mut raw) = native();
    let (id, master, ..) = family(&doc, &raw);
    let root = override_key(&mut raw, &master);
    let paint = |r: f64| json!([{ "type": "SOLID", "visible": true, "opacity": 1.0, "blendMode": "NORMAL",
        "color": { "r": r, "g": 0.0, "b": 0.0, "a": 1.0 } }]);
    let node = raw_node(&mut raw, &id);
    node["fillPaints"] = paint(0.25);
    node["symbolData"]["symbolOverrides"] = json!([{ "guidPath": { "guids": [root] }, "name": "Antes",
        "fillPaints": paint(0.25), "cornerRadius": 99.0, "rectangleTopLeftCornerRadius": 99.0 }]);
    let (mut opened, raw) = open(&save(&doc, Some(&raw), &[]));
    let mut fills = instance(&opened).fills.clone();
    fills[0].color.as_mut().unwrap().r = 1.0;
    let radius = find_node(&opened, &master).or_else(|| opened.internal_sets.iter().find_map(|s| find_in(s, &master)))
        .unwrap().corner_radius;
    let edited = apply(&mut opened, vec![EditorOp::UpdateNode { node_id: id.clone(), patch: NodePatch {
        name: Some("Depois".into()), fills: Some(fills), corner_radius: Some(radius), ..Default::default()
    } }]).unwrap();
    let (_, mut after) = open(&save(&opened, Some(&raw), &edited));
    let edits = overrides(&mut after, &id);
    let edit = at(&edits, &root);
    assert_eq!(edit["name"], "Depois");
    assert_eq!(edit["fillPaints"][0]["color"]["r"], 1.0);
    // Back to the radius of the component, so no corner may keep the old one.
    assert!(edit.get("cornerRadius").is_none() && edit.get("rectangleTopLeftCornerRadius").is_none());
}

#[test]
fn live_controls_survive_inserting_real_library_instances_and_reopening() {
    let library = crate::figma::shadcn_kit::generate_shadcn_design_system_fig().unwrap();
    let (ds, _) = parse_fig_bytes_with_archive(&library, None, "Biblioteca.ds.fig".into(), DocumentRole::DesignSystem).unwrap();
    let mut doc = create_blank_document("Controles".into(), DocumentRole::Screen, None);
    let frame = doc.pages[0].children[0].id.clone();
    let mut controls = Vec::new();
    for name in ["switch", "checkbox", "tabs", "input", "select", "textarea"] {
        let key = format!("shadcn:{name}");
        let symbol = ds.pages[2].children.iter().find(|n| n.component_key.as_ref() == Some(&key)).unwrap();
        let id = instantiate_symbol_in_doc(&mut doc, &frame, symbol, &ds.id, 20., 0.).unwrap();
        apply(&mut doc, vec![EditorOp::UpdateNode {
            node_id: id.clone(), patch: NodePatch { live_control: Some(true), ..Default::default() },
        }]).unwrap();
        controls.push((id, key));
    }
    let (reopened, _) = open(&save(&doc, None, &[]));
    for (id, key) in controls {
        let node = find_node(&reopened, &id).unwrap();
        assert_eq!(node.live_control, Some(true));
        let link = node.instance_ref.as_ref().unwrap();
        assert!(link.component_key.as_ref().unwrap().starts_with(&key));
    }
}

#[test]
fn conditional_mode_and_expression_sources_survive_native_kiwi_and_unrelated_edits() {
    let alias = json!({"dataType":"ALIAS","value":{"alias":{"guid":guid("7:100")}}});
    let number = json!({"dataType":"FLOAT","value":{"floatValue":1.0}});
    let expression = |name: &str| json!({"dataType":"EXPRESSION","value":{"expressionValue":{
        "expressionFunction":name, "expressionArguments":[alias,number]
    }}});
    let mut fields = raw_link(json!({
        "connectionType":"SET_VARIABLE", "targetVariable":{"id":{"guid":guid("7:100")}},
        "targetVariableData":expression("ADDITION")
    }));
    fields["prototypeInteractions"][0]["actions"].as_array_mut().unwrap().push(json!({
        "connectionType":"CONDITIONAL","conditionalActions":[
            {"condition":expression("EQUALS"),"actions":[{
                "connectionType":"SET_VARIABLE_MODE","targetVariableSetID":{"guid":guid("7:90")},"targetVariableModeID":guid("7:91")
            }]},
            {"actions":[{"connectionType":"INTERNAL_NODE","navigationType":"NAVIGATE","transitionNodeID":guid(PIX)}]}
        ]
    }));
    let mut doc = create_blank_document("Estado".into(), DocumentRole::Screen, None);
    let frame = &mut doc.pages[0].children[0];
    frame.interactions = read_links(&fields);
    let (mut reopened, archive) = open(&save(&doc, None, &[]));
    let id = reopened.pages[0].children[0].id.clone();
    let edited = apply(&mut reopened, vec![EditorOp::UpdateNode {
        node_id: id.clone(), patch: NodePatch { name: Some("Início".into()), ..Default::default() },
    }]).unwrap();
    let (after, _) = open(&save(&reopened, Some(&archive), &edited));
    let link = &find_node(&after, &id).unwrap().interactions[0];
    assert_eq!(link.action, "MULTIPLE");
    assert_eq!(link.source, fields["prototypeInteractions"][0]);
}

#[test]
fn key_and_address_links_reach_playback_and_survive_an_edit_beside_them() {
    let mut fields = raw_link(json!({ "connectionType": "URL", "connectionURL": "https://example.com/ajuda?a=1", "openUrlInNewTab": true }));
    // Figma may leave out the device, whose first value is the keyboard.
    let keys = [
        json!({ "keyCodes": [16, 75], "triggerDevice": "KEYBOARD" }), json!({ "keyCodes": [32] }),
        json!({ "keyCodes": [13], "triggerDevice": "XBOX_ONE" }), json!({ "keyCodes": [65, -1], "triggerDevice": "KEYBOARD" }),
    ];
    for (index, trigger) in keys.iter().enumerate() {
        fields["prototypeInteractions"].as_array_mut().unwrap().push(json!({
            "id": guid(&format!("7:{}", 71 + index)), "event": { "interactionType": "ON_KEY_DOWN", "keyTrigger": trigger },
            "actions": [{ "connectionType": "INTERNAL_NODE", "navigationType": "NAVIGATE", "transitionNodeID": guid(PIX) }],
        }));
    }
    let (mut doc, raw) = with_raw("20:110", fields.clone());
    let mut next = find_node(&doc, "20:110").unwrap().interactions.clone();
    assert_eq!(next[0].action, "URL");
    let codes: Vec<Value> = next.iter().map(|link| json!(link)["keyCodes"].clone()).collect();
    assert_eq!(codes, [Value::Null, json!([16, 75]), json!([32]), Value::Null, Value::Null]);
    next.push(back());
    // The keys come from the file, whatever the interface sends back.
    next[1] = serde_json::from_value({
        let mut link = json!(next[1]);
        link["keyCodes"] = json!([65]);
        link["durationMs"] = json!(500);
        link
    }).unwrap();
    let edited = apply(&mut doc, vec![links("20:110", next)]).unwrap();
    assert_eq!(json!(find_node(&doc, "20:110").unwrap().interactions[1])["keyCodes"], json!([16, 75]));
    let (_, mut raw) = open(&save(&doc, Some(&raw), &edited));
    let saved = raw_node(&mut raw, "20:110")["prototypeInteractions"].as_array().unwrap().clone();
    assert_eq!(saved.len(), 6);
    for (index, original) in fields["prototypeInteractions"].as_array().unwrap().iter().enumerate() {
        assert_eq!(saved[index]["event"], original["event"]);
        if index != 1 {
            assert_eq!(saved[index]["actions"], original["actions"]);
        }
    }
}

const PAGE: &str = "0:1";
/// How Figma saves "no destination".
const NOWHERE: &str = "4294967295:4294967295";

/// The single link that files from before `prototypeInteractions` keep in the layer itself.
fn old_link(to: &str) -> Value {
    json!({
        "transitionNodeID": guid(to), "transitionType": "PUSH_FROM_RIGHT", "transitionDuration": 0.25,
        "easingType": "INOUT_CUBIC", "interactionType": "ON_CLICK", "connectionType": "INTERNAL_NODE",
    })
}

fn old_fields(change: &Value) -> Vec<&str> {
    legacy_keys().filter(|key| change.get(*key).is_some()).collect()
}

fn set_raw(raw: &mut RawFigArchive, id: &str, fields: &Value) {
    let node = raw_node(raw, id);
    for (key, value) in fields.as_object().unwrap() {
        node[key] = value.clone();
    }
}

#[test]
fn pages_carry_the_presentation_settings_of_the_file() {
    let fields = json!({
        "prototypeDevice": { "type": "PRESET", "size": { "x": 375.0, "y": 812.0 },
            "presetIdentifier": "APPLE_IPHONE_11_PRO", "rotation": "CCW_90" },
        "prototypeBackgroundColor": { "r": 0.25, "g": 0.5, "b": 1.0, "a": 1.0 },
        "prototypeStartNodeID": guid(PIX),
    });
    let (mut doc, mut raw) = with_raw(PAGE, fields.clone());
    let page = |doc: &ParsedFigDocument| json!(find_node(doc, PAGE).unwrap().shell());
    assert_eq!(page(&doc)["presentation"], json!({
        "device": { "type": "PRESET", "preset": "APPLE_IPHONE_11_PRO", "width": 375.0, "height": 812.0, "rotation": "CCW_90" },
        "background": { "r": 0.25, "g": 0.5, "b": 1.0, "a": 1.0 },
        "startScreenId": PIX,
    }));
    assert!(json!(find_node(&doc, HOME).unwrap().shell()).get("presentation").is_none());

    let before = raw_node(&mut raw, PAGE).clone();
    let edited = apply(&mut doc, vec![fade(HOME), EditorOp::UpdateNode {
        node_id: PAGE.into(), patch: NodePatch { name: Some("Telas".into()), ..Default::default() },
    }]).unwrap();
    let (saved, mut after) = open(&save(&doc, Some(&raw), &edited));
    assert_eq!(page(&saved)["presentation"], page(&doc)["presentation"]);
    for key in fields.as_object().unwrap().keys() {
        assert_eq!(raw_node(&mut after, PAGE)[key], before[key], "{key}");
    }
}

#[test]
fn a_page_offers_only_a_device_with_a_usable_size() {
    let device = |kind: &str, x: f64, y: f64| {
        let (doc, _) = with_raw(PAGE, json!({
            "prototypeDevice": { "type": kind, "size": { "x": x, "y": y } },
            "prototypeBackgroundColor": { "r": 0.0, "g": 0.0, "b": 0.0, "a": 1.0 },
        }));
        let page = json!(find_node(&doc, PAGE).unwrap().shell());
        // A bad device does not take the other settings with it.
        assert_eq!(page["presentation"]["background"]["a"], 1.0);
        page["presentation"]["device"].clone()
    };
    assert_eq!(device("CUSTOM", 320.0, 16384.0), json!({ "type": "CUSTOM", "width": 320.0, "height": 16384.0 }));
    for (kind, x, y) in [
        ("NONE", 320.0, 480.0), ("CUSTOM", 0.0, 480.0), ("CUSTOM", -320.0, 480.0), ("CUSTOM", 0.5, 480.0),
        ("CUSTOM", 320.0, 16385.0), ("PRESET", 1e30, 480.0),
    ] {
        assert_eq!(device(kind, x, y), Value::Null, "{kind} {x} {y}");
    }
    let bad = json!({ "type": "CANVAS", "prototypeDevice": { "type": "CUSTOM", "size": { "x": f64::NAN, "y": 480.0 } } });
    assert_eq!(read_presentation(&bad), None);
}

#[test]
fn a_link_saved_in_the_older_fields_is_read_only_without_interactions() {
    let (doc, _) = with_raw("20:110", old_link(PIX));
    let link = &find_node(&doc, "20:110").unwrap().interactions[0];
    assert_eq!((link.id.as_str(), link.trigger.as_str(), link.action.as_str()), ("", "ON_CLICK", "NAVIGATE"));
    assert_eq!(link.destination_id.as_deref(), Some(PIX));
    assert_eq!((link.transition.as_str(), link.duration_ms, link.easing.as_str()), ("PUSH_FROM_RIGHT", 250.0, "INOUT_CUBIC"));

    let read = |fields: Value| read_links(&fields).into_iter()
        .map(|l| (l.trigger, l.action, l.destination_id.unwrap_or_default(), l.timeout_ms)).collect::<Vec<_>>();
    let one = |trigger: &str, action: &str, to: &str, wait| vec![(trigger.to_string(), action.to_string(), to.to_string(), wait)];
    assert_eq!(read(json!({ "transitionNodeID": guid(PIX) })), one("ON_CLICK", "NAVIGATE", PIX, None));
    assert_eq!(read(json!({ "transitionNodeID": guid(PIX), "destinationIsOverlay": true, "interactionType": "AFTER_TIMEOUT",
        "transitionTimeout": 1.5 })), one("AFTER_TIMEOUT", "OVERLAY", PIX, Some(1500.0)));
    assert_eq!(read(json!({ "transitionNodeID": guid(PIX), "destinationIsOverlay": true, "navigationType": "SWAP" })),
        one("ON_CLICK", "SWAP", PIX, None));
    assert_eq!(read(json!({ "connectionType": "BACK", "transitionNodeID": guid(NOWHERE) })), one("ON_CLICK", "BACK", "", None));
    for nothing in [
        json!({ "interactionType": "ON_CLICK", "transitionDuration": 0.3 }),
        json!({ "connectionType": "INTERNAL_NODE", "transitionNodeID": guid(NOWHERE) }),
        json!({ "connectionType": "NONE", "transitionNodeID": guid(PIX) }),
    ] {
        assert_eq!(read(nothing), []);
    }

    let mut both = old_link(PIX);
    both["prototypeInteractions"] = raw_link(json!({ "connectionType": "BACK" }))["prototypeInteractions"].clone();
    assert_eq!(read(both.clone()), one("ON_CLICK", "BACK", "", None));
    both["prototypeInteractions"][0]["isDeleted"] = json!(true);
    assert_eq!(read(both.clone()), []);
    both["prototypeInteractions"] = json!([]);
    assert_eq!(read(both), []);
}

#[test]
fn an_older_link_stays_as_it_was_until_it_is_edited_and_then_has_one_version() {
    let mut fields = old_link(PIX);
    fields["transitionPreserveScroll"] = json!(true);
    fields["destinationIsOverlay"] = json!(true);
    let (mut doc, mut raw) = with_raw("20:110", fields);
    let before = raw_node(&mut raw, "20:110").clone();
    let edited = apply(&mut doc, vec![fade("20:110")]).unwrap();
    let (_, mut same) = open(&save(&doc, Some(&raw), &edited));
    let same = raw_node(&mut same, "20:110");
    assert!(same.get("prototypeInteractions").is_none());
    assert_eq!(old_fields(same), old_fields(&before));
    old_fields(same).iter().for_each(|key| assert_eq!(same[key], before[key], "{key}"));

    let mut next = find_node(&doc, "20:110").unwrap().interactions.clone();
    next[0].duration_ms = 600.0;
    let edited = apply(&mut doc, vec![links("20:110", next)]).unwrap();
    let (saved, mut after) = open(&save(&doc, Some(&raw), &edited));
    let after = raw_node(&mut after, "20:110");
    assert_eq!(old_fields(after), [""; 0]);
    let list = after["prototypeInteractions"].as_array().unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0]["actions"][0]["connectionType"], "INTERNAL_NODE");
    assert_eq!(list[0]["actions"][0]["navigationType"], "OVERLAY");
    assert_eq!(list[0]["actions"][0]["transitionPreserveScroll"], true);
    let link = &find_node(&saved, "20:110").unwrap().interactions[0];
    assert_eq!((link.id.is_empty(), link.destination_id.as_deref(), link.duration_ms), (false, Some(PIX), 600.0));

    let edited = apply(&mut doc, vec![links("20:110", vec![])]).unwrap();
    let (saved, mut after) = open(&save(&doc, Some(&raw), &edited));
    assert!(find_node(&saved, "20:110").unwrap().interactions.is_empty());
    assert_eq!(old_fields(raw_node(&mut after, "20:110")), [""; 0]);
}

#[test]
fn an_older_link_to_a_deleted_screen_can_still_be_edited() {
    let (mut doc, _) = with_raw("20:110", old_link("9:999"));
    let mut next = find_node(&doc, "20:110").unwrap().interactions.clone();
    next[0].duration_ms = 600.0;
    next.push(back());
    apply(&mut doc, vec![links("20:110", next)]).unwrap();
    let ids: HashSet<_> = find_node(&doc, "20:110").unwrap().interactions.iter().map(|l| l.id.clone()).collect();
    assert!(ids.len() == 2 && !ids.contains(""));
}

#[test]
fn copies_of_an_older_link_follow_the_copied_screens() {
    let (doc, mut raw) = on_one_page();
    let (a, b) = (child(&doc, HOME), child(&doc, PIX));
    set_raw(&mut raw, &a, &old_link(PIX));
    set_raw(&mut raw, &b, &old_link(RECEIPT));
    let (mut doc, raw) = open(&save(&doc, Some(&raw), &[RECEIPT.into()]));

    let html = export_nodes_to_figma_clipboard(&doc, &[HOME.into(), PIX.into()], Some(&raw)).unwrap().html;
    let (pasted, mut copied) = crate::figma::parser::parse_figma_clipboard_with_archive(&html, None).unwrap();
    assert_eq!(find_node(&pasted, &a).unwrap().interactions[0].destination_id.as_deref(), Some(PIX));
    assert!(find_node(&pasted, &b).unwrap().interactions.is_empty());
    assert_eq!(old_fields(raw_node(&mut copied, &b)), [""; 0]);

    let edited = apply(&mut doc, vec![EditorOp::DuplicateNodes {
        node_ids: vec![HOME.into(), PIX.into()], offset_x: None, offset_y: None,
    }]).unwrap();
    let (saved, mut after) = open(&save(&doc, Some(&raw), &edited));
    let copy = &find_node(&saved, &edited[0]).unwrap().children[0];
    assert_eq!(copy.interactions[0].destination_id.as_deref(), Some(edited[1].as_str()));
    let copy = raw_node(&mut after, &copy.id);
    assert_eq!((old_fields(copy).len(), copy["prototypeInteractions"].as_array().unwrap().len()), (0, 1));
    assert_eq!(find_node(&saved, &edited[1]).unwrap().children[0].interactions[0].destination_id.as_deref(), Some(RECEIPT));
}

#[test]
fn instances_follow_and_override_the_older_link_of_their_component() {
    let (doc, mut raw) = native();
    let (id, master, _, layer) = family(&doc, &raw);
    let (root, inner) = (override_key(&mut raw, &master), override_key(&mut raw, &layer));
    set_raw(&mut raw, &master, &old_link(HOME));
    set_raw(&mut raw, &layer, &old_link(HOME));
    set_raw(&mut raw, &id, &old_link(HOME));
    raw_node(&mut raw, &id)["symbolData"]["symbolOverrides"] =
        json!([{ "guidPath": { "guids": [inner] }, "transitionDuration": 0.5 }]);
    let (mut opened, mut raw) = open(&save(&doc, Some(&raw), &[]));
    let link = &instance(&opened).interactions[0];
    assert_eq!((link.destination_id.as_deref(), link.inherited), (Some(HOME), true));
    let link = &instance(&opened).children[0].interactions[0];
    assert_eq!((link.destination_id.as_deref(), link.duration_ms, link.inherited), (Some(HOME), 500.0, false));

    // Another edit changes neither the copy on the instance nor its overrides.
    let (was, edits) = (raw_node(&mut raw, &id).clone(), overrides(&mut raw, &id));
    let edited = apply(&mut opened, vec![fade(&id)]).unwrap();
    let (_, mut after) = open(&save(&opened, Some(&raw), &edited));
    let now = raw_node(&mut after, &id);
    assert!(now.get("prototypeInteractions").is_none());
    assert_eq!(old_fields(now), old_fields(&was));
    let after = overrides(&mut after, &id);
    assert_eq!(at(&after, &inner)["transitionDuration"], at(&edits, &inner)["transitionDuration"]);
    assert!(at(&after, &inner).get("prototypeInteractions").is_none());
    assert_eq!(old_fields(at(&after, &root)), [""; 0]);

    // Own links replace the older fields in every place, and removing them follows the component again.
    let label = instance(&opened).children[0].id.clone();
    let edited = apply(&mut opened, vec![links(&id, vec![back()]), links(&label, vec![back()])]).unwrap();
    let (mut saved, mut raw) = open(&save(&opened, Some(&raw), &edited));
    for node in [instance(&saved), &instance(&saved).children[0]] {
        let own: Vec<_> = node.interactions.iter().map(|l| (l.action.as_str(), l.inherited)).collect();
        assert_eq!(own, [("BACK", false)]);
    }
    assert_eq!(old_fields(raw_node(&mut raw, &id)), [""; 0]);
    assert_eq!(old_fields(at(&overrides(&mut raw, &id), &inner)), [""; 0]);
    assert_eq!(at(&overrides(&mut raw, &id), &root)["prototypeInteractions"].as_array().unwrap().len(), 1);
    let edited = apply(&mut saved, vec![links(&id, vec![])]).unwrap();
    let (restored, mut raw) = open(&save(&saved, Some(&raw), &edited));
    let link = &instance(&restored).interactions[0];
    assert_eq!((link.destination_id.as_deref(), link.inherited), (Some(HOME), true));
    assert!(raw_node(&mut raw, &id).get("prototypeInteractions").is_none());
}

#[test]
fn an_older_link_only_on_the_instance_is_its_own() {
    let (doc, mut raw) = native();
    let (id, master, ..) = family(&doc, &raw);
    set_raw(&mut raw, &id, &old_link(HOME));
    let (mut opened, archive) = open(&save(&doc, Some(&raw), &[]));
    let link = &instance(&opened).interactions[0];
    assert_eq!((link.destination_id.as_deref(), link.inherited), (Some(HOME), false));
    let edited = apply(&mut opened, vec![fade(&id)]).unwrap();
    let (_, mut after) = open(&save(&opened, Some(&archive), &edited));
    let root = override_key(&mut after, &master);
    assert_eq!(old_fields(at(&overrides(&mut after, &id), &root)), [""; 0]);

    // The empty list of a current component means that the copy on the instance is outdated.
    raw_node(&mut raw, &master)["prototypeInteractions"] = json!([]);
    let (opened, _) = open(&save(&doc, Some(&raw), &[]));
    assert!(instance(&opened).interactions.is_empty());
}

/// A file without some fields in its schema. The component of the first instance and a layer of it have
/// an older link, and the instance changes both with `edit`.
fn older_family(edit: &Value, without: &[&str]) -> (ParsedFigDocument, RawFigArchive) {
    let (doc, mut raw) = native_with_set();
    let (id, master, _, layer) = family(&doc, &raw);
    let keys = [&master, &layer].map(|id| override_key(&mut raw, id));
    let mut link = old_link(HOME);
    link["transitionShouldSmartAnimate"] = json!(true);
    [&master, &layer].iter().for_each(|id| set_raw(&mut raw, id, &link));
    raw_node(&mut raw, &id)["symbolData"]["symbolOverrides"] = keys.iter().map(|key| {
        let mut entry = edit.clone();
        entry["guidPath"] = json!({ "guids": [key] });
        entry
    }).collect();
    open(&save(&doc, Some(&older_schema(raw, without)), &[]))
}

fn older_schema(mut raw: RawFigArchive, without: &[&str]) -> RawFigArchive {
    let fields = &mut raw.schema.definitions.iter_mut().find(|d| d.name == "NodeChange").unwrap().fields;
    fields.retain(|f| !without.contains(&f.name.as_str()));
    raw.raw_schema_deflated.clear();
    raw
}

type Shown = Vec<(String, Option<String>, f64, bool)>;

fn shown(node: &FigNode) -> Shown {
    node.interactions.iter().map(|l| (l.action.clone(), l.destination_id.clone(), l.duration_ms, l.inherited)).collect()
}

/// The links of an instance and of its first layer.
fn both(node: &FigNode) -> [Shown; 2] {
    [shown(node), shown(&node.children[0])]
}

fn one(action: &str, to: Option<&str>, duration: f64, inherited: bool) -> [Shown; 2] {
    let link = vec![(action.to_string(), to.map(String::from), duration, inherited)];
    [link.clone(), link]
}

/// Change the links of these layers, save and open the file again.
fn relink(doc: &ParsedFigDocument, raw: &RawFigArchive, ids: [&str; 2], change: impl Fn(&mut Vec<PrototypeLink>)) -> (ParsedFigDocument, RawFigArchive) {
    let mut doc = doc.clone();
    let ops = ids.map(|id| {
        let mut next = find_node(&doc, id).unwrap().interactions.clone();
        change(&mut next);
        links(id, next)
    });
    let edited = apply(&mut doc, ops.to_vec()).unwrap();
    open(&save(&doc, Some(raw), &edited))
}

#[test]
fn editing_the_older_link_of_a_component_keeps_the_own_links_of_its_instances() {
    for without in [&[][..], &["prototypeInteractions"]] {
        for (edit, expected) in [
            (json!({ "transitionDuration": 0.5 }), one("NAVIGATE", Some(HOME), 500.0, false)),
            (json!({ "transitionNodeID": guid(PIX) }), one("NAVIGATE", Some(PIX), 250.0, false)),
            (json!({ "connectionType": "NONE" }), [vec![], vec![]]),
        ] {
            let (doc, raw) = older_family(&edit, without);
            assert_eq!(both(instance(&doc)), expected);
            let (id, master, _, layer) = family(&doc, &raw);
            let (saved, mut after) = relink(&doc, &raw, [&master, &layer], |links| links[0].easing = "LINEAR".into());
            assert_eq!(find_node(&saved, &layer).unwrap().interactions[0].easing, "LINEAR");
            assert_eq!(both(instance(&saved)), expected, "{edit} {without:?}");
            if without.is_empty() {
                let edits = overrides(&mut after, &id);
                for layer in [&master, &layer] {
                    let entry = at(&edits, &override_key(&mut after, layer)).clone();
                    assert_eq!((old_fields(&entry), entry["prototypeInteractions"].as_array().unwrap().len()), (vec![], 1));
                }
                assert_eq!(old_fields(raw_node(&mut after, &id)), [""; 0]);
            }

            // The same when the instance or a layer of it changes before the file is saved.
            for also in [&id, &instance(&doc).children[0].id] {
                let mut doc = doc.clone();
                let mut next = find_node(&doc, &master).unwrap().interactions.clone();
                next[0].easing = "LINEAR".into();
                let edited = apply(&mut doc, vec![links(&master, next), fade(also)]).unwrap();
                assert_eq!(both(instance(&open(&save(&doc, Some(&raw), &edited)).0)), expected, "{edit} {without:?}");
            }
        }
    }
}

#[test]
fn a_file_from_before_the_interactions_keeps_the_links_of_an_instance_in_its_overrides() {
    let (doc, raw) = older_family(&json!({ "transitionDuration": 0.5 }), &["prototypeInteractions"]);
    let (id, layer) = (instance(&doc).id.clone(), instance(&doc).children[0].id.clone());
    let ids = [id.as_str(), layer.as_str()];
    let was = one("NAVIGATE", Some(HOME), 500.0, false);
    assert_eq!(both(instance(&doc)), was);

    let (saved, _) = relink(&doc, &raw, ids, |links| links[0].duration_ms = 900.0);
    assert_eq!(both(instance(&saved)), one("NAVIGATE", Some(HOME), 900.0, false));
    // A new action has only its destination, and the component must not complete it.
    let (saved, _) = relink(&doc, &raw, ids, |links| {
        links[0].source["actions"] = json!([{ "connectionType": "INTERNAL_NODE", "navigationType": "NAVIGATE", "transitionNodeID": guid(PIX) }]);
        links[0] = read_link(&links[0].source);
    });
    for node in [instance(&saved), &instance(&saved).children[0]] {
        let link = &node.interactions[0];
        assert_eq!((link.destination_id.as_deref(), link.transition.as_str(), link.duration_ms, link.easing.as_str()),
            (Some(PIX), "INSTANT_TRANSITION", 300.0, "OUT_CUBIC"));
    }
    let (saved, _) = relink(&doc, &raw, ids, |links| links[0].transition = "DISSOLVE".into());
    for node in [instance(&saved), &instance(&saved).children[0]] {
        assert_eq!(node.interactions[0].transition, "DISSOLVE");
        // The component still asks for it, and it would replace the new transition.
        assert_ne!(node.interactions[0].source["actions"][0]["transitionShouldSmartAnimate"], true);
    }
    let (saved, _) = relink(&doc, &raw, ids, |links| *links = vec![back()]);
    assert_eq!(both(instance(&saved)), one("BACK", None, 250.0, false));
    let (saved, _) = relink(&doc, &raw, ids, Vec::clear);
    // Without its own link, the instance follows the component, and an inner layer has none.
    let [follows, _] = one("NAVIGATE", Some(HOME), 250.0, true);
    assert_eq!(both(instance(&saved)), [follows, vec![]]);
    let (saved, _) = relink(&doc, &raw, ids, |links| links.push(back()));
    assert_eq!(both(instance(&saved)), was, "two links do not fit, so the saved one stays");

    let mut copied = doc.clone();
    let edited = apply(&mut copied, vec![EditorOp::DuplicateNodes { node_ids: vec![id], offset_x: None, offset_y: None }]).unwrap();
    let (saved, _) = open(&save(&copied, Some(&raw), &edited));
    assert_eq!(both(find_node(&saved, &edited[0]).unwrap()), was);
}

#[test]
fn removing_the_older_link_that_only_an_instance_has_lasts_in_a_file_from_before_the_interactions() {
    let (doc, mut raw) = native();
    let (id, master, _, layer) = family(&doc, &raw);
    let keys = [&master, &layer].map(|id| override_key(&mut raw, id));
    raw_node(&mut raw, &id)["symbolData"]["symbolOverrides"] = keys.iter().map(|key| {
        let mut entry = old_link(HOME);
        entry["guidPath"] = json!({ "guids": [key] });
        entry
    }).collect();
    let (doc, raw) = open(&save(&doc, Some(&older_schema(raw, &["prototypeInteractions"])), &[]));
    assert_eq!(both(instance(&doc)), one("NAVIGATE", Some(HOME), 250.0, false));
    let layer = instance(&doc).children[0].id.clone();
    let (saved, _) = relink(&doc, &raw, [&id, &layer], Vec::clear);
    assert_eq!(both(instance(&saved)), [vec![], vec![]]);
}

#[test]
fn saving_warns_only_when_an_edited_link_was_left_out() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Fluxo.fig");
    let warning = |without: &[&str], count: usize| {
        let (doc, raw) = older_family(&json!({ "transitionDuration": 0.5 }), without);
        let layer = instance(&doc).children[0].id.clone();
        let mut ws = crate::workspace::WorkspaceState::empty();
        ws.raw_archives.insert(doc.id.clone(), raw);
        ws.documents = vec![doc];
        if count > 0 {
            let request = TransactionRequest {
                doc_id: ws.documents[0].id.clone(), label: "Protótipo".into(), source: "user".into(), coalesce_key: None,
                ops: vec![links(&layer, vec![back(); count])],
            };
            execute_transaction(&mut ws.documents[0], &mut ws.history, &request).unwrap();
        }
        crate::workspace::save_document(&mut ws, 0, &path, None).unwrap().warning
    };
    let older = &["prototypeInteractions"];
    assert_eq!([warning(older, 0), warning(older, 1), warning(&[], 2)], [None, None, None]);
    assert_eq!(warning(older, 2).as_deref(), Some("Este arquivo guarda só uma ligação por camada. Algumas alterações não foram salvas."));
}

#[test]
fn a_file_from_before_the_interactions_saves_the_edited_link_in_its_own_fields() {
    let list = "prototypeInteractions";
    // Each older schema lacks one more field, and the older flag of overlays replaces `navigationType`.
    for (without, overlay) in [
        (vec![list], "OVERLAY"),
        (vec![list, "navigationType"], "OVERLAY"),
        (vec![list, "navigationType", "connectionType"], "OVERLAY"),
        (vec![list, "navigationType", "destinationIsOverlay"], "NAVIGATE"),
    ] {
        let (doc, raw) = with_raw("20:110", old_link(PIX));
        let (opened, raw) = open(&save(&doc, Some(&older_schema(raw, &without)), &[]));
        let edit = |change: &dyn Fn(&mut Vec<PrototypeLink>)| {
            let mut doc = opened.clone();
            let mut next = find_node(&doc, "20:110").unwrap().interactions.clone();
            change(&mut next);
            let edited = apply(&mut doc, vec![links("20:110", next)]).unwrap();
            shown(find_node(&open(&save(&doc, Some(&raw), &edited)).0, "20:110").unwrap())
        };
        let link = |action: &str, duration| vec![(action.to_string(), Some(PIX.to_string()), duration, false)];
        assert_eq!(edit(&|links| links[0].duration_ms = 600.0), link("NAVIGATE", 600.0), "{without:?}");
        assert_eq!(edit(&|links| links[0].action = "OVERLAY".into()), link(overlay, 250.0), "{without:?}");
        assert_eq!(edit(&Vec::clear), []);
        // A second link has no place in this format, so the saved one stays.
        assert_eq!(edit(&|links| links.push(back())), link("NAVIGATE", 250.0));
    }
}

/// A patch in the format of the interface.
fn patch(id: &str, fields: Value) -> EditorOp {
    serde_json::from_value(json!({ "op": "update_node", "nodeId": id, "patch": fields })).unwrap()
}

#[test]
fn overlay_and_scroll_settings_change_alone_and_survive_undo_saving_and_copying() {
    let (mut doc, raw) = with_raw(HOME, json!({
        "scrollOffset": { "x": 0.0, "y": 36.0 }, "overlayBackgroundInteraction": "CLOSE_ON_CLICK_OUTSIDE",
        "overlayBackgroundAppearance": { "backgroundType": "SOLID_COLOR", "backgroundColor": { "r": 0.25, "g": 0.0, "b": 1.0, "a": 0.5 } },
    }));
    let mut history = EditorHistoryStore::default();
    let request = TransactionRequest {
        doc_id: doc.id.clone(), label: "Editar overlay".into(), source: "user".into(), coalesce_key: None,
        ops: vec![patch(HOME, json!({ "overlayPositionType": "BOTTOM_CENTER", "scrollDirection": "VERTICAL" }))],
    };
    let before = json!(find_node(&doc, HOME).unwrap());
    let edited = execute_transaction(&mut doc, &mut history, &request).unwrap().outcome.mutated_node_ids;
    let shown = |doc: &ParsedFigDocument| {
        let node = json!(find_node(doc, HOME).unwrap().shell());
        ["overlayPositionType", "scrollDirection", "overlayBackgroundInteraction", "overlayBackgroundAppearance", "scrollOffset"]
            .map(|key| node[key].clone())
    };
    let expected = shown(&doc);
    assert_eq!(expected[..2], [json!("BOTTOM_CENTER"), json!("VERTICAL")]);

    let (saved, mut after) = open(&save(&doc, Some(&raw), &edited));
    assert_eq!(shown(&saved), expected);
    let mut original = raw;
    for key in ["overlayBackgroundInteraction", "overlayBackgroundAppearance", "scrollOffset"] {
        assert_eq!(raw_node(&mut after, HOME)[key], raw_node(&mut original, HOME)[key], "{key}");
    }
    // Only what the person chose reaches the file.
    assert!(raw_node(&mut after, HOME).get("scrollBehavior").is_none());
    let html = export_nodes_to_figma_clipboard(&doc, &[HOME.into()], Some(&original)).unwrap().html;
    assert_eq!(shown(&parse_figma_clipboard(&html, None).unwrap()), expected);

    // A second edit replaces what the first one saved.
    let mut saved = saved;
    let appearance = json!({ "backgroundType": "SOLID_COLOR", "backgroundColor": { "r": 0.0, "g": 0.0, "b": 0.0, "a": 0.75 } });
    let edited = apply(&mut saved, vec![patch(HOME, json!({ "overlayPositionType": "MANUAL", "overlayBackgroundAppearance": appearance,
        "overlayBackgroundInteraction": "NONE", "scrollDirection": "NONE" }))]).unwrap();
    let (again, _) = open(&save(&saved, Some(&after), &edited));
    assert_eq!(shown(&again), [json!("MANUAL"), json!("NONE"), json!("NONE"), appearance, json!({ "x": 0.0, "y": 36.0 })]);

    undo_document(&mut doc, &mut history).unwrap();
    assert_eq!(json!(find_node(&doc, HOME).unwrap()), before);
}

#[test]
fn a_fixed_layer_is_in_front_of_the_ones_that_scroll() {
    let (mut doc, raw) = sample();
    let page = doc.pages[0].id.clone();
    let add = |doc: &mut ParsedFigDocument, parent: &str, name: &str, more: Value| {
        let mut spec = json!({ "name": name, "nodeType": "FRAME", "x": 0, "y": 0, "width": 100, "height": 40 });
        spec.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        let op = serde_json::from_value(json!({ "op": "create_node", "parentId": parent, "spec": spec })).unwrap();
        apply(doc, vec![op]).unwrap()[0].clone()
    };
    let names = |doc: &ParsedFigDocument, id: &str| -> Vec<String> {
        find_node(doc, id).unwrap().children.iter().map(|child| child.name.clone()).collect()
    };
    let scroll = |doc: &mut ParsedFigDocument, id: &str, behavior: &str| apply(doc, vec![patch(id, json!({ "scrollBehavior": behavior }))]).unwrap();
    const FIXED: &str = "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME";

    let screen = add(&mut doc, &page, "Tela", json!({}));
    let [header, _, footer, list] = ["Cabeçalho", "Texto", "Rodapé", "Lista"].map(|name| add(&mut doc, &screen, name, json!({})));
    scroll(&mut doc, &list, "STICKY_SCROLLS");
    assert_eq!(names(&doc, &screen), ["Cabeçalho", "Texto", "Rodapé", "Lista"]);
    scroll(&mut doc, &header, FIXED);
    scroll(&mut doc, &footer, FIXED);
    assert_eq!(names(&doc, &screen), ["Texto", "Lista", "Cabeçalho", "Rodapé"]);
    // What comes later stays behind them, and so does a layer that scrolls again.
    add(&mut doc, &screen, "Botão", json!({}));
    let edited = scroll(&mut doc, &footer, "SCROLLS");
    let order = ["Texto", "Lista", "Botão", "Rodapé", "Cabeçalho"];
    assert_eq!(names(&doc, &screen), order);
    let all: Vec<String> = find_node(&doc, &screen).unwrap().children.iter().map(|child| child.id.clone()).chain([screen.clone()]).chain(edited).collect();
    assert_eq!(names(&open(&save(&doc, Some(&raw), &all)).0, &screen), order);

    // In an Auto Layout, the order is the place of each layer.
    let stack = add(&mut doc, &page, "Pilha", json!({ "autoLayout": { "mode": "VERTICAL", "spacing": 0, "paddingTop": 0, "paddingRight": 0,
        "paddingBottom": 0, "paddingLeft": 0, "primaryAlign": "MIN", "counterAlign": "MIN", "primarySizing": "FIXED", "counterSizing": "FIXED", "wrap": false } }));
    let [first, floating, _] = [("Primeira", "AUTO"), ("Solta", "ABSOLUTE"), ("Última", "AUTO")]
        .map(|(name, place)| add(&mut doc, &stack, name, json!({ "layoutPositioning": place })));
    scroll(&mut doc, &first, FIXED);
    scroll(&mut doc, &floating, FIXED);
    assert_eq!(names(&doc, &stack), ["Primeira", "Última", "Solta"]);
    // Out of the flow, the layer that was already fixed goes to the front too.
    apply(&mut doc, vec![patch(&first, json!({ "layoutPositioning": "ABSOLUTE" }))]).unwrap();
    assert_eq!(names(&doc, &stack), ["Última", "Solta", "Primeira"]);

    // The layers of an instance keep the order of the component, which is how saving finds them.
    let component = add(&mut doc, &page, "Barra", json!({}));
    for name in ["Topo", "Corpo"] { add(&mut doc, &component, name, json!({})); }
    apply(&mut doc, vec![serde_json::from_value(json!({ "op": "create_component", "nodeId": component })).unwrap()]).unwrap();
    let (symbol, source) = (find_node(&doc, &component).unwrap().clone(), doc.id.clone());
    let copy = crate::editor::components::instantiate_symbol_in_doc(&mut doc, &screen, &symbol, &source, 0.0, 0.0).unwrap();
    assert_eq!(names(&doc, &screen), ["Texto", "Lista", "Botão", "Rodapé", "Barra", "Cabeçalho"]);
    let top = find_node(&doc, &copy).unwrap().children[0].id.clone();
    scroll(&mut doc, &top, FIXED);
    assert_eq!(names(&doc, &copy), ["Topo", "Corpo"]);
}

#[test]
fn playback_settings_refuse_unknown_values_and_layers_that_cannot_have_them() {
    let (mut doc, _) = sample();
    let nested = child(&doc, HOME);
    let text = {
        fn find(node: &FigNode) -> Option<&FigNode> {
            if node.node_type == "TEXT" { Some(node) } else { node.children.iter().find_map(find) }
        }
        find(find_node(&doc, HOME).unwrap()).unwrap().id.clone()
    };
    let before = json!(find_node(&doc, HOME).unwrap());
    for (id, fields) in [
        (HOME, json!({ "scrollDirection": "DIAGONAL" })), (HOME, json!({ "scrollBehavior": "FLOATS" })),
        (HOME, json!({ "overlayPositionType": "MIDDLE" })), (HOME, json!({ "overlayBackgroundInteraction": "ESCAPE" })),
        (HOME, json!({ "overlayBackgroundAppearance": { "backgroundType": "IMAGE" } })),
        (text.as_str(), json!({ "scrollDirection": "VERTICAL" })), (nested.as_str(), json!({ "overlayPositionType": "CENTER" })),
        (PAGE, json!({ "scrollBehavior": "STICKY_SCROLLS" })),
    ] {
        assert!(apply(&mut doc, vec![patch(id, fields.clone())]).is_err(), "{id} {fields}");
    }
    assert_eq!(json!(find_node(&doc, HOME).unwrap()), before);
    apply(&mut doc, vec![patch(&text, json!({ "scrollBehavior": "STICKY_SCROLLS" }))]).unwrap();
}

#[test]
fn an_instance_follows_the_settings_of_its_component_until_it_has_its_own() {
    let (doc, mut raw) = native_with_set();
    let (id, master, _, layer) = family(&doc, &raw);
    raw_node(&mut raw, &master)["scrollDirection"] = json!("VERTICAL");
    raw_node(&mut raw, &layer)["scrollBehavior"] = json!("STICKY_SCROLLS");
    let (doc, mut raw) = open(&save(&doc, Some(&raw), &[]));
    let (root, inner) = (override_key(&mut raw, &master), override_key(&mut raw, &layer));
    let shown = |doc: &ParsedFigDocument| {
        let node = instance(doc);
        [&node.playback.scroll_direction, &node.children[0].playback.scroll_behavior].map(|value| value.clone().unwrap())
    };
    assert_eq!(shown(&doc), ["VERTICAL", "STICKY_SCROLLS"]);

    // Another edit does not turn them into settings of the instance.
    let mut faded = doc.clone();
    let label = instance(&doc).children[0].id.clone();
    let edited = apply(&mut faded, vec![fade(&id), fade(&label)]).unwrap();
    let (faded, mut after) = open(&save(&faded, Some(&raw), &edited));
    assert_eq!(shown(&faded), ["VERTICAL", "STICKY_SCROLLS"]);
    assert!(raw_node(&mut after, &id).get("scrollDirection").is_none());
    let edits = overrides(&mut after, &id);
    assert!(at(&edits, &root).get("scrollDirection").is_none() && at(&edits, &inner).get("scrollBehavior").is_none());

    // So the instance goes on following the component.
    let mut followed = faded.clone();
    let edited = apply(&mut followed, vec![
        patch(&master, json!({ "scrollDirection": "BOTH" })), patch(&layer, json!({ "scrollBehavior": "SCROLLS" })),
    ]).unwrap();
    assert_eq!(shown(&followed), ["BOTH", "SCROLLS"]);
    assert_eq!(shown(&open(&save(&followed, Some(&after), &edited)).0), ["BOTH", "SCROLLS"]);

    // Its own settings go to the layer and to the override, where Figma reads them.
    let mut own = doc;
    let label = instance(&own).children[0].id.clone();
    let edited = apply(&mut own, vec![
        patch(&id, json!({ "scrollDirection": "HORIZONTAL" })),
        patch(&label, json!({ "scrollBehavior": "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME" })),
    ]).unwrap();
    apply(&mut own, vec![patch(&master, json!({ "scrollDirection": "BOTH" }))]).unwrap();
    assert_eq!(shown(&own), ["HORIZONTAL", "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME"]);
    let (own, mut after) = open(&save(&own, Some(&raw), &edited));
    assert_eq!(shown(&own), ["HORIZONTAL", "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME"]);
    assert_eq!(raw_node(&mut after, &id)["scrollDirection"], "HORIZONTAL");
    let edits = overrides(&mut after, &id);
    assert_eq!(at(&edits, &root)["scrollDirection"], "HORIZONTAL");
    assert_eq!(at(&edits, &inner)["scrollBehavior"], "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME");
    let html = export_nodes_to_figma_clipboard(&own, &[HOME.into(), PIX.into()], Some(&after)).unwrap().html;
    assert_eq!(shown(&parse_figma_clipboard(&html, None).unwrap()), ["HORIZONTAL", "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME"]);
}

/// A link as the interface sends it back, where whole numbers have no decimal part.
fn with_action(link: &PrototypeLink, fields: Value) -> PrototypeLink {
    let mut link = json!(link);
    for (key, value) in fields.as_object().unwrap() {
        link["source"]["actions"][0][key] = value.clone();
    }
    serde_json::from_value(link).unwrap()
}

#[test]
fn the_options_of_one_link_change_only_the_edited_fields() {
    let (mut doc, raw) = sample();
    let (from, to) = (child(&doc, HOME), find_node(&doc, HOME).unwrap().children[1].id.clone());
    let edited = apply(&mut doc, vec![links(&from, vec![
        PrototypeLink { action: "OVERLAY".into(), ..navigate(PIX) }, PrototypeLink { action: "SCROLL_TO".into(), ..navigate(&to) }, navigate(PIX),
    ])]).unwrap();
    // A new link already comes back with its interaction, which is where these options are.
    let next = find_node(&doc, &from).unwrap().interactions.clone();
    assert!(next.iter().all(|link| link.source["id"] == guid(&link.id) && link.source["actions"][0]["connectionType"] == "INTERNAL_NODE"));
    // It follows the current rule of Figma for the state of the screens, and a link of the file keeps the one it has.
    assert!(next.iter().all(|link| link.source["stateManagementVersion"] == 1));
    let (mut doc, raw) = open(&save(&doc, Some(&raw), &edited));
    let saved = find_node(&doc, &from).unwrap().interactions.clone();
    let next = vec![
        with_action(&saved[0], json!({ "overlayRelativePosition": { "x": -8, "y": 5 } })),
        with_action(&saved[1], json!({ "extraScrollOffset": { "x": 0, "y": -32 } })),
        with_action(&saved[2], json!({ "transitionPreserveScroll": true })),
    ];
    let edited = apply(&mut doc, vec![links(&from, next.clone())]).unwrap();
    let (mut doc, raw) = open(&save(&doc, Some(&raw), &edited));
    let after = find_node(&doc, &from).unwrap().interactions.clone();
    for (index, (key, value)) in [
        ("overlayRelativePosition", json!({ "x": -8.0, "y": 5.0 })), ("extraScrollOffset", json!({ "x": 0.0, "y": -32.0 })),
        ("transitionPreserveScroll", json!(true)),
    ].into_iter().enumerate() {
        let mut expected = saved[index].source.clone();
        expected["actions"][0][key] = value;
        assert_eq!(after[index].source, expected);
    }

    for bad in [
        json!({ "overlayRelativePosition": { "x": "8", "y": 5 } }), json!({ "overlayRelativePosition": [8, 5] }),
        json!({ "extraScrollOffset": { "x": 1e300, "y": 0 } }), json!({ "transitionPreserveScroll": "yes" }),
        json!({ "transitionResetScrollPosition": 1 }),
    ] {
        let list = vec![with_action(&after[0], bad.clone()), after[1].clone(), after[2].clone()];
        assert!(apply(&mut doc, vec![links(&from, list)]).is_err(), "{bad}");
    }
    assert_eq!(find_node(&doc, &from).unwrap().interactions, after);

    // The deleted screen is reported elsewhere, and the link can still be adjusted.
    apply(&mut doc, vec![EditorOp::DeleteNodes { node_ids: vec![PIX.into()] }]).unwrap();
    let list = vec![with_action(&after[0], json!({ "overlayRelativePosition": { "x": 1, "y": 2 } })), after[1].clone(), after[2].clone()];
    let edited = apply(&mut doc, vec![links(&from, list)]).unwrap();
    let (doc, _) = open(&save(&doc, Some(&raw), &edited));
    assert_eq!(find_node(&doc, &from).unwrap().interactions[0].source["actions"][0]["overlayRelativePosition"], json!({ "x": 1.0, "y": 2.0 }));
}

#[test]
fn a_file_from_an_older_schema_still_saves_and_warns_about_the_options_it_has_no_place_for() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Fluxo.fig");
    let saved = |definition: &str, without: &str, fields: Value| {
        let (doc, mut raw) = sample();
        raw.schema.definitions.iter_mut().find(|d| d.name == definition).unwrap().fields.retain(|f| f.name != without);
        raw.raw_schema_deflated.clear();
        let (doc, raw) = open(&save(&doc, Some(&raw), &[]));
        let mut ws = crate::workspace::WorkspaceState::empty();
        ws.raw_archives.insert(doc.id.clone(), raw);
        ws.documents = vec![doc];
        for op in [links(HOME, vec![navigate(PIX)]), patch(PIX, json!({ "name": "Pix", "scrollDirection": "BOTH" })), patch(PIX, fields)] {
            let request = TransactionRequest {
                doc_id: ws.documents[0].id.clone(), label: "Protótipo".into(), source: "user".into(), coalesce_key: None, ops: vec![op],
            };
            execute_transaction(&mut ws.documents[0], &mut ws.history, &request).unwrap();
        }
        let warning = crate::workspace::save_document(&mut ws, 0, &path, None).unwrap().warning;
        let (doc, _) = open(&std::fs::read(&path).unwrap());
        let screen = find_node(&doc, PIX).unwrap();
        assert_eq!((screen.name.as_str(), screen.playback.scroll_direction.as_deref()), ("Pix", Some("BOTH")));
        (warning, json!(screen.shell()))
    };
    let warning = "Este arquivo é de uma versão antiga do Figma. Algumas opções de protótipo não cabem nele e não foram salvas.";
    let sticky = json!({ "scrollBehavior": "STICKY_SCROLLS" });
    assert_eq!(saved("ScrollBehavior", "UNUSED", sticky.clone()).0, None);
    for (definition, without) in [("ScrollBehavior", "STICKY_SCROLLS"), ("NodeChange", "scrollBehavior")] {
        let (warned, screen) = saved(definition, without, sticky.clone());
        assert_eq!(warned.as_deref(), Some(warning), "{definition}");
        assert_eq!(screen.get("scrollBehavior"), None);
    }
    let link = json!({ "interactions": [{ "id": "", "trigger": "ON_CLICK", "action": "NAVIGATE", "destinationId": HOME,
        "transition": "DISSOLVE", "durationMs": 300, "easing": "LINEAR", "source": {
            "event": { "interactionType": "ON_CLICK" }, "actions": [{ "transitionPreserveScroll": true }] } }] });
    let (warned, screen) = saved("PrototypeAction", "transitionPreserveScroll", link);
    assert_eq!(warned.as_deref(), Some(warning));
    assert_eq!(screen["interactions"][0]["destinationId"], HOME);
}

#[test]
fn a_link_that_an_older_schema_does_not_know_never_stops_the_save() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Fluxo.fig");
    let layer = "20:110";
    for (definition, without, link) in [
        ("NavigationType", "OVERLAY", PrototypeLink { action: "OVERLAY".into(), ..navigate(PIX) }),
        ("ConnectionType", "CLOSE", PrototypeLink { action: "CLOSE".into(), destination_id: None, ..navigate(PIX) }),
        ("InteractionType", "MOUSE_DOWN", PrototypeLink { trigger: "MOUSE_DOWN".into(), ..navigate(PIX) }),
        ("TransitionType", "SMART_ANIMATE", PrototypeLink { transition: "SMART_ANIMATE".into(), ..navigate(PIX) }),
    ] {
        let (mut doc, raw) = sample();
        let edited = apply(&mut doc, vec![links(layer, vec![navigate(HOME)])]).unwrap();
        let (doc, mut raw) = open(&save(&doc, Some(&raw), &edited));
        let values = &mut raw.schema.definitions.iter_mut().find(|d| d.name == definition).unwrap().fields;
        let before = values.len();
        values.retain(|f| f.name != without);
        assert_eq!(values.len(), before - 1, "{without}");
        raw.raw_schema_deflated.clear();
        let mut ws = crate::workspace::WorkspaceState::empty();
        ws.raw_archives.insert(doc.id.clone(), raw);
        ws.documents = vec![doc];
        for op in [links(layer, vec![link]), patch(PIX, json!({ "name": "Renomeada" }))] {
            let request = TransactionRequest {
                doc_id: ws.documents[0].id.clone(), label: "Protótipo".into(), source: "user".into(), coalesce_key: None, ops: vec![op],
            };
            execute_transaction(&mut ws.documents[0], &mut ws.history, &request).unwrap();
        }
        let warning = crate::workspace::save_document(&mut ws, 0, &path, None).unwrap().warning;
        assert!(warning.is_some_and(|text| text.contains("versão antiga")), "{without}");
        let (doc, _) = open(&std::fs::read(&path).unwrap());
        assert_eq!(find_node(&doc, PIX).unwrap().name, "Renomeada");
        assert_eq!(link_of(&doc, layer).destination_id.as_deref(), Some(HOME), "{without}");
    }
}

#[test]
fn replacing_a_screen_with_a_new_capture_keeps_how_it_opens_and_scrolls() {
    let (mut doc, _) = sample();
    let page_id = doc.pages.iter().find(|p| p.children.iter().any(|c| c.id == HOME)).unwrap().id.clone();
    apply(&mut doc, vec![patch(HOME, json!({ "overlayPositionType": "TOP_RIGHT", "scrollDirection": "VERTICAL" }))]).unwrap();
    let frame = Box::new(create_blank_document("Captura".into(), DocumentRole::Screen, None).pages[0].children[0].clone());
    apply(&mut doc, vec![EditorOp::ImportFrame { page_id, frame, replace_id: Some(HOME.into()) }]).unwrap();
    let playback = &find_node(&doc, HOME).unwrap().playback;
    assert_eq!([&playback.overlay_position_type, &playback.scroll_direction].map(|v| v.as_deref().unwrap()), ["TOP_RIGHT", "VERTICAL"]);
}

#[test]
fn links_that_the_interface_sends_back_with_whole_numbers_are_still_the_same() {
    fn whole(value: &mut Value) {
        match value {
            Value::Number(number) => if let Some(whole) = number.as_f64().filter(|n| n.fract() == 0.0) { *value = json!(whole as i64) },
            Value::Array(items) => items.iter_mut().for_each(whole),
            Value::Object(fields) => fields.values_mut().for_each(whole),
            _ => {}
        }
    }
    let (mut doc, raw) = with_raw(HOME, raw_link(json!({
        "connectionType": "SET_VARIABLE", "targetVariable": { "id": { "guid": guid("7:100") } },
        "targetVariableData": { "dataType": "FLOAT", "value": { "floatValue": 2.0 } },
    })));
    let before = find_node(&doc, HOME).unwrap().interactions[0].clone();
    let mut sent = json!([before, back()]);
    whole(&mut sent);
    let edited = apply(&mut doc, vec![patch(HOME, json!({ "interactions": sent }))]).unwrap();
    assert_eq!(find_node(&doc, HOME).unwrap().interactions[0], before);
    let (saved, _) = open(&save(&doc, Some(&raw), &edited));
    assert_eq!(find_node(&saved, HOME).unwrap().interactions[0], before);
}

fn integer(value: f64) -> Value {
    json!({ "value": { "floatValue": value }, "dataType": "FLOAT", "resolvedDataType": "FLOAT" })
}

fn assign(id: &str, value: Value) -> Value {
    json!({ "connectionType": "SET_VARIABLE", "targetVariable": { "id": { "guid": guid(id) } }, "targetVariableData": value })
}

/// `variable = 1`, as the form of the panel writes it.
fn is_one(id: &str) -> Value {
    let alias = json!({ "value": { "alias": { "guid": guid(id) } }, "dataType": "ALIAS", "resolvedDataType": "FLOAT" });
    json!({ "dataType": "EXPRESSION", "resolvedDataType": "BOOLEAN", "value": { "expressionValue": {
        "expressionFunction": "EQUALS", "expressionArguments": [alias, integer(1.0)] } } })
}

fn go(to: &str) -> Value {
    json!({ "connectionType": "INTERNAL_NODE", "navigationType": "NAVIGATE", "transitionNodeID": guid(to) })
}

fn when(condition: Value, then: Vec<Value>, otherwise: Vec<Value>) -> Value {
    json!({ "connectionType": "CONDITIONAL", "conditionalActions": [{ "condition": condition, "actions": then }, { "actions": otherwise }] })
}

fn to_mode(set: &str, mode: &str) -> Value {
    json!({ "connectionType": "SET_VARIABLE_MODE", "targetVariableSetID": { "guid": guid(set) }, "targetVariableModeID": guid(mode) })
}

/// A list of actions as the interface sends it, with whole numbers as integers.
fn sequence(link: Option<&PrototypeLink>, actions: Vec<Value>) -> PrototypeLink {
    fn whole(value: &mut Value) {
        match value {
            Value::Number(number) => if let Some(whole) = number.as_f64().filter(|n| n.fract() == 0.0) { *value = json!(whole as i64) },
            Value::Array(items) => items.iter_mut().for_each(whole),
            Value::Object(fields) => fields.values_mut().for_each(whole),
            _ => {}
        }
    }
    let mut link = link.cloned().unwrap_or_else(|| PrototypeLink { source: json!({ "event": { "interactionType": "ON_CLICK" } }), ..navigate(PIX) });
    link.action = if actions.len() > 1 { "MULTIPLE".into() } else { actions[0]["connectionType"].as_str().unwrap_or_default().into() };
    link.source["actions"] = json!(actions);
    whole(&mut link.source);
    link
}

/// `total` has the value of `count`, and both are in a collection with two modes. `unused` is alone in its own.
fn with_variables() -> (ParsedFigDocument, RawFigArchive) {
    let (mut doc, raw) = on_one_page();
    for (id, name, modes) in [("7:90", "Estado", vec![("7:91", "Claro"), ("7:92", "Escuro")]), ("7:80", "Outra", vec![("7:81", "Único")])] {
        doc.variable_collections.push(serde_json::from_value(json!({ "id": id, "name": name, "defaultModeId": modes[0].0,
            "modes": modes.iter().map(|(id, name)| json!({ "modeId": id, "name": name })).collect::<Vec<_>>() })).unwrap());
    }
    for (id, name, set, value) in [
        ("7:100", "count", "7:90", json!(1.5)), ("7:101", "total", "7:90", json!({ "alias": "7:100" })), ("7:102", "unused", "7:80", json!(3)),
    ] {
        doc.variables.push(serde_json::from_value(json!({ "id": id, "docId": doc.id, "name": name, "collectionId": set,
            "collectionName": "", "valueType": "FLOAT", "value": value, "modeValues": {} })).unwrap());
    }
    open(&save(&doc, Some(&raw), &[]))
}

fn link_of(doc: &ParsedFigDocument, id: &str) -> PrototypeLink {
    find_node(doc, id).unwrap().interactions[0].clone()
}

#[test]
fn a_list_of_actions_is_created_reordered_and_copied_and_an_unknown_expression_never_changes() {
    let (mut doc, raw) = with_variables();
    let from = child(&doc, HOME);
    let mut advanced = assign("7:100", json!({ "dataType": "EXPRESSION", "value": { "expressionValue": {
        "expressionFunction": "TERNARY", "expressionArguments": [is_one("7:101"), integer(2.5), integer(3.0)] } } }));
    advanced["transitionDuration"] = json!(0.25);
    let actions = [advanced, when(is_one("7:100"), vec![go(PIX)], vec![to_mode("7:90", "7:92")]), go(RECEIPT)];
    let edited = apply(&mut doc, vec![links(&from, vec![sequence(None, actions.to_vec())])]).unwrap();
    let (mut doc, raw) = open(&save(&doc, Some(&raw), &edited));
    let created = link_of(&doc, &from);
    assert_eq!((created.action.as_str(), &created.source["actions"]), ("MULTIPLE", &json!(actions)));

    // Moving, removing and editing the others leaves the first one as it came.
    let mut history = EditorHistoryStore::default();
    let next = [when(is_one("7:101"), vec![go(RECEIPT), go(PIX)], vec![]), actions[0].clone()];
    let request = TransactionRequest {
        doc_id: doc.id.clone(), label: "Editar ligação".into(), source: "user".into(), coalesce_key: None,
        ops: vec![links(&from, vec![PrototypeLink { trigger: "MOUSE_ENTER".into(), ..sequence(Some(&created), next.to_vec()) }])],
    };
    let edited = execute_transaction(&mut doc, &mut history, &request).unwrap().outcome.mutated_node_ids;
    let (after, _) = open(&save(&doc, Some(&raw), &edited));
    let link = link_of(&after, &from);
    assert_eq!((&link.id, link.trigger.as_str(), &link.source["actions"]), (&created.id, "MOUSE_ENTER", &json!(next)));
    undo_document(&mut doc, &mut history).unwrap();
    assert_eq!(link_of(&doc, &from), created);

    let copies = apply(&mut doc, vec![EditorOp::DuplicateNodes { node_ids: vec![HOME.into(), PIX.into()], offset_x: None, offset_y: None }]).unwrap();
    let (copied, _) = open(&save(&doc, Some(&raw), &copies));
    let source = &find_node(&copied, &copies[0]).unwrap().children[0].interactions[0].source;
    assert_eq!(source["actions"], json!([actions[0], when(is_one("7:100"), vec![go(&copies[1])], vec![to_mode("7:90", "7:92")]), go(RECEIPT)]));

    // A single action left is a common link again.
    let edited = apply(&mut doc, vec![links(&from, vec![PrototypeLink {
        action: "NAVIGATE".into(), destination_id: Some(RECEIPT.into()), ..sequence(Some(&created), vec![actions[2].clone()])
    }])]).unwrap();
    let link = link_of(&open(&save(&doc, Some(&raw), &edited)).0, &from);
    assert_eq!((link.action.as_str(), link.destination_id.as_deref()), ("NAVIGATE", Some(RECEIPT)));
}

#[test]
fn a_schema_from_before_the_rule_for_the_state_of_the_screens_still_takes_a_new_list() {
    let (mut doc, mut raw) = with_variables();
    let from = child(&doc, HOME);
    let create = |list: PrototypeLink| PrototypeLink { source: merge(&json!({ STATE_RULE: 1 }), &list.source), ..list };
    let edited = apply(&mut doc, vec![links(&from, vec![create(sequence(None, vec![to_mode("7:90", "7:92"), go(PIX)]))])]).unwrap();
    for (older, version) in [(false, json!(1)), (true, Value::Null)] {
        if older {
            raw.schema.definitions.iter_mut().find(|d| d.name == "PrototypeInteraction").unwrap().fields.retain(|f| f.name != STATE_RULE);
            raw.raw_schema_deflated.clear();
        }
        let link = link_of(&open(&save(&doc, Some(&raw), &edited)).0, &from);
        assert_eq!((link.action.as_str(), &link.source[STATE_RULE]), ("MULTIPLE", &version));
    }
}

#[test]
fn new_actions_are_checked_at_any_depth_and_the_ones_of_the_file_are_not() {
    let nested = |levels: usize| (0..levels).fold(go(PIX), |inner, _| when(is_one("7:100"), vec![inner], vec![]));
    let layer = child(&sample().0, PIX);
    let (unknown, broken) = (json!({ "connectionType": "UPDATE_MEDIA_RUNTIME", "mediaAction": "PLAY" }), go("20:999"));
    let (mut doc, _) = with_raw(HOME, json!({ "prototypeInteractions": [{ "id": guid("9:1"), "event": { "interactionType": "ON_CLICK" },
        "actions": [unknown, when(is_one("7:100"), vec![broken.clone()], vec![])] }] }));
    let saved = link_of(&doc, HOME);
    for (index, actions) in [
        vec![go(&layer), go(PIX)], vec![when(is_one("7:100"), vec![go(&layer)], vec![])], vec![nested(17)], vec![go(PIX); 129],
        vec![when(is_one("7:100"), vec![go(PIX); 129], vec![])], vec![go(PIX), json!({ "connectionType": "URL", "connectionURL": "https://a.b" })],
        vec![go(PIX), json!(1)], vec![json!({ "connectionType": "CONDITIONAL" }), go(PIX)], vec![go(PIX), json!({ "connectionType": "CONDITIONAL", "conditionalActions": [1] })],
        vec![go(PIX), assign("7:100", json!({ "dataType": "UNHEARD_OF" }))],
        vec![go(PIX), json!({ "connectionType": "INTERNAL_NODE", "navigationType": "NAVIGATE", "transitionNodeID": guid(PIX), "transitionPreserveScroll": 3 })],
    ].into_iter().enumerate() {
        assert!(apply(&mut doc, vec![links(HOME, vec![sequence(Some(&saved), actions.clone())])]).is_err(), "{index}");
        assert_eq!(link_of(&doc, HOME), saved);
    }
    for source in [json!({}), json!({ "actions": [] }), json!({ "event": "click", "actions": [go(PIX), go(PIX)] }), json!([])] {
        let link = PrototypeLink { action: "MULTIPLE".into(), source, ..navigate(PIX) };
        assert!(apply(&mut doc, vec![links(HOME, vec![link])]).is_err());
    }
    let kept = saved.source["actions"].as_array().unwrap().clone();
    let mut slower = kept[1].clone();
    slower["conditionalActions"][0]["actions"][0]["transitionDuration"] = json!(0.5);
    for actions in [vec![nested(16), kept[0].clone()], vec![go(PIX); 128], vec![kept[1].clone(), kept[0].clone()], vec![kept[0].clone(), slower], vec![kept[0].clone()]] {
        apply(&mut doc, vec![links(HOME, vec![sequence(Some(&saved), actions)])]).unwrap();
        find_node_mut(&mut doc, HOME).unwrap().interactions = vec![saved.clone()];
    }
}

#[test]
fn copying_to_figma_takes_the_variables_of_the_links_or_drops_a_link_with_a_branch_outside() {
    let (mut doc, raw) = with_variables();
    let (from, other) = (child(&doc, HOME), child(&doc, PIX));
    let actions = vec![assign("7:101", integer(4.0)), when(is_one("7:101"), vec![go(PIX)], vec![go(RECEIPT)])];
    apply(&mut doc, vec![links(&from, vec![sequence(None, actions.clone())]), links(&other, vec![sequence(None, vec![to_mode("7:80", "7:81")])])]).unwrap();
    for archive in [Some(&raw), None] {
        let copy = |ids: &[&str]| {
            let ids: Vec<String> = ids.iter().map(|id| id.to_string()).collect();
            let copied = export_nodes_to_figma_clipboard(&doc, &ids, archive).unwrap();
            let layers: usize = ids.iter().map(|id| { fn count(node: &FigNode) -> usize { 1 + node.children.iter().map(count).sum::<usize>() }
                count(find_node(&doc, id).unwrap()) }).sum();
            assert_eq!(copied.node_count, layers);
            let doc = parse_figma_clipboard(&copied.html, None).unwrap();
            let mut names: Vec<_> = doc.variables.iter().map(|v| v.name.clone()).collect();
            names.sort();
            let mut sets: Vec<_> = doc.variable_collections.iter().map(|c| (c.id.clone(), c.modes.len())).collect();
            sets.sort();
            (doc, names, sets)
        };
        let (pasted, names, sets) = copy(&[HOME, PIX, RECEIPT]);
        assert_eq!(link_of(&pasted, &from).source["actions"], json!(actions));
        // `count` gives `total` its value, and a change of mode reaches the whole collection.
        assert_eq!(names, ["count", "total", "unused"]);
        assert_eq!(sets, [("7:80".to_string(), 1), ("7:90".to_string(), 2)]);
        let total = pasted.variables.iter().find(|v| v.name == "total").unwrap();
        assert_eq!((total.id.as_str(), total.alias_ids["default"].as_str(), total.collection_id.as_str()), ("7:101", "7:100", "7:90"));

        let (pasted, names, _) = copy(&[HOME, PIX]);
        assert!(find_node(&pasted, &from).unwrap().interactions.is_empty());
        assert_eq!(names, ["unused"]);
    }
}

#[test]
fn a_file_from_before_an_action_existed_still_saves_and_keeps_its_link() {
    let (doc, mut raw) = with_raw(HOME, raw_link(assign("7:100", integer(1.0))));
    raw.schema.definitions.iter_mut().find(|d| d.name == "ConnectionType").unwrap().fields.retain(|f| f.name != "SET_VARIABLE_MODE");
    raw.raw_schema_deflated.clear();
    let (mut doc, raw) = open(&save(&doc, Some(&raw), &[]));
    let saved = link_of(&doc, HOME);
    let next = vec![saved.source["actions"][0].clone(), to_mode("7:90", "7:91")];
    let edited = apply(&mut doc, vec![links(HOME, vec![sequence(Some(&saved), next)])]).unwrap();
    assert!(leaves_options_out(&doc, &raw.schema));
    let (after, _) = open(&save(&doc, Some(&raw), &edited));
    assert_eq!(link_of(&after, HOME), saved);
}

#[test]
fn an_instance_gets_its_own_order_of_the_actions_of_its_component() {
    let (doc, mut raw) = native();
    let (id, master, ..) = family(&doc, &raw);
    let actions = [assign("7:100", integer(1.0)), json!({ "connectionType": "BACK" }), when(is_one("7:100"), vec![], vec![json!({ "connectionType": "CLOSE" })])];
    let mut link = raw_link(actions[0].clone())["prototypeInteractions"][0].clone();
    link["actions"] = json!(actions);
    raw_node(&mut raw, &master)["prototypeInteractions"] = json!([link]);
    let (mut opened, raw) = open(&save(&doc, Some(&raw), &[]));
    let inherited = link_of(&opened, &id);
    assert!(inherited.inherited);
    let next = PrototypeLink { inherited: false, ..sequence(Some(&inherited), vec![actions[2].clone(), actions[0].clone()]) };
    let edited = apply(&mut opened, vec![links(&id, vec![next])]).unwrap();
    let (saved, mut raw) = open(&save(&opened, Some(&raw), &edited));
    assert_eq!(link_of(&saved, &id).source["actions"], json!([actions[2], actions[0]]));
    assert_eq!(raw_node(&mut raw, &master)["prototypeInteractions"][0]["actions"], json!(actions));
}

fn negated(value: Value) -> Value {
    json!({ "dataType": "EXPRESSION", "resolvedDataType": "FLOAT", "value": { "expressionValue": {
        "expressionFunction": "NEGATE", "expressionArguments": [value] } } })
}

#[test]
fn the_actions_of_a_layer_inside_an_instance_reopen_as_they_were_edited() {
    let alias = |id: &str| json!({ "value": { "alias": { "guid": guid(id) } }, "dataType": "ALIAS", "resolvedDataType": "FLOAT" });
    let (doc, raw) = native();
    let (id, _, other, layer) = family(&doc, &raw);
    let to_other = swap("60:1", &other)["actions"][0].clone();
    let older = json!({ "connectionType": "SET_VARIABLE", "targetVariableID": guid("7:100"), "targetVariableValue": { "floatValue": 1.0 } });
    let beside = json!({ "connectionType": "CONDITIONAL", "conditions": [is_one("7:100"), is_one("7:101")],
        "conditionalActions": [{ "actions": [to_other] }, { "actions": [to_other] }] });
    let mut library_mode = to_mode("7:90", "7:91");
    library_mode["targetVariableSetKey"] = json!("estado");
    for (component, own) in [
        (vec![assign("7:100", integer(1.0))], vec![assign("7:100", negated(alias("7:100")))]),
        (vec![assign("7:100", alias("7:101"))], vec![assign("7:100", integer(5.0))]),
        (vec![assign("7:100", integer(1.0))], vec![assign("7:101", alias("7:100"))]),
        (vec![to_other.clone(), assign("7:100", integer(1.0))], vec![assign("7:100", integer(1.0)), to_other.clone()]),
        // The component opens a screen that a copy of the instance alone does not take along.
        (vec![go("20:999"), json!({ "connectionType": "CLOSE" })], vec![assign("7:100", integer(1.0)), json!({ "connectionType": "BACK" })]),
        (vec![older.clone()], vec![assign("7:100", integer(2.0))]),
        (vec![assign("7:100", integer(1.0))], vec![older]),
        (vec![beside], vec![when(is_one("7:101"), vec![], vec![json!({ "connectionType": "BACK" })])]),
        (vec![library_mode], vec![to_mode("7:80", "7:81")]),
    ] {
        let mut raw = raw.clone();
        let mut link = swap("60:1", &other);
        link["actions"] = json!(component);
        raw_node(&mut raw, &layer)["prototypeInteractions"] = json!([link]);
        let (mut opened, raw) = open(&save(&doc, Some(&raw), &[]));
        let inside = instance(&opened).children[0].id.clone();
        let next = PrototypeLink { inherited: false, ..sequence(Some(&link_of(&opened, &inside)), own.clone()) };
        let edited = apply(&mut opened, vec![links(&inside, vec![next])]).unwrap();
        let (saved, archive) = open(&save(&opened, Some(&raw), &edited));
        let link = |doc: &ParsedFigDocument| instance(doc).children[0].interactions[0].clone();
        assert_eq!(link(&saved).source["actions"], json!(own), "over {component:?}");
        // The agent reads the same, before and after.
        let told = |doc: &ParsedFigDocument| json!(context::describe(doc, instance(doc), context::Reach::Selection, |_| true).screens[0].links);
        assert_eq!(told(&saved)[0]["actions"], told(&opened)[0]["actions"]);
        let copy = |doc: &ParsedFigDocument, raw: &RawFigArchive| {
            let html = export_nodes_to_figma_clipboard(doc, &[id.clone()], Some(raw)).unwrap().html;
            instance(&parse_figma_clipboard(&html, None).unwrap()).children[0].interactions.iter().map(|link| link.source["actions"].as_array().unwrap().len()).collect::<Vec<_>>()
        };
        assert_eq!((copy(&opened, &raw), copy(&saved, &archive)), (vec![own.len()], vec![own.len()]));
    }

    // What only the component says would count again: its flags over a new transition, and all of it over a new
    // action, which the panel creates with nothing but the destination.
    let mut raw = raw;
    let mut link = swap("60:1", &other);
    link["actions"][0]["transitionShouldSmartAnimate"] = json!(true);
    link["actions"][0]["extraScrollOffset"] = json!({ "x": 4.0, "y": 8.0 });
    raw_node(&mut raw, &layer)["prototypeInteractions"] = json!([link]);
    let (opened, raw) = open(&save(&doc, Some(&raw), &[]));
    let inside = instance(&opened).children[0].id.clone();
    let inherited = PrototypeLink { inherited: false, ..link_of(&opened, &inside) };
    let mut new = inherited.clone();
    new.source["actions"] = json!([{ "connectionType": "INTERNAL_NODE", "navigationType": "SWAP_STATE", "transitionNodeID": guid(&other) }]);
    (new.transition, new.duration_ms) = ("INSTANT_TRANSITION".into(), 300.0);
    for (next, expected) in [
        (PrototypeLink { transition: "DISSOLVE".into(), ..inherited }, ("DISSOLVE", 500.0, json!({ "x": 4.0, "y": 8.0 }))),
        (new, ("INSTANT_TRANSITION", 300.0, json!({ "x": 0.0, "y": 0.0 }))),
    ] {
        let mut opened = opened.clone();
        let edited = apply(&mut opened, vec![links(&inside, vec![next])]).unwrap();
        let (saved, _) = open(&save(&opened, Some(&raw), &edited));
        let link = &instance(&saved).children[0].interactions[0];
        let action = &link.source["actions"][0];
        assert_eq!((link.transition.as_str(), link.duration_ms, action["extraScrollOffset"].clone()), expected);
        assert_eq!((link.easing.as_str(), action["transitionShouldSmartAnimate"] == true), ("OUT_CUBIC", false));
    }
}

#[test]
fn an_override_of_one_field_keeps_the_rest_of_the_action_of_the_component() {
    let (doc, raw) = native();
    let (id, _, other, layer) = family(&doc, &raw);
    let check = |component: Value, change: Value, expected: Value| {
        let mut raw = raw.clone();
        let inner = override_key(&mut raw, &layer);
        let mut link = swap("60:1", &other);
        link["actions"] = json!([component]);
        raw_node(&mut raw, &layer)["prototypeInteractions"] = json!([link]);
        raw_node(&mut raw, &id)["symbolData"]["symbolOverrides"] = json!([{ "guidPath": { "guids": [inner] },
            "prototypeInteractions": [{ "id": guid("60:1"), "isDeleted": false, "actions": [change] }] }]);
        let (opened, _) = open(&save(&doc, Some(&raw), &[]));
        assert_eq!(instance(&opened).children[0].interactions[0].source["actions"], json!([expected]), "{change}");
    };
    for (component, change, field) in [
        (swap("60:1", &other)["actions"][0].clone(), json!({ "transitionNodeID": guid("20:999") }), "transitionNodeID"),
        (swap("60:1", &other)["actions"][0].clone(), json!({ "navigationType": "NAVIGATE" }), "navigationType"),
        (assign("7:100", integer(1.0)), json!({ "targetVariableData": integer(2.0) }), "targetVariableData"),
        (assign("7:100", integer(1.0)), json!({ "targetVariable": { "id": { "guid": guid("7:101") } } }), "targetVariable"),
        (to_mode("7:90", "7:91"), json!({ "targetVariableModeID": guid("7:92") }), "targetVariableModeID"),
    ] {
        check(component.clone(), change.clone(), {
            let mut expected = component;
            expected[field] = change[field].clone();
            expected
        });
    }
    // A variable of a library has a key and no ID, and it is another one all the same.
    let library = json!({ "connectionType": "SET_VARIABLE", "targetVariable": { "id": { "assetRef": { "key": "chave", "version": "1:1" } } },
        "targetVariableData": integer(2.0) });
    for component in [swap("60:1", &other)["actions"][0].clone(), assign("7:100", integer(1.0))] {
        check(component, library.clone(), library.clone());
    }
}

#[test]
fn a_list_of_actions_does_not_fit_in_the_older_fields_and_the_save_says_so() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Fluxo.fig");
    let close = json!({ "connectionType": "BACK" });
    for actions in [vec![go(PIX), go(PIX)], vec![go(PIX), close.clone()], vec![go(PIX), assign("7:100", integer(1.0))]] {
        let (doc, raw) = with_raw("20:110", old_link(PIX));
        let (doc, raw) = open(&save(&doc, Some(&older_schema(raw, &["prototypeInteractions"])), &[]));
        let saved = link_of(&doc, "20:110");
        let mut ws = crate::workspace::WorkspaceState::empty();
        ws.raw_archives.insert(doc.id.clone(), raw);
        ws.documents = vec![doc];
        let request = TransactionRequest {
            doc_id: ws.documents[0].id.clone(), label: "Editar ligação".into(), source: "user".into(), coalesce_key: None,
            ops: vec![links("20:110", vec![sequence(Some(&saved), actions.clone())])],
        };
        execute_transaction(&mut ws.documents[0], &mut ws.history, &request).unwrap();
        let warning = crate::workspace::save_document(&mut ws, 0, &path, None).unwrap().warning;
        assert_eq!(warning.as_deref(), Some("Este arquivo guarda só uma ligação por camada. Algumas alterações não foram salvas."), "{actions:?}");
        assert_eq!(link_of(&open(&std::fs::read(&path).unwrap()).0, "20:110"), saved);
    }
}

#[test]
fn copying_to_figma_leaves_the_private_variables_of_other_files_behind() {
    let (mut doc, raw) = with_variables();
    let from = child(&doc, HOME);
    // The second argument of this function is a mode, which has its own IDs.
    let mode = json!({ "value": { "alias": { "guid": guid("7:91") } }, "dataType": "ALIAS" });
    let alias = json!({ "value": { "alias": { "guid": guid("7:101") } }, "dataType": "ALIAS" });
    let lookup = json!({ "dataType": "EXPRESSION", "value": { "expressionValue": { "expressionFunction": "VAR_MODE_LOOKUP", "expressionArguments": [alias, mode] } } });
    apply(&mut doc, vec![links(&from, vec![sequence(None, vec![assign("7:100", lookup), go(PIX)])])]).unwrap();
    let used = link_of(&doc, &from).id;
    let mut library = create_blank_document("Biblioteca".into(), DocumentRole::DesignSystem, None);
    for (index, id) in [used.as_str(), PIX, "7:91"].into_iter().enumerate() {
        let set = format!("8:{index}");
        library.variable_collections.push(serde_json::from_value(json!({ "id": set, "name": "Privada", "defaultModeId": "8:9",
            "modes": [{ "modeId": "8:9", "name": "Único" }] })).unwrap());
        library.variables.push(serde_json::from_value(json!({ "id": id, "docId": library.id, "name": "segredo", "collectionId": set,
            "collectionName": "", "valueType": "FLOAT", "value": 1, "modeValues": {} })).unwrap());
    }
    let html = export_workspace_clipboard(&doc, &[HOME.into(), PIX.into()], Some(&raw), &[library]).unwrap().html;
    let pasted = parse_figma_clipboard(&html, None).unwrap();
    let mut names: Vec<_> = pasted.variables.iter().map(|v| v.name.as_str()).chain(pasted.variable_collections.iter().map(|c| c.name.as_str())).collect();
    names.sort();
    assert_eq!(names, ["Estado", "count", "total"]);
}

#[test]
fn copying_an_instance_takes_the_variables_that_the_links_of_its_other_variants_use() {
    let (mut doc, raw) = native_with_set();
    let (id, _, other, _) = family(&doc, &raw);
    doc.variable_collections.push(serde_json::from_value(json!({ "id": "7:90", "name": "Estado", "defaultModeId": "7:91",
        "modes": [{ "modeId": "7:91", "name": "Claro" }] })).unwrap());
    doc.variables.push(serde_json::from_value(json!({ "id": "7:100", "docId": doc.id, "name": "count", "collectionId": "7:90",
        "collectionName": "", "valueType": "FLOAT", "value": 1, "modeValues": {} })).unwrap());
    let edited = apply(&mut doc, vec![links(&other, vec![sequence(None, vec![assign("7:100", integer(2.0))])])]).unwrap();
    let (doc, raw) = open(&save(&doc, Some(&raw), &edited));
    let copy = |ids: &[String]| {
        let html = export_nodes_to_figma_clipboard(&doc, ids, Some(&raw)).unwrap().html;
        parse_figma_clipboard(&html, None).unwrap().variables.iter().map(|v| (v.id.clone(), v.name.clone())).collect::<Vec<_>>()
    };
    assert_eq!(copy(&[id]), [("7:100".to_string(), "count".to_string())]);
    assert!(copy(&[child(&doc, PIX)]).is_empty());

    // The same when the component and its variables are in another open file.
    let (screens, raw) = sample();
    let ds = crate::figma::showcase::generate_showcase_ds_fig().unwrap();
    let (mut library, _) = parse_fig_bytes_with_archive(&ds, None, "DS".into(), DocumentRole::DesignSystem).unwrap();
    library.variables.push(crate::figma::parser::RawFigmaVariable { doc_id: library.id.clone(), ..doc.variables[0].clone() });
    fn link_symbols(node: &mut FigNode) {
        if node.node_type == "SYMBOL" {
            node.interactions = vec![sequence(None, vec![assign("7:100", integer(2.0))])];
        }
        node.children.iter_mut().for_each(link_symbols);
    }
    library.pages.iter_mut().for_each(link_symbols);
    let html = export_workspace_clipboard(&screens, &[HOME.into()], Some(&raw), &[library]).unwrap().html;
    assert!(parse_figma_clipboard(&html, None).unwrap().variables.iter().any(|v| v.id == "7:100"));
}

#[test]
fn a_condition_that_only_the_file_knows_does_not_block_the_actions_beside_it() {
    let (doc, mut raw) = sample();
    let functions = &mut raw.schema.definitions.iter_mut().find(|d| d.name == "ExpressionFunction").unwrap().fields;
    let mut newer = functions.last().unwrap().clone();
    (newer.name, newer.value) = ("NEWER_THAN_BRAID".into(), 9_000);
    functions.push(newer);
    raw.raw_schema_deflated.clear();
    let mut condition = is_one("7:100");
    condition["value"]["expressionValue"]["expressionFunction"] = json!("NEWER_THAN_BRAID");
    let beside = |then: Value| json!({ "connectionType": "CONDITIONAL", "conditions": [condition, is_one("7:100")],
        "conditionalActions": [{ "actions": [then] }, { "actions": [] }] });
    let slow = |duration: f64| json!({ "connectionType": "INTERNAL_NODE", "navigationType": "NAVIGATE", "transitionNodeID": guid(PIX), "transitionDuration": duration });
    let saved = |wait: f64| vec![when(condition.clone(), vec![slow(wait)], vec![]), beside(slow(wait)), assign("7:100", condition.clone())];
    raw_node(&mut raw, HOME)["prototypeInteractions"] = json!([{ "id": guid("9:1"), "event": { "interactionType": "ON_CLICK" }, "actions": saved(0.5) }]);
    let (mut doc, raw) = open(&save(&doc, Some(&raw), &[]));
    let before = link_of(&doc, HOME);
    let mut next = saved(0.25);
    next[1]["conditions"][1] = is_one("7:101");
    next[2]["transitionDuration"] = json!(1.0);
    // A new condition can only use what this version writes.
    let mut unknown = condition.clone();
    unknown["value"]["expressionValue"]["expressionArguments"][1] = integer(2.0);
    let bad = sequence(Some(&before), vec![when(unknown, vec![], vec![]), next[1].clone()]);
    assert!(apply(&mut doc, vec![links(HOME, vec![bad])]).is_err());
    let edited = apply(&mut doc, vec![links(HOME, vec![sequence(Some(&before), next.clone())])]).unwrap();
    let (after, _) = open(&save(&doc, Some(&raw), &edited));
    assert_eq!(link_of(&after, HOME).source["actions"], json!(next));
}
