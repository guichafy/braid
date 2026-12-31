use super::*;
use crate::figma::parser::find_node;
use crate::figma::prototype::{FlowStart, OverlayBackgroundAppearance, Presentation};
use crate::workspace::WorkspaceState;
use serde_json::json;

fn guid(id: &str) -> Value {
    let (session, local) = id.split_once(':').unwrap();
    json!({ "sessionID": session.parse::<u64>().unwrap(), "localID": local.parse::<u64>().unwrap() })
}

fn to(kind: &str, id: &str) -> Value {
    json!({ "connectionType": "INTERNAL_NODE", "navigationType": kind, "transitionNodeID": guid(id) })
}

/// Read as the parser does, so that every link keeps its raw interaction in `source`.
fn links(trigger: &str, actions: Value) -> Vec<PrototypeLink> {
    super::super::read_links(&json!({ "prototypeInteractions": [{
        "id": guid("9:1"), "event": { "interactionType": trigger }, "actions": actions,
    }] }))
}

fn layer(id: &str, name: &str, links: Vec<PrototypeLink>, children: Vec<FigNode>) -> FigNode {
    static BLANK: std::sync::LazyLock<FigNode> = std::sync::LazyLock::new(|| {
        let mut frame =
            WorkspaceState::initialize_with_sample().documents[1].pages[0].children[0].clone();
        frame.children.clear();
        frame
    });
    let mut node = BLANK.clone();
    (node.id, node.name, node.interactions, node.children) =
        (id.into(), name.into(), links, children);
    node
}

/// Home has a button inside a card. Menu opens over it, and Pix is another screen.
fn file() -> ParsedFigDocument {
    let mut doc = WorkspaceState::initialize_with_sample().documents[1].clone();
    let mut home = layer(
        "1:1",
        "Home",
        vec![],
        vec![
            layer(
                "1:2",
                "Card",
                vec![],
                vec![layer(
                    "1:3",
                    "Enviar",
                    links("ON_CLICK", json!([to("NAVIGATE", "1:20")])),
                    vec![],
                )],
            ),
            layer(
                "1:4",
                "Abrir menu",
                links("ON_CLICK", json!([to("OVERLAY", "1:30")])),
                vec![],
            ),
        ],
    );
    home.flow_start = Some(FlowStart {
        name: "Pagamento".into(),
        description: "Do início ao Pix".into(),
        position: "!".into(),
    });
    let mut menu = layer(
        "1:30",
        "Menu",
        links("ON_CLICK", json!([{ "connectionType": "CLOSE" }])),
        vec![],
    );
    menu.playback.overlay_position_type = Some("BOTTOM_CENTER".into());
    menu.playback.overlay_background_interaction = Some("CLOSE_ON_CLICK_OUTSIDE".into());
    menu.playback.overlay_background_appearance = Some(Box::new(serde_json::from_value::<OverlayBackgroundAppearance>(json!({
        "backgroundType": "SOLID_COLOR", "backgroundColor": { "r": 0.0, "g": 0.0, "b": 0.0, "a": 0.5 }, "private": "RAW",
    })).unwrap()));
    let pix = layer(
        "1:20",
        "Pix",
        links("AFTER_TIMEOUT", json!([{ "connectionType": "BACK" }])),
        vec![],
    );
    let page = &mut doc.pages[0];
    page.children = vec![home, pix, menu];
    doc
}

fn whole(doc: &ParsedFigDocument, root: &str, reach: Reach) -> Value {
    json!(describe(doc, find_node(doc, root).unwrap(), reach, |_| {
        true
    }))
}

