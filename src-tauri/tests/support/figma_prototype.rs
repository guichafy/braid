//! Small files for what only Figma can answer about prototypes. `docs/testes-e-qualidade.md` says
//! what to do with each one. Braid writes them, so opening them also checks what it saves.
use crate::figma::Check;
use braid_lib::{
    editor::{components::instantiate_symbol_in_doc, create_blank_document, ops::{apply_ops_to_document, EditorOp}},
    figma::{
        parser::{find_node, parse_fig_file_with_archive, DocumentRole, FigNode, ParsedFigDocument, RawFigArchive},
        prototype::read_links,
        roundtrip::save_document_to_fig_file,
    },
};
use serde_json::{json, Value};
use std::{collections::HashSet, fs, path::{Component, Path}};

/// One topic: its document, the fields that Braid reads from Figma but never writes, by layer, and what
/// the Prototype tab then changes in the saved file, as a layer and the patch that the interface sends.
struct Topic {
    doc: ParsedFigDocument,
    raw: Vec<(String, Value)>,
    edits: Vec<(String, Value)>,
}

fn key(id: &str) -> Value {
    let (session, local) = id.split_once(':').unwrap();
    json!({ "sessionID": session.parse::<u32>().unwrap(), "localID": local.parse::<u32>().unwrap() })
}

fn merge(into: &mut Value, fields: Value) {
    for (field, value) in fields.as_object().unwrap() {
        into[field] = value.clone();
    }
}

fn solid(r: f64, g: f64, b: f64) -> Value {
    json!({ "paintType": "SOLID", "visible": true, "opacity": 1, "color": { "r": r, "g": g, "b": b, "a": 1 } })
}

fn layer(id: &str, name: &str, kind: &str, [x, y, width, height]: [i32; 4], color: [f64; 3], fields: Value, children: Vec<Value>) -> Value {
    let mut out = json!({
        "id": id, "docId": "", "name": name, "nodeType": kind, "visible": true, "opacity": 1, "x": x, "y": y, "width": width, "height": height,
        "cornerRadius": 0, "fills": [solid(color[0], color[1], color[2])], "strokes": [], "strokeWeight": 0, "effects": [],
        "isComponentSet": false, "boundVariables": {}, "children": children,
    });
    merge(&mut out, fields);
    out
}

const WHITE: [f64; 3] = [1.0; 3];
const INK: [f64; 3] = [0.1, 0.1, 0.12];
const BLUE: [f64; 3] = [0.15, 0.4, 0.95];
const ORANGE: [f64; 3] = [0.95, 0.5, 0.1];
const GRAY: [f64; 3] = [0.88, 0.89, 0.91];

fn screen(id: &str, name: &str, x: i32, fields: Value, children: Vec<Value>) -> Value {
    let mut out = layer(id, name, "FRAME", [x, 0, 360, 640], WHITE, json!({ "clipsContent": true }), children);
    merge(&mut out, fields);
    out
}

fn flow(name: &str) -> Value {
    json!({ "flowStart": { "name": name, "description": "", "position": "!" } })
}

fn words(id: &str, text: &str, [x, y]: [i32; 2], color: [f64; 3]) -> Value {
    layer(id, text, "TEXT", [x, y, 220, 20], color, json!({ "text": { "characters": text, "fontFamily": "Inter", "fontStyle": "Regular",
        "fontWeight": 400, "fontSize": 14, "lineHeight": 20, "textAlign": "LEFT", "styledSegments": [] } }), vec![])
}

/// A button with its words. The words get the ID of the button followed by a zero.
fn button(id: &str, text: &str, y: i32, links: Vec<Value>) -> Value {
    layer(id, text, "FRAME", [24, y, 240, 44], BLUE, json!({ "interactions": links }), vec![words(&format!("{id}0"), text, [12, 12], WHITE)])
}

fn link(trigger: &str, action: &str, to: Option<&str>) -> Value {
    json!({ "trigger": trigger, "action": action, "destinationId": to, "transition": "DISSOLVE", "durationMs": 300, "easing": "OUT_CUBIC" })
}

/// A link as Figma saves it, for the actions and the fields that the editor does not offer.
fn native(id: &str, event: Value, actions: Value) -> Value {
    json!(read_links(&json!({ "prototypeInteractions": [{ "id": key(id), "event": event, "actions": actions }] }))[0])
}

/// A link that the Prototype tab creates. The editor chooses its ID.
fn created(actions: Value) -> Value {
    let mut link = native("0:0", click(), actions);
    link["id"] = json!("");
    link["source"].as_object_mut().unwrap().remove("id");
    json!({ "interactions": [link] })
}

