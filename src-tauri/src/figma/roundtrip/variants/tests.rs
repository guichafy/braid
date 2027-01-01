//! Instances inside instances. The files are built here, with the structure Figma saves:
//! an `INSTANCE` has no children and an inner layer is changed by a path of override keys.
use super::*;
use crate::editor::{
    create_blank_document, execute_transaction,
    history::EditorHistoryStore,
    ops::{EditorOp, NodePatch, TextPatch},
    TransactionRequest,
};
use crate::figma::parser::{parse_fig_bytes_with_archive, DocumentRole, Paint, RawFigArchive, RgbaColor};

const CARD: &str = "5:1";
const PHOTO: &str = "5:2";
const TITLE: &str = "5:3";
const LIST: &str = "5:10";
const FIRST: &str = "5:11";
const SECOND: &str = "5:12";
const USE: &str = "5:20";

fn open(bytes: &[u8]) -> (ParsedFigDocument, RawFigArchive) {
    parse_fig_bytes_with_archive(bytes, None, "Lista.fig".into(), DocumentRole::Screen).unwrap()
}

fn save(doc: &ParsedFigDocument, raw: &RawFigArchive, edited: &[String]) -> Vec<u8> {
    let edited = edited.iter().cloned().collect();
    serialize_document_to_fig_bytes(doc, Some(raw), &edited, &HashSet::new()).unwrap()
}

fn key(id: &str) -> Value {
    parse_guid_to_value(id)
}

fn solid(r: f64) -> Value {
    json!([{ "type": "SOLID", "visible": true, "opacity": 1.0, "blendMode": "NORMAL",
        "color": { "r": r, "g": 0.0, "b": 0.0, "a": 1.0 } }])
}

fn change(id: &str, parent: &str, kind: &str, name: &str, extra: Value) -> Value {
    let position = format!("{}", (b'!' + id.split(':').nth(1).unwrap().parse::<u8>().unwrap()) as char);
    let mut out = json!({
        "guid": key(id), "phase": "CREATED", "type": kind, "name": name, "visible": true, "opacity": 1.0,
        "parentIndex": { "guid": key(parent), "position": position },
        "size": { "x": 100.0, "y": 50.0 }, "strokeWeight": 0.0,
        "transform": { "m00": 1.0, "m01": 0.0, "m02": 0.0, "m10": 0.0, "m11": 1.0, "m12": 0.0 },
    });
    for (field, value) in extra.as_object().unwrap() {
        out[field] = value.clone();
    }
    out
}

fn of(symbol: &str, overrides: Value) -> Value {
    json!({ "symbolData": { "symbolID": key(symbol), "symbolOverrides": overrides, "uniformScaleFactor": 1.0 } })
}

/// How Figma saves that an instance has another name than its component.
fn named(symbol: &str, name: &str) -> Value {
    json!({ "guidPath": { "guids": [key(symbol)] }, "name": name })
}

/// "Lista" shows two cards. The first has its own title, and the screen changes the photo of the second.
fn nested() -> Vec<Value> {
    vec![
        change(CARD, "0:1", "SYMBOL", "Card", json!({ "fillPaints": solid(0.1) })),
        change(PHOTO, CARD, "RECTANGLE", "Foto", json!({ "fillPaints": solid(0.2) })),
        change(TITLE, CARD, "TEXT", "Título", json!({
            "fontSize": 12.0, "fontName": { "family": "Inter", "style": "Regular", "postscript": "Inter-Regular" },
            "textData": { "characters": "Título" }, "fillPaints": solid(0.3),
            "letterSpacing": { "value": 0.0, "units": "PERCENT" },
        })),
        change(LIST, "0:1", "SYMBOL", "Lista", json!({})),
        change(FIRST, LIST, "INSTANCE", "Primeiro", of(CARD, json!([
            named(CARD, "Primeiro"),
            { "guidPath": { "guids": [key(TITLE)] }, "textData": { "characters": "Um" } },
        ]))),
        change(SECOND, LIST, "INSTANCE", "Segundo", of(CARD, json!([named(CARD, "Segundo")]))),
        change(USE, "0:1", "INSTANCE", "Minha lista", of(LIST, json!([
            { "guidPath": { "guids": [key(SECOND), key(PHOTO)] }, "name": "Praia", "fillPaints": solid(0.9) },
            { "guidPath": { "guids": [key(SECOND)] }, "opacity": 0.5 },
            named(LIST, "Minha lista"),
        ]))),
    ]
}

/// A file with these layers next to the ones every new document has.
fn file(changes: Vec<Value>) -> (ParsedFigDocument, RawFigArchive) {
    let blank = create_blank_document("Lista".into(), DocumentRole::Screen, None);
    let bytes = serialize_document_to_fig_bytes(&blank, None, &HashSet::new(), &HashSet::new()).unwrap();
    let (_, mut raw) = open(&bytes);
    let nodes = raw.raw_message["nodeChanges"].as_array_mut().unwrap();
    let page = nodes.iter().find(|n| n["type"] == "CANVAS").unwrap()["guid"].clone();
    nodes.extend(changes.into_iter().map(|mut c| {
        if c["parentIndex"]["guid"] == key("0:1") {
            c["parentIndex"]["guid"] = page.clone();
        }
        c
    }));
    sort_node_changes_by_guid(nodes);
    open(&repack(&raw))
}

fn repack(raw: &RawFigArchive) -> Vec<u8> {
    let canvas = encode_kiwi_canvas_payload(
        &raw.schema, Some(&raw.raw_schema_deflated), &raw.root_name, &raw.magic, raw.figma_version, true, &raw.raw_message,
    ).unwrap();
    package_zip_archive("Lista", &canvas, &raw.extra_zip_files, None).unwrap()
}

fn apply(doc: &mut ParsedFigDocument, ops: Vec<EditorOp>) -> Vec<String> {
    let request = TransactionRequest {
        doc_id: doc.id.clone(), label: "Editar".into(), source: "user".into(), coalesce_key: None, ops,
    };
    execute_transaction(doc, &mut EditorHistoryStore::default(), &request).unwrap().outcome.mutated_node_ids
}

fn update(id: &str, patch: NodePatch) -> EditorOp {
    EditorOp::UpdateNode { node_id: id.into(), patch }
}

fn red(value: f64) -> Vec<Paint> {
    vec![Paint {
        paint_type: "SOLID".into(), visible: true, opacity: 1.0, color: Some(RgbaColor { r: value, g: 0.0, b: 0.0, a: 1.0 }),
        image_hash: None, bound_variable: None, gradient_stops: vec![], gradient_transform: None, image_scale_mode: None,
    }]
}

fn shade(node: &FigNode) -> f64 {
    (node.fills[0].color.as_ref().unwrap().r * 10.0).round() / 10.0
}

fn words(node: &FigNode) -> &str {
    &node.text.as_ref().unwrap().characters
}

fn raw_change<'a>(raw: &'a RawFigArchive, id: &str) -> &'a Value {
    raw.raw_message["nodeChanges"].as_array().unwrap().iter().find(|n| n["guid"] == key(id)).unwrap()
}

fn edit_at<'a>(raw: &'a RawFigArchive, id: &str, path: &[&str]) -> &'a Value {
    let path: Vec<_> = path.iter().map(|id| key(id)).collect();
    raw_change(raw, id)["symbolData"]["symbolOverrides"].as_array().unwrap().iter()
        .find(|e| e["guidPath"]["guids"] == json!(path)).unwrap_or(&Value::Null)
}

fn node<'a>(doc: &'a ParsedFigDocument, id: &str) -> &'a FigNode {
    find_node(doc, id).unwrap()
}

#[test]
fn nested_instances_show_the_changes_of_every_level() {
    let (doc, _) = file(nested());
    let [first, second] = node(&doc, USE).children.as_slice() else { panic!("the list has two cards") };
    assert_eq!((words(&first.children[1]), words(&second.children[1])), ("Um", "Título"));
    assert_eq!((shade(&first.children[0]), shade(&second.children[0])), (0.2, 0.9));
    assert_eq!((second.children[0].name.as_str(), second.opacity, first.opacity), ("Praia", 0.5, 1.0));
    // The component itself shows its cards without the changes made on the screen.
    assert_eq!(shade(&node(&doc, SECOND).children[0]), 0.2);
    let mut layers = Vec::new();
    doc.pages.iter().for_each(|page| walk(page, &mut layers));
    let ids: HashSet<_> = layers.iter().map(|n| &n.id).collect();
    assert_eq!(ids.len(), layers.len());
}

#[test]
fn an_override_can_replace_the_component_of_a_nested_instance() {
    let mut changes = nested();
    changes.push(change("5:30", "0:1", "SYMBOL", "Aviso", json!({ "fillPaints": solid(0.6) })));
    changes.push(change("5:31", "5:30", "RECTANGLE", "Ícone", json!({ "fillPaints": solid(0.7) })));
    changes.push(change("5:40", "0:1", "INSTANCE", "Com aviso", of(LIST, json!([
        { "guidPath": { "guids": [key(FIRST)] }, "overriddenSymbolID": key("5:30") },
    ]))));
    let (doc, raw) = file(changes);
    let swapped = &node(&doc, "5:40").children[0];
    assert_eq!((swapped.children.len(), swapped.children[0].name.as_str()), (1, "Ícone"));
    assert_eq!(swapped.instance_ref.as_ref().unwrap().symbol_id.as_deref(), Some("5:30"));
    let edited = vec!["5:40".to_string()];
    let (_, after) = open(&save(&doc, &raw, &edited));
    assert_eq!(edit_at(&after, "5:40", &[FIRST])["overriddenSymbolID"], key("5:30"));
}

/// Figma shows the name of the component unless the instance has another one in its own change, which also survives a swap.
#[test]
fn the_name_of_an_instance_is_saved_where_figma_reads_it() {
    let mut changes = nested();
    changes.push(change("5:30", "0:1", "SYMBOL", "Outro", json!({})));
    let swapped = |fields: Value| {
        let mut edit = json!({ "guidPath": { "guids": [key(FIRST)] }, "overriddenSymbolID": key("5:30") });
        edit.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
        edit
    };
    changes.push(change("5:40", "0:1", "INSTANCE", "Lista", of(LIST, json!([swapped(json!({}))]))));
    changes.push(change("5:41", "0:1", "INSTANCE", "Lista", of(LIST, json!([swapped(json!({ "name": "Meu" }))]))));
    let (mut doc, raw) = file(changes);
    assert_eq!(node(&doc, "5:40").children[0].name, "Outro");
    assert_eq!(node(&doc, "5:41").children[0].name, "Meu");

    let edited = apply(&mut doc, ["5:40", "5:41"].into_iter().map(|id| faded(id, 0.5))
        .chain([update(USE, NodePatch { name: Some("Nova".into()), ..Default::default() })]).collect());
    let copies = run(&mut doc, json!({ "op": "duplicate_nodes", "nodeIds": [USE] })).unwrap().created_node_ids;
    let (_, after) = open(&save(&doc, &raw, &[edited, copies.clone()].concat()));
    assert_eq!(edit_at(&after, USE, &[LIST])["name"], "Nova");
    assert_eq!(edit_at(&after, &copies[0], &[LIST])["name"], "Nova Copy");
    assert_eq!(edit_at(&after, "5:40", &[FIRST]).get("name"), None);
    assert_eq!(edit_at(&after, "5:41", &[FIRST])["name"], "Meu");
    let own = raw_change(&after, "5:40")["symbolData"]["symbolOverrides"].as_array().unwrap().iter().find(|edit| edit["guidPath"]["guids"] == json!([key(LIST)]));
    assert_eq!(own.and_then(|edit| edit.get("name")), None);
}

/// Only a name that the person gave is a change of the instance. The others follow the component, as in Figma.
#[test]
fn a_name_that_nobody_gave_is_not_saved_as_a_change() {
    let mut changes = nested();
    changes.push(change("5:40", "0:1", "INSTANCE", "Lista", of(LIST, json!([]))));
    changes.push(change("5:60", "0:1", "FRAME", "Botão", json!({ "isStateGroup": true })));
    changes.push(change("5:61", "5:60", "SYMBOL", "Tipo=Normal", json!({})));
    changes.push(change("5:62", "5:60", "SYMBOL", "Tipo=Forte", json!({})));
    // An older version of Braid gave this one the name of its first variant.
    changes.push(change("5:42", "0:1", "INSTANCE", "Tipo=Normal", of("5:62", json!([]))));
    changes.push(change("5:43", "0:1", "INSTANCE", "Botão", of("5:61", json!([]))));
    changes.push(change("5:44", "0:1", "INSTANCE", "Enviar", of("5:61", json!([named("5:61", "Enviar")]))));
    let (mut doc, raw) = file(changes);
    let rename = |id: &str, name: &str| update(id, NodePatch { name: Some(name.into()), ..Default::default() });
    let mut history = EditorHistoryStore::default();
    let request = TransactionRequest {
        doc_id: doc.id.clone(), label: "Renomear".into(), source: "user".into(), coalesce_key: None,
        ops: [rename(LIST, "Coleção"), rename("5:60", "Ação")].into_iter().chain(["5:40", USE, "5:42", "5:43", "5:44"].map(|id| faded(id, 0.5))).collect(),
    };
    let edited = execute_transaction(&mut doc, &mut history, &request).unwrap().outcome.mutated_node_ids;
    let names = |doc: &ParsedFigDocument| ["5:40", USE, "5:43", "5:44"].map(|id| node(doc, id).name.clone());
    assert_eq!(names(&doc), ["Coleção", "Minha lista", "Ação", "Enviar"]);
    let (opened, after) = open(&save(&doc, &raw, &edited));
    assert_eq!(names(&opened), names(&doc));
    let saved = |id: &str, symbol: &str| edit_at(&after, id, &[symbol]).get("name").cloned();
    assert_eq!([saved("5:40", LIST), saved("5:42", "5:62"), saved("5:43", "5:61")], [None, None, None]);
    assert_eq!([saved(USE, LIST), saved("5:44", "5:61")], [Some(json!("Minha lista")), Some(json!("Enviar"))]);
    crate::editor::undo_document(&mut doc, &mut history).unwrap();
    assert_eq!(names(&doc), ["Lista", "Minha lista", "Botão", "Enviar"]);

    // The name of a set also reaches a component that enters it. A name with the look of a variant can be given.
    let request = TransactionRequest {
        doc_id: doc.id.clone(), label: "Mover".into(), source: "user".into(), coalesce_key: None,
        ops: vec![serde_json::from_value(json!({ "op": "reparent_node", "nodeId": LIST, "newParentId": "5:60", "index": 0 })).unwrap(),
            rename("5:43", "Total = 10"), faded("5:40", 0.4)],
    };
    let edited = execute_transaction(&mut doc, &mut history, &request).unwrap().outcome.mutated_node_ids;
    assert_eq!(names(&doc), ["Botão", "Minha lista", "Total = 10", "Enviar"]);
    let (_, after) = open(&save(&doc, &raw, &edited));
    assert_eq!([edit_at(&after, "5:40", &[LIST]).get("name"), edit_at(&after, "5:43", &["5:61"]).get("name")], [None, Some(&json!("Total = 10"))]);
}

#[test]
fn a_component_inside_itself_is_read_without_layers_instead_of_looping() {
    let (doc, _) = file(vec![
        change("5:50", "0:1", "SYMBOL", "A", json!({})),
        change("5:51", "5:50", "INSTANCE", "B dentro de A", of("5:60", json!([]))),
        change("5:60", "0:1", "SYMBOL", "B", json!({})),
        change("5:61", "5:60", "INSTANCE", "A dentro de B", of("5:50", json!([]))),
        change("5:70", "0:1", "INSTANCE", "Uso", of("5:50", json!([]))),
    ]);
    assert!(node(&doc, "5:70").children[0].children[0].children.is_empty());
}

#[test]
fn saving_without_edits_changes_nothing_and_writes_no_virtual_layer() {
    let (doc, raw) = file(nested());
    let (_, after) = open(&save(&doc, &raw, &[]));
    // Saving always writes the order of the layers again, in its own notation.
    let content = |raw: &RawFigArchive| {
        let mut nodes = raw.raw_message["nodeChanges"].as_array().unwrap().clone();
        nodes.iter_mut().filter_map(|n| n.get_mut("parentIndex")).for_each(|p| p["position"] = json!(""));
        nodes
    };
    for (saved, original) in content(&after).iter().zip(&content(&raw)) {
        assert_eq!(saved, original);
    }
    // Touching every layer without changing it is the strictest version of the same promise.
    let mut layers = Vec::new();
    doc.pages.iter().for_each(|page| walk(page, &mut layers));
    let all: Vec<_> = layers.iter().map(|n| n.id.clone()).collect();
    let (_, after) = open(&save(&doc, &raw, &all));
    let ids = |raw: &RawFigArchive| raw.raw_message["nodeChanges"].as_array().unwrap().iter()
        .map(|n| n["guid"].to_string()).collect::<Vec<_>>();
    assert_eq!(ids(&after), ids(&raw));
    assert!(!after.raw_message.to_string().contains("\"sessionID\":20000000"));
    for id in [FIRST, SECOND, USE] {
        assert_eq!(raw_change(&after, id)["symbolData"], raw_change(&raw, id)["symbolData"], "{id}");
    }
}

#[test]
fn editing_an_inner_layer_is_saved_with_its_whole_path() {
    let (mut doc, raw) = file(nested());
    let first = &node(&doc, USE).children[0];
    let (photo, title) = (first.children[0].id.clone(), first.children[1].id.clone());
    let edited = apply(&mut doc, vec![
        update(&photo, NodePatch { fills: Some(red(0.8)), visible: Some(false), ..Default::default() }),
        update(&title, NodePatch { text: Some(TextPatch { characters: Some("Dois".into()), ..Default::default() }), ..Default::default() }),
    ]);
    let (opened, after) = open(&save(&doc, &raw, &edited));
    let first = &node(&opened, USE).children[0];
    assert_eq!((shade(&first.children[0]), first.children[0].visible, words(&first.children[1])), (0.8, false, "Dois"));
    assert_eq!(edit_at(&after, USE, &[FIRST, TITLE])["textData"]["characters"], "Dois");
    // The other card and the component stay as they were.
    assert_eq!(edit_at(&after, USE, &[SECOND, PHOTO]), edit_at(&raw, USE, &[SECOND, PHOTO]));
    assert_eq!(words(&node(&opened, FIRST).children[1]), "Um");
}

#[test]
fn nested_grid_and_live_control_survive_history_save_and_relayout() {
    use crate::editor::{layout::recompute_document_layouts, redo_document, undo_document};
    use crate::figma::grid::{Grid, Kind, Track};

    let mut changes = nested();
    changes[4]["overrideKey"] = key("6:11");
    changes.push(change("5:21", "0:1", "INSTANCE", "Outra lista", of(LIST, json!([]))));
    let (mut doc, raw) = file(changes);
    let first = &node(&doc, USE).children[0];
    let track = |id: &str, value| Track { id: id.into(), kind: Kind::Fixed, value };
    let grid = Some(Box::new(Grid {
        columns: vec![track("7:1", 20.), track("7:2", 30.), track("7:3", 40.)],
        rows: vec![track("7:4", 50.)], column_gap: 5., column_span: 2, ..Grid::default()
    }));
    let cell = Some(Box::new(Grid {
        column_anchor: Some("7:2".into()), row_anchor: Some("7:4".into()), column_span: 2, ..Grid::default()
    }));
    let layout = AutoLayout {
        mode: "GRID".into(), spacing: 0., padding_left: 0., padding_right: 0., padding_top: 0., padding_bottom: 0.,
        primary_align: "MIN".into(), counter_align: "MIN".into(), primary_sizing: "FIXED".into(),
        counter_sizing: "FIXED".into(), wrap: false,
    };
    let request = TransactionRequest {
        doc_id: doc.id.clone(), label: "Editar grade".into(), source: "user".into(), coalesce_key: None,
        ops: vec![
            update(&first.id, NodePatch { auto_layout: Some(layout), grid: grid.clone(), live_control: Some(true), ..Default::default() }),
            update(&first.children[0].id, NodePatch { grid: cell.clone(), ..Default::default() }),
        ],
    };
    let check = |doc: &ParsedFigDocument| {
        let first = &node(doc, USE).children[0];
        assert_eq!(first.live_control, Some(true));
        assert_eq!(first.grid, grid);
        assert_eq!(first.auto_layout.as_ref().unwrap().mode, "GRID");
        let photo = &first.children[0];
        assert_eq!(photo.grid, cell);
        assert_eq!((photo.x, photo.y, photo.width, photo.height), (25., 0., 75., 50.));
        for other in [node(doc, FIRST), &node(doc, "5:21").children[0], &node(doc, USE).children[1]] {
            assert!(other.grid.is_none() && other.live_control.is_none() && other.children[0].grid.is_none());
        }
    };
    let mut history = EditorHistoryStore::default();
    let edited = execute_transaction(&mut doc, &mut history, &request).unwrap().outcome.mutated_node_ids;
    check(&doc);
    undo_document(&mut doc, &mut history).unwrap();
    let first = &node(&doc, USE).children[0];
    assert!(first.grid.is_none() && first.live_control.is_none() && first.children[0].grid.is_none());
    redo_document(&mut doc, &mut history).unwrap();
    check(&doc);
    let (mut opened, after) = open(&save(&doc, &raw, &edited));
    check(&opened);
    recompute_document_layouts(&mut opened);
    check(&opened);
    assert_eq!(edit_at(&after, USE, &["6:11"])["gridColumnSpan"], 2);
    assert_eq!(edit_at(&after, USE, &["6:11", PHOTO])["gridColumnAnchor"], key("7:2"));
    assert_eq!(raw_change(&after, FIRST)["symbolData"], raw_change(&raw, FIRST)["symbolData"]);
    assert_eq!(raw_change(&after, "5:21")["symbolData"], raw_change(&raw, "5:21")["symbolData"]);

    // Older files cannot encode GRID in stackMode. Use those same paths in their own schema.
    let mut legacy = raw.schema.clone();
    let mode = legacy.definitions.iter_mut().find(|d| d.name == "StackMode").unwrap();
    mode.fields.retain(|f| f.name != "GRID");
    let (_, archive) = open(&encode_kiwi_canvas_payload(
        &legacy, None, &raw.root_name, &raw.magic, raw.figma_version, true, &raw.raw_message,
    ).unwrap());
    let (mut reopened, _) = open(&save(&doc, &archive, &edited));
    recompute_document_layouts(&mut reopened);
    check(&reopened);
}