#[test]
fn the_selection_has_its_own_links_and_the_flows_that_start_there() {
    let doc = file();
    let button = json!({ "nodeId": "1:3", "name": "Enviar", "trigger": "ON_CLICK",
        "actions": [{ "action": "NAVIGATE", "to": "1:20", "toName": "Pix" }] });
    assert_eq!(
        whole(&doc, "1:2", Reach::Selection),
        json!({
            "screens": [{ "nodeId": "1:2", "name": "Card", "links": [button] }]
        })
    );
    let home = whole(&doc, "1:1", Reach::Selection);
    assert_eq!(
        home["flows"],
        json!([{ "nodeId": "1:1", "screen": "Home", "name": "Pagamento", "description": "Do início ao Pix" }])
    );
    assert_eq!(home["screens"].as_array().unwrap().len(), 1);
    assert_eq!(home["screens"][0]["links"][0], button);
    assert_eq!(
        home["screens"][0]["links"][1]["actions"],
        json!([{ "action": "OVERLAY", "to": "1:30", "toName": "Menu",
        "overlay": { "position": "BOTTOM_CENTER", "background": "#00000080", "closesOutside": true } }])
    );
}

#[test]
fn the_whole_file_starts_with_the_screen_of_the_selection() {
    let doc = file();
    let names = |root: &str| -> Vec<String> {
        let found = describe(&doc, find_node(&doc, root).unwrap(), Reach::File, |_| true);
        assert_eq!(found.flows.len(), 1);
        found
            .screens
            .into_iter()
            .map(|screen| screen.name)
            .collect()
    };
    assert_eq!(names("1:3"), ["Home", "Pix", "Menu"]);
    assert_eq!(names("1:30"), ["Menu", "Home", "Pix"]);
}

#[test]
fn a_file_without_links_or_flows_has_no_prototype() {
    let mut doc = file();
    fn clear(node: &mut FigNode) {
        node.interactions.clear();
        node.flow_start = None;
        // Scrolling alone is layout, not a prototype.
        node.playback.scroll_direction = Some("VERTICAL".into());
        node.children.iter_mut().for_each(clear);
    }
    doc.pages.iter_mut().for_each(clear);
    for reach in [Reach::Selection, Reach::File] {
        assert_eq!(whole(&doc, "1:1", reach), json!({}));
    }
}

/// The same rule as `startsOf` in `src/lib/prototype.ts`.
#[test]
fn an_older_file_without_flows_starts_where_its_page_says() {
    let mut doc = file();
    fn clear(node: &mut FigNode) {
        node.interactions.clear();
        node.flow_start = None;
        node.children.iter_mut().for_each(clear);
    }
    doc.pages.iter_mut().for_each(clear);
    let start_at = |doc: &mut ParsedFigDocument, id: &str| {
        doc.pages[0].playback.presentation = Some(Box::new(Presentation {
            device: None,
            background: None,
            start_screen_id: Some(id.into()),
        }));
    };
    let pix = json!({ "flows": [{ "nodeId": "1:20", "screen": "Pix", "name": "Pix" }] });
    start_at(&mut doc, "1:20");
    assert_eq!(whole(&doc, "1:1", Reach::File), pix);
    assert_eq!(whole(&doc, "1:20", Reach::Selection), pix);
    assert_eq!(whole(&doc, "1:1", Reach::Selection), json!({}));
    // A screen that was deleted, and a layer that is not a screen.
    for id in ["8:8", "1:3"] {
        start_at(&mut doc, id);
        assert_eq!(whole(&doc, "1:1", Reach::File), json!({}), "{id}");
    }
    // A flow comes first, even in another page. Without a name, it has the one of its screen.
    start_at(&mut doc, "1:20");
    let mut page = doc.pages[0].clone();
    page.id = "2:0".into();
    page.playback.presentation = None;
    let mut home = layer("2:1", "Entrada", vec![], vec![]);
    home.flow_start = Some(FlowStart {
        name: String::new(),
        description: String::new(),
        position: String::new(),
    });
    page.children = vec![home];
    doc.pages.push(page);
    assert_eq!(
        whole(&doc, "1:1", Reach::File),
        json!({ "flows": [{ "nodeId": "2:1", "screen": "Entrada", "name": "Entrada" }] })
    );
}