fn go(kind: &str, to: &str, extra: Value) -> Value {
    let mut action = json!({ "connectionType": "INTERNAL_NODE", "navigationType": kind, "transitionNodeID": key(to),
        "transitionType": "DISSOLVE", "transitionDuration": 0.3, "easingType": "OUT_CUBIC" });
    merge(&mut action, extra);
    action
}

fn click() -> Value {
    json!({ "interactionType": "ON_CLICK" })
}

fn topic(layers: Vec<Value>) -> Topic {
    let mut doc = create_blank_document("Protótipo".into(), DocumentRole::Screen, None);
    doc.pages[0].children = layers.into_iter().map(|item| serde_json::from_value::<FigNode>(item).unwrap()).collect();
    fn own(node: &mut FigNode, doc_id: &str) {
        node.doc_id = doc_id.into();
        node.children.iter_mut().for_each(|child| own(child, doc_id));
    }
    let id = doc.id.clone();
    doc.pages.iter_mut().for_each(|page| own(page, &id));
    Topic { doc, raw: vec![], edits: vec![] }
}

impl Topic {
    /// Put an instance on a layer and change it there. Returns its ID.
    fn place(&mut self, parent: &str, component: &str, x: f64, y: f64, change: impl FnOnce(&mut FigNode)) -> String {
        let symbol = find_node(&self.doc, component).unwrap().clone();
        let doc_id = self.doc.id.clone();
        let id = instantiate_symbol_in_doc(&mut self.doc, parent, &symbol, &doc_id, x, y).unwrap();
        fn find<'a>(node: &'a mut FigNode, id: &str) -> Option<&'a mut FigNode> {
            if node.id == id {
                return Some(node);
            }
            node.children.iter_mut().find_map(|child| find(child, id))
        }
        change(find(&mut self.doc.pages[0], &id).unwrap());
        id
    }

    fn save(&self, path: &Path) -> Check {
        let none = HashSet::new();
        // The first save of a document keeps the instances with layers as frames, so these layers come in the second one.
        let blank = create_blank_document("Protótipo".into(), DocumentRole::Screen, None);
        save_document_to_fig_file(&blank, path, None, &none, &none)?;
        let (_, archive) = parse_fig_file_with_archive(path, DocumentRole::Screen)?;
        let starter = HashSet::from([blank.pages[0].children[0].id.clone()]);
        save_document_to_fig_file(&self.doc, path, Some(&archive), &none, &starter)?;
        if !self.raw.is_empty() {
            let (doc, mut archive) = parse_fig_file_with_archive(path, DocumentRole::Screen)?;
            let changes = archive.raw_message["nodeChanges"].as_array_mut().unwrap();
            for (id, fields) in &self.raw {
                merge(changes.iter_mut().find(|change| change["guid"] == key(id)).unwrap(), fields.clone());
            }
            save_document_to_fig_file(&doc, path, Some(&archive), &none, &none)?;
        }
        if !self.edits.is_empty() {
            let (mut doc, archive) = parse_fig_file_with_archive(path, DocumentRole::Screen)?;
            let ops = self.edits.iter().map(|(id, patch)| serde_json::from_value(json!({ "op": "update_node", "nodeId": id, "patch": patch })))
                .collect::<Result<Vec<EditorOp>, _>>()?;
            let edited = apply_ops_to_document(&mut doc, &ops)?.mutated_node_ids.into_iter().collect();
            save_document_to_fig_file(&doc, path, Some(&archive), &edited, &none)?;
        }
        Ok(())
    }
}