#[test]
fn an_inner_instance_can_override_placement_and_control_then_follow_its_component_again() {
    let mut changes = nested();
    changes[4]["gridColumnSpan"] = json!(2);
    changes[4]["gridColumnAnchor"] = key("7:1");
    changes[4]["pluginData"] = json!([
        { "pluginID": "braid", "key": "liveControl", "value": "true" },
        { "pluginID": "braid", "key": "boundVariables", "value": r#"{"opacity":"7:2"}"# },
    ]);
    let (mut doc, raw) = file(changes);
    let first = node(&doc, USE).children[0].id.clone();
    let base = node(&doc, FIRST).clone();
    let automatic = Some(Box::default());
    let edited = apply(&mut doc, vec![update(&first, NodePatch {
        grid: automatic.clone(), live_control: Some(false), ..Default::default()
    })]);
    let (mut opened, saved) = open(&save(&doc, &raw, &edited));
    let child = node(&opened, &first);
    assert_eq!(child.grid, automatic);
    assert_eq!(child.live_control, Some(false));
    assert_eq!(child.bound_variables["opacity"], "7:2");
    let edited = apply(&mut opened, vec![update(&first, NodePatch {
        grid: base.grid.clone(), live_control: base.live_control, ..Default::default()
    })]);
    let (again, reset) = open(&save(&opened, &saved, &edited));
    assert_eq!(node(&again, &first).grid, base.grid);
    assert_eq!(node(&again, &first).live_control, Some(true));
    assert!(edit_at(&reset, USE, &[FIRST]).is_null());
}

#[test]
fn editing_a_component_cell_does_not_pin_its_old_grid_or_control_on_outer_instances() {
    use crate::figma::grid::Grid;
    let mut changes = nested();
    changes[4]["gridColumnSpan"] = json!(2);
    changes[4]["pluginData"] = json!([{ "pluginID": "braid", "key": "liveControl", "value": "true" }]);
    changes.push(change("5:21", "0:1", "INSTANCE", "Duas linhas", of(LIST, json!([
        { "guidPath": { "guids": [key(FIRST)] }, "gridRowSpan": 2 },
    ]))));
    changes.push(change("5:22", "0:1", "INSTANCE", "Quatro colunas", of(LIST, json!([
        { "guidPath": { "guids": [key(FIRST)] }, "gridColumnSpan": 4,
          "pluginData": [{ "pluginID": "braid", "key": "liveControl", "value": "false" }] },
    ]))));
    let (mut doc, raw) = file(changes);
    let mut edited = apply(&mut doc, vec![update(FIRST, NodePatch {
        grid: Some(Box::new(Grid { column_span: 3, ..Default::default() })), live_control: Some(false), ..Default::default()
    })]);
    let check = |doc: &ParsedFigDocument| {
        for (id, spans) in [(USE, (3, 1)), ("5:21", (3, 2)), ("5:22", (4, 1))] {
            let cell = &node(doc, id).children[0];
            let grid = cell.grid.as_ref().unwrap();
            assert_eq!((grid.column_span, grid.row_span), spans, "{id}");
            assert_eq!(cell.live_control, Some(false), "{id}");
        }
    };
    check(&doc);
    edited.extend(apply(&mut doc, [USE, "5:21", "5:22"].map(|id|
        update(id, NodePatch { opacity: Some(0.5), ..Default::default() })
    ).to_vec()));
    let (opened, saved) = open(&save(&doc, &raw, &edited));
    check(&opened);
    for id in [USE, "5:21", "5:22"] {
        assert_eq!(edit_at(&saved, id, &[FIRST]), edit_at(&raw, id, &[FIRST]), "{id}");
    }
}

#[test]
fn editing_a_component_reaches_its_instances_without_becoming_their_own_change() {
    let (mut doc, raw) = file(nested());
    let mut edited = apply(&mut doc, vec![update(PHOTO, NodePatch { fills: Some(red(0.4)), ..Default::default() })]);
    let list = node(&doc, USE);
    assert_eq!((shade(&list.children[0].children[0]), shade(&list.children[1].children[0])), (0.4, 0.9));
    edited.extend(apply(&mut doc, vec![update(USE, NodePatch { opacity: Some(0.7), ..Default::default() })]));
    let (_, after) = open(&save(&doc, &raw, &edited));
    assert!(edit_at(&after, USE, &[FIRST, PHOTO]).is_null());
    assert_eq!(edit_at(&after, USE, &[SECOND, PHOTO]), edit_at(&raw, USE, &[SECOND, PHOTO]));
}

#[test]
fn a_layer_added_to_or_removed_from_a_component_reaches_its_instances() {
    let (mut doc, raw) = file(nested());
    let mut edited = apply(&mut doc, vec![
        EditorOp::DuplicateNodes { node_ids: vec![PHOTO.into()], offset_x: None, offset_y: None },
        EditorOp::DeleteNodes { node_ids: vec![TITLE.into()] },
    ]);
    let names = |doc: &ParsedFigDocument| -> Vec<Vec<String>> {
        node(doc, USE).children.iter().map(|card| card.children.iter().map(|c| c.name.clone()).collect()).collect()
    };
    let shown = names(&doc);
    assert_eq!(shown[0].len(), 2);
    assert_eq!(shown[1][0], "Praia");
    edited.extend(apply(&mut doc, vec![update(USE, NodePatch { opacity: Some(0.7), ..Default::default() })]));
    let deleted = HashSet::from([TITLE.to_string()]);
    let edited = edited.into_iter().collect();
    let bytes = serialize_document_to_fig_bytes(&doc, Some(&raw), &edited, &deleted).unwrap();
    let (opened, after) = open(&bytes);
    assert_eq!(names(&opened), shown);
    assert!(!after.raw_message.to_string().contains("\"sessionID\":20000000"));
}

#[test]
fn copies_and_new_instances_keep_following_the_links_of_the_component() {
    let mut changes = nested();
    changes[3]["prototypeInteractions"] = json!([{ "id": key("6:1"), "event": { "interactionType": "ON_CLICK" },
        "actions": [{ "connectionType": "URL", "connectionURL": "https://example.com" }] }]);
    let (mut doc, raw) = file(changes);
    let symbol = node(&doc, LIST).clone();
    let page = doc.pages[0].id.clone();
    let source = doc.id.clone();
    let placed = crate::editor::components::instantiate_symbol_in_doc(&mut doc, &page, &symbol, &source, 0.0, 0.0).unwrap();
    let mut edited = apply(&mut doc, vec![EditorOp::DuplicateNodes { node_ids: vec![USE.into()], offset_x: None, offset_y: None }]);
    edited.push(placed);
    let (opened, after) = open(&save(&doc, &raw, &edited));
    for id in &edited {
        assert_eq!(raw_change(&after, id)["type"], "INSTANCE");
        assert!(node(&opened, id).interactions[0].inherited, "{id}");
    }
}

#[test]
fn editing_the_older_link_of_a_component_keeps_the_one_of_every_level() {
    let mut changes = nested();
    // The card and its photo, the card and the photo inside the list, and both again from the screen.
    for change in [0, 1] {
        changes[change]["connectionType"] = json!("BACK");
        changes[change]["transitionDuration"] = json!(0.25);
    }
    changes[5]["symbolData"]["symbolOverrides"] = json!([CARD, PHOTO].map(|id| json!({ "guidPath": { "guids": [key(id)] }, "transitionDuration": 0.5 })));
    for edit in [0, 1] {
        changes[6]["symbolData"]["symbolOverrides"][edit]["transitionDuration"] = json!(0.9);
    }
    let (mut doc, raw) = file(changes);
    let durations = |doc: &ParsedFigDocument| {
        [node(doc, CARD), &node(doc, LIST).children[1], &node(doc, USE).children[1]]
            .map(|card| [card, &card.children[0]].map(|layer| layer.interactions[0].duration_ms))
    };
    let expected = [[250.0; 2], [500.0; 2], [900.0; 2]];
    assert_eq!(durations(&doc), expected);
    let ops = [CARD, PHOTO].map(|id| {
        let mut links = node(&doc, id).interactions.clone();
        links[0].trigger = "MOUSE_UP".into();
        update(id, NodePatch { interactions: Some(links), ..Default::default() })
    });
    let edited = apply(&mut doc, ops.to_vec());
    let (opened, _) = open(&save(&doc, &raw, &edited));
    assert_eq!(node(&opened, PHOTO).interactions[0].trigger, "MOUSE_UP");
    assert_eq!(durations(&opened), expected);
}

#[test]
fn an_instance_nobody_edited_changes_only_the_older_links_that_its_component_outdated() {
    let mut changes = nested();
    for change in [0, 1] {
        changes[change]["connectionType"] = json!("BACK");
        changes[change]["transitionDuration"] = json!(0.25);
    }
    let link = |id: &str| json!({ "guidPath": { "guids": [key(id)] }, "transitionDuration": 0.5 });
    let mut root = link(CARD);
    root["styleIdForFill"] = json!({ "guid": key("90:1") });
    let gone = json!({ "guidPath": { "guids": [key("90:2")] }, "size": { "x": 7.0, "y": 7.0 } });
    changes[5]["symbolData"] = json!({ "symbolID": key(CARD), "symbolOverrides": [root, link(PHOTO)], "uniformScaleFactor": 2.0 });
    changes[5]["derivedSymbolData"] = json!([gone]);
    let (doc, raw) = file(changes);
    let (doc, raw) = open(&save(&doc, &raw, &[]));
    let was = raw_change(&raw, SECOND);
    let saved = |ops: Vec<EditorOp>| {
        let mut doc = doc.clone();
        let edited = apply(&mut doc, ops);
        open(&save(&doc, &raw, &edited))
    };
    let durations = |doc: &ParsedFigDocument| {
        let card = &node(doc, LIST).children[1];
        [card, &card.children[0]].map(|layer| layer.interactions[0].duration_ms)
    };

    let rename = || NodePatch { name: Some("Outro".into()), ..Default::default() };
    for id in [CARD, PHOTO] {
        assert_eq!(raw_change(&saved(vec![update(id, rename())]).1, SECOND), was, "{id}");
    }

    let relink = |id: &str| {
        let mut links = node(&doc, id).interactions.clone();
        links[0].trigger = "MOUSE_UP".into();
        update(id, NodePatch { interactions: Some(links), ..Default::default() })
    };
    let (opened, after) = saved(vec![relink(CARD), relink(PHOTO)]);
    assert_eq!(durations(&opened), [500.0; 2]);
    let without_links = |change: &Value| {
        let mut change = change.clone();
        change.as_object_mut().unwrap().retain(|key, _| !prototype::is_link_field(key));
        for edit in change["symbolData"]["symbolOverrides"].as_array_mut().unwrap() {
            edit.as_object_mut().unwrap().retain(|key, _| !prototype::is_link_field(key));
        }
        change
    };
    assert_eq!(without_links(raw_change(&after, SECOND)), without_links(was));

    // Editing the instance itself also keeps its scale.
    let (_, after) = saved(vec![update(SECOND, rename())]);
    assert_eq!(raw_change(&after, SECOND)["symbolData"]["uniformScaleFactor"], 2.0);
}

/// As in a file saved by Figma: the instance has its final size, and the layout only brings the letters.
#[test]
fn a_scaled_instance_shows_enlarged_layers_that_still_follow_the_component() {
    for scale in [2.0, f64::from(1.3_f32)] {
        let mut changes = nested();
        changes[1]["size"] = json!({ "x": 20.0, "y": 10.0 });
        changes[1]["transform"]["m02"] = json!(14.4_f32);
        changes[1]["cornerRadius"] = json!(4.0);
        changes[1]["strokeWeight"] = json!(1.0);
        let words = json!({ "guidPath": { "guids": [key(TITLE)] }, "textData": { "characters": "Dois" }, "fontSize": 11.0 });
        let letters = json!({ "guidPath": { "guids": [key(TITLE)] }, "derivedTextData": { "layoutSize": { "x": 200.0, "y": 100.0 } } });
        let mut using = of(CARD, json!([words]));
        using["symbolData"]["uniformScaleFactor"] = json!(scale);
        using["derivedSymbolData"] = json!([letters]);
        using["size"] = json!({ "x": 100.0 * scale, "y": 50.0 * scale });
        changes.push(change("5:40", "0:1", "INSTANCE", "Ampliado", using));
        let (mut doc, raw) = file(changes);
        let near = |a: f64, b: f64| (a - b).abs() < 1e-4;
        let card = node(&doc, "5:40").clone();
        let [photo, title] = [card.children[0].clone(), card.children[1].clone()];
        for (shown, component) in [(photo.x, 14.4), (photo.width, 20.0), (photo.corner_radius, 4.0), (photo.stroke_weight, 1.0), (title.width, 100.0),
            (title.text.as_ref().unwrap().font_size, 11.0), (card.width, 100.0)] {
            assert!(near(shown, component * scale), "{shown} is not {component} by {scale}");
        }

        // Editing something else writes no measure, and the copy has the size of the original when Figma enlarges it.
        let mut edited = apply(&mut doc, vec![
            update(&title.id, NodePatch { opacity: Some(0.5), ..Default::default() }),
            EditorOp::DuplicateNodes { node_ids: vec!["5:40".into()], offset_x: None, offset_y: None },
        ]);
        let copy = edited.iter().find(|id| node(&doc, id).node_type == "INSTANCE").unwrap().clone();
        let (opened, after) = open(&save(&doc, &raw, &edited));
        for id in ["5:40", &copy] {
            let saved = &raw_change(&after, id)["symbolData"];
            assert_eq!(saved["uniformScaleFactor"], scale, "{id}");
            let edits: Vec<_> = saved["symbolOverrides"].as_array().unwrap().iter().filter(|edit| edit["guidPath"]["guids"][0] != key(CARD)).collect();
            assert_eq!(edits.len(), 1, "{id}: {edits:?}");
            assert_eq!((&edits[0]["fontSize"], &edits[0]["opacity"], edits[0].get("size")), (&json!(11.0), &json!(0.5), None), "{id}");
            let again = &node(&opened, id).children[0];
            let box_of = |layer: &FigNode| [layer.x, layer.width, layer.height, layer.corner_radius, layer.stroke_weight];
            assert!(box_of(again).into_iter().zip(box_of(&photo)).all(|(a, b)| near(a, b)), "{id}: {again:?}");
        }

        // A size chosen on the screen goes to the override in the measure of the component.
        let patch = NodePatch { text: Some(TextPatch { font_size: Some(30.0 * scale), ..Default::default() }), ..Default::default() };
        edited.extend(apply(&mut doc, vec![update(&title.id, patch), update(PHOTO, NodePatch { corner_radius: Some(6.0), ..Default::default() })]));
        let (opened, after) = open(&save(&doc, &raw, &edited));
        assert_eq!(edit_at(&after, "5:40", &[TITLE])["fontSize"], 30.0);
        for (when, doc) in [("in memory", &doc), ("saved", &opened)] {
            let card = node(doc, "5:40");
            assert!(near(card.children[0].corner_radius, 6.0 * scale), "{when}: {}", card.children[0].corner_radius);
            assert!(near(card.children[1].text.as_ref().unwrap().font_size, 30.0 * scale), "{when}");
        }
    }
}

/// What Figma writes where a layer follows a property of its component.
fn follows(field: &str, property: &str) -> Value {
    json!({ "variableField": field, "variableData": { "dataType": "PROP_REF", "value": { "propRefValue": { "defId": key(property) } } } })
}

/// "Etiqueta" has a text, a layer to show and an icon to choose. "Painel" has one inside, and passes its own text on.
fn with_properties() -> Vec<Value> {
    let words = |text: &str| json!({ "textValue": { "characters": text, "lines": [{ "lineType": "PLAIN" }] } });
    let given = |property: &str, value: Value, variable: Value| json!({ "defID": key(property), "value": value, "varValue": variable });
    let style = json!({ "family": "Inter", "style": "Regular", "postscript": "Inter-Regular" });
    let passes_on = json!({ "dataType": "PROP_REF", "value": { "propRefValue": { "defId": key("7:4") } } });
    vec![
        change("6:1", "0:1", "SYMBOL", "Ícone A", json!({ "fillPaints": solid(0.1) })),
        change("6:2", "6:1", "RECTANGLE", "Forma A", json!({})),
        change("6:3", "0:1", "SYMBOL", "Ícone B", json!({ "fillPaints": solid(0.2) })),
        change("6:4", "6:3", "RECTANGLE", "Forma B", json!({})),
        change("6:10", "0:1", "SYMBOL", "Etiqueta", json!({ "componentPropDefs": [
            { "id": key("7:1"), "name": "Texto", "type": "TEXT", "initialValue": words("Texto") },
            { "id": key("7:2"), "name": "Mostrar", "type": "BOOL", "initialValue": { "boolValue": true } },
            { "id": key("7:3"), "name": "Ícone", "type": "INSTANCE_SWAP", "initialValue": { "guidValue": key("6:1") } },
        ] })),
        change("6:11", "6:10", "TEXT", "Rótulo", json!({ "fontSize": 12.0, "fontName": style, "textData": { "characters": "Texto" },
            "parameterConsumptionMap": { "entries": [follows("TEXT_DATA", "7:1")] } })),
        change("6:12", "6:10", "RECTANGLE", "Marca", json!({ "parameterConsumptionMap": { "entries": [follows("VISIBLE", "7:2")] } })),
        change("6:13", "6:10", "INSTANCE", "Troca", {
            let mut icon = of("6:1", json!([]));
            icon["parameterConsumptionMap"] = json!({ "entries": [follows("OVERRIDDEN_SYMBOL_ID", "7:3")] });
            icon
        }),
        change("6:20", "0:1", "SYMBOL", "Painel", json!({ "componentPropDefs": [
            { "id": key("7:4"), "name": "Título", "type": "TEXT", "initialValue": words("Painel") },
        ] })),
        change("6:21", "6:20", "INSTANCE", "Etiqueta", {
            let mut label = of("6:10", json!([]));
            label["componentPropAssignments"] = json!([given("7:1", words("Painel"), passes_on)]);
            label
        }),
        change("6:30", "0:1", "INSTANCE", "Com valores", {
            let mut label = of("6:10", json!([]));
            let variable = json!({ "dataType": "ALIAS", "resolvedDataType": "TEXT_DATA", "value": { "alias": { "guid": key("8:1") } } });
            label["componentPropAssignments"] = json!([given("7:1", words("Da variável"), variable),
                given("7:2", json!({ "boolValue": false }), json!({})), given("7:3", json!({ "guidValue": key("6:3") }), json!({}))]);
            label
        }),
        change("6:31", "0:1", "INSTANCE", "Painel", {
            let mut panel = of("6:20", json!([
                { "guidPath": { "guids": [key("6:21")] }, "componentPropAssignments": [given("7:2", json!({ "boolValue": false }), json!({}))] },
            ]));
            panel["componentPropAssignments"] = json!([given("7:4", words("Vendas"), json!({}))]);
            panel
        }),
        change("8:1", "0:1", "VARIABLE", "titulo", json!({ "variableResolvedType": "STRING" })),
    ]
}

#[test]
fn an_instance_shows_the_values_it_gives_to_the_properties_of_its_component() {
    let (mut doc, raw) = file(with_properties());
    let shown = |label: &FigNode| {
        let icon = &label.children[2];
        (label.children[0].text.as_ref().unwrap().characters.clone(), label.children[1].visible, icon.children[0].name.clone())
    };
    let expect = |words: &str, visible: bool, icon: &str| (words.to_owned(), visible, icon.to_owned());
    let all = |doc: &ParsedFigDocument| [shown(node(doc, "6:10")), shown(node(doc, "6:30")), shown(&node(doc, "6:20").children[0]), shown(&node(doc, "6:31").children[0])];
    assert_eq!(all(&doc), [expect("Texto", true, "Forma A"), expect("Da variável", false, "Forma B"), expect("Painel", true, "Forma A"), expect("Vendas", false, "Forma A")]);
    let words = node(&doc, "6:30").children[0].clone();
    assert_eq!((words.bound_variables["TEXT_DATA"].as_str(), &words.playback.variable_bindings["TEXT_DATA"]), ("titulo", &json!("8:1")));
    assert_eq!(words.component_prop_refs["characters"], "7:1");
    let values = &node(&doc, "6:30").instance_ref.as_ref().unwrap().component_prop_values;
    assert_eq!((&values["Texto"], &values["Mostrar"], &values["Ícone"]), (&json!("Da variável"), &json!(false), &json!("6:3")));

    // An edit to something else writes none of these values again.
    let other = apply(&mut doc, vec![update("6:30", NodePatch { opacity: Some(0.5), ..Default::default() }), update("6:31", NodePatch { opacity: Some(0.5), ..Default::default() })]);
    let (again, after) = open(&save(&doc, &raw, &other));
    assert_eq!(all(&again), all(&doc));
    for id in ["6:30", "6:31"] {
        assert_eq!(raw_change(&after, id)["componentPropAssignments"], raw_change(&raw, id)["componentPropAssignments"], "{id}");
        let edits = raw_change(&after, id)["symbolData"]["symbolOverrides"].as_array().unwrap();
        assert!(edits.iter().all(|edit| ["textData", "visible", "overriddenSymbolID"].iter().all(|key| edit.get(key).is_none())), "{id}: {edits:?}");
    }

    // An edit to the layer goes to the property, where Figma looks for it.
    let text = |words: &str| NodePatch { text: Some(TextPatch { characters: Some(words.into()), ..Default::default() }), ..Default::default() };
    let (first, second) = (node(&doc, "6:30").clone(), node(&doc, "6:31").children[0].clone());
    let mut edited = apply(&mut doc, vec![update(&first.children[0].id, text("Novo")), update(&first.children[1].id, NodePatch { visible: Some(true), ..Default::default() }),
        update(&second.children[0].id, text("Lucro"))]);
    edited.extend(crate::editor::components::set_instance_property(std::slice::from_mut(&mut doc), 0, "6:30", "Ícone", json!("6:1")).unwrap());
    let (again, after) = open(&save(&doc, &raw, &edited));
    assert_eq!(all(&again), [expect("Texto", true, "Forma A"), expect("Novo", true, "Forma A"), expect("Painel", true, "Forma A"), expect("Lucro", false, "Forma A")]);
    let given = &raw_change(&after, "6:30")["componentPropAssignments"];
    assert_eq!(given[0]["value"]["textValue"]["characters"], "Novo");
    assert_eq!(given[0]["varValue"]["value"]["textDataValue"]["characters"], "Novo");
    assert_eq!((&given[1]["value"]["boolValue"], &given[2]["value"]["guidValue"]), (&json!(true), &key("6:1")));
    // "Painel" has the value that it passes on.
    let panel = raw_change(&after, "6:31");
    assert_eq!(panel["componentPropAssignments"][0]["value"]["textValue"]["characters"], "Lucro");
    assert_eq!(panel["symbolData"]["symbolOverrides"][0]["componentPropAssignments"].as_array().unwrap().len(), 1);
}

fn with_text(words: &str) -> NodePatch {
    NodePatch { text: Some(TextPatch { characters: Some(words.into()), ..Default::default() }), ..Default::default() }
}

fn faded(id: &str, opacity: f64) -> EditorOp {
    update(id, NodePatch { opacity: Some(opacity), ..Default::default() })
}

#[test]
fn a_property_changes_only_when_every_layer_that_follows_it_does() {
    let mut changes = with_properties();
    let second = changes.iter().position(|c| c["guid"] == key("6:13")).unwrap();
    let mut echo = changes[second - 2].clone();
    (echo["guid"], echo["name"]) = (key("6:14"), json!("Eco"));
    echo["parentIndex"]["position"] = json!("x");
    changes.insert(second + 1, echo);
    let mut line = changes[second - 1].clone();
    (line["guid"], line["name"]) = (key("6:15"), json!("Divisor"));
    line["parentIndex"]["position"] = json!("y");
    changes.insert(second + 2, line);
    // As the versions before this one saved the edit of a layer that follows a property.
    let older = json!([{ "guidPath": { "guids": [key("6:15")] }, "visible": true }]);
    changes.iter_mut().find(|c| c["guid"] == key("6:30")).unwrap()["symbolData"]["symbolOverrides"] = older;
    let (mut doc, raw) = file(changes);
    let layers = |doc: &ParsedFigDocument| {
        let label = node(doc, "6:30");
        let text = |at: usize| label.children[at].text.as_ref().unwrap().characters.clone();
        assert_eq!([0, 1, 3, 4].map(|at| label.children[at].name.as_str()), ["Rótulo", "Marca", "Eco", "Divisor"]);
        ([text(0), text(3)], [label.children[1].visible, label.children[4].visible])
    };
    let expect = |first: &str, second: &str, visible: [bool; 2]| ([first.to_owned(), second.to_owned()], visible);
    let given = |raw: &RawFigArchive| raw_change(raw, "6:30")["componentPropAssignments"].clone();
    let ids: Vec<String> = node(&doc, "6:30").children.iter().map(|layer| layer.id.clone()).collect();
    assert_eq!(layers(&doc), expect("Da variável", "Da variável", [false, true]));

    let mut edited = apply(&mut doc, vec![faded("6:30", 0.5)]);
    let (opened, after) = open(&save(&doc, &raw, &edited));
    assert_eq!((layers(&opened), given(&after)), (layers(&doc), given(&raw)));

    // One of two layers is a change of this layer alone.
    edited.extend(apply(&mut doc, vec![update(&ids[0], with_text("Novo"))]));
    let (opened, after) = open(&save(&doc, &raw, &edited));
    assert_eq!((layers(&opened), given(&after)), (expect("Novo", "Da variável", [false, true]), given(&raw)));

    // Both of them change the property, and neither needs a change of its own anymore.
    let show = |id: &str, visible: bool| update(id, NodePatch { visible: Some(visible), ..Default::default() });
    edited.extend(apply(&mut doc, vec![update(&ids[3], with_text("Novo")), show(&ids[1], true), show(&ids[4], false)]));
    let (opened, after) = open(&save(&doc, &raw, &edited));
    assert_eq!(layers(&opened), expect("Novo", "Novo", [true, false]));
    assert_eq!(given(&after)[0]["value"]["textValue"]["characters"], "Novo");
    let edits = raw_change(&after, "6:30")["symbolData"]["symbolOverrides"].as_array().unwrap();
    assert!(edits.iter().all(|edit| edit.get("textData").is_none()), "{edits:?}");
}

#[test]
fn a_property_that_a_nested_instance_passes_on_stays_connected() {
    let mut changes = with_properties();
    let variable = json!({ "dataType": "ALIAS", "resolvedDataType": "TEXT_DATA", "value": { "alias": { "guid": key("8:1") } } });
    let mut bound = changes.iter().find(|c| c["guid"] == key("6:31")).unwrap().clone();
    bound["guid"] = key("6:32");
    bound["componentPropAssignments"][0]["varValue"] = variable;
    changes.push(bound);
    let (mut doc, raw) = file(changes);
    let words = |doc: &ParsedFigDocument, id: &str| node(doc, id).children[0].children[0].clone();
    let nested = |raw: &RawFigArchive, id: &str| raw_change(raw, id)["symbolData"]["symbolOverrides"].as_array().unwrap().iter()
        .find(|edit| edit["guidPath"]["guids"] == json!([key("6:21")])).unwrap()["componentPropAssignments"].clone();

    let mut edited = apply(&mut doc, vec![faded("6:31", 0.5), faded("6:32", 0.5)]);
    let (opened, after) = open(&save(&doc, &raw, &edited));
    for id in ["6:31", "6:32"] {
        assert_eq!(nested(&after, id), nested(&raw, id), "{id}");
        assert_eq!(raw_change(&after, id)["componentPropAssignments"], raw_change(&raw, id)["componentPropAssignments"], "{id}");
    }
    assert_eq!(words(&opened, "6:32").bound_variables["TEXT_DATA"], "titulo");

    // An edit to the layer, or to the property in the panel, goes to the instance that passes it on.
    let inner = words(&doc, "6:31").id.clone();
    edited.extend(apply(&mut doc, vec![update(&inner, with_text("Lucro"))]));
    edited.extend(crate::editor::components::set_instance_property(std::slice::from_mut(&mut doc), 0, "6:32", "Título", json!("Custo")).unwrap());
    let (opened, after) = open(&save(&doc, &raw, &edited));
    for (id, expected) in [("6:31", "Lucro"), ("6:32", "Custo")] {
        for (when, doc) in [("in memory", &doc), ("saved", &opened)] {
            assert_eq!(words(doc, id).text.as_ref().unwrap().characters, expected, "{id} {when}");
        }
        assert_eq!(node(&opened, id).instance_ref.as_ref().unwrap().component_prop_values["Título"], expected, "{id}");
        assert_eq!(raw_change(&after, id)["componentPropAssignments"][0]["value"]["textValue"]["characters"], expected, "{id}");
        assert_eq!(nested(&after, id), nested(&raw, id), "{id}");
    }
}

#[test]
fn another_variant_keeps_the_words_typed_over_a_property() {
    let words = |text: &str| json!({ "textValue": { "characters": text } });
    let style = json!({ "family": "Inter", "style": "Regular", "postscript": "Inter-Regular" });
    let label = |id: &str, parent: &str| change(id, parent, "TEXT", "Rótulo", json!({ "fontSize": 12.0, "fontName": style, "textData": { "characters": "Padrão" },
        "parameterConsumptionMap": { "entries": [follows("TEXT_DATA", "7:1")] } }));
    let mark = |id: &str, parent: &str| change(id, parent, "RECTANGLE", "Marca", json!({ "parameterConsumptionMap": { "entries": [follows("VISIBLE", "7:2")] } }));
    let mut using = of("6:41", json!([]));
    using["componentPropAssignments"] = json!([{ "defID": key("7:1"), "value": words("Do arquivo") }, { "defID": key("7:2"), "value": { "boolValue": false } }]);
    let (mut doc, _) = file(vec![
        change("6:40", "0:1", "FRAME", "Etiqueta", json!({ "isStateGroup": true, "componentPropDefs": [
            { "id": key("7:1"), "name": "Texto", "type": "TEXT", "initialValue": words("Padrão") },
            { "id": key("7:2"), "name": "Mostrar", "type": "BOOL", "initialValue": { "boolValue": true } },
            { "id": key("7:3"), "name": "Tipo", "type": "VARIANT" }] })),
        change("6:41", "6:40", "SYMBOL", "Tipo=A", json!({})), label("6:42", "6:41"), mark("6:43", "6:41"),
        change("6:44", "6:40", "SYMBOL", "Tipo=B", json!({})), label("6:45", "6:44"), mark("6:46", "6:44"),
        change("6:50", "0:1", "INSTANCE", "Etiqueta", using),
    ]);
    let id = node(&doc, "6:50").children[0].id.clone();
    let switch = |doc: &mut ParsedFigDocument, to: &str| {
        let wanted = HashMap::from([("Tipo".to_owned(), to.to_owned())]);
        crate::editor::components::switch_instance_variant(std::slice::from_mut(doc), 0, "6:50", &wanted).unwrap();
        let label = node(doc, "6:50");
        assert_eq!(label.instance_ref.as_ref().unwrap().symbol_id.as_deref(), Some(if to == "A" { "6:41" } else { "6:44" }));
        (label.children[0].text.as_ref().unwrap().characters.clone(), label.children[1].visible)
    };
    assert_eq!(switch(&mut doc.clone(), "B"), ("Do arquivo".into(), false));
    apply(&mut doc, vec![update(&id, with_text("Novo"))]);
    assert_eq!(switch(&mut doc, "B"), ("Novo".into(), false));
    assert_eq!(node(&doc, "6:50").instance_ref.as_ref().unwrap().component_prop_values["Texto"], "Novo");
}

/// An icon that someone enlarged inside a component, in an instance of this component that is enlarged too.
#[test]
fn scales_of_nested_instances_add_up() {
    let mut changes = nested();
    changes[5]["symbolData"]["uniformScaleFactor"] = json!(3.0);
    changes[6]["symbolData"]["uniformScaleFactor"] = json!(2.0);
    let (mut doc, raw) = file(changes);
    let size = |doc: &ParsedFigDocument, id: &str| node(doc, id).children[1].children[1].text.as_ref().unwrap().font_size;
    let second = |doc: &ParsedFigDocument| [size(doc, USE), node(doc, LIST).children[1].children[1].text.as_ref().unwrap().font_size];
    assert_eq!(second(&doc), [72.0, 36.0]);
    assert_eq!(node(&doc, USE).children[0].children[1].text.as_ref().unwrap().font_size, 24.0);

    let title = node(&doc, USE).children[1].children[1].id.clone();
    let patch = NodePatch { text: Some(TextPatch { font_size: Some(60.0), ..Default::default() }), ..Default::default() };
    let edited = apply(&mut doc, vec![update(&title, patch)]);
    let (opened, after) = open(&save(&doc, &raw, &edited));
    assert_eq!(second(&opened), [60.0, 36.0]);
    let edits = raw_change(&after, USE)["symbolData"]["symbolOverrides"].as_array().unwrap().clone();
    let path = json!([key(SECOND), key(TITLE)]);
    // Figma saves a change in the measures of the component of the instance that has it, whatever is enlarged inside.
    assert_eq!(edits.iter().find(|edit| edit["guidPath"]["guids"] == path).unwrap()["fontSize"], 30.0);
    // The component of both follows too.
    let patch = NodePatch { text: Some(TextPatch { font_size: Some(13.0), ..Default::default() }), ..Default::default() };
    apply(&mut doc, vec![update(TITLE, patch)]);
    assert_eq!(second(&doc), [60.0, 39.0]);
    assert_eq!(node(&doc, USE).children[0].children[1].text.as_ref().unwrap().font_size, 26.0);
}

/// The numbers that Figma saved for an instance enlarged 3 times with one of half the size inside.
#[test]
fn the_changes_inside_a_nested_scaled_instance_are_read_in_the_measures_of_the_outer_component() {
    let mut changes = nested();
    changes[5]["symbolData"]["uniformScaleFactor"] = json!(0.5);
    let pixels = |value: f64| json!({ "value": value, "units": "PIXELS" });
    let mut using = of(LIST, json!([
        { "guidPath": { "guids": [key(SECOND)] }, "cornerRadius": 3.0, "strokeWeight": 1.5 },
        { "guidPath": { "guids": [key(SECOND), key(PHOTO)] }, "cornerRadius": 2.5, "strokeWeight": 1.0,
            "effects": [{ "type": "DROP_SHADOW", "visible": true, "radius": 4.0, "spread": 1.0, "offset": { "x": 2.0, "y": 3.0 }, "color": { "r": 0.0, "g": 0.0, "b": 0.0, "a": 1.0 } }] },
        { "guidPath": { "guids": [key(SECOND), key(TITLE)] }, "fontSize": 10.0, "lineHeight": pixels(14.0), "letterSpacing": pixels(2.0) },
    ]));
    using["symbolData"]["uniformScaleFactor"] = json!(3.0);
    changes[6] = change(USE, "0:1", "INSTANCE", "Minha lista", using);
    let (mut doc, raw) = file(changes);
    let look = |doc: &ParsedFigDocument| {
        let card = &node(doc, USE).children[1];
        let (photo, text) = (&card.children[0], card.children[1].text.as_ref().unwrap());
        let shadow = &photo.effects[0];
        [card.corner_radius, card.stroke_weight, photo.corner_radius, photo.stroke_weight, shadow.radius, shadow.spread, shadow.offset_x, shadow.offset_y,
            text.font_size, text.line_height.unwrap(), text.letter_spacing.unwrap()]
    };
    let expected = [9.0, 4.5, 7.5, 3.0, 12.0, 3.0, 6.0, 9.0, 30.0, 42.0, 6.0];
    assert_eq!(look(&doc), expected);

    let photo = node(&doc, USE).children[1].children[0].id.clone();
    let edited = apply(&mut doc, vec![update(&photo, NodePatch { corner_radius: Some(15.0), ..Default::default() })]);
    let (opened, after) = open(&save(&doc, &raw, &edited));
    assert_eq!(look(&opened), [9.0, 4.5, 15.0, 3.0, 12.0, 3.0, 6.0, 9.0, 30.0, 42.0, 6.0]);
    let edits = raw_change(&after, USE)["symbolData"]["symbolOverrides"].as_array().unwrap().clone();
    let saved = |path: Value| edits.iter().find(|edit| edit["guidPath"]["guids"] == path).unwrap().clone();
    assert_eq!(saved(json!([key(SECOND), key(PHOTO)]))["cornerRadius"], 5.0);
    assert_eq!(saved(json!([key(SECOND), key(TITLE)]))["fontSize"], 10.0);
}

#[test]
fn the_grid_inside_a_scaled_instance_of_another_stays_after_each_save() {
    use crate::figma::grid::{Grid, Kind, Track};
    let mut changes = nested();
    changes[5]["symbolData"]["uniformScaleFactor"] = json!(0.5);
    let (mut doc, raw) = file(changes);
    let mut legacy = raw.schema.clone();
    legacy.definitions.iter_mut().find(|d| d.name == "StackMode").unwrap().fields.retain(|f| f.name != "GRID");
    let (_, legacy) = open(&encode_kiwi_canvas_payload(
        &legacy, None, &raw.root_name, &raw.magic, raw.figma_version, true, &raw.raw_message,
    ).unwrap());
    let grid = Some(Box::new(Grid {
        columns: vec![Track { id: "7:1".into(), kind: Kind::Fixed, value: 60. }, Track { id: "7:2".into(), kind: Kind::Flex, value: 2. }],
        rows: vec![Track { id: "7:3".into(), kind: Kind::Fixed, value: 30. }], column_gap: 8., row_gap: 4., ..Grid::default()
    }));
    let layout = AutoLayout {
        mode: "GRID".into(), spacing: 0., padding_left: 0., padding_right: 0., padding_top: 0., padding_bottom: 0.,
        primary_align: "MIN".into(), counter_align: "MIN".into(), primary_sizing: "FIXED".into(),
        counter_sizing: "FIXED".into(), wrap: false,
    };
    let inner = node(&doc, USE).children[1].children[0].id.clone();
    let mut edited = apply(&mut doc, vec![update(&inner, NodePatch { auto_layout: Some(layout), grid: grid.clone(), ..Default::default() })]);
    for mut raw in [raw, legacy] {
        let mut doc = doc.clone();
        for opacity in [0.9, 0.8] {
            edited.extend(apply(&mut doc, vec![faded(USE, opacity)]));
            (doc, raw) = open(&save(&doc, &raw, &edited));
            assert_eq!(node(&doc, USE).children[1].children[0].grid, grid, "opacity {opacity}");
        }
    }
}

#[test]
fn the_look_of_an_enlarged_instance_inside_another_stays_after_each_save() {
    let mut changes = nested();
    changes[5]["symbolData"]["uniformScaleFactor"] = json!(2.0);
    let (mut doc, mut raw) = file(changes);
    let inner = node(&doc, USE).children[1].id.clone();
    let mut edited = apply(&mut doc, vec![update(&inner, NodePatch { corner_radius: Some(20.0), stroke_weight: Some(8.0), ..Default::default() })]);
    for opacity in [0.9, 0.8, 0.7] {
        edited.extend(apply(&mut doc, vec![faded(USE, opacity)]));
        (doc, raw) = open(&save(&doc, &raw, &edited));
        let second = &node(&doc, USE).children[1];
        assert_eq!((second.corner_radius, second.stroke_weight), (20.0, 8.0), "opacity {opacity}");
        edited.clear();
    }
}

#[test]
fn a_detached_instance_passes_its_scale_on() {
    let mut changes = nested();
    changes[6]["symbolData"]["uniformScaleFactor"] = json!(2.0);
    let (mut doc, raw) = file(changes);
    let size = |doc: &ParsedFigDocument| node(doc, USE).children[0].children[1].text.as_ref().unwrap().font_size;
    let mut edited = apply(&mut doc, vec![EditorOp::DetachInstance { node_id: USE.into() }]);
    let (mut opened, _) = open(&save(&doc, &raw, &edited));
    for doc in [&mut doc, &mut opened] {
        assert_eq!((node(doc, USE).node_type.as_str(), size(doc)), ("FRAME", 24.0));
        let patch = NodePatch { text: Some(TextPatch { font_size: Some(13.0), ..Default::default() }), ..Default::default() };
        edited = apply(doc, vec![update(TITLE, patch)]);
        assert_eq!(size(doc), 26.0, "{edited:?}");
    }
}

#[test]
fn a_scaled_instance_follows_the_place_of_the_layers_after_a_save() {
    for (scale, inside) in [(1.3, 1.0), (1.37, 1.0), (1.3, 1.37)] {
        let mut changes = nested();
        changes[1]["size"] = json!({ "x": 21.0, "y": 11.0 });
        changes[1]["transform"]["m02"] = json!(10.7_f32);
        changes[4]["symbolData"]["uniformScaleFactor"] = json!(inside);
        changes[6]["symbolData"]["uniformScaleFactor"] = json!(scale);
        let (mut doc, raw) = file(changes);
        let edited = apply(&mut doc, vec![faded(USE, 0.9)]);
        let (mut doc, _) = open(&save(&doc, &raw, &edited));
        apply(&mut doc, vec![update(PHOTO, NodePatch { x: Some(3.0), width: Some(40.0), ..Default::default() })]);
        let photo = &node(&doc, USE).children[0].children[0];
        for (shown, component) in [(photo.x, 3.0), (photo.width, 40.0)] {
            assert!((shown - component * scale * inside).abs() < 1e-4, "{shown} is not {component} by {scale} and {inside}");
        }
    }
}

#[test]
fn a_component_chosen_in_an_enlarged_place_takes_its_size() {
    let mut changes = with_properties();
    for (at, radius) in [("6:1", 3.0), ("6:3", 5.0)] {
        changes.iter_mut().find(|c| c["guid"] == key(at)).unwrap()["cornerRadius"] = json!(radius);
    }
    let icon = changes.iter_mut().find(|c| c["guid"] == key("6:13")).unwrap();
    icon["symbolData"]["uniformScaleFactor"] = json!(2.0);
    icon["size"] = json!({ "x": 200.0, "y": 100.0 });
    let (mut doc, raw) = file(changes);
    let look = |doc: &ParsedFigDocument| {
        let icon = &node(doc, "6:30").children[2];
        (icon.children[0].name.clone(), icon.width, icon.children[0].width, icon.corner_radius)
    };
    assert_eq!(look(&doc), ("Forma B".into(), 200.0, 200.0, 10.0));
    let edited = crate::editor::components::set_instance_property(std::slice::from_mut(&mut doc), 0, "6:30", "Ícone", json!("6:1")).unwrap();
    let (opened, _) = open(&save(&doc, &raw, &edited));
    for (when, doc) in [("in memory", &doc), ("saved", &opened)] {
        assert_eq!(look(doc), ("Forma A".into(), 200.0, 200.0, 6.0), "{when}");
    }
}

#[test]
fn line_height_follows_the_unit_figma_saved() {
    let text = |id: &str, height: Value| change(id, "0:1", "TEXT", "Texto", json!({
        "fontSize": 18.0, "fontName": { "family": "Inter", "style": "Regular", "postscript": "Inter-Regular" },
        "textData": { "characters": "Uma linha" }, "lineHeight": height,
    }));
    let (mut doc, raw) = file(vec![
        text("5:1", json!({ "value": 1.4, "units": "RAW" })),
        text("5:2", json!({ "value": 100.0, "units": "PERCENT" })),
        text("5:3", json!({ "value": 24.0, "units": "PIXELS" })),
    ]);
    let height = |doc: &ParsedFigDocument, id: &str| node(doc, id).text.as_ref().unwrap().line_height;
    assert_eq!((height(&doc, "5:1"), height(&doc, "5:2"), height(&doc, "5:3")), (Some(25.2), None, Some(24.0)));

    let all: Vec<_> = ["5:1", "5:2", "5:3"].map(String::from).to_vec();
    let (_, after) = open(&save(&doc, &raw, &all));
    for id in &all {
        assert_eq!(raw_change(&after, id)["lineHeight"], raw_change(&raw, id)["lineHeight"]);
    }
    let patch = NodePatch { text: Some(TextPatch { line_height: Some(30.0), ..Default::default() }), ..Default::default() };
    let edited = apply(&mut doc, vec![update("5:1", patch)]);
    let (opened, after) = open(&save(&doc, &raw, &edited));
    assert_eq!(height(&opened, "5:1"), Some(30.0));
    assert_eq!(raw_change(&after, "5:1")["lineHeight"]["units"], "PIXELS");
}

#[test]
fn a_proportional_line_height_follows_the_font_size() {
    let text = |id: &str, height: Value| change(id, "0:1", "TEXT", "Texto", json!({
        "fontSize": 18.0, "fontName": { "family": "Inter", "style": "Regular", "postscript": "Inter-Regular" },
        "textData": { "characters": "Uma linha" }, "lineHeight": height,
    }));
    let (mut doc, raw) = file(vec![
        text("5:1", json!({ "value": 1.4, "units": "RAW" })),
        text("5:2", json!({ "value": 100.0, "units": "PERCENT" })),
        text("5:3", json!({ "value": 24.0, "units": "PIXELS" })),
    ]);
    let ids = ["5:1", "5:2", "5:3"];
    let size = |id: &str| update(id, NodePatch { text: Some(TextPatch { font_size: Some(36.0), ..Default::default() }), ..Default::default() });
    let edited = apply(&mut doc, ids.map(size).to_vec());
    let heights = |doc: &ParsedFigDocument| ids.map(|id| node(doc, id).text.as_ref().unwrap().line_height);
    assert_eq!(heights(&doc), [Some(50.4), None, Some(24.0)]);
    let (opened, after) = open(&save(&doc, &raw, &edited));
    assert_eq!(heights(&opened), heights(&doc));
    for id in ids {
        assert_eq!(raw_change(&after, id)["lineHeight"], raw_change(&raw, id)["lineHeight"]);
    }
    let (pasted, _) = copy(&opened, &after, "5:1");
    assert_eq!(node(&pasted, "5:1").text, node(&opened, "5:1").text);
}

#[test]
fn a_duplicate_is_still_an_instance_of_the_same_component() {
    let (mut doc, raw) = file(nested());
    let edited = apply(&mut doc, vec![EditorOp::DuplicateNodes { node_ids: vec![USE.into()], offset_x: None, offset_y: None }]);
    let (opened, after) = open(&save(&doc, &raw, &edited));
    assert_eq!(raw_change(&after, &edited[0])["type"], "INSTANCE");
    let copy = node(&opened, &edited[0]);
    assert_eq!((words(&copy.children[0].children[1]), shade(&copy.children[1].children[0])), ("Um", 0.9));
    assert_eq!(copy.children[1].opacity, 0.5);
    let list = json!(raw_change(&after, USE)["symbolData"]["symbolOverrides"]);
    let copied = raw_change(&after, &edited[0])["symbolData"]["symbolOverrides"].as_array().unwrap().clone();
    assert_eq!(copied.len(), list.as_array().unwrap().len(), "{copied:?}");
    assert!(edit_at(&after, &edited[0], &[FIRST, TITLE]).is_null());
}

fn copy(doc: &ParsedFigDocument, raw: &RawFigArchive, id: &str) -> (ParsedFigDocument, RawFigArchive) {
    let clip = export_nodes_to_figma_clipboard(doc, &[id.into()], Some(raw)).unwrap();
    crate::figma::parser::parse_figma_clipboard_with_archive(&clip.html, None).unwrap()
}

/// What Figma demands of an instance: a component in the same file, no layers of its own and paths that exist.
fn assert_instances_are_native(raw: &RawFigArchive, expected: usize) {
    let changes = raw.raw_message["nodeChanges"].as_array().unwrap();
    let ids: HashSet<_> = changes.iter().map(|c| c["guid"].to_string()).collect();
    assert_eq!(ids.len(), changes.len(), "every layer has its own ID");
    let keys: Vec<_> = changes.iter().filter_map(|c| c.get("overrideKey")).collect();
    let instances: Vec<_> = changes.iter().filter(|c| c["type"] == "INSTANCE").collect();
    assert_eq!(instances.len(), expected);
    for item in instances {
        assert!(changes.iter().any(|c| c["type"] == "SYMBOL" && c["guid"] == item["symbolData"]["symbolID"]), "{}", item["name"]);
        assert!(!changes.iter().any(|c| c["parentIndex"]["guid"] == item["guid"]), "{}", item["name"]);
        for list in [&item["symbolData"]["symbolOverrides"], &item["derivedSymbolData"]] {
            for edit in list.as_array().into_iter().flatten() {
                for id in edit["guidPath"]["guids"].as_array().unwrap() {
                    assert!(keys.contains(&id), "{} has a path to a missing layer: {edit}", item["name"]);
                }
            }
        }
    }
    assert!(!raw.raw_message.to_string().contains("\"sessionID\":20000000"));
}

#[test]
fn a_copy_for_figma_keeps_the_instances_inside_an_instance() {
    let (mut doc, raw) = file(nested());
    let title = node(&doc, USE).children[1].children[1].id.clone();
    apply(&mut doc, vec![update(&title, NodePatch {
        text: Some(TextPatch { characters: Some("Dois".into()), ..Default::default() }), ..Default::default()
    })]);
    let (pasted, archive) = copy(&doc, &raw, USE);
    // The copied list and the two cards inside its component.
    assert_instances_are_native(&archive, 3);
    assert_eq!(pasted.pages[0].children.len(), 1);
    let list = node(&pasted, USE);
    let [first, second] = list.children.as_slice() else { panic!("the list has two cards") };
    assert_eq!([list, first, second].map(|n| n.node_type.as_str()), ["INSTANCE"; 3]);
    assert_eq!((words(&first.children[1]), words(&second.children[1])), ("Um", "Dois"));
    assert_eq!((shade(&first.children[0]), shade(&second.children[0])), (0.2, 0.9));
    assert_eq!((second.children[0].name.as_str(), second.opacity, first.opacity), ("Praia", 0.5, 1.0));
    // Copying the pasted layers again gives the same result.
    let (again, archive) = copy(&pasted, &archive, USE);
    assert_instances_are_native(&archive, 3);
    assert_eq!(words(&node(&again, USE).children[1].children[1]), "Dois");
}

#[test]
fn a_copy_for_figma_takes_the_component_that_replaced_a_nested_one() {
    let mut changes = nested();
    changes.push(change("5:30", "0:1", "SYMBOL", "Aviso", json!({ "fillPaints": solid(0.6) })));
    changes.push(change("5:31", "5:30", "RECTANGLE", "Ícone", json!({ "fillPaints": solid(0.7) })));
    changes.push(change("5:40", "0:1", "INSTANCE", "Com aviso", of(LIST, json!([
        { "guidPath": { "guids": [key(FIRST)] }, "overriddenSymbolID": key("5:30") },
        { "guidPath": { "guids": [key(FIRST), key("5:31")] }, "fillPaints": solid(0.8) },
    ]))));
    let (doc, raw) = file(changes);
    let (pasted, archive) = copy(&doc, &raw, "5:40");
    assert_instances_are_native(&archive, 3);
    let swapped = &node(&pasted, "5:40").children[0];
    assert_eq!((swapped.children.len(), swapped.children[0].name.as_str()), (1, "Ícone"));
    assert_eq!((shade(swapped), shade(&swapped.children[0])), (0.6, 0.8));
}

#[test]
fn a_copy_without_the_component_still_shows_the_layers() {
    let (mut doc, raw) = file(nested());
    apply(&mut doc, vec![EditorOp::DeleteNodes { node_ids: vec![CARD.into()] }]);
    let (pasted, archive) = copy(&doc, &raw, USE);
    assert_instances_are_native(&archive, 1);
    let list = node(&pasted, USE);
    assert_eq!((words(&list.children[0].children[1]), shade(&list.children[1].children[0])), ("Um", 0.9));
}

#[test]
fn a_copy_for_figma_takes_the_pictures_shapes_and_masks_of_the_components() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use crate::figma::compat::{generate_fallback_thumbnail_png, generate_laranja_avatar_png};
    let (sea_png, sea, sea_hash) = generate_laranja_avatar_png();
    let files = [STANDARD.encode(&sea_png), STANDARD.encode(generate_fallback_thumbnail_png())];
    let picture = |bytes: &[u8]| json!([{ "type": "IMAGE", "visible": true, "opacity": 1.0, "blendMode": "NORMAL",
        "imageScaleMode": "FILL", "image": { "hash": STANDARD.encode(bytes) } }]);
    let sea_bytes = STANDARD.decode(&sea_hash).unwrap();
    let sand_bytes = [7u8; 20];
    let mut changes = nested();
    for c in &mut changes {
        match c["name"].as_str().unwrap() {
            "Foto" => c["fillPaints"] = picture(&sea_bytes),
            "Minha lista" => c["symbolData"]["symbolOverrides"][0]["fillPaints"] = picture(&sand_bytes),
            _ => {}
        }
    }
    changes.push(change("5:4", CARD, "VECTOR", "Seta", json!({
        "fillPaints": solid(0.4), "fillGeometry": [{ "commandsBlob": 0, "styleID": 0, "windingRule": "NONZERO" }],
        "mask": true, "horizontalConstraint": "MAX", "verticalConstraint": "CENTER",
    })));
    let (_, mut raw) = file(changes);
    let mut outline = Vec::new();
    for (op, x, y) in [(1u8, 0f32, 0f32), (2, 100., 0.), (2, 50., 50.)] {
        outline.push(op);
        outline.extend(x.to_le_bytes());
        outline.extend(y.to_le_bytes());
    }
    outline.push(0);
    raw.raw_message["blobs"] = json!([{ "bytes": STANDARD.encode(&outline) }]);
    let (mut doc, raw) = open(&repack(&raw));
    let sand = bytes_to_hex(&sand_bytes);
    doc.images.insert(sea.clone(), format!("data:image/png;base64,{}", files[0]));
    doc.images.insert(sand.clone(), format!("data:image/png;base64,{}", files[1]));

    let (pasted, archive) = copy(&doc, &raw, USE);
    let [first, second] = node(&pasted, USE).children.as_slice() else { panic!("the list has two cards") };
    let shown = |card: &FigNode| card.children[0].fills[0].image_hash.clone();
    assert_eq!((shown(first), shown(second)), (Some(sea.clone()), Some(sand.clone())));
    // Pasting reads the picture that only the instance uses too.
    assert_eq!([&sea, &sand].map(|hash| pasted.images.get(hash)), [&sea, &sand].map(|hash| doc.images.get(hash)));
    let blobs = archive.raw_message["blobs"].as_array().unwrap();
    let mut found = 0;
    fn paints<'a>(value: &'a Value, out: &mut Vec<&'a Value>) {
        match value {
            Value::Object(fields) => {
                if fields.get("type").is_some_and(|kind| kind == "IMAGE") {
                    out.push(value);
                }
                fields.values().for_each(|field| paints(field, out));
            }
            Value::Array(items) => items.iter().for_each(|item| paints(item, out)),
            _ => {}
        }
    }
    let mut all = Vec::new();
    paints(&archive.raw_message["nodeChanges"], &mut all);
    for paint in all {
        let index = paint["image"]["dataBlob"].as_u64().expect("the picture travels with the layer") as usize;
        assert!(files.iter().any(|file| blobs[index]["bytes"] == **file));
        found += 1;
    }
    assert!(found >= 2);
    for card in [first, second] {
        let arrow = &card.children[2];
        assert_eq!(arrow.vector_paths, node(&doc, "5:4").vector_paths);
        assert!(!arrow.vector_paths.is_empty() && arrow.is_mask);
        assert_eq!(arrow.constraints, node(&doc, "5:4").constraints);
    }
}