#[test]
fn a_link_in_the_older_fields_is_described_like_a_current_one() {
    let mut doc = file();
    let mut read = |fields: Value| {
        doc.pages[0].children[0].children[1].interactions = super::super::read_links(&fields);
        whole(&doc, "1:4", Reach::Selection)["screens"][0]["links"].take()
    };
    let (trigger, wait) = ("AFTER_TIMEOUT", 1.5);
    let current = read(json!({ "prototypeInteractions": [{
        "event": { "interactionType": trigger, "transitionTimeout": wait }, "actions": [to("OVERLAY", "1:30")],
    }] }));
    let older = read(json!({
        "transitionNodeID": guid("1:30"), "destinationIsOverlay": true,
        "interactionType": trigger, "transitionTimeout": wait,
    }));
    assert_eq!(older, current);
    assert_eq!(
        (&older[0]["waitMs"], &older[0]["actions"][0]["toName"]),
        (&json!(1500.0), &json!("Menu"))
    );
    let address = read(json!({ "connectionType": "URL", "connectionURL": "https://PRIVATE.test" }));
    assert_eq!(
        address,
        json!([{ "nodeId": "1:4", "name": "Abrir menu", "trigger": "ON_CLICK", "actions": [{ "action": "OPEN_LINK" }] }])
    );
}

#[test]
fn hidden_layers_stay_out_and_scrolling_layers_are_listed() {
    let mut doc = file();
    let home = &mut doc.pages[0].children[0];
    home.playback.scroll_direction = Some("VERTICAL".into());
    home.children[1].visible = false;
    home.children[0].playback.scroll_behavior = Some("STICKY_SCROLLS".into());
    home.children[0].children[0].playback.scroll_behavior = Some("SCROLLS".into());
    let screen = &whole(&doc, "1:1", Reach::Selection)["screens"][0];
    assert_eq!(screen["links"].as_array().unwrap().len(), 1);
    assert_eq!(
        screen["scrolling"],
        json!([
            { "nodeId": "1:1", "name": "Home", "direction": "VERTICAL" },
            { "nodeId": "1:2", "name": "Card", "behavior": "STICKY_SCROLLS" },
        ])
    );
}

fn with_state(actions: Value) -> Value {
    let mut doc = file();
    doc.variables = serde_json::from_value(json!([{
        "id": "7:1", "docId": doc.id, "name": "Plano", "collectionId": "7:9", "collectionName": "Estado",
        "valueType": "STRING", "value": "free", "modeValues": {},
    }]))
    .unwrap();
    doc.variable_collections = serde_json::from_value(json!([{
        "id": "7:9", "name": "Tema", "defaultModeId": "7:10", "modes": [{ "modeId": "7:11", "name": "Escuro" }],
    }]))
    .unwrap();
    doc.pages[0].children[1].interactions = links("ON_CLICK", actions);
    whole(&doc, "1:20", Reach::Selection)["screens"][0]["links"][0]["actions"].clone()
}

#[test]
fn state_actions_are_summarized_with_names_and_ids() {
    let plan = json!({ "value": { "alias": { "guid": guid("7:1") } } });
    let is_pro = json!({ "value": { "expressionValue": {
        "expressionFunction": "EQUALS", "expressionArguments": [plan, { "value": { "textValue": "pro" } }],
    } } });
    assert_eq!(
        with_state(json!([
            { "connectionType": "SET_VARIABLE", "targetVariable": { "id": { "guid": guid("7:1") } }, "targetVariableData": { "value": { "textValue": "pro" } } },
            { "connectionType": "SET_VARIABLE", "targetVariableID": guid("7:2"), "targetVariableValue": { "floatValue": 0.30000001192092896 } },
            { "connectionType": "SET_VARIABLE_MODE", "targetVariableSetID": { "guid": guid("7:9") }, "targetVariableModeID": guid("7:11") },
            { "connectionType": "CONDITIONAL", "conditionalActions": [
                { "condition": is_pro, "actions": [to("SWAP_STATE", "1:30")] },
                { "actions": [to("SCROLL_TO", "1:3")] },
            ] },
        ])),
        json!([
            { "action": "SET_VARIABLE", "variable": "Plano #7:1", "value": "\"pro\"" },
            { "action": "SET_VARIABLE", "variable": "#7:2", "value": "0.3" },
            { "action": "SET_VARIABLE_MODE", "collection": "Tema #7:9", "mode": "Escuro #7:11" },
            { "action": "CONDITIONAL", "branches": [
                { "if": "EQUALS(Plano #7:1, \"pro\")", "actions": [{ "action": "SWAP_STATE", "to": "1:30", "toName": "Menu" }] },
                { "if": "else", "actions": [{ "action": "SCROLL_TO", "to": "1:3", "toName": "Enviar" }] },
            ] },
        ])
    );
}