fn overlays() -> Topic {
    let backdrop = json!({ "backgroundType": "SOLID_COLOR", "backgroundColor": { "r": 0, "g": 0, "b": 0, "a": 0.5 } });
    let panel = |id: &str, name: &str, x: i32, fields: Value| {
        let mut buttons = vec![button(&format!("{id}1"), "Fechar", 24, vec![link("ON_CLICK", "CLOSE", None)])];
        if id < "1:130" {
            buttons.push(button(&format!("{id}2"), "Trocar por Embaixo", 84, vec![link("ON_CLICK", "SWAP", Some("1:130"))]));
        }
        layer(id, name, "FRAME", [x, 0, 280, 180], GRAY, fields, buttons)
    };
    let mut out = topic(vec![
        screen("1:100", "Início", 0, flow("Overlays"), vec![
            button("1:101", "Abrir no centro", 40, vec![link("ON_CLICK", "OVERLAY", Some("1:110"))]),
            button("1:102", "Abrir em 40 × 300", 100, vec![native("1:109", click(), json!([
                go("OVERLAY", "1:120", json!({ "overlayRelativePosition": { "x": 40.0, "y": 300.0 } })),
            ]))]),
            button("1:103", "Abrir embaixo", 160, vec![link("ON_CLICK", "OVERLAY", Some("1:130"))]),
            button("1:104", "Abrir o editado no Braid", 220, vec![link("ON_CLICK", "OVERLAY", Some("1:140"))]),
        ]),
        panel("1:110", "Centro", 440, json!({ "overlayPositionType": "CENTER", "overlayBackgroundInteraction": "CLOSE_ON_CLICK_OUTSIDE",
            "overlayBackgroundAppearance": backdrop })),
        panel("1:120", "Manual", 800, json!({ "overlayPositionType": "MANUAL", "overlayBackgroundInteraction": "CLOSE_ON_CLICK_OUTSIDE" })),
        panel("1:130", "Embaixo", 1160, json!({ "overlayPositionType": "BOTTOM_CENTER", "overlayBackgroundInteraction": "NONE" })),
        panel("1:140", "Editado no Braid", 1520, json!({ "overlayPositionType": "CENTER", "overlayBackgroundInteraction": "NONE" })),
    ]);
    out.edits = vec![("1:140".into(), json!({ "overlayPositionType": "TOP_RIGHT", "overlayBackgroundInteraction": "CLOSE_ON_CLICK_OUTSIDE",
        "overlayBackgroundAppearance": { "backgroundType": "SOLID_COLOR", "backgroundColor": { "r": 0.15, "g": 0.4, "b": 0.95, "a": 0.25 } } }))];
    out
}

fn scrolling() -> Topic {
    let blocks = |id: &str, from: i32| (0..6).map(|i| {
        layer(&format!("{id}{i}"), &format!("Bloco {i}"), "RECTANGLE", [24, from + i * 160, 312, 140], GRAY, json!({}), vec![])
    }).collect::<Vec<_>>();
    let carousel = |id: &str, y: i32| layer(id, "Carrossel", "FRAME", [0, y, 360, 120], WHITE, json!({ "clipsContent": true, "scrollDirection": "HORIZONTAL" }),
        (0..5).map(|i| layer(&format!("{id}{i}"), &format!("Cartão {i}"), "RECTANGLE", [24 + i * 160, 10, 140, 100], ORANGE, json!({}), vec![])).collect());
    let header = |id: &str| layer(id, "Cabeçalho fixo", "RECTANGLE", [0, 0, 360, 56], INK, json!({ "scrollBehavior": "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME" }), vec![]);
    let mut first = vec![
        button("1:201", "Rolar até o Bloco 1", 72, vec![native("1:209", click(), json!([
            go("SCROLL_TO", "1:2401", json!({ "transitionType": "SCROLL_ANIMATE", "extraScrollOffset": { "x": 0.0, "y": -56.0 } })),
        ]))]),
        button("1:202", "Ir mantendo a rolagem", 128, vec![native("1:208", click(), json!([
            go("NAVIGATE", "1:250", json!({ "transitionPreserveScroll": true })),
        ]))]),
        button("1:203", "Ir voltando ao topo", 184, vec![native("1:207", click(), json!([
            go("NAVIGATE", "1:250", json!({ "transitionResetScrollPosition": true })),
        ]))]),
        carousel("1:210", 240),
        layer("1:220", "Fica preso ao rolar", "RECTANGLE", [0, 376, 360, 40], BLUE, json!({ "scrollBehavior": "STICKY_SCROLLS" }), vec![]),
    ];
    first.extend(blocks("1:240", 430));
    first.push(header("1:230"));
    let mut second = blocks("1:260", 72);
    second.push(button("1:251", "Voltar", 1050, vec![link("ON_CLICK", "BACK", None)]));
    second.push(header("1:252"));
    let vertical = |name: &str| {
        let mut fields = flow(name);
        fields["scrollDirection"] = json!("VERTICAL");
        fields
    };
    let mut out = topic(vec![
        screen("1:200", "Rolagem", 0, vertical("Rolagem"), first),
        screen("1:250", "Outra tela", 440, json!({ "scrollDirection": "VERTICAL" }), second),
        screen("1:270", "Instâncias que rolam", 880, flow("Instâncias"), vec![]),
        layer("1:280", "Lista", "SYMBOL", [1320, 0, 312, 260], WHITE, json!({ "clipsContent": true, "scrollDirection": "VERTICAL" }), blocks("1:290", 10)),
    ]);
    out.place("1:270", "1:280", 24.0, 24.0, |copy| copy.name = "Segue o componente".into());
    out.place("1:270", "1:280", 24.0, 324.0, |copy| {
        copy.name = "Rola na horizontal".into();
        copy.playback.scroll_direction = Some("HORIZONTAL".into());
    });
    out
}