#[test]
fn the_type_of_a_mask_is_read_kept_on_save_and_copied_with_the_layer() {
    let mask = |id: &str, name: &str, fields: Value| {
        let mut out = change(id, "5:1", "RECTANGLE", name, json!({ "mask": true, "fillPaints": solid(0.5) }));
        out.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
        out
    };
    let (mut doc, raw) = file(vec![
        change("5:1", "0:1", "FRAME", "Tela", json!({})),
        mask("5:2", "Sem tipo", json!({})),
        mask("5:3", "Alfa", json!({ "maskType": "ALPHA" })),
        mask("5:4", "Contorno", json!({ "maskType": "OUTLINE" })),
        mask("5:5", "Luminância", json!({ "maskType": "LUMINANCE" })),
    ]);
    let kinds = |doc: &ParsedFigDocument| ["5:2", "5:3", "5:4", "5:5"].map(|id| node(doc, id).mask_type.clone());
    let expected = [None, None, Some("OUTLINE".to_string()), Some("LUMINANCE".to_string())];
    assert_eq!(kinds(&doc), expected);
    let shown = |id: &str| serde_json::to_value(node(&doc, id)).unwrap();
    assert!(shown("5:3").get("maskType").is_none());
    assert_eq!(shown("5:4")["maskType"], "OUTLINE");

    let ids = ["5:2", "5:3", "5:4", "5:5"].map(String::from);
    let mut edited = apply(&mut doc, ids.iter()
        .map(|id| update(id, NodePatch { opacity: Some(0.4), ..Default::default() })).collect());
    edited.extend(apply(&mut doc, vec![EditorOp::DuplicateNodes { node_ids: ids.to_vec(), offset_x: None, offset_y: None }]));
    let (saved, archive) = open(&save(&doc, &raw, &edited));
    assert_eq!(kinds(&saved), expected);
    let field = |id: &str| raw_change(&archive, id).get("maskType").cloned();
    assert_eq!(["5:2", "5:3", "5:4", "5:5"].map(field),
        [None, Some(json!("ALPHA")), Some(json!("OUTLINE")), Some(json!("LUMINANCE"))]);
    let copies: Vec<_> = node(&saved, "5:1").children.iter().filter(|child| !ids.contains(&child.id))
        .map(|copy| (copy.is_mask, copy.mask_type.clone())).collect();
    assert_eq!(copies.len(), 4);
    for kind in &expected {
        assert!(copies.contains(&(true, kind.clone())), "{copies:?}");
    }
}