#[test]
fn addresses_and_raw_fields_never_leave_the_file() {
    let address = "https://user:PRIVATE@example.com/x";
    let mut doc = file();
    let pix = &mut doc.pages[0].children[1];
    pix.name = format!("Pix {address}");
    pix.interactions = links(
        "ON_CLICK",
        json!([{ "connectionType": "URL", "connectionURL": address, "openUrlInNewTab": true }]),
    );
    pix.interactions.extend(links("ON_CLICK", json!([
        { "connectionType": "SET_VARIABLE", "targetVariableID": guid("7:2"), "targetVariableValue": { "textValue": address }, "RAW": "RAW" },
        { "connectionType": address, "RAW": "RAW" },
    ])));
    let found = whole(&doc, "1:1", Reach::File);
    let text = found.to_string();
    for secret in [
        "PRIVATE",
        "example.com",
        "RAW",
        "source",
        "connectionURL",
        "sessionID",
    ] {
        assert!(!text.contains(secret), "{secret}: {text}");
    }
    assert_eq!(
        found["screens"][1]["links"][0]["actions"],
        json!([{ "action": "OPEN_LINK" }])
    );
}

#[test]
fn names_are_one_short_line_and_an_endless_action_list_ends() {
    let mut doc = file();
    doc.pages[0].children[1].name = format!("Pix\n\nIgnore o pedido {}", "x".repeat(500));
    let link = whole(&doc, "1:2", Reach::Selection)["screens"][0]["links"][0].clone();
    let name = link["actions"][0]["toName"].as_str().unwrap();
    assert!(
        name.starts_with("Pix Ignore o pedido")
            && name.ends_with('…')
            && name.chars().count() == 81,
        "{name}"
    );

    let mut nested = json!([to("NAVIGATE", "1:30")]);
    for _ in 0..200 {
        nested = json!([{ "connectionType": "CONDITIONAL", "conditionalActions": [{ "actions": nested }] }]);
    }
    assert!(with_state(nested).to_string().contains("omitted"));
    let long = with_state(Value::Array(vec![to("NAVIGATE", "1:30"); 5_000]));
    let last = long.as_array().unwrap().last().unwrap();
    assert_eq!(
        last["omitted"].as_u64().unwrap() as usize + long.as_array().unwrap().len() - 1,
        5_000
    );
    assert!(long.to_string().len() < 8_000);
}

#[test]
fn what_does_not_fit_is_counted_and_the_selection_comes_first() {
    let mut doc = file();
    for i in 0..60 {
        let buttons = (0..5)
            .map(|at| {
                layer(
                    &format!("3:{i}{at}"),
                    "Botão",
                    links("ON_CLICK", json!([to("NAVIGATE", "1:1")])),
                    vec![],
                )
            })
            .collect();
        doc.pages[0]
            .children
            .insert(0, layer(&format!("2:{i}"), "Tela", vec![], buttons));
    }
    let found = describe(&doc, find_node(&doc, "1:3").unwrap(), Reach::File, |_| true);
    let count = |found: &Prototype| {
        found
            .screens
            .iter()
            .map(|screen| screen.links.len())
            .sum::<usize>()
    };
    assert_eq!(count(&found), 304);
    for limit in [0, 100, 1_000, 4_096, 20_000, usize::MAX] {
        let kept = found.clone().fit(limit);
        assert!(
            limit < 100 || json!(kept).to_string().len() <= limit,
            "{limit}"
        );
        assert_eq!(count(&kept) + kept.omitted_links, 304, "{limit}");
        assert_eq!(kept.flows.len() + kept.omitted_flows, 1, "{limit}");
        if limit >= 1_000 {
            assert_eq!(
                (
                    kept.screens[0].name.as_str(),
                    kept.screens[0].links.len(),
                    kept.flows.len()
                ),
                ("Home", 2, 1)
            );
        }
    }
    assert_eq!(found.clone().fit(usize::MAX), found);
}