fn variant(id: &str, name: &str, frame: [i32; 4], fields: Value, children: Vec<Value>) -> Value {
    let (property, value) = name.split_once('=').unwrap();
    let mut out = layer(id, name, "SYMBOL", frame, GRAY, json!({ "variantProperties": { property: value } }), children);
    merge(&mut out, fields);
    out
}

fn set(id: &str, name: &str, x: i32, variants: Vec<Value>) -> Value {
    layer(id, name, "FRAME", [x, 0, 320, 520], WHITE, json!({ "isComponentSet": true }), variants)
}

fn drags() -> Topic {
    let position = |id: &str, name: &str, y: i32, knob: i32, to: &[&str]| variant(id, name, [20, y, 280, 80], json!({}), vec![
        layer(&format!("{id}1"), "Botão", "ELLIPSE", [knob, 20, 40, 40], BLUE,
            json!({ "interactions": to.iter().map(|to| link("DRAG", "SWAP_STATE", Some(to))).collect::<Vec<_>>() }), vec![]),
    ]);
    let size = |id: &str, name: &str, y: i32, width: i32, to: &str| variant(id, name, [20, y, width, 40],
        json!({ "interactions": [link("ON_CLICK", "SWAP_STATE", Some(to))] }), vec![]);
    let mut out = topic(vec![
        screen("1:300", "Arrastar e crescer", 0, flow("Arraste"), vec![]),
        set("1:310", "Controle", 440, vec![
            position("1:311", "Posição=Centro", 20, 120, &["1:312", "1:313"]),
            position("1:312", "Posição=Esquerda", 120, 0, &["1:311"]),
            position("1:313", "Posição=Direita", 220, 240, &["1:311"]),
        ]),
        set("1:320", "Etiqueta", 840, vec![size("1:321", "Largura=Normal", 20, 100, "1:322"), size("1:322", "Largura=Maior", 80, 120, "1:321")]),
    ]);
    out.place("1:300", "1:311", 40.0, 40.0, |_| {});
    for (row, side) in ["MIN", "CENTER", "MAX"].into_iter().enumerate() {
        out.place("1:300", "1:321", 130.0, 160.0 + 60.0 * row as f64, |copy| {
            copy.name = format!("Presa em {side}");
            copy.constraints = serde_json::from_value(json!({ "horizontal": side, "vertical": "MIN" })).unwrap();
        });
    }
    out.place("1:300", "1:321", 24.0, 360.0, |copy| {
        copy.name = "Redimensionada para 160".into();
        copy.width = 160.0;
    });
    out.place("1:300", "1:321", 24.0, 420.0, |copy| {
        copy.name = "Com 60 de altura".into();
        copy.height = 60.0;
    });
    out
}