#[test]
fn a_copy_for_figma_takes_nested_components_from_another_open_file() {
    use crate::editor::components::instantiate_symbol_in_doc;
    let (library, _) = file(nested());
    // Both files use the same IDs, and only one of them has the components.
    let (mut app, raw) = file(vec![
        change("5:1", "0:1", "FRAME", "Tela", json!({})),
        change("5:11", "5:1", "RECTANGLE", "Fundo", json!({ "fillPaints": solid(0.5) })),
    ]);
    let id = instantiate_symbol_in_doc(&mut app, "5:1", node(&library, LIST), &library.id, 0., 0.).unwrap();
    let clip = export_workspace_clipboard(&app, &["5:1".into()], Some(&raw), std::slice::from_ref(&library)).unwrap();
    let (pasted, archive) = crate::figma::parser::parse_figma_clipboard_with_archive(&clip.html, None).unwrap();
    assert_instances_are_native(&archive, 3);
    let screen = node(&pasted, "5:1");
    assert_eq!((screen.children[0].name.as_str(), shade(&screen.children[0])), ("Fundo", 0.5));
    let list = node(&pasted, &id);
    assert_eq!((words(&list.children[0].children[1]), words(&list.children[1].children[1])), ("Um", "Título"));
}

/// Drop the noise of the f32 that Figma saves, which is below what a screen shows.
fn plain(value: &mut Value) {
    match value {
        Value::Array(items) => items.iter_mut().for_each(plain),
        Value::Object(fields) => fields.values_mut().for_each(plain),
        Value::Number(number) => *value = json!((number.as_f64().unwrap() * 1e4).round() / 1e4),
        _ => {}
    }
}

/// Every visual field of two trees, leaving out what a copy has to change.
fn assert_same_look(left: &FigNode, right: &FigNode) {
    let look = |node: &FigNode| {
        let mut value = serde_json::to_value(node).unwrap();
        for key in ["id", "docId", "children", "instanceRef", "componentKey", "interactions", "variantProperties", "vectorNetwork", "x", "y"] {
            value.as_object_mut().unwrap().remove(key);
        }
        plain(&mut value);
        value
    };
    let (a, b) = (look(left), look(right));
    for (key, value) in a.as_object().unwrap() {
        assert_eq!(value, &b[key], "{key} of {}", left.name);
    }
    assert_eq!(left.children.len(), right.children.len());
    left.children.iter().zip(&right.children).for_each(|(a, b)| assert_same_look(a, b));
}

fn styled() -> Vec<Value> {
    let mut changes = nested();
    let list = changes.iter_mut().find(|c| c["name"] == "Minha lista").unwrap();
    list["effects"] = json!([{ "type": "DROP_SHADOW", "visible": true, "radius": 3.0, "spread": 0.0,
        "offset": { "x": 0.0, "y": 1.0 }, "color": { "r": 0.0, "g": 0.0, "b": 0.0, "a": 1.0 } }]);
    list["symbolData"]["symbolOverrides"].as_array_mut().unwrap().extend([
        json!({ "guidPath": { "guids": [key(FIRST), key(TITLE)] }, "fontSize": 20.0, "textAlignHorizontal": "RIGHT",
            "lineHeight": { "value": 1.5, "units": "RAW" }, "letterSpacing": { "value": 2.0, "units": "PIXELS" },
            "fontName": { "family": "Inter", "style": "Bold", "postscript": "Inter-Bold" } }),
        json!({ "guidPath": { "guids": [key(FIRST), key(PHOTO)] }, "rectangleCornerRadiiIndependent": true,
            "rectangleTopLeftCornerRadius": 8.0, "rectangleTopRightCornerRadius": 0.0,
            "rectangleBottomLeftCornerRadius": 0.0, "rectangleBottomRightCornerRadius": 4.0,
            "effects": [{ "type": "FOREGROUND_BLUR", "visible": true, "radius": 6.0 }] }),
    ]);
    changes
}

#[test]
fn a_copy_for_figma_keeps_the_changes_that_the_editor_does_not_write() {
    let (doc, raw) = file(styled());
    let (pasted, archive) = copy(&doc, &raw, USE);
    assert_instances_are_native(&archive, 3);
    assert_eq!(node(&doc, USE).children[0].children[1].text.as_ref().unwrap().line_height, Some(30.0));
    assert_same_look(node(&doc, USE), node(&pasted, USE));
}

#[test]
fn text_style_edited_inside_an_instance_is_copied_and_saved() {
    let (mut doc, raw) = file(nested());
    let duplicate = |doc: &mut ParsedFigDocument| {
        let request = TransactionRequest { doc_id: doc.id.clone(), label: "Duplicar".into(), source: "user".into(),
            coalesce_key: None, ops: vec![serde_json::from_value(json!({ "op": "duplicate_nodes", "nodeIds": [USE] })).unwrap()] };
        execute_transaction(doc, &mut EditorHistoryStore::default(), &request).unwrap().outcome
    };
    let made = duplicate(&mut doc);
    let id = made.primary_selected_id.unwrap();
    let title = node(&doc, &id).children[0].children[1].id.clone();
    let mut edited = apply(&mut doc, vec![update(&title, NodePatch { text: Some(TextPatch {
        font_size: Some(22.0), font_style: Some("Bold".into()), font_weight: Some(700), line_height: Some(33.0),
        text_align: Some("CENTER".into()), ..Default::default()
    }), ..Default::default() })]);
    let (pasted, archive) = copy(&doc, &raw, &id);
    assert_instances_are_native(&archive, 3);
    assert_same_look(node(&doc, &id), node(&pasted, &id));
    edited.extend(made.mutated_node_ids);
    let (opened, _) = open(&save(&doc, &raw, &edited));
    assert_same_look(node(&doc, &id), node(&opened, &id));
}