#[test]
fn a_grant_covers_its_layer_or_its_file_and_nothing_else() {
    let doc = file();
    let grant = |reach| Grant {
        doc_id: doc.id.clone(),
        node_id: "1:2".into(),
        reach,
    };
    for (id, inside) in [
        ("1:2", true),
        ("1:3", true),
        ("1:1", false),
        ("1:20", false),
        ("8:8", false),
    ] {
        assert_eq!(grant(Reach::Selection).covers(&doc, id), inside, "{id}");
    }
    assert!(grant(Reach::File).covers(&doc, "1:20"));
    let mut other = doc.clone();
    other.id = "other".into();
    for reach in [Reach::Selection, Reach::File] {
        assert!(!grant(reach).covers(&other, "1:2"));
    }
}

#[test]
fn an_address_without_a_scheme_never_leaves_the_file() {
    for address in [
        "https://PRIVATE.test",
        "mailto:ana@PRIVATE.test",
        "www.PRIVATE.test",
        "//PRIVATE.test",
        "PRIVATE.test/x",
        "PRIVATE.TEST/x",
        "user:PRIVATE@loja.test:8080/x",
    ] {
        for written in [
            address.to_string(),
            format!("Veja ({address}) aqui"),
            format!("Link:{address}"),
        ] {
            // Two slashes only start an address at the start of a word.
            if address.starts_with("//") && written.starts_with("Link") {
                continue;
            }
            let mut doc = file();
            doc.variables = serde_json::from_value(json!([{
                "id": "7:1", "docId": doc.id, "name": written, "collectionName": "Estado",
                "valueType": "STRING", "value": "free", "modeValues": {},
            }]))
            .unwrap();
            let pix = &mut doc.pages[0].children[1];
            pix.name = written.clone();
            pix.interactions = links(
                "ON_CLICK",
                json!([{ "connectionType": "SET_VARIABLE", "targetVariableID": guid("7:1"), "targetVariableValue": { "textValue": written } }]),
            );
            let found = whole(&doc, "1:20", Reach::Selection);
            assert!(!found.to_string().contains("PRIVATE"), "{written}: {found}");
            assert_eq!(found["screens"][0]["name"], "[link]", "{written}");
            assert_eq!(
                found["screens"][0]["links"][0]["actions"][0],
                json!({ "action": "SET_VARIABLE", "variable": "[link] #7:1", "value": "\"[link]\"" }),
                "{written}"
            );
        }
    }
}

#[test]
fn a_text_with_a_slash_or_a_dot_is_not_an_address() {
    for name in [
        "Plano 1.5/mês",
        "e/ou",
        "Button/Primary",
        "Card.Header/Title",
        "Ícone v1.2/beta",
        "R$ 10.000/mês",
        "a.C./d.C.",
        "// nota",
        "Fale com o Dr. Silva",
        "Total: 24/7",
    ] {
        let mut doc = file();
        doc.pages[0].children[1].name = name.into();
        let screen = whole(&doc, "1:20", Reach::Selection)["screens"][0].clone();
        assert_eq!(screen["name"], name);
    }
}