fn state() -> Topic {
    // Figma leaves out a binding without `resolvedDataType`.
    let alias = |id: &str| json!({ "dataType": "ALIAS", "value": { "alias": { "guid": key(id) } }, "resolvedDataType": match id {
        "10:2" => "BOOLEAN", "10:5" => "STRING", "10:6" => "COLOR", _ => "FLOAT",
    } });
    let number = |value: f64| json!({ "dataType": "FLOAT", "resolvedDataType": "FLOAT", "value": { "floatValue": value } });
    let boolean = |value: bool| json!({ "dataType": "BOOLEAN", "resolvedDataType": "BOOLEAN", "value": { "boolValue": value } });
    let expression = |name: &str, kind: &str, arguments: Value| json!({ "dataType": "EXPRESSION", "resolvedDataType": kind, "value": {
        "expressionValue": { "expressionFunction": name, "expressionArguments": arguments } } });
    let assign = |id: &str, data: Value| json!({ "connectionType": "SET_VARIABLE", "targetVariable": { "id": { "guid": key(id) } }, "targetVariableData": data });
    // Figma reads `parameterConsumptionMap`, with the value already made into what the layer takes. It also saves the plain
    // binding in `variableConsumptionMap`, which is the one that Braid reads.
    let bind = |field: &str, data: Value, made: Value| {
        let map = |data: Value| json!({ "entries": [{ "variableField": field, "variableData": data }] });
        json!({ "variableConsumptionMap": map(data), "parameterConsumptionMap": map(made) })
    };
    let look = |id: &str, name: &str, y: i32| variant(id, name, [20, y, 240, 44], json!({}), vec![]);
    let mut out = topic(vec![
        screen("1:400", "Variáveis", 0, flow("Variáveis"), vec![
            button("1:401", "Somar 1", 24, vec![native("1:440", click(), json!([assign("10:1", expression("ADDITION", "FLOAT", json!([alias("10:1"), number(1.0)])))]))]),
            words("1:402", "0", [24, 80], INK),
            button("1:403", "Usar o modo Escuro", 112, vec![native("1:441", click(), json!([
                { "connectionType": "SET_VARIABLE_MODE", "targetVariableSetID": { "guid": key("10:90") }, "targetVariableModeID": key("10:92") },
            ]))]),
            button("1:404", "Se aberto, ir. Senão, abrir", 168, vec![native("1:442", click(), json!([{ "connectionType": "CONDITIONAL", "conditionalActions": [
                { "condition": expression("EQUALS", "BOOLEAN", json!([alias("10:2"), boolean(true)])), "actions": [go("NAVIGATE", "1:450", json!({}))] },
                { "actions": [assign("10:2", boolean(true))] },
            ] }]))]),
            // Figma shows the saved opacity until a variable changes.
            layer("1:405", "Opacidade 0,5", "RECTANGLE", [24, 236, 100, 60], BLUE, json!({ "opacity": 0.005 }), vec![]),
            layer("1:406", "Opacidade 50", "RECTANGLE", [140, 236, 100, 60], BLUE, json!({ "opacity": 0.5 }), vec![]),
            button("1:407", "Escolher a variante Ativo", 370, vec![native("1:443", click(), json!([
                assign("10:5", json!({ "dataType": "STRING", "resolvedDataType": "STRING", "value": { "textValue": "Ativo" } })),
            ]))]),
            button("1:408", "Somar 5, escurecer e abrir", 428, vec![]),
        ]),
        screen("1:450", "Aberto", 440, json!({}), vec![button("1:451", "Voltar", 24, vec![link("ON_CLICK", "BACK", None)])]),
        set("1:460", "Botão ligado", 880, vec![look("1:461", "Estado=Normal", 20), look("1:462", "Estado=Ativo", 80), look("1:463", "Estado=Sobre", 140)]),
    ]);
    out.edits = vec![("1:408".into(), created(json!([
        assign("10:1", expression("ADDITION", "FLOAT", json!([alias("10:1"), number(5.0)]))),
        { "connectionType": "SET_VARIABLE_MODE", "targetVariableSetID": { "guid": key("10:90") }, "targetVariableModeID": key("10:92") },
        { "connectionType": "CONDITIONAL", "conditionalActions": [
            { "condition": expression("EQUALS", "BOOLEAN", json!([alias("10:2"), boolean(true)])), "actions": [go("NAVIGATE", "1:450", json!({}))] },
            { "actions": [assign("10:2", boolean(true))] },
        ] },
    ])))];
    let bound = out.place("1:400", "1:461", 24.0, 312.0, |_| {});
    for (id, color) in [("1:462", BLUE), ("1:463", ORANGE)] {
        out.doc.pages[0].children[2].children.iter_mut().find(|item| item.id == id).unwrap().fills =
            serde_json::from_value(json!([solid(color[0], color[1], color[2])])).unwrap();
    }
    let doc_id = out.doc.id.clone();
    out.doc.variable_collections = serde_json::from_value(json!([{ "id": "10:90", "name": "Estado", "defaultModeId": "10:91",
        "modes": [{ "modeId": "10:91", "name": "Claro" }, { "modeId": "10:92", "name": "Escuro" }] }])).unwrap();
    out.doc.variables = [
        ("10:1", "contador", "FLOAT", json!(0), json!(0)), ("10:2", "aberto", "BOOLEAN", json!(false), json!(false)),
        ("10:3", "fração", "FLOAT", json!(0.5), json!(0.5)), ("10:4", "porcentagem", "FLOAT", json!(50), json!(50)),
        ("10:5", "estado", "STRING", json!("Normal"), json!("Normal")), ("10:6", "fundo", "COLOR", json!("#FFFFFF"), json!("#1A1A1F")),
    ].map(|(id, name, kind, light, dark)| serde_json::from_value(json!({ "id": id, "docId": doc_id, "name": name, "collectionId": "10:90",
        "collectionName": "Estado", "valueType": kind, "value": light, "modeValues": { "10:91": light, "10:92": dark } })).unwrap()).into();
    let paint = json!([{ "type": "SOLID", "visible": true, "opacity": 1.0, "color": { "r": 1.0, "g": 1.0, "b": 1.0, "a": 1.0 }, "colorVar": alias("10:6") }]);
    // The ID that Figma gives to a property called "Estado". It does not find a property by name.
    let chosen = json!({ "dataType": "MAP", "resolvedDataType": "MAP", "value": { "mapValue": { "values": [
        { "key": "Estado", "guidKey": key("2688757310:2217398150"), "value": alias("10:5") },
    ] } } });
    // Figma repeats what is of the instance in the override of its root, and only follows a variant that is there.
    let mut own = bind("VARIANT_PROPERTIES", chosen.clone(), expression("RESOLVE_VARIANT", "SYMBOL_ID", json!([chosen])));
    own["prototypeInteractions"] = json!([{ "id": key("1:444"), "isDeleted": false, "event": { "interactionType": "ON_HOVER" },
        "actions": [go("SWAP_STATE", "1:463", json!({}))] }]);
    let mut root = own.clone();
    root["guidPath"] = json!({ "guids": [key("1:461")] });
    own["symbolData"] = json!({ "symbolID": key("1:461"), "symbolOverrides": [root] });
    out.raw = vec![
        ("1:400".into(), json!({ "fillPaints": paint })),
        ("1:402".into(), bind("TEXT_DATA", alias("10:1"), expression("STRINGIFY", "STRING", json!([alias("10:1")])))),
        ("1:405".into(), bind("OPACITY", alias("10:3"), alias("10:3"))), ("1:406".into(), bind("OPACITY", alias("10:4"), alias("10:4"))),
        (bound, own),
    ];
    out
}