#[test]
fn the_look_of_a_copied_instance_is_in_the_override_that_figma_reads() {
    let (mut doc, raw) = file(nested());
    apply(&mut doc, vec![update(USE, NodePatch { fills: Some(red(0.4)), opacity: Some(0.7), ..Default::default() })]);
    let (_, archive) = copy(&doc, &raw, USE);
    let item = raw_change(&archive, USE);
    let symbol = archive.raw_message["nodeChanges"].as_array().unwrap().iter()
        .find(|c| c["guid"] == item["symbolData"]["symbolID"]).unwrap();
    let root = item["symbolData"]["symbolOverrides"].as_array().unwrap().iter()
        .find(|e| e["guidPath"]["guids"] == json!([symbol["overrideKey"]])).unwrap();
    assert_eq!((root["opacity"].as_f64().map(|v| (v * 10.0).round()), root["fillPaints"].as_array().map(Vec::len)), (Some(7.0), Some(1)));
}

#[test]
fn copying_a_component_inside_itself_ends() {
    let (doc, raw) = file(vec![
        change("5:50", "0:1", "SYMBOL", "A", json!({})),
        change("5:51", "5:50", "INSTANCE", "B dentro de A", of("5:60", json!([]))),
        change("5:60", "0:1", "SYMBOL", "B", json!({})),
        change("5:61", "5:60", "INSTANCE", "A dentro de B", of("5:50", json!([]))),
        change("5:70", "0:1", "INSTANCE", "Uso", of("5:50", json!([]))),
    ]);
    let (pasted, _) = copy(&doc, &raw, "5:70");
    assert_eq!(node(&pasted, "5:70").children.len(), 1);
}

#[test]
fn a_set_copied_with_its_instance_keeps_its_own_links() {
    let link = |to: &str| json!([{ "id": { "sessionID": 9, "localID": 1 }, "event": { "interactionType": "ON_CLICK" },
        "actions": [{ "connectionType": "INTERNAL_NODE", "navigationType": "SWAP_STATE", "transitionNodeID": key(to) }] }]);
    let variant = |id: &str, name: &str| change(id, "5:1", "SYMBOL", name, json!({}));
    // Figma saves the links of an instance twice.
    let mut inner = change("5:4", "5:2", "INSTANCE", "Botão", of("5:9", json!([
        { "guidPath": { "guids": [key("5:9")] }, "prototypeInteractions": link("5:3") },
    ])));
    inner["prototypeInteractions"] = link("5:3");
    // This one leads to a screen that is not in the copy.
    let mut away = change("5:6", "0:1", "RECTANGLE", "Sair", json!({}));
    away["prototypeInteractions"] = link("1:1");
    let (doc, raw) = file(vec![
        change("5:1", "0:1", "FRAME", "Passos", json!({ "isStateGroup": true })),
        variant("5:2", "Passo=1"), variant("5:3", "Passo=2"), inner, away,
        change("5:5", "0:1", "INSTANCE", "Uso", of("5:2", json!([]))),
        change("5:9", "0:1", "SYMBOL", "Peça", json!({})),
    ]);
    let clip = export_nodes_to_figma_clipboard(&doc, &["5:1".into(), "5:5".into(), "5:6".into()], Some(&raw)).unwrap();
    let (_, archive) = crate::figma::parser::parse_figma_clipboard_with_archive(&clip.html, None).unwrap();
    let changes = archive.raw_message["nodeChanges"].as_array().unwrap();
    let target = |c: &Value| c["prototypeInteractions"][0]["actions"][0]["transitionNodeID"].clone();
    assert_eq!(target(raw_change(&archive, "5:4")), key("5:3"));
    assert_eq!(target(raw_change(&archive, "5:6")), Value::Null);
    let hidden = changes.iter().find(|c| c["name"] == "Botão" && c["guid"] != key("5:4")).unwrap();
    let second = changes.iter().find(|c| c["name"] == "Passo=2" && c["guid"] != key("5:3")).unwrap();
    assert_eq!(target(hidden), second["guid"]);
}

fn run(doc: &mut ParsedFigDocument, op: Value) -> crate::error::AppResult<crate::editor::ops::ApplyOpsOutcome> {
    let request = TransactionRequest { doc_id: doc.id.clone(), label: "Editar".into(), source: "user".into(),
        coalesce_key: None, ops: vec![serde_json::from_value(op).unwrap()] };
    execute_transaction(doc, &mut EditorHistoryStore::default(), &request).map(|done| done.outcome)
}

fn shadow() -> Value {
    json!([{ "type": "DROP_SHADOW", "visible": true, "radius": 3.0, "spread": 0.0, "offset": { "x": 0.0, "y": 1.0 },
        "color": { "r": 0.0, "g": 0.0, "b": 0.0, "a": 1.0 } }])
}

/// A drawing in a layer of 24 by 24: a filled triangle or an open line.
fn drawing(id: &str, parent: &str, filled: bool) -> Value {
    use crate::figma::vectors::{commands_to_vector_network, encode_commands_blob_from_svg_commands, encode_vector_network_blob, PathCmd};
    use base64::{engine::general_purpose::STANDARD, Engine};
    let mut commands = vec![PathCmd::MoveTo(2.0, 3.5), PathCmd::LineTo(20.0, 4.0), PathCmd::CubicTo(18.0, 9.0, 12.0, 16.0, 9.0, 21.0)];
    if filled {
        commands.push(PathCmd::Close);
    }
    let network = encode_vector_network_blob(&commands_to_vector_network(&commands, "evenodd", filled));
    let mut fields = json!({ "size": { "x": 24.0, "y": 24.0 }, "strokeCap": "ROUND", "strokeJoin": "ROUND",
        "vectorData": { "vectorNetworkBlob": STANDARD.encode(network), "normalizedSize": { "x": 24.0, "y": 24.0 } } });
    if filled {
        fields["fillPaints"] = solid(0.5);
        fields["fillGeometry"] = json!([{ "windingRule": "ODD", "commandsBlob": STANDARD.encode(encode_commands_blob_from_svg_commands(&commands)) }]);
    } else {
        fields["strokePaints"] = solid(0.5);
        fields["strokeWeight"] = json!(2.0);
    }
    change(id, parent, "VECTOR", if filled { "Triângulo" } else { "Linha" }, fields)
}

/// The same file, with the drawings in its list of blobs.
fn drawn(mut changes: Vec<Value>) -> (ParsedFigDocument, RawFigArchive) {
    let mut blobs = Vec::new();
    for change in &mut changes {
        for path in ["/vectorData/vectorNetworkBlob", "/fillGeometry/0/commandsBlob", "/strokeGeometry/0/commandsBlob"] {
            if let Some(blob) = change.pointer_mut(path) {
                blobs.push(json!({ "bytes": blob.take() }));
                *blob = json!(blobs.len() - 1);
            }
        }
    }
    let (_, mut raw) = file(changes);
    raw.raw_message["blobs"] = json!(blobs);
    open(&repack(&raw))
}

fn detailed() -> Vec<Value> {
    let font = json!({ "family": "Inter", "style": "Regular", "postscript": "Inter-Regular" });
    let mut changes = nested();
    changes.extend([
        change("5:30", "0:1", "FRAME", "Tela", json!({ "effects": shadow(), "frameMaskDisabled": false })),
        change("5:31", "5:30", "TEXT", "Texto", json!({ "fontSize": 20.0, "fontName": font, "fillPaints": solid(0.5),
            "letterSpacing": { "value": 10.0, "units": "PERCENT" }, "textData": { "characters": "Um dois",
                "characterStyleIDs": [0, 0, 0, 7, 7, 7, 7], "styleOverrideTable": [{ "styleID": 7, "fontSize": 24.0, "fillPaints": solid(1.0),
                    "fontName": { "family": "Inter", "style": "Bold", "postscript": "Inter-Bold" } }] } })),
        change("5:32", "5:30", "ROUNDED_RECTANGLE", "Cantos", json!({ "effects": [{ "type": "FOREGROUND_BLUR", "visible": true, "radius": 6.0 }],
            "rectangleCornerRadiiIndependent": true, "rectangleTopLeftCornerRadius": 8.0, "rectangleTopRightCornerRadius": 0.0,
            "rectangleBottomLeftCornerRadius": 0.0, "rectangleBottomRightCornerRadius": 4.0 })),
        drawing("5:33", "5:30", true), drawing("5:34", "5:30", false),
    ]);
    changes
}

#[test]
fn a_duplicated_screen_is_saved_and_copied_as_the_canvas_shows_it() {
    let (mut doc, raw) = drawn(detailed());
    let text = node(&doc, "5:31").text.as_ref().unwrap();
    assert_eq!((text.letter_spacing, text.styled_segments.len()), (Some(2.0), 1), "a percentage follows the font size");
    assert_eq!(node(&doc, "5:30").children.iter().map(|c| c.vector_paths.len()).collect::<Vec<_>>(), [0, 0, 1, 1]);
    let done = run(&mut doc, json!({ "op": "duplicate_nodes", "nodeIds": ["5:30"] })).unwrap();
    let id = done.primary_selected_id.unwrap();
    assert_same_look(node(&doc, &id), node(&open(&save(&doc, &raw, &done.mutated_node_ids)).0, &id));
    assert_same_look(node(&doc, &id), node(&copy(&doc, &raw, &id).0, &id));
    assert_same_look(node(&doc, "5:30"), node(&copy(&doc, &raw, "5:30").0, "5:30"));
}

#[test]
fn a_component_from_another_file_brings_its_drawings() {
    let mut changes = nested();
    changes.push(drawing("5:4", CARD, true));
    changes.push(drawing("5:5", CARD, false));
    let (library, _) = drawn(changes);
    let mut app = create_blank_document("App".into(), DocumentRole::Screen, None);
    let page = app.pages[0].id.clone();
    let list = node(&library, LIST).clone();
    let id = crate::editor::components::instantiate_symbol_in_doc(&mut app, &page, &list, &library.id, 0.0, 0.0).unwrap();
    let saved = serialize_document_to_fig_bytes(&app, None, &HashSet::new(), &HashSet::new()).unwrap();
    assert_same_look(node(&app, &id), node(&open(&saved).0, &id));
    let clip = export_workspace_clipboard(&app, &[id.clone()], None, &[library]).unwrap();
    let (pasted, archive) = crate::figma::parser::parse_figma_clipboard_with_archive(&clip.html, None).unwrap();
    assert_instances_are_native(&archive, 3);
    assert_same_look(node(&app, &id), node(&pasted, &id));
}

#[test]
fn detaching_an_instance_is_saved_with_its_layers() {
    let mut changes = nested();
    changes.push(drawing("5:4", CARD, true));
    let (mut doc, raw) = drawn(changes);
    let shown = node(&doc, USE).clone();
    let mut edited = run(&mut doc, json!({ "op": "detach_instance", "nodeId": USE })).unwrap().mutated_node_ids;
    // From now on its layers are ordinary ones.
    let second = node(&doc, USE).children[1].id.clone();
    edited.extend(run(&mut doc, json!({ "op": "delete_nodes", "nodeIds": [second] })).unwrap().deleted_node_ids);
    let (opened, after) = open(&save(&doc, &raw, &edited));
    let frame = node(&opened, USE);
    assert_eq!((frame.node_type.as_str(), frame.children.len(), raw_change(&after, USE)["symbolData"].is_null()), ("FRAME", 1, true));
    assert_same_look(node(&doc, USE), frame);
    assert_same_look(&shown.children[0], &frame.children[0]);
    assert_eq!(raw_change(&after, &frame.children[0].id)["type"], "INSTANCE", "the inner instance keeps following its component");
    assert!(!after.raw_message.to_string().contains("\"sessionID\":20000000"));
}

#[test]
fn a_component_made_from_a_layer_of_the_file_is_saved() {
    let (mut doc, raw) = drawn(detailed());
    let mut edited = run(&mut doc, json!({ "op": "create_component", "nodeId": "5:30" })).unwrap().mutated_node_ids;
    let set = run(&mut doc, json!({ "op": "create_component_set", "nodeId": USE })).unwrap();
    edited.extend(set.mutated_node_ids);
    let set = set.primary_selected_id.unwrap();
    let (opened, after) = open(&save(&doc, &raw, &edited));
    assert_same_look(node(&doc, "5:30"), node(&opened, "5:30"));
    assert_same_look(node(&doc, &set), node(&opened, &set));
    assert_eq!(node(&opened, &set).children.iter().map(|c| c.node_type.as_str()).collect::<Vec<_>>(), ["SYMBOL", "SYMBOL"]);
    assert!(!after.raw_message.to_string().contains("\"sessionID\":20000000"));
}

#[test]
fn the_structure_of_an_instance_only_changes_after_detaching_it() {
    let (mut doc, raw) = file(nested());
    let before = serde_json::to_value(&doc.pages).unwrap();
    let first = node(&doc, USE).children[0].clone();
    let [photo, title] = [&first.children[0].id, &first.children[1].id];
    let spec = json!({ "nodeType": "RECTANGLE", "name": "Nova", "x": 0.0, "y": 0.0, "width": 10.0, "height": 10.0 });
    for op in [
        json!({ "op": "create_node", "parentId": USE, "spec": spec }),
        json!({ "op": "create_node", "parentId": first.id, "spec": spec }),
        json!({ "op": "reparent_node", "nodeId": title, "newParentId": doc.pages[0].id }),
        json!({ "op": "reparent_node", "nodeId": CARD, "newParentId": USE }),
        json!({ "op": "duplicate_nodes", "nodeIds": [photo] }),
        json!({ "op": "group_nodes", "nodeIds": [photo, title] }),
        json!({ "op": "ungroup_node", "nodeId": USE }),
        json!({ "op": "detach_instance", "nodeId": first.id }),
        json!({ "op": "create_component", "nodeId": first.id }),
    ] {
        let error = run(&mut doc, op.clone()).unwrap_err().to_string();
        assert!(error.contains("Desvincule"), "{op}: {error}");
        assert_eq!(serde_json::to_value(&doc.pages).unwrap(), before, "{op}");
    }
    // As in Figma, a layer that cannot be removed is hidden.
    let done = run(&mut doc, json!({ "op": "delete_nodes", "nodeIds": [title] })).unwrap();
    let (opened, _) = open(&save(&doc, &raw, &done.mutated_node_ids));
    assert_eq!(node(&opened, USE).children[0].children.iter().map(|c| c.visible).collect::<Vec<_>>(), [true, false]);
}

#[test]
fn a_transaction_that_fails_halfway_changes_nothing() {
    let (mut doc, _) = file(nested());
    let request = TransactionRequest { doc_id: doc.id.clone(), label: "Editar".into(), source: "user".into(), coalesce_key: None,
        ops: vec![update(CARD, NodePatch { name: Some("Outro".into()), ..Default::default() }), update("9:9", NodePatch::default())] };
    assert!(execute_transaction(&mut doc, &mut EditorHistoryStore::default(), &request).is_err());
    assert_eq!(node(&doc, CARD).name, "Card");
}

#[test]
fn every_property_of_the_panel_is_saved_and_copied() {
    let layout = json!({ "mode": "VERTICAL", "spacing": 4.0, "paddingLeft": 1.0, "paddingRight": 2.0, "paddingTop": 3.0, "paddingBottom": 5.0,
        "primaryAlign": "CENTER", "counterAlign": "MAX", "primarySizing": "FIXED", "counterSizing": "FIXED", "wrap": false });
    let shade = json!([{ "effectType": "DROP_SHADOW", "visible": true, "radius": 4.0, "spread": 1.0, "offsetX": 0.0, "offsetY": 2.0,
        "color": { "r": 0.0, "g": 0.0, "b": 0.0, "a": 0.5 } }]);
    let any = [
        json!({ "opacity": 0.25 }), json!({ "rotation": 15.0 }), json!({ "cornerRadius": 9.0 }), json!({ "cornerRadii": [1.0, 2.0, 3.0, 4.0] }),
        json!({ "blendMode": "MULTIPLY" }), json!({ "clipsContent": true }), json!({ "clipsContent": false }), json!({ "strokeWeight": 3.0 }),
        json!({ "width": 44.0, "height": 33.0 }), json!({ "name": "Outro" }), json!({ "visible": false }), json!({ "locked": true }),
        json!({ "effects": shade }), json!({ "layoutPositioning": "ABSOLUTE" }),
    ];
    let text = [
        json!({ "letterSpacing": 3.0 }), json!({ "fontSize": 30.0 }), json!({ "lineHeight": 40.0 }), json!({ "textAlign": "CENTER" }),
        json!({ "fontStyle": "Bold", "fontWeight": 700 }), json!({ "characters": "Oi" }),
    ].map(|patch| json!({ "text": patch }));
    let mut changes = detailed();
    // Turning a property off has to be saved as well.
    changes.push(change("5:40", "5:30", "ROUNDED_RECTANGLE", "Livre", json!({ "stackPositioning": "ABSOLUTE" })));
    let (doc, raw) = drawn(changes);
    let at = |doc: &ParsedFigDocument, path: &[usize]| path.iter().fold(node(doc, USE).clone(), |n, i| n.children[*i].clone());
    let check = |name: &str, top: &str, find: &dyn Fn(&ParsedFigDocument) -> FigNode, patches: &[Value]| {
        for patch in patches {
            let mut doc = doc.clone();
            let id = find(&doc).id.clone();
            let edited = run(&mut doc, json!({ "op": "update_node", "nodeId": id, "patch": patch })).unwrap().mutated_node_ids;
            let shown = find(&doc);
            for (way, other) in [("save", open(&save(&doc, &raw, &edited)).0), ("copy", copy(&doc, &raw, top).0)] {
                eprintln!("{way} {name} {patch}"); // Names the case when the comparison fails.
                assert_same_look(&shown, &find(&other));
            }
        }
    };
    let mut wrapping = layout.clone();
    wrapping["mode"] = json!("HORIZONTAL");
    wrapping["wrap"] = json!(true);
    let layouts = [json!({ "autoLayout": layout }), json!({ "autoLayout": wrapping })];
    check("inner layer", USE, &|d| at(d, &[0, 0]), &any);
    check("inner text", USE, &|d| at(d, &[0, 1]), &text);
    check("inner instance", USE, &|d| at(d, &[0]), &[&any[..], &layouts].concat());
    check("instance", USE, &|d| at(d, &[]), &[&any[..], &layouts].concat());
    check("frame", "5:30", &|d| node(d, "5:30").clone(), &[&any[..], &layouts].concat());
    check("text", "5:30", &|d| node(d, "5:31").clone(), &text);
    check("corners", "5:30", &|d| node(d, "5:32").clone(), &[json!({ "cornerRadius": 9.0 })]);
    check("absolute", "5:30", &|d| node(d, "5:40").clone(), &[json!({ "layoutPositioning": "AUTO" })]);
}

#[test]
fn a_property_that_returns_to_the_component_stops_being_a_change() {
    let (mut doc, raw) = file(nested());
    let photo = node(&doc, USE).children[0].children[0].id.clone();
    let edit = |doc: &mut ParsedFigDocument, patch: Value| run(doc, json!({ "op": "update_node", "nodeId": photo, "patch": patch })).unwrap();
    edit(&mut doc, json!({ "clipsContent": true, "layoutPositioning": "ABSOLUTE", "locked": true }));
    let base = node(&doc, PHOTO).clone();
    let done = edit(&mut doc, json!({ "clipsContent": base.clips_content, "layoutPositioning": "AUTO", "locked": false }));
    let (_, after) = open(&save(&doc, &raw, &done.mutated_node_ids));
    assert_eq!(edit_at(&after, USE, &[FIRST, PHOTO]), &Value::Null);
}

/// A drawing made at 24 by 24 and then scaled to 48 by 48.
fn scaled(id: &str, parent: &str, filled: bool) -> Value {
    use crate::figma::vectors::{encode_commands_blob_from_svg_commands, PathCmd};
    use base64::{engine::general_purpose::STANDARD, Engine};
    let mut change = drawing(id, parent, filled);
    change["size"] = json!({ "x": 48.0, "y": 48.0 });
    let outline = [PathCmd::MoveTo(4.0, 7.0), PathCmd::LineTo(40.0, 8.0), PathCmd::LineTo(18.0, 42.0), PathCmd::Close];
    let field = if filled { "fillGeometry" } else { "strokeGeometry" };
    change[field] = json!([{ "windingRule": "NONZERO", "commandsBlob": STANDARD.encode(encode_commands_blob_from_svg_commands(&outline)) }]);
    change
}

fn assert_scaled(archive: &RawFigArchive, expected: usize) {
    let sizes: Vec<_> = archive.raw_message["nodeChanges"].as_array().unwrap().iter().filter(|c| c["type"] == "VECTOR")
        .map(|c| (c["size"]["x"].as_f64(), c["vectorData"]["normalizedSize"]["x"].as_f64())).collect();
    assert_eq!(sizes, vec![(Some(48.0), Some(24.0)); expected]);
}