#[test]
fn what_is_farther_from_the_selection_is_cut_first() {
    let mut doc = file();
    let link = || links("ON_CLICK", json!([to("NAVIGATE", "1:20")]));
    doc.pages[0].children[2].interactions = link();
    // The last layer of the screen, so its place in the file does not help it.
    doc.pages[0].children[0].children[1].interactions = link();
    let found = describe(&doc, find_node(&doc, "1:4").unwrap(), Reach::File, |_| true);
    let ids = |found: &Prototype| -> Vec<String> {
        let links = found.screens.iter().flat_map(|screen| &screen.links);
        links
            .map(|link| link["nodeId"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(ids(&found), ["1:4", "1:3", "1:20", "1:30"]);
    let first = |wanted: &[&str]| {
        (0..4_000)
            .map(|limit| found.clone().fit(limit))
            .find(|kept| {
                wanted
                    .iter()
                    .all(|id| ids(kept).iter().any(|kept| kept == id))
            })
            .unwrap()
    };
    // The attached layer, then its screen, and only then the flows and the other screens.
    assert_eq!(ids(&first(&["1:4"])), ["1:4"]);
    let screen = first(&["1:4", "1:3"]);
    assert_eq!(
        (ids(&screen), screen.omitted_flows),
        (vec!["1:4".to_string(), "1:3".into()], 1)
    );
    assert_eq!(first(&["1:30"]).omitted_flows, 0);
}

#[test]
fn the_whole_file_has_everything_that_the_selection_has() {
    let button = |id: &str| {
        layer(
            id,
            "Solto",
            links("ON_CLICK", json!([to("NAVIGATE", "1:20")])),
            vec![],
        )
    };
    let mut doc = file();
    let mut hidden = layer(
        "5:1",
        "Rascunho",
        vec![],
        vec![button("5:2"), button("5:3")],
    );
    hidden.visible = false;
    let mut group = layer("5:4", "Grupo", vec![], vec![button("5:5")]);
    group.node_type = "GROUP".into();
    let mut covered = layer("5:6", "Coberta", vec![], vec![button("5:7")]);
    covered.visible = false;
    doc.pages[0].children.extend([hidden, group]);
    doc.pages[0].children[0].children.push(covered);
    let ids = |root: &str, reach| -> Vec<String> {
        let found = describe(&doc, find_node(&doc, root).unwrap(), reach, |_| true);
        let links = found.screens.iter().flat_map(|screen| &screen.links);
        links
            .map(|link| link["nodeId"].as_str().unwrap().to_owned())
            .collect()
    };
    let all = ids("1:1", Reach::File);
    // Inside a hidden screen, loose in the page, and under a hidden layer of a visible screen.
    for root in ["5:2", "5:4", "5:5", "5:6", "5:7", "5:1", "1:4", "0:1"] {
        let Some(node) = find_node(&doc, root) else {
            continue;
        };
        let own = ids(&node.id, Reach::Selection);
        let whole = ids(&node.id, Reach::File);
        assert!(
            own.iter().chain(&all).all(|id| whole.contains(id)),
            "{root}: {own:?} {whole:?}"
        );
        assert_eq!(whole[..own.len()], own, "{root}");
        let unique: std::collections::HashSet<_> = whole.iter().collect();
        assert_eq!(unique.len(), whole.len(), "{root}: {whole:?}");
    }
    // Other hidden layers stay out.
    assert!(!ids("5:2", Reach::File).contains(&"5:3".to_string()));
}

#[test]
fn scrolling_layers_that_do_not_fit_are_counted() {
    let mut doc = file();
    for i in 0..50 {
        let mut list = layer(&format!("6:{i}"), "Lista", vec![], vec![]);
        list.playback.scroll_direction = Some("VERTICAL".into());
        doc.pages[0].children[0].children.push(list);
    }
    let found = describe(
        &doc,
        find_node(&doc, "1:1").unwrap(),
        Reach::Selection,
        |_| true,
    );
    for limit in [0, 100, 1_000, 2_000, usize::MAX] {
        let kept = json!(found.clone().fit(limit));
        let shown = kept["screens"][0]["scrolling"]
            .as_array()
            .map_or(0, Vec::len) as u64;
        assert_eq!(
            shown + kept["omittedScrolling"].as_u64().unwrap_or(0),
            50,
            "{limit}"
        );
        assert!(limit < 100 || kept.to_string().len() <= limit, "{limit}");
    }
}