/// A screen that only takes back.
fn place(id: &str, name: &str, x: i32) -> Value {
    screen(id, name, x, json!({}), vec![button(&format!("{id}1"), "Voltar", 40, vec![link("ON_CLICK", "BACK", None)])])
}

fn nesting() -> Topic {
    let mark = |id: &str, name: &str, y: i32, color: [f64; 3], to: &str| {
        let mut out = variant(id, name, [20, y, 40, 40], json!({ "interactions": [link("ON_CLICK", "SWAP_STATE", Some(to))] }), vec![]);
        out["fills"] = json!([solid(color[0], color[1], color[2])]);
        out
    };
    let mut out = topic(vec![
        screen("1:500", "Componentes", 0, flow("Componentes"), vec![]),
        set("1:510", "Marca", 440, vec![mark("1:511", "Marcada=Não", 20, WHITE, "1:512"), mark("1:512", "Marcada=Sim", 80, BLUE, "1:511")]),
        layer("1:520", "Selo", "SYMBOL", [840, 0, 80, 24], ORANGE, json!({}), vec![words("1:521", "Novo", [8, 2], INK)]),
        layer("1:530", "Aviso", "SYMBOL", [840, 60, 80, 24], INK, json!({}), vec![words("1:531", "Atenção", [8, 2], WHITE)]),
        layer("1:540", "Item", "SYMBOL", [840, 120, 312, 80], GRAY, json!({}), vec![words("1:541", "Título", [80, 12], INK)]),
        layer("1:560", "Botão com ação", "SYMBOL", [840, 220, 312, 44], GRAY, json!({ "interactions": [native("1:569", click(), json!([
            go("NAVIGATE", "1:570", json!({ "transitionType": "MOVE_FROM_RIGHT", "transitionDuration": 0.5, "easingType": "LINEAR",
                "overlayRelativePosition": { "x": 24.0, "y": 24.0 }, "transitionOverridesEnabled": true,
                "transitionResetInteractiveComponents": true, "enableJitSmartAnimate": true })),
        ]))] }), vec![words("1:561", "Botão", [12, 12], INK)]),
        screen("1:550", "Ações", 1240, flow("Ações"), vec![]),
        place("1:570", "A", 1680), place("1:580", "B", 2120),
    ]);
    out.place("1:540", "1:511", 20.0, 20.0, |copy| copy.name = "Marca".into());
    out.place("1:540", "1:520", 80.0, 44.0, |copy| copy.name = "Selo".into());
    out.place("1:500", "1:540", 24.0, 24.0, |copy| copy.name = "Sem mudanças".into());
    out.place("1:500", "1:540", 24.0, 124.0, |copy| {
        copy.name = "Com texto e cor próprios".into();
        copy.children[0].text.as_mut().unwrap().characters = "Título da pessoa".into();
        copy.fills = serde_json::from_value(json!([solid(0.8, 0.9, 1.0)])).unwrap();
    });
    out.place("1:500", "1:520", 24.0, 224.0, |copy| copy.name = "Fora de um conjunto".into());
    let names = ["Segue o componente", "Só a duração no override", "Outro destino, feito no Braid", "Mesmo destino, sem transição"];
    let ids = names.map(|name| {
        let y = 24.0 + 60.0 * find_node(&out.doc, "1:550").unwrap().children.len() as f64;
        out.place("1:550", "1:560", 24.0, y, |copy| {
            copy.name = name.into();
            copy.children[0].text.as_mut().unwrap().characters = name.into();
        })
    });
    // The instance repeats the whole link, which would answer before the override.
    out.raw = vec![(ids[1].clone(), json!({ "prototypeInteractions": null, "symbolData": { "symbolID": key("1:560"), "symbolOverrides": [
        { "guidPath": { "guids": [key("1:560")] }, "prototypeInteractions": [{ "id": key("1:569"), "isDeleted": false, "actions": [{ "transitionDuration": 2.0 }] }] },
        { "guidPath": { "guids": [key("1:561")] }, "textData": { "characters": names[1] } },
    ] } }))];
    // Actions with only what they do and where they go, as the Prototype tab creates them.
    out.edits = [(&ids[2], "1:580"), (&ids[3], "1:570")].map(|(id, to)| (id.clone(), json!({ "interactions": [native("1:569", click(), json!([
        { "connectionType": "INTERNAL_NODE", "navigationType": "NAVIGATE", "transitionNodeID": key(to) },
    ]))] }))).into();
    out
}