#[test]
fn a_scaled_drawing_keeps_the_size_it_was_made_at() {
    let mut changes = nested();
    changes.extend([scaled("5:4", CARD, true), scaled("5:5", CARD, false)]);
    let (library, raw) = drawn(changes);

    let mut doc = library.clone();
    let done = run(&mut doc, json!({ "op": "duplicate_nodes", "nodeIds": [CARD] })).unwrap();
    let id = done.primary_selected_id.unwrap();
    let (opened, after) = open(&save(&doc, &raw, &done.mutated_node_ids));
    assert_scaled(&after, 4);
    assert_same_look(node(&doc, &id), node(&opened, &id));

    let mut doc = library.clone();
    // The instances inside have to be detached as well for their drawings to become layers of the file.
    let mut edited = run(&mut doc, json!({ "op": "detach_instance", "nodeId": USE })).unwrap().mutated_node_ids;
    let inner = node(&doc, USE).children[0].id.clone();
    edited.extend(run(&mut doc, json!({ "op": "detach_instance", "nodeId": inner })).unwrap().mutated_node_ids);
    let (opened, after) = open(&save(&doc, &raw, &edited));
    assert_scaled(&after, 4);
    assert_same_look(node(&doc, USE), node(&opened, USE));

    let mut app = create_blank_document("App".into(), DocumentRole::Screen, None);
    let page = app.pages[0].id.clone();
    let id = crate::editor::components::instantiate_symbol_in_doc(&mut app, &page, node(&library, LIST), &library.id, 0.0, 0.0).unwrap();
    let clip = export_workspace_clipboard(&app, &[id.clone()], None, &[library]).unwrap();
    let (pasted, archive) = crate::figma::parser::parse_figma_clipboard_with_archive(&clip.html, None).unwrap();
    assert_scaled(&archive, 2);
    assert_same_look(node(&app, &id), node(&pasted, &id));
}

#[test]
fn a_new_box_does_not_carry_an_outline_that_follows_its_size() {
    let mut changes = nested();
    let mut frame = drawing("5:30", "0:1", true);
    frame["type"] = json!("FRAME");
    changes.push(frame);
    let (mut doc, raw) = drawn(changes);
    let done = run(&mut doc, json!({ "op": "duplicate_nodes", "nodeIds": ["5:30"] })).unwrap();
    let (_, after) = open(&save(&doc, &raw, &done.mutated_node_ids));
    let copy = raw_change(&after, &done.primary_selected_id.unwrap());
    assert!(copy["fillGeometry"].is_null() && copy["vectorData"].is_null());
}

#[test]
fn removing_the_shadow_of_the_component_from_an_instance_is_saved() {
    let mut changes = nested();
    changes.iter_mut().find(|c| c["guid"] == key(LIST)).unwrap()["effects"] = shadow();
    let (mut doc, raw) = file(changes);
    assert_eq!(node(&doc, USE).effects.len(), 1, "the instance shows the shadow of its component");
    let done = run(&mut doc, json!({ "op": "update_node", "nodeId": USE, "patch": { "effects": [] } })).unwrap();
    assert!(node(&open(&save(&doc, &raw, &done.mutated_node_ids)).0, USE).effects.is_empty());
    assert!(node(&copy(&doc, &raw, USE).0, USE).effects.is_empty());
}

#[test]
fn glyphs_calculated_by_figma_stay_only_while_the_text_looks_the_same() {
    let mut changes = nested();
    let list = changes.iter_mut().find(|c| c["guid"] == key(USE)).unwrap();
    let path = json!({ "guids": [key(FIRST), key(TITLE)] });
    list["derivedSymbolData"] = json!([{ "guidPath": path, "derivedTextData": { "layoutSize": { "x": 7.0, "y": 9.0 } } }]);
    let (doc, raw) = file(changes);
    let title = node(&doc, USE).children[0].children[1].id.clone();
    let kept = |patch: Value| {
        let mut doc = doc.clone();
        let done = run(&mut doc, json!({ "op": "update_node", "nodeId": title, "patch": patch })).unwrap();
        let (_, after) = open(&save(&doc, &raw, &done.mutated_node_ids));
        let entries = raw_change(&after, USE)["derivedSymbolData"].as_array().unwrap().clone();
        entries.iter().find(|entry| entry["guidPath"] == path).unwrap()["derivedTextData"].is_object()
    };
    assert!(kept(json!({ "opacity": 0.5 })));
    for patch in [json!({ "fontSize": 30.0 }), json!({ "letterSpacing": 3.0 }), json!({ "lineHeight": 40.0 }), json!({ "textAlign": "CENTER" }),
        json!({ "fontStyle": "Bold", "fontWeight": 700 }), json!({ "characters": "Oi" })] {
        assert!(!kept(json!({ "text": patch })), "{patch}");
    }
}

/// A hidden library where every component shows ten of the previous one, and a screen with one icon.
fn screen_with_a_large_library() -> Vec<Value> {
    let mut changes = vec![
        change("6:1", "0:0", "CANVAS", "Internal Only Canvas", json!({ "internalOnly": true })),
        change("6:2", "6:1", "SYMBOL", "sino", json!({})),
        change("6:3", "6:2", "RECTANGLE", "Forma", json!({})),
        change(USE, "0:1", "INSTANCE", "Ícone", of("6:2", json!([]))),
    ];
    for level in 1..5 {
        let inner = if level == 1 { "6:2".to_string() } else { format!("{}:1", 6 + level) };
        let id = format!("{}:1", 7 + level);
        changes.push(change(&id, "6:1", "SYMBOL", "Grade", json!({})));
        for item in 2..12 {
            changes.push(change(&format!("{}:{item}", 7 + level), &id, "INSTANCE", "Item", of(&inner, json!([]))));
        }
    }
    changes
}

#[test]
fn a_large_library_does_not_leave_the_screens_empty() {
    let (doc, raw) = file(screen_with_a_large_library());
    fn total(nodes: &[FigNode]) -> usize {
        nodes.iter().map(|node| 1 + total(&node.children)).sum()
    }
    assert!(total(&doc.internal_sets) > 20_000, "the library must pass the limit");
    assert_eq!(node(&doc, USE).children[0].name, "Forma");
    assert_eq!(doc.closed_instances, 0);
    let (saved, _) = open(&save(&doc, &raw, &[]));
    assert_eq!(node(&saved, USE).children[0].name, "Forma");
}

#[test]
fn reading_the_same_file_twice_gives_the_same_ids() {
    let (first, raw) = file(screen_with_a_large_library());
    let bytes = repack(&raw);
    let ids = |doc: &ParsedFigDocument| {
        let mut out = Vec::new();
        let mut pending: Vec<_> = doc.pages.iter().chain(&doc.internal_sets).collect();
        while let Some(node) = pending.pop() {
            pending.extend(&node.children);
            out.push(node.id.clone());
        }
        out
    };
    let expected = ids(&first);
    assert_eq!(expected.iter().collect::<HashSet<_>>().len(), expected.len(), "ids must be unique");
    for _ in 0..3 {
        assert_eq!(ids(&open(&bytes).0), expected);
    }
}

#[test]
fn another_instance_on_the_page_does_not_change_the_ids_of_the_others() {
    let inner = |doc: &ParsedFigDocument| node(doc, USE).children.iter().map(|n| n.id.clone()).collect::<Vec<_>>();
    let (before, _) = file(nested());
    let mut changes = nested();
    changes.push(change("5:19", "0:1", "INSTANCE", "Outra lista", of(LIST, json!([]))));
    assert_eq!(inner(&before), inner(&file(changes).0));
}

const STYLE: &str = "7:5";

/// The title of the card follows a shared style, and still carries the values from before it did.
fn with_shared_style() -> Vec<Value> {
    let mut changes = nested();
    let title = changes.iter_mut().find(|c| c["guid"] == key(TITLE)).unwrap();
    title["styleIdForText"] = json!({ "guid": key(STYLE) });
    title["fontSize"] = json!(18.0);
    title["lineHeight"] = json!({ "value": 28.0, "units": "PIXELS" });
    let mut plain = change("5:30", "0:1", "TEXT", "Título solto", json!({}));
    for field in ["styleIdForText", "fontSize", "lineHeight", "fontName", "textData"] {
        plain[field] = title[field].clone();
    }
    changes.push(plain);
    changes.push(change(STYLE, "0:2", "TEXT", "text-3xl/font-bold", json!({
        "styleType": "TEXT", "fontSize": 30.0, "lineHeight": { "value": 36.0, "units": "PIXELS" },
        "fontName": { "family": "Inter", "style": "Bold", "postscript": "Inter-Bold" },
        "textData": { "characters": "Ag" },
    })));
    changes
}

#[test]
fn a_shared_text_style_wins_over_what_the_layer_and_the_instance_saved() {
    let mut changes = with_shared_style();
    let list = changes.iter_mut().find(|c| c["guid"] == key(USE)).unwrap();
    list["symbolData"]["symbolOverrides"].as_array_mut().unwrap().extend([
        // Figma draws the style here too: the glyphs it saves have the size of the style.
        json!({ "guidPath": { "guids": [key(FIRST), key(TITLE)] }, "fontSize": 16.0 }),
        json!({ "guidPath": { "guids": [key(SECOND), key(TITLE)] }, "fontSize": 11.0,
            "styleIdForText": { "guid": { "sessionID": u32::MAX, "localID": u32::MAX } } }),
    ]);
    let (doc, raw) = file(changes);
    let look = |node: &FigNode| {
        let text = node.text.as_ref().unwrap();
        (text.font_size, text.font_weight, text.line_height, text.shared_style.as_ref().and_then(|s| s.name.clone()))
    };
    let shared = (30.0, 700, Some(36.0), Some("text-3xl/font-bold".to_string()));
    assert_eq!(look(node(&doc, "5:30")), shared);
    let list = node(&doc, USE);
    assert_eq!(look(&list.children[0].children[1]), shared);
    assert_eq!(look(&list.children[1].children[1]), (11.0, 400, Some(28.0), None));
    // Saving without edits, or after moving the text, keeps the reference.
    let mut moved = doc.clone();
    let edited = apply(&mut moved, vec![update("5:30", NodePatch { x: Some(40.0), ..Default::default() })]);
    for (doc, edited) in [(&doc, vec![]), (&moved, edited)] {
        let (opened, saved) = open(&save(doc, &raw, &edited));
        assert_eq!(raw_change(&saved, "5:30")["styleIdForText"], json!({ "guid": key(STYLE) }));
        assert_eq!(look(node(&opened, "5:30")), shared);
        assert_same_look(node(doc, USE), node(&opened, USE));
    }
}

#[test]
fn own_typography_lets_go_of_the_shared_style_and_other_edits_do_not() {
    let (mut doc, raw) = file(with_shared_style());
    let text = |patch: TextPatch| NodePatch { text: Some(patch), ..Default::default() };
    apply(&mut doc, vec![update("5:30", text(TextPatch { characters: Some("Entrar".into()), text_align: Some("CENTER".into()), font_size: Some(30.0), ..Default::default() }))]);
    assert!(node(&doc, "5:30").text.as_ref().unwrap().shared_style.is_some());
    let inner = node(&doc, USE).children[0].children[1].id.clone();
    let mut edited = apply(&mut doc, vec![
        update("5:30", text(TextPatch { font_size: Some(20.0), ..Default::default() })),
        update(&inner, text(TextPatch { font_size: Some(22.0), ..Default::default() })),
    ]);
    edited.push("5:30".into());
    let (opened, saved) = open(&save(&doc, &raw, &edited));
    assert!(raw_change(&saved, "5:30").get("styleIdForText").is_none());
    let style = |doc: &ParsedFigDocument, id: &str| {
        let text = node(doc, id).text.as_ref().unwrap();
        (text.font_size, text.font_weight, text.line_height, text.shared_style.is_some())
    };
    assert_eq!(style(&opened, "5:30"), (20.0, 700, Some(36.0), false));
    let title = node(&opened, USE).children[0].children[1].text.as_ref().unwrap();
    assert_eq!((title.font_size, title.font_weight, title.line_height), (22.0, 700, Some(36.0)));
    assert!(title.shared_style.is_none());
    // The component itself still follows the style.
    assert_eq!(style(&opened, TITLE), (30.0, 700, Some(36.0), true));
}

#[test]
fn a_copy_without_the_shared_style_takes_its_typography() {
    let (doc, raw) = file(with_shared_style());
    for id in ["5:30", USE] {
        let (pasted, _) = copy(&doc, &raw, id);
        let title = |doc: &ParsedFigDocument| {
            let found = node(doc, id);
            let text = if id == USE { &found.children[0].children[1] } else { found }.text.clone().unwrap();
            (text.font_size, text.font_weight, text.line_height)
        };
        assert_eq!(title(&pasted), title(&doc), "{id}");
    }
}

const FILL_STYLE: &str = "7:10";
const STROKE_STYLE: &str = "7:11";
const ROOT_USE: &str = "5:25";

fn paint(r: f64, g: f64, b: f64) -> Paint {
    Paint {
        paint_type: "SOLID".into(), visible: true, opacity: 1.0,
        color: Some(RgbaColor { r, g, b, a: 1.0 }),
        image_hash: None, bound_variable: None,
        gradient_stops: vec![], gradient_transform: None, image_scale_mode: None,
    }
}

fn color_rgb(paints: &[Paint]) -> Option<(i64, i64, i64)> {
    let c = paints.first()?.color.as_ref()?;
    Some(((c.r * 100.0).round() as i64, (c.g * 100.0).round() as i64, (c.b * 100.0).round() as i64))
}

fn with_shared_color_styles() -> Vec<Value> {
    let mut changes = nested();
    let card = changes.iter_mut().find(|c| c["guid"] == key(CARD)).unwrap();
    card["styleIdForFill"] = json!({ "guid": key(FILL_STYLE) });
    card["styleIdForStrokeFill"] = json!({ "guid": key(STROKE_STYLE) });
    card["fillPaints"] = solid(0.1);
    card["strokePaints"] = solid(0.2);
    card["strokeWeight"] = json!(1.0);
    let photo = changes.iter_mut().find(|c| c["guid"] == key(PHOTO)).unwrap();
    photo["styleIdForFill"] = json!({ "guid": key(FILL_STYLE) });
    photo["styleIdForStrokeFill"] = json!({ "guid": key(STROKE_STYLE) });
    photo["fillPaints"] = solid(0.1);
    photo["strokePaints"] = solid(0.2);
    photo["strokeWeight"] = json!(1.0);
    changes.push(change(ROOT_USE, "0:1", "INSTANCE", "Card avulso", of(CARD, json!([]))));
    changes.push(change("5:31", "0:1", "RECTANGLE", "Bloco", json!({
        "styleIdForFill": { "guid": key(FILL_STYLE) },
        "styleIdForStrokeFill": { "guid": key(STROKE_STYLE) },
        "fillPaints": solid(0.1),
        "strokePaints": solid(0.2),
        "strokeWeight": 1.0,
    })));
    changes.push(change("5:32", "0:1", "RECTANGLE", "Legado", json!({
        "inheritFillStyleID": key(FILL_STYLE),
        "inheritFillStyleIDForStroke": key(STROKE_STYLE),
        "fillPaints": solid(0.1),
        "strokePaints": solid(0.2),
        "strokeWeight": 1.0,
    })));
    changes.push(change("5:33", "0:1", "TEXT", "Trecho colorido", json!({
        "fontSize": 14.0,
        "fontName": { "family": "Inter", "style": "Regular", "postscript": "Inter-Regular" },
        "fillPaints": solid(0.1),
        "textData": {
            "characters": "Oi cor",
            "characterStyleIDs": [0, 0, 0, 1, 1, 1],
            "styleOverrideTable": [{
                "styleID": 1,
                "styleIdForFill": { "guid": key(FILL_STYLE) },
                "fillPaints": solid(0.1),
            }],
        },
    })));
    changes.push(change("5:34", "0:1", "RECTANGLE", "Externo", json!({
        "styleIdForFill": { "assetRef": { "key": "ext-fill-key", "version": "1" } },
        "fillPaints": solid(0.5),
    })));
    changes.push(change(FILL_STYLE, "0:2", "RECTANGLE", "Brand/Primary", json!({
        "styleType": "FILL",
        "fillPaints": [{ "type": "SOLID", "visible": true, "opacity": 1.0, "blendMode": "NORMAL",
            "color": { "r": 0.9, "g": 0.2, "b": 0.1, "a": 1.0 } }],
    })));
    changes.push(change(STROKE_STYLE, "0:2", "RECTANGLE", "Border/Strong", json!({
        "styleType": "FILL",
        "fillPaints": [{ "type": "SOLID", "visible": true, "opacity": 1.0, "blendMode": "NORMAL",
            "color": { "r": 0.1, "g": 0.3, "b": 0.8, "a": 1.0 } }],
    })));
    changes
}

#[test]
fn legacy_background_style_keeps_an_unresolved_reference() {
    let (mut doc, raw) = file(vec![change("5:35", "0:1", "FRAME", "Fundo", json!({
        "inheritFillStyleIDForBackground": key("7:88"),
        "fillPaints": solid(0.5),
    }))]);
    let moved = apply(&mut doc, vec![update("5:35", NodePatch { x: Some(40.0), ..Default::default() })]);
    let (opened, saved) = open(&save(&doc, &raw, &moved));
    assert_eq!(raw_change(&saved, "5:35")["inheritFillStyleIDForBackground"], key("7:88"));
    assert_eq!(color_rgb(&node(&opened, "5:35").fills), Some((50, 0, 0)));
}

#[test]
fn legacy_background_style_survives_a_move_until_the_fill_changes() {
    let mut changes = with_shared_color_styles();
    changes.push(change("5:35", "0:1", "FRAME", "Fundo", json!({
        "inheritFillStyleIDForBackground": key(FILL_STYLE),
        "fillPaints": solid(0.1),
    })));
    let instance = changes.iter_mut().find(|c| c["guid"] == key(ROOT_USE)).unwrap();
    instance["inheritFillStyleIDForBackground"] = key(STROKE_STYLE);
    let (mut doc, raw) = file(changes);
    let moved = apply(&mut doc, vec![update("5:35", NodePatch { x: Some(40.0), ..Default::default() })]);
    let (mut opened, saved) = open(&save(&doc, &raw, &moved));
    let frame = raw_change(&saved, "5:35");
    assert_eq!(frame["inheritFillStyleIDForBackground"], key(FILL_STYLE));
    assert_eq!(frame["fillPaints"], raw_change(&raw, "5:35")["fillPaints"]);
    assert_eq!(color_rgb(&node(&opened, "5:35").fills), Some((90, 20, 10)));
    assert_eq!(color_rgb(&node(&opened, ROOT_USE).fills), Some((10, 30, 80)));

    let edited = apply(&mut opened, vec![update("5:35", NodePatch {
        fills: Some(vec![paint(0.2, 0.8, 0.3)]), ..Default::default()
    })]);
    let (reopened, saved) = open(&save(&opened, &saved, &edited));
    assert!(raw_change(&saved, "5:35").get("inheritFillStyleIDForBackground").is_none());
    assert_eq!(color_rgb(&node(&reopened, "5:35").fills), Some((20, 80, 30)));
}

#[test]
fn a_shared_color_style_wins_over_what_the_layer_and_the_instance_saved() {
    let mut changes = with_shared_color_styles();
    let list = changes.iter_mut().find(|c| c["guid"] == key(USE)).unwrap();
    list["symbolData"]["symbolOverrides"] = json!([
        // Stale fill override without detaching the style: the shared style still wins.
        { "guidPath": { "guids": [key(FIRST), key(PHOTO)] }, "fillPaints": solid(0.4) },
        // Explicitly detached fill override: custom color wins, stroke keeps following its style.
        { "guidPath": { "guids": [key(SECOND), key(PHOTO)] }, "fillPaints": solid(0.7),
            "styleIdForFill": { "guid": { "sessionID": u32::MAX, "localID": u32::MAX } } },
    ]);
    let (doc, raw) = file(changes);
    let fill_rgb = Some((90, 20, 10));
    let stroke_rgb = Some((10, 30, 80));

    for id in ["5:31", "5:32", ROOT_USE] {
        assert_eq!(color_rgb(&node(&doc, id).fills), fill_rgb, "{id} fill");
        assert_eq!(color_rgb(&node(&doc, id).strokes), stroke_rgb, "{id} stroke");
        assert_eq!(node(&doc, id).fill_style.as_ref().and_then(|s| s.name.as_deref()), Some("Brand/Primary"), "{id} fill_style");
        assert_eq!(node(&doc, id).stroke_style.as_ref().and_then(|s| s.name.as_deref()), Some("Border/Strong"), "{id} stroke_style");
    }
    let seg_color = node(&doc, "5:33").text.as_ref().unwrap().styled_segments[0].color.as_ref().unwrap();
    assert_eq!(
        ((seg_color.r * 100.0).round() as i64, (seg_color.g * 100.0).round() as i64, (seg_color.b * 100.0).round() as i64),
        (90, 20, 10)
    );
    let list = node(&doc, USE);
    assert_eq!(color_rgb(&list.children[0].children[0].fills), fill_rgb);
    assert_eq!(color_rgb(&list.children[0].children[0].strokes), stroke_rgb);
    assert!(list.children[0].children[0].fill_style.is_some());
    assert_eq!(color_rgb(&list.children[1].children[0].fills), Some((70, 0, 0)));
    assert!(list.children[1].children[0].fill_style.is_none());
    assert_eq!(color_rgb(&list.children[1].children[0].strokes), stroke_rgb);
    assert!(list.children[1].children[0].stroke_style.is_some());

    // External style (assetRef) keeps its reference with name: None and falls back to layer paints.
    let ext = node(&doc, "5:34");
    assert_eq!(color_rgb(&ext.fills), Some((50, 0, 0)));
    assert_eq!(ext.fill_style.as_ref().map(|s| (s.id.as_str(), s.name.as_deref())), Some(("ext-fill-key", None)));

    // Saving without edits or after an unrelated edit preserves both style references.
    let mut moved = doc.clone();
    let edited = apply(&mut moved, vec![
        update("5:31", NodePatch { x: Some(40.0), stroke_weight: Some(3.0), ..Default::default() }),
        update(ROOT_USE, NodePatch { x: Some(80.0), ..Default::default() }),
    ]);
    for (doc, edited) in [(&doc, vec![]), (&moved, edited)] {
        let (opened, saved) = open(&save(doc, &raw, &edited));
        assert_eq!(raw_change(&saved, "5:31")["styleIdForFill"], json!({ "guid": key(FILL_STYLE) }));
        assert_eq!(raw_change(&saved, "5:31")["styleIdForStrokeFill"], json!({ "guid": key(STROKE_STYLE) }));
        assert_eq!(color_rgb(&node(&opened, "5:31").fills), fill_rgb);
        assert_eq!(color_rgb(&node(&opened, "5:31").strokes), stroke_rgb);
        assert_eq!(color_rgb(&node(&opened, ROOT_USE).fills), fill_rgb);
        assert_eq!(color_rgb(&node(&opened, ROOT_USE).strokes), stroke_rgb);
    }
}

#[test]
fn own_color_lets_go_of_the_shared_style_independently_and_undo_keeps_it() {
    let (mut doc, raw) = file(with_shared_color_styles());
    let custom_fill = vec![paint(0.2, 0.8, 0.3)];
    let custom_stroke = vec![paint(0.6, 0.1, 0.9)];
    let inner_photo = node(&doc, USE).children[0].children[0].id.clone();

    // Edit fill and then undo: saving must keep the original style reference intact.
    let mut history = EditorHistoryStore::default();
    let req = TransactionRequest {
        doc_id: doc.id.clone(),
        label: "Trocar cor".into(),
        source: "user".into(),
        ops: vec![update("5:31", NodePatch { fills: Some(custom_fill.clone()), ..Default::default() })],
        coalesce_key: None,
    };
    execute_transaction(&mut doc, &mut history, &req).unwrap();
    crate::editor::undo_document(&mut doc, &mut history).unwrap();
    let undo_mutated: Vec<String> = history.get_or_create(&doc.id).mutated_node_ids.iter().cloned().collect();
    let (after_undo, saved_undo) = open(&save(&doc, &raw, &undo_mutated));
    assert_eq!(raw_change(&saved_undo, "5:31")["styleIdForFill"], json!({ "guid": key(FILL_STYLE) }));
    assert_eq!(color_rgb(&node(&after_undo, "5:31").fills), Some((90, 20, 10)));

    // No-op fill patch keeps the shared fill style.
    let same_fills = node(&doc, "5:31").fills.clone();
    apply(&mut doc, vec![update("5:31", NodePatch { fills: Some(same_fills), ..Default::default() })]);
    assert!(node(&doc, "5:31").fill_style.is_some());

    // Edit fill on plain layer, legacy layer, instance root, and instance child; edit stroke only on 5:32.
    let edited = apply(&mut doc, vec![
        update("5:31", NodePatch { fills: Some(custom_fill.clone()), ..Default::default() }),
        update("5:32", NodePatch { strokes: Some(custom_stroke.clone()), ..Default::default() }),
        update(ROOT_USE, NodePatch { fills: Some(custom_fill.clone()), ..Default::default() }),
        update(&inner_photo, NodePatch { fills: Some(custom_fill.clone()), ..Default::default() }),
    ]);
    let (opened, saved) = open(&save(&doc, &raw, &edited));

    // 5:31 detached fill only; stroke style stays linked.
    assert!(raw_change(&saved, "5:31").get("styleIdForFill").is_none());
    assert_eq!(raw_change(&saved, "5:31")["styleIdForStrokeFill"], json!({ "guid": key(STROKE_STYLE) }));
    assert_eq!(color_rgb(&node(&opened, "5:31").fills), Some((20, 80, 30)));
    assert!(node(&opened, "5:31").fill_style.is_none());
    assert_eq!(color_rgb(&node(&opened, "5:31").strokes), Some((10, 30, 80)));
    assert!(node(&opened, "5:31").stroke_style.is_some());

    // 5:32 detached legacy stroke only; legacy fill style stays linked.
    assert!(raw_change(&saved, "5:32").get("inheritFillStyleIDForStroke").is_none());
    assert_eq!(raw_change(&saved, "5:32")["inheritFillStyleID"], key(FILL_STYLE));
    assert_eq!(color_rgb(&node(&opened, "5:32").fills), Some((90, 20, 10)));
    assert!(node(&opened, "5:32").fill_style.is_some());
    assert_eq!(color_rgb(&node(&opened, "5:32").strokes), Some((60, 10, 90)));
    assert!(node(&opened, "5:32").stroke_style.is_none());

    // Instance root and instance child detach with u32::MAX sentinel and keep stroke style; master is untouched.
    let detach = json!({ "guid": { "sessionID": u32::MAX, "localID": u32::MAX } });
    assert_eq!(raw_change(&saved, ROOT_USE)["styleIdForFill"], detach);
    assert_eq!(color_rgb(&node(&opened, ROOT_USE).fills), Some((20, 80, 30)));
    assert!(node(&opened, ROOT_USE).fill_style.is_none());
    assert_eq!(color_rgb(&node(&opened, ROOT_USE).strokes), Some((10, 30, 80)));
    assert!(node(&opened, ROOT_USE).stroke_style.is_some());
    let opened_photo = &node(&opened, USE).children[0].children[0];
    assert_eq!(edit_at(&saved, USE, &[FIRST, PHOTO])["styleIdForFill"], detach);
    assert_eq!(color_rgb(&opened_photo.fills), Some((20, 80, 30)));
    assert!(opened_photo.fill_style.is_none());
    assert_eq!(color_rgb(&opened_photo.strokes), Some((10, 30, 80)));
    assert!(opened_photo.stroke_style.is_some());
    assert_eq!(color_rgb(&node(&opened, CARD).fills), Some((90, 20, 10)));
    assert!(node(&opened, CARD).fill_style.is_some());
    assert_eq!(color_rgb(&node(&opened, PHOTO).fills), Some((90, 20, 10)));
    assert!(node(&opened, PHOTO).fill_style.is_some());

    // Binding a token or editing an external style also detaches the fill style.
    let mut bound = opened.clone();
    let bound_edited = apply(&mut bound, vec![
        EditorOp::BindFillToken {
            node_id: "5:32".into(),
            token_name: Some("color/primary".into()),
            color: Some(RgbaColor { r: 0.3, g: 0.4, b: 0.9, a: 1.0 }),
        },
        update("5:34", NodePatch { fills: Some(custom_fill.clone()), ..Default::default() }),
    ]);
    assert!(node(&bound, "5:32").fill_style.is_none());
    let (_, saved_ext) = open(&save(&bound, &raw, &bound_edited));
    assert!(raw_change(&saved_ext, "5:34").get("styleIdForFill").is_none());
}

#[test]
fn a_copy_without_the_shared_color_style_takes_its_colors() {
    let (doc, raw) = file(with_shared_color_styles());
    let expected = (Some((90, 20, 10)), Some((10, 30, 80)));
    for id in ["5:31", ROOT_USE, USE] {
        let (pasted, _) = copy(&doc, &raw, id);
        let look = |doc: &ParsedFigDocument| {
            let found = node(doc, id);
            let target = if id == USE { &found.children[0].children[0] } else { found };
            (color_rgb(&target.fills), color_rgb(&target.strokes))
        };
        assert_eq!(look(&pasted), expected, "{id}");
    }
}

#[test]
fn rings_and_slices_are_read_saved_and_duplicated() {
    let ring = json!({ "startingAngle": 4.75, "endingAngle": 7.0, "innerRadius": 0.75 });
    let whole = json!({ "startingAngle": 0.0, "endingAngle": 6.2831855, "innerRadius": 0.0 });
    let (mut doc, raw) = file(vec![
        change("5:1", "0:1", "ELLIPSE", "Fatia", json!({ "arcData": ring, "fillPaints": solid(0.4) })),
        change("5:2", "0:1", "ELLIPSE", "Disco", json!({ "arcData": whole, "fillPaints": solid(0.4) })),
    ]);
    let arc = node(&doc, "5:1").arc.clone().unwrap();
    assert_eq!((arc.start, arc.end, arc.inner_radius), (4.75, 7.0, 0.75));
    assert!(node(&doc, "5:2").arc.is_none());
    let mut edited = apply(&mut doc, vec![update("5:1", NodePatch { x: Some(12.0), ..Default::default() })]);
    let made = run(&mut doc, json!({ "op": "duplicate_nodes", "nodeIds": ["5:1"] })).unwrap();
    let copied = made.primary_selected_id.clone().unwrap();
    edited.extend(made.mutated_node_ids);
    let (opened, saved) = open(&save(&doc, &raw, &edited));
    assert_eq!(raw_change(&saved, "5:1")["arcData"], ring);
    assert_eq!(raw_change(&saved, "5:2")["arcData"]["innerRadius"], 0.0);
    for id in ["5:1", copied.as_str()] {
        assert_eq!(node(&opened, id).arc.as_ref(), Some(&arc), "{id}");
    }
    let (pasted, _) = copy(&doc, &raw, "5:1");
    assert_eq!(node(&pasted, "5:1").arc.as_ref(), Some(&arc));
    // The same outline as in `tests/figmaClipboard.test.mjs`.
    let slice = crate::figma::parser::EllipseArc { start: 0.0, end: std::f64::consts::FRAC_PI_2, inner_radius: 0.0 };
    let path = crate::figma::vectors::arc_path(&slice, 100.0, 100.0);
    assert!(path.starts_with("M 100.000 50.000 A 50.000") && path.ends_with("50.000 100.000 L 50.000 50.000 Z"), "{path}");
}

/// `[m00, m01, m02, m10, m11, m12]`.
fn matrix(change: &Value) -> [f64; 6] {
    ["m00", "m01", "m02", "m10", "m11", "m12"].map(|key| change["transform"][key].as_f64().unwrap())
}

fn transform(m: [f64; 6]) -> Value {
    json!({ "m00": m[0], "m01": m[1], "m02": m[2], "m10": m[3], "m11": m[4], "m12": m[5] })
}

#[test]
fn mirrored_layers_keep_their_flip() {
    use crate::figma::parser::Mirror::{Horizontal, Vertical};
    let (sin, cos) = 30_f64.to_radians().sin_cos();
    // Box, saved matrix and where the upright box starts.
    let cases = [
        ("5:1", [-1., 0., 1440., 0., 1., 0.], (0., 0., 0., Some(Horizontal))),
        ("5:2", [1., 0., 10., 0., -1., 70.], (10., 30., 0., Some(Vertical))),
        ("5:3", [cos, sin, 5., sin, -cos, 5.], (5. + 40. * sin, 5. - 40. * cos, 30., Some(Vertical))),
        ("5:4", [-1., 0., 9., 0., -1., 9.], (9., 9., 180., None)),
        ("5:5", [cos, -sin, 7., sin, cos, 7.], (7., 7., 30., None)),
    ];
    let size = |id: &str| if id == "5:1" { (1440., 1024.) } else { (80., 40.) };
    let mut paint = solid(0.5);
    paint[0]["blendMode"] = json!("MULTIPLY");
    let (mut doc, raw) = file(cases.iter().map(|(id, m, _)| {
        let (x, y) = size(id);
        change(id, "0:1", "RECTANGLE", id, json!({ "transform": transform(*m), "size": { "x": x, "y": y }, "fillPaints": paint }))
    }).collect());
    for (id, _, (x, y, rotation, mirror)) in &cases {
        let layer = node(&doc, id);
        assert!((layer.x - x).abs() < 1e-3 && (layer.y - y).abs() < 1e-3, "{id}: {} {}", layer.x, layer.y);
        assert_eq!((layer.rotation, layer.mirror), (*rotation, *mirror), "{id}");
    }
    let near = |a: [f64; 6], b: [f64; 6]| a.iter().zip(b).all(|(a, b)| (a - b).abs() < 1e-3);
    // Saving another layer leaves the matrices as they were.
    let other = apply(&mut doc, vec![update("5:5", NodePatch { opacity: Some(0.5), ..Default::default() })]);
    let (_, saved) = open(&save(&doc, &raw, &other));
    for (id, m, _) in &cases {
        assert!(near(matrix(&raw_change(&saved, id)), *m), "{id}");
        if *id != "5:5" {
            assert_eq!(raw_change(&raw, id)["fillPaints"][0]["blendMode"], "MULTIPLY");
            assert_eq!(raw_change(&saved, id)["fillPaints"], raw_change(&raw, id)["fillPaints"], "{id}");
            assert_eq!(raw_change(&saved, id)["transform"], raw_change(&raw, id)["transform"], "{id}");
        }
    }
    // Moved and resized, the flip stays inside the new box.
    let edited = cases.map(|(id, ..)| {
        let (x, y) = (node(&doc, id).x + 10., node(&doc, id).y);
        apply(&mut doc, vec![serde_json::from_value(json!({ "op": "resize_node", "nodeId": id, "x": x, "y": y, "width": 100., "height": 50. })).unwrap()])
    }).concat();
    let (opened, saved) = open(&save(&doc, &raw, &edited));
    assert!(near(matrix(&raw_change(&saved, "5:1")), [-1., 0., 110., 0., 1., 0.]));
    assert!(near(matrix(&raw_change(&saved, "5:2")), [1., 0., 20., 0., -1., 80.]));
    for (id, _, (_, _, rotation, mirror)) in &cases {
        let (layer, before) = (node(&opened, id), node(&doc, id));
        assert_eq!((layer.rotation, layer.mirror, layer.width), (*rotation, *mirror, 100.), "{id}");
        assert!((layer.x - before.x).abs() < 1e-2 && (layer.y - before.y).abs() < 1e-2, "{id}");
    }
    let svg = crate::figma::exporter::render_node_to_svg_rust(node(&doc, "5:2"));
    assert!(svg.contains("translate(0 50.0) scale(1 -1)"), "{svg}");
}

#[test]
fn solid_paints_are_laid_over_each_other_from_the_bottom() {
    let paint = |r: f64, b: f64, opacity: f64| json!({ "type": "SOLID", "visible": true, "opacity": opacity, "color": { "r": r, "g": 0., "b": b, "a": 1. } });
    let (doc, _) = file(vec![
        change("5:1", "0:1", "RECTANGLE", "Mistura", json!({ "fillPaints": [paint(1., 0., 1.), paint(0., 1., 0.5)] })),
        change("5:2", "0:1", "RECTANGLE", "Coberta", json!({ "fillPaints": [paint(1., 0., 0.5), paint(0., 1., 1.)] })),
        change("5:3", "0:1", "RECTANGLE", "Véu", json!({ "fillPaints": [paint(0., 0., 0.25), paint(0., 1., 0.)] })),
    ]);
    let color = |id: &str| crate::figma::parser::flat_color(&node(&doc, id).fills).unwrap().to_css();
    assert_eq!((color("5:1"), color("5:2"), color("5:3")), ("#800080".into(), "#0000FF".into(), "rgba(0, 0, 0, 0.25)".into()));
    let svg = crate::figma::exporter::render_node_to_svg_rust(node(&doc, "5:1"));
    assert!(svg.contains("fill=\"#800080\""), "{svg}");
}

#[test]
fn a_text_with_automatic_width_becomes_fixed_when_resized() {
    let text = |id: &str| change(id, "0:1", "TEXT", id, json!({ "textAutoResize": "WIDTH_AND_HEIGHT", "textData": { "characters": "Olá" } }));
    let (mut doc, raw) = file(vec![text("5:1"), text("5:2"), text("5:3")]);
    assert!(node(&doc, "5:1").text.as_ref().unwrap().auto_width);
    let mut edited = apply(&mut doc, vec![update("5:1", NodePatch { x: Some(9.0), ..Default::default() })]);
    edited.extend(apply(&mut doc, vec![update("5:2", NodePatch { width: Some(300.0), ..Default::default() })]));
    let (opened, saved) = open(&save(&doc, &raw, &edited));
    let sizing = |id: &str| raw_change(&saved, id)["textAutoResize"].clone();
    assert_eq!([sizing("5:1"), sizing("5:2"), sizing("5:3")], [json!("WIDTH_AND_HEIGHT"), json!("HEIGHT"), json!("WIDTH_AND_HEIGHT")]);
    assert!(!node(&opened, "5:2").text.as_ref().unwrap().auto_width);
}

#[test]
fn the_ir_lists_the_fonts_and_the_ones_this_computer_lacks() {
    let text = |id: &str, family: &str, style: &str| change(id, "5:0", "TEXT", id, json!({
        "fontName": { "family": family, "style": style, "postscript": "" }, "textData": { "characters": "Olá" },
    }));
    let (doc, _) = file(vec![
        change("5:0", "0:1", "FRAME", "Tela", json!({})),
        text("5:1", "Geist", "Regular"), text("5:2", "Geist", "Bold"), text("5:3", "Inter", "Regular"),
    ]);
    let missing = ["Geist".to_string()].into();
    let ir = |missing| crate::figma::ir::build_design_ir_with_spec(node(&doc, "5:0"), &Default::default(), &[], "", missing).llm_markdown;
    let listed = ir(&missing);
    assert!(listed.contains("- **Fonts:** `Geist` 400/700 (2 text layers, missing); `Inter` 400 (1 text layers)"), "{listed}");
    assert!(listed.contains("only if the person agrees"));
    assert!(!ir(&Default::default()).contains("**Missing fonts:**"));
}

#[test]
fn a_frame_without_instances_has_no_coverage() {
    let (doc, _) = file(vec![change("5:0", "0:1", "FRAME", "Capa", json!({}))]);
    let ir = crate::figma::ir::build_design_ir(node(&doc, "5:0"), &Default::default(), &[]);
    assert_eq!(ir.audit.coverage_percent, None);
    assert!(ir.llm_markdown.contains("no component instances in this frame"), "{}", ir.llm_markdown);
    assert!(!ir.llm_markdown.contains("100.0%"));
}

#[test]
fn a_set_tells_its_page_unless_it_is_in_the_hidden_library() {
    let set = |id: &str, page: &str| change(id, page, "FRAME", "Button", json!({"isStateGroup": true}));
    let (doc, _) = file(vec![
        set("5:0", "0:1"), change("5:1", "5:0", "SYMBOL", "State=On", json!({})),
        change("9:0", "0:0", "CANVAS", "Internal Only Canvas", json!({"internalOnly": true})),
        set("9:1", "9:0"), change("9:2", "9:1", "SYMBOL", "State=On", json!({})),
        change("5:9", "0:1", "INSTANCE", "Button", json!({"symbolData": {"symbolID": {"sessionID": 9, "localID": 2}}})),
    ]);
    let page = doc.pages[0].name.clone();
    let sets = crate::editor::components::list_component_sets(std::slice::from_ref(&doc));
    let places: Vec<_> = sets.iter().map(|set| (set.set_id.as_str(), set.page.as_deref())).collect();
    assert_eq!(places, [("5:0", Some(page.as_str())), ("9:1", None)]);
}

/// Two collections with the same names, a component set and layers bound to each variable.
fn bound() -> Vec<Value> {
    let alias = |id: &str| json!({ "dataType": "ALIAS", "value": { "alias": { "guid": key(id) } } });
    let text = |value: &str| json!({ "dataType": "STRING", "value": { "textValue": value } });
    let collection = |id: &str| change(id, "9:0", "VARIABLE_SET", id, json!({ "variableSetModes": [
        { "id": key(&format!("{id}1")), "name": "A" }, { "id": key(&format!("{id}2")), "name": "B" }] }));
    let variable = |id: &str, set: &str, name: &str, kind: &str, values: &[(&str, Value)]| {
        let entries: Vec<_> = values.iter().map(|(mode, data)| json!({ "modeID": key(mode), "variableData": data })).collect();
        change(id, "9:0", "VARIABLE", name, json!({ "variableSetID": { "guid": key(set) }, "variableResolvedType": kind,
            "variableDataValues": { "entries": entries } }))
    };
    let bind = |field: &str, data: Value| json!({ "variableField": field, "variableData": data });
    let paint = |id: &str| {
        let mut paint = solid(1.0)[0].clone();
        paint["colorVar"] = alias(id);
        paint
    };
    let red = json!({ "dataType": "COLOR", "value": { "colorValue": { "r": 1.0, "g": 0.0, "b": 0.0, "a": 1.0 } } });
    let query = json!({ "dataType": "EXPRESSION", "value": { "expressionValue": { "expressionFunction": "RESOLVE_VARIANT",
        "expressionArguments": [{ "value": { "mapValue": { "values": [{ "key": "State", "value": alias("1:41") }] } } }] } } });
    let mut own = of("3:2", json!([]));
    own["componentPropAssignments"] = json!([{ "defID": key("3:9"), "varValue": alias("1:41") }, { "defID": key("3:8"), "varValue": alias("1:40") },
        { "defID": key("3:7"), "varValue": text("md") }]);
    let mut asked = of("3:2", json!([]));
    asked["variableConsumptionMap"] = json!({ "entries": [bind("OVERRIDDEN_SYMBOL_ID", query)] });
    vec![
        change("9:0", "0:0", "CANVAS", "Internal Only Canvas", json!({ "internalOnly": true })),
        collection("1:10"), collection("1:20"),
        variable("1:40", "1:10", "label", "STRING", &[("1:101", text("one")), ("1:102", text("dois"))]),
        variable("1:41", "1:20", "label", "STRING", &[("1:201", alias("1:40")), ("1:202", text("own"))]),
        variable("1:42", "1:10", "tone", "COLOR", &[("1:101", red)]),
        variable("1:43", "1:20", "tone", "COLOR", &[("1:201", alias("1:42"))]),
        change("2:1", "0:1", "FRAME", "Cartão", json!({ "fillPaints": [paint("1:43"), paint("1:42")], "variableConsumptionMap": { "entries": [
            bind("RECTANGLE_TOP_LEFT_CORNER_RADIUS", alias("1:41")), bind("STACK_SPACING", alias("1:40")), bind("OPACITY", alias("9:9")),
            bind("FONT_STYLE", json!({ "dataType": "FONT_STYLE", "value": { "fontStyleValue": { "asFloat": alias("1:40") } } })),
        ] } })),
        change("3:1", "0:1", "FRAME", "Botão", json!({ "isStateGroup": true, "componentPropDefs": [
            { "id": key("3:9"), "name": "State", "type": "VARIANT" }, { "id": key("3:8"), "name": "Icon", "type": "BOOL" },
            { "id": key("3:7"), "name": "Size", "type": "VARIANT" }] })),
        change("3:2", "3:1", "SYMBOL", "State=one", json!({})), change("3:3", "3:1", "SYMBOL", "State=dois", json!({})),
        change("4:1", "0:1", "INSTANCE", "Consulta", asked), change("4:2", "0:1", "INSTANCE", "Propriedade", own),
    ]
}