fn motion_and_masks() -> Topic {
    let square = |id: &str, frame: [i32; 4], color: [f64; 3], more: Value| layer(id, "Quadrado", "RECTANGLE", frame, color, more, vec![]);
    let animated = |id: &str, to: &str| native(id, click(), json!([go("NAVIGATE", to, json!({ "transitionType": "SMART_ANIMATE", "transitionDuration": 0.8 }))]));
    let masked = |id: &str, name: &str, y: i32, mask: Value| layer(id, name, "FRAME", [24, y, 312, 120], WHITE, json!({}), vec![
        layer(&format!("{id}1"), "Máscara", "ELLIPSE", [0, 0, 160, 120], [0.5; 3], mask, vec![]),
        layer(&format!("{id}2"), "Conteúdo", "RECTANGLE", [0, 0, 312, 120], BLUE, json!({}), vec![]),
    ]);
    let mut out = topic(vec![
        screen("1:600", "Antes", 0, flow("Smart Animate"), vec![square("1:601", [24, 40, 80, 80], BLUE, json!({ "cornerRadius": 12 })), button("1:602", "Animar", 560, vec![animated("1:609", "1:610")])]),
        screen("1:610", "Depois", 440, json!({}), vec![square("1:611", [200, 320, 120, 120], ORANGE,
            json!({ "cornerRadius": 12, "rotation": 45, "strokes": [solid(0.1, 0.1, 0.12)], "strokeWeight": 12 })), button("1:612", "Animar", 560, vec![animated("1:619", "1:600")])]),
        screen("1:620", "Máscaras", 880, flow("Máscaras"), vec![
            masked("1:621", "Por transparência", 24, json!({ "isMask": true, "opacity": 0.5 })),
            masked("1:622", "Pelo contorno", 164, json!({ "isMask": true, "maskType": "OUTLINE", "opacity": 0.5 })),
            masked("1:623", "Por luminosidade", 304, json!({ "isMask": true, "maskType": "LUMINANCE" })),
            masked("1:624", "Só com maskIsOutline", 444, json!({ "isMask": true, "opacity": 0.5 })),
        ]),
    ]);
    out.raw = vec![("1:6241".into(), json!({ "maskIsOutline": true }))];
    out
}

fn timers() -> Topic {
    let after = |id: &str, seconds: f64, action: Value| native(id, json!({ "interactionType": "AFTER_TIMEOUT", "transitionTimeout": seconds }), json!([action]));
    let panel = |id: &str, name: &str, x: i32, link: Value| {
        layer(id, name, "FRAME", [x, 0, 280, 120], GRAY, json!({ "overlayPositionType": "CENTER", "interactions": [link] }), vec![words(&format!("{id}1"), name, [16, 16], INK)])
    };
    topic(vec![
        screen("1:700", "Início", 0, flow("Temporizador"), vec![button("1:701", "Abrir o primeiro", 40, vec![link("ON_CLICK", "OVERLAY", Some("1:710"))])]),
        panel("1:710", "Primeiro, troca após 1,5 s", 440, after("1:719", 1.5, go("SWAP", "1:720", json!({})))),
        panel("1:720", "Segundo, fecha após 2 s", 800, after("1:729", 2.0, json!({ "connectionType": "CLOSE" }))),
    ])
}