#[test]
fn bindings_and_aliases_keep_the_ids_that_names_cannot_tell_apart() {
    let (mut doc, raw) = file(bound());
    let sent = |doc: &ParsedFigDocument, id: &str| json!(node(doc, id).shell());
    let layer = sent(&doc, "2:1");
    // Code generation and the inspector keep the names.
    assert_eq!(layer["boundVariables"], json!({ "RECTANGLE_TOP_LEFT_CORNER_RADIUS": "label", "itemSpacing": "label", "OPACITY": "9:9" }));
    assert_eq!(layer["variableBindings"], json!({ "RECTANGLE_TOP_LEFT_CORNER_RADIUS": "1:41", "itemSpacing": "1:40", "OPACITY": "9:9",
        "fontWeight": "1:40", "fills/0": "1:43", "fills/1": "1:42" }));
    let query = &sent(&doc, "4:1")["variableBindings"]["OVERRIDDEN_SYMBOL_ID"]["expressionValue"];
    assert_eq!(query["expressionFunction"], "RESOLVE_VARIANT");
    assert_eq!(query["expressionArguments"][0]["value"]["mapValue"]["values"][0]["value"]["value"]["alias"]["guid"], key("1:41"));
    // Only the variant property that follows a variable: a fixed one would undo the changes of a gesture.
    let properties = &sent(&doc, "4:2")["variableBindings"]["VARIANT_PROPERTIES"]["mapValue"]["values"];
    assert_eq!(properties.as_array().unwrap().len(), 1);
    assert_eq!((&properties[0]["guidKey"], &properties[0]["value"]["value"]["alias"]["guid"]), (&key("3:9"), &key("1:41")));
    assert!(sent(&doc, "3:2").get("variableBindings").is_none());
    let aliases = |id: &str| json!(doc.variables.iter().find(|v| v.id == id).unwrap())["aliasIds"].clone();
    assert_eq!(aliases("1:41"), json!({ "1:201": "1:40", "default": "1:40" }));
    assert_eq!(aliases("1:43"), json!({ "1:201": "1:42", "default": "1:42" }));
    assert!(aliases("1:40").is_null());

    // The IDs never reach the file, and what came from Figma stays as it was.
    let edited = apply(&mut doc, vec![update("2:1", NodePatch { name: Some("Outro".into()), ..Default::default() })]);
    let (saved, after) = open(&save(&doc, &raw, &edited));
    assert_eq!(sent(&saved, "2:1")["variableBindings"]["itemSpacing"], "1:40");
    for id in ["2:1", "4:1", "4:2"] {
        let (before, after) = (raw_change(&raw, id), raw_change(&after, id));
        for field in ["variableConsumptionMap", "componentPropAssignments"] {
            assert_eq!(before[field], after[field], "{id} {field}");
        }
        assert!(after.get("variableBindings").is_none());
    }
}

/// What Figma saves when the person binds the properties of a variant there, one of them to a boolean.
#[test]
fn saving_again_without_an_edit_adds_no_drawings() {
    let (mut doc, mut raw) = file(nested());
    let drawings = |raw: &RawFigArchive| raw.raw_message["blobs"].as_array().map_or(0, Vec::len);
    let before = drawings(&raw);
    for _ in 0..2 {
        (doc, raw) = open(&save(&doc, &raw, &[]));
        assert_eq!(drawings(&raw), before);
    }
}

#[test]
fn a_variant_that_was_bound_in_figma_keeps_its_variables() {
    let alias = |id: &str, kind: &str| json!({ "dataType": "ALIAS", "resolvedDataType": kind, "value": { "alias": { "guid": key(id) } } });
    let text = json!({ "dataType": "EXPRESSION", "value": { "expressionValue": { "expressionFunction": "STRINGIFY",
        "expressionArguments": [alias("1:42", "BOOLEAN")] } } });
    let query = json!({ "dataType": "EXPRESSION", "value": { "expressionValue": { "expressionFunction": "RESOLVE_VARIANT",
        "expressionArguments": [{ "dataType": "MAP", "value": { "mapValue": { "values": [
            { "guidKey": key("3:9"), "key": "State", "value": alias("1:41", "STRING") },
            { "guidKey": key("3:7"), "key": "Size", "value": text }] } } }] } } });
    let reference = json!({ "dataType": "PROP_REF", "value": { "propRefValue": { "defId": key("3:6") } } });
    let mut asked = of("3:2", json!([]));
    asked["parameterConsumptionMap"] = json!({ "entries": [{ "variableField": "VARIANT_PROPERTIES", "variableData": query },
        { "variableField": "TEXT_DATA", "variableData": reference }] });
    let mut changes = bound();
    changes.push(change("4:3", "0:1", "INSTANCE", "Figma", asked));
    let (doc, _) = file(changes);
    let sent = json!(node(&doc, "4:3").shell());
    assert_eq!(sent["variableBindings"], json!({ "VARIANT_PROPERTIES": query["value"] }));
    assert_eq!(sent["boundVariables"], json!({}));
}

#[test]
fn fixed_values_are_not_bindings_and_inherited_paints_keep_their_ids() {
    let mut changes = bound();
    let alias = json!({ "dataType": "ALIAS", "value": { "alias": { "guid": key("1:41") } } });
    let text = json!({ "dataType": "STRING", "value": { "textValue": "md" } });
    let map = |entries: Value| json!({ "dataType": "MAP", "value": { "mapValue": { "values": entries } } });
    let resolve = |entries: Value| json!({ "dataType": "EXPRESSION", "value": { "expressionValue": {
        "expressionFunction": "RESOLVE_VARIANT", "expressionArguments": [map(entries)] } } });
    let mixed = json!([{ "key": "State", "value": alias }, { "key": "Size", "value": text }]);
    let fixed = json!([{ "key": "Size", "value": text }]);
    let mut use_of = |id: &str, field: &str, data: Value| {
        let mut own = of("3:2", json!([]));
        own["variableConsumptionMap"] = json!({ "entries": [{ "variableField": field, "variableData": data }] });
        changes.push(change(id, "0:1", "INSTANCE", id, own));
    };
    use_of("4:3", "VARIANT_PROPERTIES", map(mixed.clone()));
    use_of("4:4", "OVERRIDDEN_SYMBOL_ID", resolve(mixed));
    use_of("4:5", "VARIANT_PROPERTIES", map(fixed.clone()));
    use_of("4:6", "OVERRIDDEN_SYMBOL_ID", resolve(fixed));
    use_of("4:7", "OVERRIDDEN_SYMBOL_ID", json!({ "dataType": "SYMBOL_ID", "value": { "symbolIdValue": { "guid": key("3:3") } } }));
    let symbol = changes.iter_mut().find(|c| c["guid"] == key("3:3")).unwrap();
    symbol["fillPaints"] = json!([{ "type": "SOLID", "visible": true, "opacity": 1.0, "color": { "r": 1.0, "g": 0.0, "b": 0.0, "a": 1.0 },
        "colorVar": { "dataType": "ALIAS", "value": { "alias": { "guid": key("1:43") } } } }]);
    changes.push(change("4:8", "0:1", "INSTANCE", "Herdeira", of("3:3", json!([]))));
    let (doc, _) = file(changes);
    let bindings = |id: &str| node(&doc, id).playback.variable_bindings.clone();
    let keys = |values: &Value| values.as_array().unwrap().iter().map(|entry| entry["key"].clone()).collect::<Vec<_>>();

    assert_eq!(keys(&bindings("4:3")["VARIANT_PROPERTIES"]["mapValue"]["values"]), ["State"]);
    let query = &bindings("4:4")["OVERRIDDEN_SYMBOL_ID"]["expressionValue"]["expressionArguments"][0]["value"];
    assert_eq!(keys(&query["mapValue"]["values"]), ["State"]);
    for id in ["4:5", "4:6", "4:7"] {
        assert!(bindings(id).is_empty(), "{id}");
    }
    assert_eq!(node(&doc, "4:8").fills[0].bound_variable.as_deref(), Some("tone"));
    assert_eq!(json!(bindings("4:8")), json!({ "fills/0": "1:43" }));
}

#[test]
fn an_override_that_completes_a_link_keeps_it_when_the_component_replaces_or_removes_that_link() {
    let other = json!({ "id": "6:9", "trigger": "MOUSE_UP", "action": "BACK", "transition": "DISSOLVE", "durationMs": 100, "easing": "LINEAR" });
    for stray in [false, true] {
        let mut changes = nested();
        changes[0]["prototypeInteractions"] = json!([{ "id": key("6:1"), "event": { "interactionType": "ON_CLICK" },
            "actions": [{ "connectionType": "BACK", "transitionDuration": 0.25 }] }]);
        let mut root = json!({ "guidPath": { "guids": [key(CARD)] },
            "prototypeInteractions": [{ "id": key("6:1"), "actions": [{ "transitionDuration": 0.5 }] }] });
        if stray {
            root["transitionDuration"] = json!(0.75);
        }
        changes[5]["symbolData"]["symbolOverrides"] = json!([root]);
        let (doc, raw) = file(changes);
        let bytes = save(&doc, &raw, &[]);
        for change in ["remove", "replace", "edit"] {
            let (mut doc, raw) = open(&bytes);
            let mut links = node(&doc, CARD).interactions.clone();
            match change {
                "remove" => links.clear(),
                "replace" => links[0] = serde_json::from_value(other.clone()).unwrap(),
                _ => links[0].trigger = "MOUSE_UP".into(),
            }
            let edited = apply(&mut doc, vec![update(CARD, NodePatch { interactions: Some(links), ..Default::default() })]);
            let (opened, after) = open(&save(&doc, &raw, &edited));
            // What the override leaves out still comes from the component while the link is the same.
            assert_eq!(raw_change(&after, SECOND) == raw_change(&raw, SECOND), change == "edit", "{change} {stray}");
            let link = &node(&opened, SECOND).interactions[0];
            assert_eq!((link.action.as_str(), link.duration_ms), ("BACK", 500.0), "{change} {stray}");
        }
    }
}

#[test]
fn an_override_whose_link_has_no_id_stays_when_the_component_changes_in_something_else() {
    let mut changes = nested();
    changes[0]["prototypeInteractions"] = json!([{ "id": key("6:1"), "event": { "interactionType": "ON_CLICK" }, "actions": [{ "connectionType": "BACK" }] }]);
    changes[5]["symbolData"]["symbolOverrides"] = json!([{ "guidPath": { "guids": [key(CARD)] },
        "prototypeInteractions": [{ "event": { "interactionType": "MOUSE_UP" }, "actions": [{ "connectionType": "CLOSE" }] }] }]);
    let (doc, raw) = file(changes);
    let bytes = save(&doc, &raw, &[]);
    for patch in [NodePatch { name: Some("Outro".into()), ..Default::default() }, NodePatch { fills: Some(red(0.4)), ..Default::default() }] {
        let (mut doc, raw) = open(&bytes);
        let edited = apply(&mut doc, vec![update(CARD, patch)]);
        let (_, after) = open(&save(&doc, &raw, &edited));
        assert_eq!(raw_change(&after, SECOND), raw_change(&raw, SECOND));
    }
}

#[test]
fn a_duplicate_keeps_the_links_removed_from_the_instance_and_its_scale() {
    for older in [false, true] {
        let mut changes = nested();
        // Figma says that the instance has no link in the override of its component.
        let mut root = json!({ "guidPath": { "guids": [key(CARD)] } });
        if older {
            changes[0]["connectionType"] = json!("BACK");
            root["connectionType"] = json!("NONE");
            root["transitionNodeID"] = json!({ "sessionID": u32::MAX, "localID": u32::MAX });
        } else {
            let mut link = json!({ "id": key("6:1"), "event": { "interactionType": "ON_CLICK" }, "actions": [{ "connectionType": "BACK" }] });
            changes[0]["prototypeInteractions"] = json!([link]);
            link["isDeleted"] = json!(true);
            root["prototypeInteractions"] = json!([link]);
        }
        let mut using = of(CARD, json!([root]));
        using["symbolData"]["uniformScaleFactor"] = json!(2.0);
        changes.push(change("5:40", "0:1", "INSTANCE", "Sem ligação", using));
        let (mut doc, mut raw) = file(changes);
        if older {
            // A schema from before the interactions has only the older fields.
            let kind = raw.schema.definitions.iter_mut().find(|d| d.name == "NodeChange").unwrap();
            kind.fields.retain(|field| field.name != "prototypeInteractions");
            raw.raw_schema_deflated.clear();
        }
        let edited = apply(&mut doc, vec![EditorOp::DuplicateNodes { node_ids: vec!["5:40".into()], offset_x: None, offset_y: None }]);
        let (opened, after) = open(&save(&doc, &raw, &edited));
        for id in ["5:40", &edited[0]] {
            assert!(node(&opened, id).interactions.is_empty(), "{id}, older: {older}");
            assert_eq!(raw_change(&after, id)["symbolData"]["uniformScaleFactor"], 2.0, "{id}");
        }
        // Copying to Figma describes the instance from scratch.
        let (_, pasted) = copy(&doc, &raw, "5:40");
        let copies = pasted.raw_message["nodeChanges"].as_array().unwrap();
        assert_eq!(copies.iter().find(|c| c["type"] == "INSTANCE").unwrap()["symbolData"]["uniformScaleFactor"], 2.0);
    }
}

#[test]
fn editing_an_instance_keeps_what_figma_saved_and_the_editor_does_not_read() {
    let mut changes = nested();
    changes.push(change("5:30", "0:1", "SYMBOL", "Aviso", json!({})));
    changes.push(change("5:31", "5:30", "RECTANGLE", "Ícone", json!({})));
    let gone = json!({ "guidPath": { "guids": [key("90:2")] }, "size": { "x": 7.0, "y": 7.0 } });
    let inside = json!({ "guidPath": { "guids": [key(SECOND), key("90:3")] }, "size": { "x": 8.0, "y": 8.0 } });
    let style = json!({ "guid": key("90:1") });
    let mut using = of(LIST, json!([{ "guidPath": { "guids": [key(LIST)] }, "styleIdForFill": style, "styleIdForStrokeFill": style }]));
    using["derivedSymbolData"] = json!([gone, inside]);
    changes.push(change("5:40", "0:1", "INSTANCE", "Lista de novo", using));
    let (mut doc, raw) = file(changes);
    let saved = |doc: &ParsedFigDocument, edited: &[String]| {
        let (_, after) = open(&save(doc, &raw, edited));
        let layouts = raw_change(&after, "5:40")["derivedSymbolData"].as_array().unwrap().clone();
        let root = edit_at(&after, "5:40", &[LIST]);
        ([&gone, &inside].map(|entry| layouts.contains(entry)), [root["styleIdForFill"].clone(), root["styleIdForStrokeFill"].clone()])
    };
    let rename = |name: &str| update("5:40", NodePatch { name: Some(name.into()), ..Default::default() });
    let edited = apply(&mut doc, vec![rename("Outra")]);
    assert_eq!(saved(&doc, &edited), ([true; 2], [style.clone(), style.clone()]));

    // Own paints let go of the style, and another component lets go of the layout of the one before.
    let mut painted = doc.clone();
    let edited = apply(&mut painted, vec![update("5:40", NodePatch { fills: Some(red(0.4)), ..Default::default() })]);
    assert_eq!(saved(&painted, &edited).1, [Value::Null, style]);
    let other = node(&doc, "5:30").clone();
    let slot = &mut crate::editor::ops::find_node_mut(&mut doc, "5:40").unwrap().children[1];
    slot.children = other.children.clone();
    slot.instance_ref.as_mut().unwrap().symbol_id = Some(other.id.clone());
    let edited = vec!["5:40".to_string()];
    assert_eq!(saved(&doc, &edited).0, [true, false]);
}

/// A layer of the shared cases with the fields it leaves out. `tests/interactive.test.mjs` does the same.
fn complete(shared: &Value, layer: &Value, fields: Value) -> Value {
    let merged = |parts: &[&Value]| -> Value {
        parts.iter().flat_map(|part| part.as_object().into_iter().flatten()).map(|(k, v)| (k.clone(), v.clone())).collect::<Map<_, _>>().into()
    };
    let mut out = merged(&[&shared["layer"], &fields, layer]);
    if out["nodeType"] == "TEXT" {
        out["text"] = merged(&[&shared["text"], &layer["text"]]);
    }
    for field in ["autoLayout", "instanceRef"].into_iter().filter(|field| layer[*field].is_object()) {
        out[field] = merged(&[&shared[field], &layer[field]]);
    }
    for link in out.get_mut("interactions").and_then(Value::as_array_mut).into_iter().flatten() {
        *link = merged(&[&shared["link"], link]);
    }
    for child in out["children"].as_array_mut().unwrap() {
        *child = complete(shared, child, json!({}));
    }
    out
}

/// Where a layer differs from the fields that `wanted` has.
fn differences(at: &str, actual: &Value, wanted: &Value) -> Vec<String> {
    match (actual, wanted) {
        (Value::Object(_), Value::Object(fields)) => {
            // The layers of an instance get other IDs each time the file is opened.
            fields.iter().filter(|(key, _)| *key != "id")
                .flat_map(|(key, value)| differences(&format!("{at}.{key}"), &actual[key], value)).collect()
        }
        (Value::Array(items), Value::Array(all)) if items.len() == all.len() => {
            items.iter().zip(all).enumerate().flat_map(|(i, (item, value))| differences(&format!("{at}[{i}]"), item, value)).collect()
        }
        // An empty list is left out of the JSON of a layer.
        (Value::Null, Value::Array(all)) if all.is_empty() => vec![],
        _ if actual == wanted || actual.is_number() && actual.as_f64() == wanted.as_f64() => vec![],
        _ => vec![format!("{at}: {actual} instead of {wanted}")],
    }
}

#[test]
fn an_edited_variant_follows_the_cases_shared_with_the_player_and_the_file_keeps_it() {
    let shared: Value = serde_json::from_str(include_str!("../../../../../tests/variant-cases.json")).unwrap();
    let mut wrong = Vec::new();
    for case in shared["cases"].as_array().unwrap() {
        let layer = |layer: &Value, fields: Value| -> FigNode { serde_json::from_value(complete(&shared, layer, fields)).unwrap() };
        let variant = |key: &str, state: &str| {
            layer(&case[key], json!({ "name": format!("Estado={state}"), "nodeType": "SYMBOL", "variantProperties": { "Estado": state } }))
        };
        let mut used = case["instance"].clone();
        used["instanceRef"]["symbolId"] = case["from"]["id"].clone();
        let mut screen = layer(&json!({ "id": "1:30", "name": "Tela" }), json!({ "width": 400.0 }));
        screen.children = vec![layer(&used, json!({ "id": "1:31", "nodeType": "INSTANCE" }))];
        let mut set = layer(&json!({ "id": "1:50" }), json!({ "isComponentSet": true }));
        set.children = vec![variant("from", "Normal"), variant("to", "Ativo")];
        let components = case["components"].as_array().into_iter().flatten().map(|item| layer(item, json!({ "nodeType": "SYMBOL" })));

        let blank = create_blank_document("Lista".into(), DocumentRole::Screen, None);
        let (mut doc, raw) = open(&serialize_document_to_fig_bytes(&blank, None, &HashSet::new(), &HashSet::new()).unwrap());
        doc.id = "d".into();
        doc.pages[0].children = [screen, set].into_iter().chain(components).collect();
        let mut new = Vec::new();
        walk(&doc.pages[0], &mut new);
        let new: Vec<String> = new.iter().map(|layer| layer.id.clone()).collect();
        let (saved, raw) = open(&save(&doc, &raw, &new));
        assert_eq!(raw_change(&raw, "1:31")["type"], "INSTANCE", "{}", case["name"]);

        let mut check = |when: &str, doc: &ParsedFigDocument, wanted: &Value| {
            for found in differences("", &json!(node(doc, "1:31")), wanted) {
                wrong.push(format!("{} ({when}){found}", case["name"]));
            }
        };
        check("before", &saved, &case["instance"]);
        let mut docs = [doc, saved];
        for (when, doc) in ["in memory", "from a file"].iter().zip(&mut docs) {
            crate::editor::components::switch_instance_variant(std::slice::from_mut(doc), 0, "1:31", &HashMap::from([("Estado".into(), "Ativo".into())])).unwrap();
            check(when, doc, &case["expected"]);
        }
        let (again, _) = open(&save(&docs[1], &raw, &["1:31".into()]));
        check("saved", &again, &case["expected"]);
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}