fn keyboard() -> Topic {
    let press = |id: &str, codes: Value, to: &str| native(id, json!({ "interactionType": "ON_KEY_DOWN", "keyTrigger": { "keyCodes": codes, "triggerDevice": "KEYBOARD" } }),
        json!([go("NAVIGATE", to, json!({}))]));
    topic(vec![
        screen("1:800", "Início", 0, flow("Teclado"), vec![
            button("1:801", "Enter vai para A", 40, vec![press("1:851", json!([13]), "1:810")]),
            button("1:802", "Ctrl + K vai para B", 100, vec![press("1:852", json!([17, 75]), "1:820")]),
            button("1:803", "Shift + A vai para A", 160, vec![press("1:853", json!([16, 65]), "1:810")]),
            button("1:804", "Espaço vai para A", 220, vec![press("1:854", json!([32]), "1:810")]),
            button("1:805", "Espaço vai para B", 280, vec![press("1:855", json!([32]), "1:820")]),
        ]),
        place("1:810", "A", 440),
        place("1:820", "B", 880),
    ])
}

fn page() -> Topic {
    let start = |name: &str, description: &str, position: &str| json!({ "flowStart": { "name": name, "description": description, "position": position } });
    let mut out = topic(vec![
        screen("1:900", "Entrada", 0, start("Entrar", "Primeiro fluxo, com uma descrição", "!"), vec![button("1:901", "Ir ao resumo", 40, vec![link("ON_CLICK", "NAVIGATE", Some("1:910"))])]),
        screen("1:910", "Resumo", 440, start("Resumo", "Segundo fluxo", "~"), vec![button("1:911", "Voltar", 40, vec![link("ON_CLICK", "BACK", None)])]),
    ]);
    out.raw = vec![(out.doc.pages[0].id.clone(), json!({
        "prototypeDevice": { "type": "PRESET", "size": { "x": 393.0, "y": 852.0 }, "presetIdentifier": "APPLE_IPHONE_16_WHITE", "rotation": "CCW_90" },
        "prototypeBackgroundColor": { "r": 0.95, "g": 0.5, "b": 0.1, "a": 1.0 },
    }))];
    out
}

fn older_links() -> Topic {
    let mut out = topic(vec![
        screen("1:950", "Início", 0, flow("Ligações antigas"), vec![button("1:951", "Duração 0,3", 40, vec![]), button("1:952", "Duração 300", 100, vec![])]),
        screen("1:960", "Destino", 440, json!({}), vec![button("1:961", "Voltar", 40, vec![link("ON_CLICK", "BACK", None)])]),
    ]);
    out.raw = [("1:951", 0.3), ("1:952", 300.0)].map(|(id, duration)| (id.to_string(), json!({
        "transitionNodeID": key("1:960"), "transitionType": "PUSH_FROM_RIGHT", "transitionDuration": duration, "easingType": "OUT_CUBIC",
        "interactionType": "ON_CLICK", "connectionType": "INTERNAL_NODE",
    }))).into();
    out
}

/// Write one file for each topic. A file that is already there may have notes or changes made in Figma.
pub fn write_all(folder: &Path) -> Check<Vec<(ParsedFigDocument, RawFigArchive)>> {
    // The folder may not exist yet, so the closest one that does tells where it would be.
    let repository = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").canonicalize()?;
    let inside = folder.ancestors().find_map(|at| at.canonicalize().ok()).is_some_and(|at| at.starts_with(&repository));
    if inside || folder.components().any(|part| part == Component::ParentDir) {
        return Err("Escolha uma pasta fora do repositório, sem `..` no caminho.".into());
    }
    fs::create_dir_all(folder)?;
    let topics = [
        ("01-overlays", overlays()), ("02-rolagem", scrolling()), ("03-arraste-e-tamanho", drags()), ("04-variaveis", state()),
        ("05-componentes", nesting()), ("06-smart-animate-e-mascaras", motion_and_masks()), ("07-temporizador", timers()),
        ("08-teclado", keyboard()), ("09-pagina-e-fluxos", page()), ("10-ligacoes-antigas", older_links()),
    ];
    for (name, _) in &topics {
        let path = folder.join(name).with_extension("fig");
        if path.exists() {
            return Err(format!("{} já existe. Apague ou mova os arquivos antes de gerar de novo.", path.display()).into());
        }
    }
    topics.iter().map(|(name, topic)| {
        let path = folder.join(name).with_extension("fig");
        topic.save(&path)?;
        Ok(parse_fig_file_with_archive(&path, DocumentRole::Screen)?)
    }).collect()
}
