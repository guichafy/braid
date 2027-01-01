//! Figma instances have no child changes on the wire. Their descendants live
//! under a master on a separate canvas and edits are keyed by override paths.
use super::*;
use crate::figma::compat::{bytes_to_hex, get_braid_plugin_data, sha1_bytes};
use crate::figma::parser::{parse_paints, TextStyle};
use crate::figma::prototype::PrototypeLink;
use crate::figma::{props::{self, Properties}, scale};
use std::cell::RefCell;
use std::collections::BTreeMap;

fn sets<'a>(node: &'a FigNode, out: &mut Vec<&'a FigNode>) {
    if node.is_component_set {
        out.push(node);
        return;
    }
    for child in &node.children {
        sets(child, out);
    }
}

fn find_variant<'a>(node: &FigNode, groups: &[&'a FigNode]) -> Option<(&'a FigNode, &'a FigNode)> {
    let link = node.instance_ref.as_ref()?;
    let key = link.component_key.as_ref().or(node.component_key.as_ref());
    for &group in groups {
        for master in &group.children {
            if master.node_type != "SYMBOL" {
                continue;
            }
            let matches = match key {
                Some(key) => master.component_key.as_ref() == Some(key),
                None => {
                    link.source_doc_id.as_ref() == Some(&group.doc_id)
                        && link.symbol_id.as_ref() == Some(&master.id)
                }
            };
            if matches {
                return Some((group, master));
            }
        }
    }
    None
}

fn walk<'a>(n: &'a FigNode, out: &mut Vec<&'a FigNode>) {
    for c in &n.children {
        out.push(c);
        walk(c, out);
    }
}

type Masters<'a> = HashMap<&'a str, &'a FigNode>;

fn masters_of(doc: &ParsedFigDocument) -> Masters<'_> {
    let mut layers = Vec::new();
    for root in doc.pages.iter().chain(&doc.internal_sets) {
        layers.push(root);
        walk(root, &mut layers);
    }
    layers.into_iter().filter(|n| n.node_type == "SYMBOL").map(|n| (n.id.as_str(), n)).collect()
}

fn symbol_of(node: &FigNode) -> Option<&str> {
    node.instance_ref.as_ref().filter(|_| node.node_type == "INSTANCE")?.symbol_id.as_deref()
}

/// A layer of an instance and what it looks like when nobody changes it there.
struct Pair<'a> {
    path: Vec<Value>,
    /// The layer is an instance in the file, so its own component can be replaced.
    nested: bool,
    /// The same layer in the component that it belongs to, however deep.
    source: &'a FigNode,
    /// In the measures of the component, like an override.
    base: FigNode,
    /// Another component when the nested instance was swapped.
    look: FigNode,
    child: &'a FigNode,
    /// `child` in the measures of the component.
    own: FigNode,
}

type Layers<'a> = (&'a [FigNode], f64);

/// Pair the layers of an instance with the ones of its component. Lists of different sizes are
/// left out, because a shifted pair would write the change of one layer into another.
///
/// Layers of a nested instance are reached through the key of that instance, followed by their own
/// keys in the nested component. A nested instance without a component goes to the clipboard as a
/// frame, and the layers of a frame stand alone.
struct Pairing<'a, 'k> {
    /// Whether this layer of a component is an instance in the file.
    nested: &'k dyn Fn(&FigNode) -> bool,
    component: &'k dyn Fn(&FigNode) -> Option<&'a FigNode>,
    /// Override key of a layer of a component.
    key: &'k dyn Fn(&FigNode) -> Value,
    /// GUID of a component.
    symbol: &'k dyn Fn(&FigNode) -> Value,
    /// What the file says about properties in a layer of a component.
    properties: &'k dyn Fn(&FigNode) -> Option<&'k Properties>,
    /// Saving keeps what Figma wrote. The clipboard describes the instance from scratch.
    saving: bool,
}

impl<'a> Pairing<'a, '_> {
    /// Links of the component and of the instance, as the format of the component compares them.
    fn links(&self, pair: &Pair) -> [Vec<PrototypeLink>; 2] {
        // A nested instance may have an older link of its own over a component in the current format.
        let symbol = (self.component)(pair.child).filter(|_| pair.nested).unwrap_or(pair.source);
        [&pair.base, pair.child].map(|layer| {
            prototype::adopt(&prototype::adopt(&layer.interactions, &pair.source.interactions), &symbol.interactions)
        })
    }

    fn layers(&self, master: &'a FigNode, instance: &'a FigNode) -> Vec<Pair<'a>> {
        let mut out = Vec::new();
        self.walk(scale::of(instance), &master.children, (&master.children, 1.), (&instance.children, 1.), &[], &mut out);
        out
    }

    /// An override is in the measures of the component of the instance that has it, which grows by `scale`. The layers to
    /// compare come with how much the instances inside that component enlarge them, and the ones of the component itself
    /// already have it.
    fn walk(&self, scale: f64, keys: &'a [FigNode], (base, grows): Layers<'a>, (children, inside): Layers<'a>, prefix: &[Value], out: &mut Vec<Pair<'a>>) {
        if keys.len() != base.len() || base.len() != children.len() {
            return;
        }
        for ((source, base), child) in keys.iter().zip(base).zip(children) {
            let mut path = prefix.to_vec();
            path.push((self.key)(source));
            let nested = (self.nested)(source);
            let symbol = if nested { (self.component)(child) } else { None };
            let swapped = symbol.filter(|_| symbol_of(child) != symbol_of(base));
            let within = inside * scale::of(child);
            let plain = scale::enlarged(base, grows);
            let look = swapped.map_or_else(|| plain.clone(), |symbol| scale::enlarged(symbol, within));
            let own = scale::in_component(child, scale, &[&plain, &look]);
            out.push(Pair { path: path.clone(), nested, source, base: plain, look, child, own });
            let base = swapped.map_or((&base.children[..], grows), |symbol| (&symbol.children, within));
            match symbol {
                Some(symbol) => self.walk(scale, &symbol.children, base, (&child.children, within), &path, out),
                None if nested => {}
                None => self.walk(scale, &source.children, base, (&child.children, within), prefix, out),
            }
        }
    }
}

/// Whether an instance can be described by changes alone, without layers added or removed.
fn follows_component(base: &FigNode, node: &FigNode, masters: &Masters) -> bool {
    let base = match symbol_of(node) {
        Some(id) if symbol_of(base) != Some(id) => match masters.get(id) {
            Some(symbol) => symbol,
            None => return false,
        },
        _ => base,
    };
    base.children.len() == node.children.len()
        && base.children.iter().zip(&node.children).all(|(a, b)| a.node_type == b.node_type && follows_component(a, b, masters))
}

const CORNERS: [&str; 5] = [
    "cornerRadius",
    "rectangleTopLeftCornerRadius",
    "rectangleTopRightCornerRadius",
    "rectangleBottomLeftCornerRadius",
    "rectangleBottomRightCornerRadius",
];

/// Measures that the editor does not write, and that an override has in another scale than the instance.
const MEASURES: [&str; 7] = ["dashPattern", "minSize", "maxSize", "borderTopWeight", "borderRightWeight", "borderBottomWeight", "borderLeftWeight"];

/// Auto Layout of the layer itself, not its place in the parent.
const STACK: [&str; 11] = [
    "stackMode", "stackSpacing", "stackHorizontalPadding", "stackVerticalPadding", "stackPaddingRight", "stackPaddingBottom",
    "stackPrimaryAlignItems", "stackCounterAlignItems", "stackPrimarySizing", "stackCounterSizing", "stackWrap",
];

/// Fields of an override that show something and do not depend on other parts of the file.
/// Styles and variables stay behind, because the copy does not take them.
const VISUAL: [&str; 39] = [
    "fontSize", "fontName", "lineHeight", "letterSpacing", "textAlignHorizontal", "textAlignVertical", "textCase",
    "textDecoration", "textAutoResize", "textTruncation", "maxLines", "paragraphSpacing", "textData",
    "effects", "cornerSmoothing", "rectangleCornerRadiiIndependent", "cornerRadius", "rectangleTopLeftCornerRadius",
    "rectangleTopRightCornerRadius", "rectangleBottomLeftCornerRadius", "rectangleBottomRightCornerRadius",
    "strokeAlign", "strokeCap", "strokeJoin", "strokeMiterLimit", "dashPattern", "arcData", "frameMaskDisabled",
    "stackMode", "stackSpacing", "stackHorizontalPadding", "stackVerticalPadding", "stackPaddingRight",
    "stackPaddingBottom", "stackPrimaryAlignItems", "stackCounterAlignItems", "stackPrimarySizing", "stackCounterSizing",
    "stackWrap",
];

/// Write a field only when it differs from the component. One that Figma saved and still shows
/// the same thing stays as it is, since it may hold details that the editor does not know.
fn set(edit: &mut Map<String, Value>, key: &str, saved: bool, follows: bool, value: Value) {
    if follows && !saved {
        edit.remove(key);
    } else if !saved {
        edit.insert(key.into(), value);
    }
}

const TEXT_STYLE: [&str; 5] = ["fontSize", "fontName", "lineHeight", "letterSpacing", "textAlignHorizontal"];

fn write_text_style(edit: &mut Map<String, Value>, base: &TextStyle, text: &TextStyle, saving: bool) {
    let saved = edit.get("textAlignHorizontal").and_then(Value::as_str) == Some(&text.text_align);
    set(edit, "textAlignHorizontal", saved, base.text_align == text.text_align, json!(text.text_align));
    let saved = edit.get("textAutoResize").is_some_and(|v| (v == "WIDTH_AND_HEIGHT") == text.auto_width);
    set(edit, "textAutoResize", saved, base.auto_width == text.auto_width, json!(if text.auto_width { "WIDTH_AND_HEIGHT" } else { "HEIGHT" }));
    // Only Figma changes the style of an instance to another shared one. A copy does not take the style along.
    if saving && text.shared_style.is_some() {
        return;
    }
    // Without the style, the values left in the component are not the ones on screen.
    let follows = !(saving && base.shared_style.is_some());
    if !follows {
        edit.insert("styleIdForText".into(), json!({ "guid": { "sessionID": u32::MAX, "localID": u32::MAX } }));
        edit.remove("inheritTextStyleID");
    }
    let saved = edit.get("fontSize").and_then(Value::as_f64) == Some(text.font_size);
    set(edit, "fontSize", saved, follows && base.font_size == text.font_size, json!(text.font_size));
    let saved = edit.get("fontName").is_some_and(|v| v["family"] == *text.font_family && v["style"] == *text.font_style);
    let same = base.font_family == text.font_family && base.font_style == text.font_style;
    set(edit, "fontName", saved, follows && same, json!({
        "family": text.font_family, "style": text.font_style,
        "postscript": postscript_for_font(&text.font_family, &text.font_style),
    }));
    let saved = edit.get("lineHeight").is_some_and(|v| line_height_px(v, text.font_size) == text.line_height);
    let same = match (base.line_height_ratio, text.line_height_ratio) {
        (Some(a), Some(b)) => a == b,
        (None, None) => base.line_height == text.line_height,
        _ => false,
    };
    set(edit, "lineHeight", saved, follows && same, match (text.line_height_ratio, text.line_height) {
        (Some(ratio), _) => json!({ "value": ratio, "units": "RAW" }),
        (None, Some(pixels)) => json!({ "value": pixels, "units": "PIXELS" }),
        (None, None) => json!({ "value": 100.0, "units": "PERCENT" }),
    });
    let saved = edit.get("letterSpacing").is_some_and(|v| letter_spacing_px(v, text.font_size) == text.letter_spacing);
    let same = match (base.letter_spacing_ratio, text.letter_spacing_ratio) {
        (Some(a), Some(b)) => a == b,
        (None, None) => base.letter_spacing.unwrap_or(0.) == text.letter_spacing.unwrap_or(0.),
        _ => false,
    };
    set(edit, "letterSpacing", saved, follows && same, match text.letter_spacing_ratio {
        Some(ratio) => json!({ "value": ratio * 100., "units": "PERCENT" }),
        None => json!({ "value": text.letter_spacing.unwrap_or(0.), "units": "PIXELS" }),
    });
}

fn unbound(paints: &[Paint]) -> Vec<Paint> {
    paints.iter().cloned().map(|p| Paint { bound_variable: None, ..p }).collect()
}

/// Bring the appearance of a layer into its override.
fn write_look(edit: &mut Map<String, Value>, base: &FigNode, node: &FigNode, schema: &KiwiSchema, saving: bool) {
    for (key, style_key, legacy_key, base_style, node_style, old, new) in [
        ("fillPaints", "styleIdForFill", "inheritFillStyleID", &base.fill_style, &node.fill_style, &base.fills, &node.fills),
        ("strokePaints", "styleIdForStrokeFill", "inheritFillStyleIDForStroke", &base.stroke_style, &node.stroke_style, &base.strokes, &node.strokes),
    ] {
        // Only Figma changes the style of an instance to another shared one. A copy does not take the style along.
        if saving && node_style.is_some() {
            continue;
        }
        // Without the style, the paints left in the component are not the ones on screen.
        let detaches = saving && base_style.is_some();
        if detaches {
            edit.insert(style_key.into(), json!({ "guid": { "sessionID": u32::MAX, "localID": u32::MAX } }));
            edit.remove(legacy_key);
            if style_key == "styleIdForFill" {
                edit.remove("inheritFillStyleIDForBackground");
            }
        } else if saving {
            edit.remove(style_key);
            edit.remove(legacy_key);
            if style_key == "styleIdForFill" {
                edit.remove("inheritFillStyleIDForBackground");
            }
        }
        let saved = edit.get(key).is_some_and(|v| unbound(&parse_paints(Some(v))) == unbound(new));
        set(edit, key, saved, !detaches && old == new, paints_to_kiwi(new, schema));
    }
    for (key, old, new) in [("opacity", base.opacity, node.opacity), ("strokeWeight", base.stroke_weight, node.stroke_weight)] {
        let saved = edit.get(key).and_then(Value::as_f64).is_some_and(|v| (v - new).abs() < 1e-4);
        set(edit, key, saved, (old - new).abs() < 1e-4, json!(new));
    }
    if node.corner_radii.is_none() {
        let saved = edit.get(CORNERS[0]).and_then(Value::as_f64).is_some_and(|v| (v - node.corner_radius).abs() < 1e-4);
        for key in CORNERS {
            set(edit, key, saved, (base.corner_radius - node.corner_radius).abs() < 1e-4, json!(node.corner_radius));
        }
    }
    let corners = corner_fields(node);
    let near = |saved: &Value, value: &Value| match (saved.as_f64(), value.as_f64()) {
        (Some(a), Some(b)) => (a - b).abs() < 1e-4,
        // Figma tells apart two ways of fitting the content that the editor shows as one.
        _ => saved == value || saved == "RESIZE_TO_FIT_WITH_IMPLICIT_SIZE" && value == "RESIZE_TO_FIT",
    };
    if node.corner_radii.is_some() {
        let saved = corners.iter().all(|(key, value)| edit.get(key).is_some_and(|old| near(old, value)));
        for (key, value) in corners {
            set(edit, &key, saved, base.corner_radii == node.corner_radii, value);
        }
    } else if base.corner_radii.is_some() || edit.contains_key("rectangleCornerRadiiIndependent") {
        let saved = edit.get("rectangleCornerRadiiIndependent") == Some(&json!(false));
        set(edit, "rectangleCornerRadiiIndependent", saved, base.corner_radii.is_none(), json!(false));
    }
    let old = stack_fields(base.auto_layout.as_ref(), schema);
    for (key, value) in stack_fields(node.auto_layout.as_ref(), schema) {
        let saved = edit.get(&key).is_some_and(|saved| near(saved, &value));
        set(edit, &key, saved, old.get(&key) == Some(&value), value);
    }
    let saved = edit.get("effects").is_some_and(|v| parse_effects(Some(v)) == node.effects);
    set(edit, "effects", saved, base.effects == node.effects, effects_to_kiwi(&node.effects));
    let clips = json!(!node.clips_content);
    set(edit, "frameMaskDisabled", edit.get("frameMaskDisabled") == Some(&clips), base.clips_content == node.clips_content, clips);
    let saved = edit.get("blendMode").and_then(Value::as_str) == Some(&node.blend_mode);
    set(edit, "blendMode", saved, base.blend_mode == node.blend_mode, json!(node.blend_mode));
}

fn write_identity(edit: &mut Map<String, Value>, base: &FigNode, node: &FigNode) {
    for (key, same, value) in [
        ("name", base.name == node.name, json!(node.name)),
        ("visible", base.visible == node.visible, json!(node.visible)),
        ("locked", base.locked == node.locked, json!(node.locked)),
        ("stackPositioning", base.layout_positioning == node.layout_positioning, json!(node.layout_positioning)),
    ] {
        if edit.get(key) != Some(&value) {
            if same {
                edit.remove(key);
            } else {
                edit.insert(key.into(), value);
            }
        }
    }
}

/// The name that Figma gives to an instance: the one of the set, or of the component outside a set.
fn default_name<'a>(instance: &'a FigNode, component: &'a FigNode) -> &'a str {
    instance.instance_ref.as_ref().and_then(|link| link.set_name.as_deref()).unwrap_or(&component.name)
}

/// Whether someone gave this name to the instance. Older versions of Braid used the one of its first variant.
fn has_own_name(instance: &FigNode, component: &FigNode) -> bool {
    let link = instance.instance_ref.as_ref();
    let set = link.and_then(|link| link.set_name.as_ref());
    let from_component = [Some(&component.name), set, link.and_then(|link| link.component_name.as_ref())];
    let names_variant = || instance.name.split(',').all(|part| part.split_once('=').is_some_and(|(key, _)| component.variant_properties.contains_key(key.trim_start())));
    !from_component.contains(&Some(&instance.name)) && !(set.is_some() && names_variant())
}

fn stable_key(node: &FigNode, set: &FigNode) -> String {
    if let Some(k) = &node.component_key {
        if k.len() == 40 && k.bytes().all(|b| b.is_ascii_hexdigit()) {
            return k.clone();
        }
    }
    let key = format!(
        "braid:{}:{}",
        set.component_key.as_ref().unwrap_or(&set.name),
        node.component_key.as_ref().unwrap_or(if set.is_component_set { &node.name } else { &node.id })
    );
    bytes_to_hex(&sha1_bytes(key.as_bytes()))
}

type Ids = HashMap<String, Value>;
/// Layers are told apart by address, since two documents may use the same IDs.
type ByLayer = HashMap<*const FigNode, Value>;

// A single centered label should follow the instance's inner width. Figma
// computes this from its master, ignoring a text child's fixed size override.
fn centered_label(node: &FigNode) -> Option<&FigNode> {
    let [child] = node.children.as_slice() else {
        return None;
    };
    let layout = node.auto_layout.as_ref()?;
    (layout.mode == "HORIZONTAL"
        && layout.primary_align == "CENTER"
        && layout.primary_sizing == "FIXED"
        && child.text.as_ref()?.text_align == "CENTER"
        && child.layout_positioning != "ABSOLUTE")
        .then_some(child)
}

/// Figma looks for a property by the ID that it gives to this name, even when the set has another one: a variable that
/// the person binds there to the variant would do nothing.
fn variant_def_id(name: &str) -> Value {
    let hash = sha1_bytes(name.as_bytes());
    let word = |at: usize| u32::from_le_bytes([hash[at], hash[at + 1], hash[at + 2], hash[at + 3]]);
    json!({ "sessionID": word(4) | 1 << 31, "localID": word(0) & !1 })
}

fn variant_def(name: &str, index: usize) -> Value {
    json!({
        "id": variant_def_id(name),
        "type": "VARIANT",
        "name": name,
        "sortPosition": fractional_position(index),
        "initialValue": {},
        "varValue": {
            "dataType": "STRING",
            "resolvedDataType": "STRING",
            "value": { "textValue": "" }
        }
    })
}

/// Completes the sets of the file where a variant is new or has another name. Figma reads the properties from here, and
/// without them it says that the names of the variants are invalid.
pub(super) fn write_set_properties(nodes: &[(&FigNode, Option<String>, String)], changes: &mut [Value], schema: &KiwiSchema) {
    if !["componentPropDefs", "stateGroupPropertyValueOrders", "variantPropSpecs"].iter().all(|field| schema_message_has_field(schema, "NodeChange", field)) {
        return;
    }
    let sets: Vec<_> = nodes.iter().map(|(node, ..)| *node).filter(|node| node.is_component_set).collect();
    if sets.is_empty() {
        return;
    }
    let places: HashMap<String, usize> = changes.iter().enumerate().filter_map(|(at, change)| Some((guid_value_to_string(&change["guid"])?, at))).collect();
    for set in sets {
        let Some(&at) = places.get(&set.id) else { continue };
        let variants: Vec<_> = set.children.iter().filter(|child| child.node_type == "SYMBOL")
            .filter_map(|child| Some((child, *places.get(&child.id)?))).collect();
        if variants.iter().all(|(_, at)| changes[*at]["variantPropSpecs"].is_array()) {
            continue;
        }
        let list = |changes: &[Value], key: &str| changes[at][key].as_array().cloned().unwrap_or_default();
        let (mut defs, mut orders) = (list(changes, "componentPropDefs"), list(changes, "stateGroupPropertyValueOrders"));
        for (variant, place) in &variants {
            if changes[*place]["variantPropSpecs"].is_array() {
                continue;
            }
            let specs: Vec<_> = variant.variant_properties.iter().collect::<BTreeMap<_, _>>().into_iter().map(|(name, value)| {
                let known = defs.iter().find(|def| def["type"] == "VARIANT" && def["name"] == *name).map(|def| def["id"].clone());
                let id = known.unwrap_or_else(|| {
                    defs.push(variant_def(name, defs.len()));
                    variant_def_id(name)
                });
                if !orders.iter().any(|order| order["property"] == *name) {
                    orders.push(json!({ "property": name, "values": [] }));
                }
                if let Some(values) = orders.iter_mut().find(|order| order["property"] == *name).and_then(|order| order["values"].as_array_mut()) {
                    if !values.iter().any(|known| known == value) {
                        values.push(json!(value));
                    }
                }
                json!({ "propDefId": id, "value": value })
            }).collect();
            changes[*place]["variantPropSpecs"] = json!(specs);
        }
        // A new name can leave a property without any variant.
        let used = |id: &Value| variants.iter().any(|(_, place)| changes[*place]["variantPropSpecs"].as_array().into_iter().flatten().any(|spec| spec["propDefId"] == *id));
        let unused: Vec<_> = defs.iter().filter(|def| def["type"] == "VARIANT" && !used(&def["id"])).map(|def| def["name"].clone()).collect();
        defs.retain(|def| def["type"] != "VARIANT" || !unused.contains(&def["name"]));
        orders.retain(|order| !unused.contains(&order["property"]));
        changes[at]["componentPropDefs"] = json!(defs);
        changes[at]["stateGroupPropertyValueOrders"] = json!(orders);
    }
}

/// Changes that describe a component set, or a component outside any set, in the internal canvas.
fn definitions(
    set: &FigNode,
    schema: &KiwiSchema,
    parent: &str,
    pos: usize,
    guids: &ByLayer,
    keys: &ByLayer,
    links: &Ids,
    originals: &HashMap<String, &Value>,
    next: &mut impl FnMut() -> Value,
) -> Vec<Value> {
    let mut flat = Vec::new();
    flatten_node_tree(
        set,
        Some(parent.to_owned()),
        fractional_position(pos),
        &mut flat,
    );
    let ids: HashMap<&str, &Value> = flat.iter().map(|(n, _, _)| (n.id.as_str(), &guids[&(*n as *const _)])).collect();
    let symbols = if set.is_component_set { set.children.as_slice() } else { std::slice::from_ref(set) };
    let mut props: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for symbol in symbols.iter().filter(|_| set.is_component_set) {
        for (name, value) in &symbol.variant_properties {
            let values = props.entry(name).or_default();
            if !values.contains(&value.as_str()) {
                values.push(value);
            }
        }
    }
    let mut items = Vec::new();
    for (n, p, pos) in &flat {
        let mut change =
            fig_node_to_new_node_change(n, p.as_deref(), pos, schema, &HashSet::new());
        if let Some(original) = originals.get(&n.id) {
            keep_source_details(&mut change, original);
        }
        prototype::remap_value(&mut change, &|id| links.get(id).cloned());
        change["guid"] = ids[n.id.as_str()].clone();
        if n.id != set.id {
            change["parentIndex"]["guid"] = ids[p.as_deref().unwrap()].clone();
        }
        if let Some(key) = keys.get(&(*n as *const _)) {
            // Desktop remaps GUIDs when it imports a component. If a path
            // reuses the symbol GUID, the path is remapped but overrideKey
            // is not, silently dropping instance size and radius overrides.
            change["overrideKey"] = key.clone();
        }
        if symbols
            .iter()
            .filter_map(centered_label)
            .any(|label| label.id == n.id)
        {
            change["stackChildPrimaryGrow"] = json!(1.);
        }
        if n.id == set.id || n.node_type == "SYMBOL" {
            if let Some(key) = &n.component_key {
                set_braid_plugin_data(change.as_object_mut().unwrap(), "variantKey", key);
            }
            change["componentKey"] = json!(stable_key(n, set));
            change["publishID"] = change["guid"].clone();
        }
        if n.is_component_set {
            change["isPublishable"] = json!(false);
            let mut prop_defs_out: Vec<Value> = props
                .iter()
                .enumerate()
                .map(|(i, (name, _))| variant_def(name, i))
                .collect();
            let base_idx = prop_defs_out.len();
            for (offset, def) in n
                .component_prop_defs
                .iter()
                .filter(|d| d.prop_type != "VARIANT")
                .enumerate()
            {
                let kiwi_type = match def.prop_type.as_str() {
                    "BOOLEAN" => "BOOL",
                    other => other,
                };
                let initial_value = match def.prop_type.as_str() {
                    "BOOLEAN" => json!({ "boolValue": def.default_value.as_bool().unwrap_or(false) }),
                    "TEXT" => json!({ "textValue": { "characters": def.default_value.as_str().unwrap_or("") } }),
                    "INSTANCE_SWAP" => {
                        if let Some(g) = def.default_value.as_str().filter(|s| s.contains(':')) {
                            json!({ "guidValue": parse_guid_to_value(g) })
                        } else {
                            json!({})
                        }
                    }
                    _ => json!({}),
                };
                let def_id = if def.id.contains(':') {
                    parse_guid_to_value(&def.id)
                } else {
                    next()
                };
                let mut def_obj = json!({
                    "id": def_id,
                    "type": kiwi_type,
                    "name": def.name,
                    "sortPosition": fractional_position(base_idx + offset),
                    "initialValue": initial_value,
                });
                if !def.preferred_values.is_empty() {
                    def_obj["preferredValues"] = json!(def
                        .preferred_values
                        .iter()
                        .map(|key| json!({ "type": "COMPONENT", "key": key }))
                        .collect::<Vec<_>>());
                }
                prop_defs_out.push(def_obj);
            }
            change["componentPropDefs"] = Value::Array(prop_defs_out);
            change["stateGroupPropertyValueOrders"] = json!(props
                .iter()
                .map(|(name, values)| json!({"property":name,"values":values}))
                .collect::<Vec<_>>());
        } else if n.node_type == "SYMBOL" {
            change["isSymbolPublishable"] = json!(false);
            let values: Vec<_> = props
                .keys()
                .filter_map(|name| n
                    .variant_properties
                    .get(*name)
                    .map(|v| json!({"propDefId":variant_def_id(name),"value":v})))
                .collect();
            if set.is_component_set {
                change["variantPropSpecs"] = json!(values);
            }
        }
        items.push(change);
    }
    items
}

/// Styles that only the root override of the file has. The reader leaves them out, so the instance
/// does not show them, but they are still the ones of the paints that nobody edited.
fn unread_styles(root: &Value, master: &FigNode, instance: &FigNode) -> Vec<(String, Value)> {
    let mut styles = Vec::new();
    for (key, style_keys, base, shown, base_style, style) in [
        ("fillPaints", &["styleIdForFill", "inheritFillStyleID", "inheritFillStyleIDForBackground"][..],
            &master.fills, &instance.fills, &master.fill_style, &instance.fill_style),
        ("strokePaints", &["styleIdForStrokeFill", "inheritFillStyleIDForStroke"][..],
            &master.strokes, &instance.strokes, &master.stroke_style, &instance.stroke_style),
    ] {
        let saved = root.get(key).map_or_else(|| base.clone(), |paints| parse_paints(Some(paints)));
        if base_style.is_none() && style.is_none() && unbound(&saved) == unbound(shown) {
            styles.extend(style_keys.iter().filter_map(|key| Some((key.to_string(), root.get(*key)?.clone()))));
        }
    }
    styles
}

/// A field that a layer takes from a property of the component around it.
struct Followed {
    field: String,
    /// What the property gives to the layer after this save.
    value: Value,
    /// The layer does not show what it does in the file.
    edited: bool,
}

/// Figma keeps what follows a property in the instance that has its value. The edit of a layer goes there when all the
/// layers that follow the same value show the same. Returns this for each layer, and the new values with their instance.
fn through_properties(change: &Value, same_component: bool, pairs: &[Pair], pairing: &Pairing) -> (Vec<Vec<Followed>>, Vec<(Vec<Value>, Value)>) {
    static NOTHING: Value = Value::Null;
    struct Use { layer: usize, field: String, shown: Value, now: Value, own: Option<Value> }
    let mut out: Vec<Vec<Followed>> = pairs.iter().map(|_| Vec::new()).collect();
    let known: Vec<_> = pairs.iter().map(|pair| (pairing.properties)(pair.source)).collect();
    if known.iter().flatten().all(|known| known.followed.is_empty()) {
        return (out, Vec::new());
    }
    let place = |path: &[Value]| json!(path).to_string();
    let layers: HashMap<String, &Properties> = pairs.iter().zip(&known).filter_map(|(pair, known)| Some((place(&pair.path), (*known)?))).collect();
    let edits: HashMap<String, &Value> = change["symbolData"]["symbolOverrides"].as_array().into_iter().flatten().filter(|_| same_component)
        .map(|edit| (edit["guidPath"]["guids"].to_string(), edit)).collect();
    let given = |path: &[Value]| match path {
        [] => &change["componentPropAssignments"],
        path => edits.get(&place(path)).map_or(&NOTHING, |edit| &edit["componentPropAssignments"]),
    };
    let symbol = |node: &FigNode| (pairing.component)(node).map_or(Value::Null, |symbol| (pairing.symbol)(symbol));
    let mut uses: Vec<(Vec<Value>, &Value, Vec<Use>)> = Vec::new();
    let mut index = HashMap::new();
    for (layer, (pair, known)) in pairs.iter().zip(&known).enumerate() {
        let edit = edits.get(&place(&pair.path)).copied().unwrap_or(&NOTHING);
        for (field, property) in known.iter().flat_map(|known| &known.followed) {
            let (base, now, own) = match field.as_str() {
                "TEXT_DATA" => match (&pair.base.text, &pair.own.text) {
                    (Some(was), Some(text)) => (json!(was.characters), json!(text.characters), &edit["textData"]["characters"]),
                    _ => continue,
                },
                "VISIBLE" => (json!(pair.base.visible), json!(pair.own.visible), &edit["visible"]),
                "OVERRIDDEN_SYMBOL_ID" => (symbol(&pair.base), symbol(pair.child), &edit["overriddenSymbolID"]),
                _ => continue,
            };
            if now.is_null() {
                continue;
            }
            let (path, property) = props::holder(&pair.path[..pair.path.len() - 1], property, &given, &|path| layers.get(&place(path)).copied());
            let shown = props::given(given(&path), property).and_then(|item| props::value_for(field, &item["value"])).unwrap_or(base);
            let at = *index.entry((place(&path), property.to_string())).or_insert_with(|| {
                uses.push((path, property, Vec::new()));
                uses.len() - 1
            });
            uses[at].2.push(Use { layer, field: field.clone(), shown, now, own: (!own.is_null()).then(|| own.clone()) });
        }
    }
    let mut changed = Vec::new();
    for (path, property, uses) in uses {
        // A layer that keeps the change it already had does not follow the property.
        let mut follow = uses.iter().filter(|item| item.own.as_ref() != Some(&item.now));
        let first = follow.next().filter(|first| follow.all(|item| item.now == first.now));
        let new = first.filter(|first| uses.iter().any(|item| item.own.as_ref() != Some(&item.now) && item.shown != first.now));
        changed.extend(new.map(|new| (path, props::assignment(property, &new.field, new.now.clone()))));
        let new = new.map(|new| new.now.clone());
        for Use { layer, field, shown, now, own } in uses {
            let edited = now != *own.as_ref().unwrap_or(&shown);
            out[layer].push(Followed { field, value: new.clone().unwrap_or(shown), edited });
        }
    }
    (out, changed)
}

fn bind<'a>(
    change: &mut Value,
    instance: &'a FigNode,
    master: &'a FigNode,
    pairing: &Pairing<'a, '_>,
    children: &HashMap<String, Value>,
    schema: &KiwiSchema,
) {
    let symbol = (pairing.symbol)(master);
    let scale = scale::of(instance);
    let own = scale::in_component(instance, scale, &[master]);
    prototype::write_settings(change.as_object_mut().unwrap(), Some(&master.playback), &instance.playback, schema);
    // Overrides of another component would point to layers that no longer exist.
    let same_component = change["symbolData"]["symbolID"] == symbol;
    let mut kept = match &change["symbolData"]["symbolOverrides"] {
        Value::Array(edits) if same_component => edits.clone(),
        _ => Vec::new(),
    };
    let order: Vec<Value> = kept.iter().map(|edit| edit["guidPath"].clone()).collect();
    // Start from what Figma saved, dropping only the fields that are written again below.
    let mut take = |path: Value, rewritten: &[&str]| {
        let saved = kept.iter().position(|edit| edit["guidPath"] == path).map(|i| kept.remove(i));
        let mut edit = saved.unwrap_or_else(|| json!({ "guidPath": path }));
        let fields = edit.as_object_mut().unwrap();
        fields.retain(|key, _| !rewritten.contains(&key.as_str()));
        edit
    };
    let mut edits = Vec::new();
    // Figma resolves the main component again on paste. Its own dimensions
    // win unless the root override (not just INSTANCE.size) is present.
    let mut rewritten = vec!["size", "strokeWeight"];
    // Corners set one by one have no uniform radius, so nothing below would write them back.
    if instance.corner_radii.is_none() {
        rewritten.extend(CORNERS);
    }
    let mut root = take(json!({"guids":[(pairing.key)(master)]}), &rewritten);
    let unread = unread_styles(&root, master, instance);
    // Figma reads these fields from the override, so an edit has to reach it as well.
    for (key, value) in root.as_object_mut().unwrap() {
        if key == "guidPath" || prototype::is_link_field(key) || scale != 1. && MEASURES.contains(&key.as_str()) {
            continue;
        }
        if let Some(current) = change.get(key) {
            *value = current.clone();
        }
    }
    // Without this, Figma shows the name of the component.
    if has_own_name(instance, master) {
        root["name"] = json!(instance.name);
    }
    if own.stroke_weight != master.stroke_weight {
        root["strokeWeight"] = json!(own.stroke_weight);
    }
    if own.width != master.width || own.height != master.height {
        root["size"] = json!({"x":own.width,"y":own.height});
    }
    if own.corner_radius != master.corner_radius {
        for key in CORNERS {
            root[key] = json!(own.corner_radius);
        }
    }
    write_look(root.as_object_mut().unwrap(), master, &own, schema, pairing.saving);
    prototype::write_settings(root.as_object_mut().unwrap(), Some(&master.playback), &instance.playback, schema);
    if pairing.saving {
        root.as_object_mut().unwrap().extend(unread);
        // Figma also reads root instance style overrides directly from the INSTANCE NodeChange.
        for (style_key, legacy_key, base_style, inst_style) in [
            ("styleIdForFill", "inheritFillStyleID", &master.fill_style, &instance.fill_style),
            ("styleIdForStrokeFill", "inheritFillStyleIDForStroke", &master.stroke_style, &instance.stroke_style),
        ] {
            if base_style.is_some() && inst_style.is_none() {
                change[style_key] = json!({ "guid": { "sessionID": u32::MAX, "localID": u32::MAX } });
                if let Some(obj) = change.as_object_mut() {
                    obj.remove(legacy_key);
                    if style_key == "styleIdForFill" {
                        obj.remove("inheritFillStyleIDForBackground");
                    }
                }
            }
        }
    }
    if let (Some(label), Some(_)) = (centered_label(instance), centered_label(master)) {
        let margin = ((instance.width - label.width) / 2. / scale).max(0.);
        if margin > 0. {
            root["stackHorizontalPadding"] = json!(margin);
            root["stackPaddingRight"] = json!(margin);
        }
    }
    if root.as_object().unwrap().len() > 1 {
        edits.push(root);
    }
    let laid_out = change["derivedSymbolData"].as_array().cloned().unwrap_or_default();
    let mut derived = Vec::new();
    let mut replaced = Vec::new();
    let pairs = pairing.layers(master, instance);
    let (followed, given) = through_properties(change, same_component, &pairs, pairing);
    for (pair, followed) in pairs.into_iter().zip(followed) {
        let [inherited, links] = pairing.links(&pair);
        let Pair { path, nested, mut base, look, child, own, .. } = pair;
        let path = json!({ "guids": path });
        let mut edit = take(path.clone(), &[]);
        // Another component brings its name, and only one that was given stays.
        if let Some(other) = (pairing.component)(child).filter(|_| nested && symbol_of(child) != symbol_of(&base)) {
            base.name = default_name(child, other).to_owned();
        }
        // From here on, only what the property does not already say is a change of this layer.
        for Followed { field, value, .. } in &followed {
            match field.as_str() {
                "TEXT_DATA" => {
                    let (Some(was), Some(text)) = (&mut base.text, &own.text) else { continue };
                    if *value == text.characters && edit["textData"]["characters"] != *value {
                        edit.as_object_mut().unwrap().remove("textData");
                    }
                    was.characters = value.as_str().unwrap_or_default().to_owned();
                }
                "VISIBLE" => base.visible = value == true,
                _ => if let Some(link) = &mut base.instance_ref { link.symbol_id = guid_value_to_string(value) },
            }
        }
        let edited = |name: &str| followed.iter().any(|Followed { field, edited, .. }| *edited && field == name);
        let shows = |entry: &Value, layer: &FigNode| {
            (entry["size"]["x"].as_f64(), entry["size"]["y"].as_f64()) == (Some(layer.width), Some(layer.height))
        };
        // Keep the outlines and glyphs Figma calculated while they still fit the layer.
        let saved = laid_out.iter().find(|entry| entry["guidPath"] == path);
        let resolved = saved.is_some_and(|entry| shows(entry, child));
        let mut layout = saved.filter(|entry| resolved || entry.get("size").is_none()).cloned()
            .unwrap_or_else(|| json!({ "guidPath": path }));
        layout["size"] = json!({ "x": child.width, "y": child.height });
        let placed = Placement::of(child);
        let shown = Placement::read(layout.get("transform"), child.width, child.height);
        // The angle read from the file is rounded, so the saved matrix stays while it is the same.
        let turned = layout["transform"]["m00"].is_null() || (shown.rotation, shown.mirror) != (placed.rotation, placed.mirror);
        for (key, value) in placed.matrix(child.width, child.height) {
            if turned || matches!(key, "m02" | "m12") {
                layout["transform"][key] = json!(value);
            }
        }
        if edited("TEXT_DATA") {
            layout.as_object_mut().unwrap().remove("derivedTextData");
        }
        if let Some(text) = &own.text {
            let current = edit["textData"]["characters"].as_str().or(base.text.as_ref().map(|t| t.characters.as_str()));
            let same = current == Some(text.characters.as_str());
            // The saved text may carry styles for parts of it.
            if !same || (!pairing.saving && edit["textData"]["characters"] != json!(text.characters)) {
                edit["textData"] = json!({"characters":text.characters});
                layout.as_object_mut().unwrap().remove("derivedTextData");
            }
            if let Some(base) = &base.text {
                let style = |edit: &Value| TEXT_STYLE.map(|key| edit[key].clone());
                let before = style(&edit);
                write_text_style(edit.as_object_mut().unwrap(), base, text, pairing.saving);
                // Glyphs calculated for another style would show the old text in Figma.
                if style(&edit) != before {
                    layout.as_object_mut().unwrap().remove("derivedTextData");
                }
            }
            if let Some(data) = children
                .get(&child.id)
                .and_then(|v| v.get("derivedTextData"))
            {
                layout["derivedTextData"] = data.clone();
            }
        }
        let fields = edit.as_object_mut().unwrap();
        prototype::write_override(fields, &inherited, &links, schema);
        write_look(fields, &look, &own, schema, pairing.saving);
        prototype::write_settings(fields, Some(&base.playback), &child.playback, schema);
        write_identity(fields, &base, child);
        write_grid_and_control(fields, &own, Some(&base), schema);
        let before = fields.get("overriddenSymbolID").cloned();
        let swaps = nested && symbol_of(child) != symbol_of(&base);
        match (pairing.component)(child).filter(|_| swaps) {
            Some(other) => fields.insert("overriddenSymbolID".into(), (pairing.symbol)(other)),
            None => fields.remove("overriddenSymbolID"),
        };
        if fields.get("overriddenSymbolID") != before.as_ref() || edited("OVERRIDDEN_SYMBOL_ID") {
            replaced.push(path["guids"].clone());
        }
        let same_size = own.width == base.width && own.height == base.height;
        if !shows(&edit, &own) {
            // A size that Figma calculated must not become a fixed size.
            if same_size || (pairing.saving && resolved) || centered_label(master).is_some() {
                edit.as_object_mut().unwrap().remove("size");
            } else {
                edit["size"] = json!({ "x": own.width, "y": own.height });
            }
        }
        if edit.as_object().unwrap().len() > 1 {
            edits.push(edit);
        }
        derived.push(layout);
    }
    for (path, value) in given {
        let holder = if path.is_empty() {
            &mut *change
        } else {
            let path = json!({ "guids": path });
            let at = edits.iter().position(|edit| edit["guidPath"] == path).unwrap_or_else(|| {
                edits.push(json!({ "guidPath": path }));
                edits.len() - 1
            });
            &mut edits[at]
        };
        props::merge(&mut holder["componentPropAssignments"], &[value]);
    }
    if pairing.saving {
        edits.append(&mut kept);
        // Figma also calculates layers that the editor does not show. Those of a component that left are gone.
        let gone = |entry: &Value| {
            let path = entry["guidPath"]["guids"].as_array().map_or(&[][..], Vec::as_slice);
            replaced.iter().filter_map(Value::as_array).any(|outer| path.starts_with(outer))
                || derived.iter().any(|layout| layout["guidPath"] == entry["guidPath"])
        };
        let others: Vec<Value> = laid_out.iter().filter(|entry| same_component && !gone(entry)).cloned().collect();
        derived.extend(others);
    }
    edits.sort_by_key(|edit| order.iter().position(|path| *path == edit["guidPath"]).unwrap_or(order.len()));
    if let Some(entries) = change.get_mut("pluginData").and_then(Value::as_array_mut) {
        entries.retain(|e| {
            !is_braid_entry(e)
                || !matches!(
                    e["key"].as_str(),
                    Some(
                        "role"
                            | "componentKey"
                            | "symbolId"
                            | "textOverrides"
                            | "fillToken"
                            | "strokeToken"
                    )
                )
        });
    }
    change["type"] = json!("INSTANCE");
    prototype::write_links(change.as_object_mut().unwrap(), &prototype::adopt(&instance.interactions, &master.interactions), schema);
    if instance.interactions.is_empty() && !master.interactions.is_empty() {
        prototype::write_no_links(change.as_object_mut().unwrap(), schema);
    }
    if pairing.saving && !same_component {
        prototype::replace_component_settings(change.as_object_mut().unwrap(), instance, schema);
    }
    if let Some(link) = &instance.instance_ref {
        if !link.component_prop_values.is_empty()
            && schema_message_has_field(schema, "NodeChange", "pluginData")
        {
            set_braid_plugin_data(
                change.as_object_mut().unwrap(),
                "componentPropValues",
                &json!(link.component_prop_values).to_string(),
            );
        }
    }
    let data = &mut change["symbolData"];
    data["symbolID"] = symbol;
    data["symbolOverrides"] = json!(edits);
    if data["uniformScaleFactor"].is_null() {
        data["uniformScaleFactor"] = json!(instance.instance_ref.as_ref().and_then(|link| link.scale_factor).unwrap_or(1.0));
    }
    change["derivedSymbolData"] = json!(derived);
    change["derivedSymbolDataLayoutVersion"] = json!(3);
}

/// Components of every open document.
struct Library<'a> {
    sets: Vec<&'a FigNode>,
    /// Components outside a set, by document and ID.
    single: HashMap<(&'a str, &'a str), &'a FigNode>,
    known: RefCell<HashMap<*const FigNode, Option<Component<'a>>>>,
}

/// The set that has to travel with a component and the component. Outside a set, both are the same.
type Component<'a> = (&'a FigNode, &'a FigNode);

impl<'a> Library<'a> {
    fn new(documents: impl Iterator<Item = &'a ParsedFigDocument>) -> Self {
        fn collect<'a>(node: &'a FigNode, doc: &'a str, out: &mut Library<'a>) {
            if node.is_component_set {
                out.sets.push(node);
                return;
            }
            if node.node_type == "SYMBOL" {
                out.single.insert((doc, &node.id), node);
            }
            node.children.iter().for_each(|child| collect(child, doc, out));
        }
        let mut out = Self { sets: Vec::new(), single: HashMap::new(), known: RefCell::default() };
        for doc in documents {
            doc.pages.iter().chain(&doc.internal_sets).for_each(|root| collect(root, &doc.id, &mut out));
        }
        out
    }

    fn component(&self, node: &FigNode) -> Option<Component<'a>> {
        let link = node.instance_ref.as_ref().filter(|_| node.node_type == "INSTANCE")?;
        find_variant(node, &self.sets).or_else(|| {
            let id = (link.source_doc_id.as_deref()?, link.symbol_id.as_deref()?);
            self.single.get(&id).map(|symbol| (*symbol, *symbol))
        })
    }

    /// Same as `component`, only for instances that changes alone can describe.
    /// Layers are borrowed for the whole copy, so their addresses do not change.
    fn linked(&self, node: &FigNode) -> Option<Component<'a>> {
        let id = node as *const FigNode;
        if let Some(known) = self.known.borrow().get(&id) {
            return *known;
        }
        // A component inside itself finds this answer and travels as a frame at that point.
        self.known.borrow_mut().insert(id, None);
        let found = self.component(node).filter(|(_, symbol)| self.describes(symbol, node));
        self.known.borrow_mut().insert(id, found);
        found
    }

    fn describes(&self, base: &FigNode, node: &FigNode) -> bool {
        base.children.len() == node.children.len()
            && base.children.iter().zip(&node.children).all(|(base, child)| {
                base.node_type == child.node_type
                    && match (self.linked(base), self.component(child)) {
                        (Some((_, old)), Some((_, new))) => self.describes(if std::ptr::eq(old, new) { base } else { new }, child),
                        (Some(_), None) => false,
                        // It travels as a frame, so only its layers matter.
                        (None, _) => self.describes(base, child),
                    }
            })
    }
}

/// Take the components of the copied instances along, including the ones used inside other
/// components, and describe each instance by its changes, as Figma does.
pub(super) fn attach_components(
    doc: &ParsedFigDocument,
    documents: &[ParsedFigDocument],
    flat: &[(&FigNode, Option<String>, String)],
    originals: &HashMap<String, &Value>,
    schema: &KiwiSchema,
    changes: &mut Vec<Value>,
    assets: &mut ClipboardAssets,
) {
    if !schema_message_has_field(schema, "NodeChange", "variantPropSpecs") {
        return;
    }
    let Some(canvas) = changes
        .iter()
        .find(|c| c["internalOnly"] == true)
        .and_then(|c| guid_value_to_string(&c["guid"]))
    else {
        return;
    };
    let library = Library::new(std::iter::once(doc).chain(documents.iter().filter(|d| d.id != doc.id)));
    let selection: Vec<&FigNode> = flat.iter().map(|(n, _, _)| *n).collect();
    let mut roots: Vec<&FigNode> = Vec::new();
    let mut pending = selection.clone();
    let mut read = 0;
    while let Some(&node) = pending.get(read) {
        read += 1;
        if let Some((root, _)) = library.linked(node) {
            if !roots.iter().any(|known| std::ptr::eq(*known, root)) {
                roots.push(root);
                walk(root, &mut pending);
            }
        }
    }
    if roots.is_empty() {
        return;
    }
    let mut layers = Vec::new();
    for &root in &roots {
        layers.push(root);
        walk(root, &mut layers);
    }
    // A link to a layer that stays behind must not match one of the IDs created here.
    let mut used = HashSet::new();
    changes.iter().for_each(|change| sessions(change, &mut used));
    layers.iter().flat_map(|layer| &layer.interactions).for_each(|link| sessions(&link.source, &mut used));
    let session = (1..).find(|session| !used.contains(session)).unwrap();
    let mut counter = 0;
    let mut next = || {
        counter += 1;
        json!({"sessionID":session,"localID":counter})
    };
    let mut guids = ByLayer::new();
    let mut keys = ByLayer::new();
    let mut links: HashMap<&str, Ids> = HashMap::new();
    // Keys used by the paths of the original file, and the ones of layers with an outline.
    let mut saved_keys = Ids::new();
    let mut shapes = HashSet::new();
    for &layer in &layers {
        let guid = next();
        links.entry(&layer.doc_id).or_default().insert(layer.id.clone(), guid.clone());
        guids.insert(layer, guid);
        if layer.is_component_set {
            continue;
        }
        let key = next();
        if let Some(original) = originals.get(&layer.id).filter(|_| layer.doc_id == doc.id) {
            if let Some(saved) = guid_value_to_string(original.get("overrideKey").unwrap_or(&original["guid"])) {
                if matches!(layer.node_type.as_str(), "VECTOR" | "BOOLEAN_OPERATION") {
                    shapes.insert(saved.clone());
                }
                saved_keys.insert(saved, key.clone());
            }
        }
        keys.insert(layer, key);
    }
    let none = HashMap::new();
    let mut extra = Vec::new();
    for (i, root) in roots.iter().enumerate() {
        let source = if root.doc_id == doc.id { originals } else { &none };
        extra.extend(definitions(root, schema, &canvas, i, &guids, &keys, &links[root.doc_id.as_str()], source, &mut next));
    }
    let mut normalized = normalize_node_changes_for_real_figma(&extra);
    normalized.retain(|c| c["type"] != "CANVAS" && c["type"] != "DOCUMENT");
    // Labels added above are numbered without knowing the IDs of the selection.
    for label in normalized.iter_mut().filter(|c| c["guid"]["sessionID"] != session) {
        label["guid"] = next();
    }
    normalized.iter_mut().for_each(|change| assets.take(change));
    super::super::text_layout::add_text_layout(&mut normalized, &mut assets.blobs);
    changes.extend(normalized);

    let index: HashMap<_, _> = changes
        .iter()
        .enumerate()
        .filter_map(|(i, c)| Some((guid_value_to_string(&c["guid"])?, i)))
        .collect();
    let copied = |n: &FigNode| guid_value_to_string(&parse_guid_to_value(&n.id)).unwrap();
    let defined = |n: &FigNode| guid_value_to_string(&guids[&(n as *const _)]).unwrap();
    let pairing = Pairing {
        nested: &|n| library.linked(n).is_some(),
        component: &|n| library.component(n).map(|(_, symbol)| symbol),
        key: &|n| keys[&(n as *const _)].clone(),
        symbol: &|n| guids[&(n as *const _)].clone(),
        // The copy has the value in each layer, not in the property.
        properties: &|_| None,
        saving: false,
    };
    // Links inside a copied set lead to its own variants, not to the ones in the internal canvas.
    let mut copied_set: HashMap<*const FigNode, &FigNode> = HashMap::new();
    for &set in selection.iter().filter(|n| n.is_component_set) {
        let mut inside = Vec::new();
        walk(set, &mut inside);
        copied_set.extend(inside.into_iter().map(|layer| (layer as *const _, set)));
    }
    let mut bound = HashSet::new();
    let mut remove = HashSet::new();
    // The same layer appears twice when the set itself was copied, each time with another GUID.
    for (nodes, guid_of, own_set) in [
        (&selection, &copied as &dyn Fn(&FigNode) -> String, &copied_set), (&layers, &defined, &HashMap::new()),
    ] {
        for &n in nodes {
            let id = guid_of(n);
            if remove.contains(&id) {
                continue;
            }
            let Some((group, master)) = library.linked(n) else { continue };
            let mut visible = Vec::new();
            walk(n, &mut visible);
            let mut children = HashMap::new();
            for child in visible {
                let id = guid_of(child);
                children.insert(child.id.clone(), changes[index[&id]].clone());
                remove.insert(id);
            }
            let out = &mut changes[index[&id]];
            if let Some(original) = originals.get(&n.id).filter(|_| n.doc_id == doc.id) {
                let fields = ["size", "transform", "fillGeometry", "strokeGeometry"];
                let mut outlines = saved_entries(&original["derivedSymbolData"], &saved_keys, &fields);
                // The editor cannot calculate the outline of a vector resized inside an instance.
                outlines.retain(|(layer, _)| shapes.contains(layer));
                outlines.iter_mut().for_each(|(_, entry)| assets.take(entry));
                out["derivedSymbolData"] = outlines.into_iter().map(|(_, entry)| entry).collect();
                if guid_value_to_string(&original["symbolData"]["symbolID"]).as_deref() == symbol_of(n) {
                    let edits = saved_entries(&original["symbolData"]["symbolOverrides"], &saved_keys, &VISUAL);
                    out["symbolData"] = json!({ "symbolID": (pairing.symbol)(master),
                        "symbolOverrides": edits.into_iter().map(|(_, entry)| entry).collect::<Vec<_>>() });
                }
            }
            bind(out, n, master, &pairing, &children, schema);
            for edit in out["symbolData"]["symbolOverrides"].as_array_mut().into_iter().flatten() {
                assets.take_images(edit);
            }
            // A link of an instance to another variant follows the set that travels with it.
            let own_set = own_set.get(&(n as *const _));
            prototype::remap_value(out, &|id| links[group.doc_id.as_str()].get(id)
                .filter(|_| !own_set.is_some_and(|set| set.children.iter().any(|variant| variant.id == id))).cloned());
            if n.name.is_empty() || n.name == master.name {
                out["name"] = json!(group.name);
            } else {
                out["name"] = json!(n.name);
            }
            bound.insert(id);
        }
    }
    let is_in = |set: &HashSet<String>, guid: &Value| guid_value_to_string(guid).is_some_and(|id| set.contains(&id));
    changes.retain(|c| !is_in(&remove, &c["guid"]) && !is_in(&bound, &c["parentIndex"]["guid"]));
    prototype::sync_root_overrides(changes, schema, |_| true);
    sort_node_changes_by_guid(changes);
}

/// Entries of an instance in the original file, with the paths of the copy and only these fields.
/// Each one comes with the key of its layer in the file.
fn saved_entries(list: &Value, keys: &Ids, fields: &[&str]) -> Vec<(String, Value)> {
    list.as_array().into_iter().flatten().filter_map(|entry| {
        let guids: Option<Vec<_>> = entry["guidPath"]["guids"].as_array()?.iter().map(guid_value_to_string).collect();
        let guids = guids?;
        let path: Option<Vec<_>> = guids.iter().map(|id| keys.get(id)).collect();
        let mut out = json!({ "guidPath": { "guids": path? } });
        for key in fields {
            if let Some(value) = entry.get(*key) {
                out[*key] = value.clone();
            }
        }
        Some((guids.last()?.clone(), out))
    }).collect()
}

fn sessions(value: &Value, out: &mut HashSet<u64>) {
    match value {
        Value::Object(fields) => {
            out.extend(fields.get("sessionID").and_then(Value::as_u64));
            fields.values().for_each(|field| sessions(field, out));
        }
        Value::Array(items) => items.iter().for_each(|item| sessions(item, out)),
        _ => {}
    }
}

/// Layers of nested instances multiply quickly and every undo step keeps a copy of the page.
/// Past this number, only instances of variants placed directly on a page open.
const PAGE_LAYERS: usize = 60_000;
/// The hidden library has its own limit, so that a large kit does not leave the screens empty.
const LIBRARY_LAYERS: usize = 20_000;

/// Each one says if it comes from the layout, which has the size on the screen and not the one of the component.
type Edits<'a> = HashMap<String, Vec<(&'a Value, bool)>>;
/// The changes of an instance, the path that leads to the layer, and how much the instances enlarge the layer until the
/// component of this one and until the screen.
type Around<'a> = (&'a Edits<'a>, String, [f64; 2]);

fn path_key(guids: &Value) -> Option<String> {
    let ids: Option<Vec<_>> = guids.as_array()?.iter().map(guid_value_to_string).collect();
    Some(ids?.join("/"))
}

fn edits_of(change: &Value) -> Edits<'_> {
    let mut out = Edits::new();
    for (list, laid_out) in [(&change["symbolData"]["symbolOverrides"], false), (&change["derivedSymbolData"], true)] {
        for edit in list.as_array().into_iter().flatten() {
            if let Some(path) = path_key(&edit["guidPath"]["guids"]) {
                out.entry(path).or_default().push((edit, laid_out));
            }
        }
    }
    out
}

struct Expander<'a> {
    raw: &'a HashMap<String, &'a Value>,
    children: &'a HashMap<String, Vec<(String, String)>>,
    read: &'a dyn Fn(&str, &Value) -> Option<FigNode>,
    /// Ids already given, since two paths may shorten to the same number.
    used: HashSet<String>,
    /// The instance of the file being opened, where the path of its layers starts.
    root: String,
    /// Layers opened since the current limit started to count.
    opened: usize,
    limit: usize,
    /// Instances left without layers by the limit.
    closed: usize,
    /// Components being opened, to stop at one that contains itself.
    open: Vec<String>,
}

// Materialize the editable view only. Saving maps descendants back to their
// override paths rather than making them independent children of INSTANCE.
/// Returns how many instances of the pages stayed empty because of the limit.
pub(in crate::figma) fn expand_instances(
    pages: &mut [FigNode],
    library: &mut [FigNode],
    raw: &HashMap<String, &Value>,
    children: &HashMap<String, Vec<(String, String)>>,
    read: &dyn Fn(&str, &Value) -> Option<FigNode>,
) -> usize {
    let mut expander =
        Expander { raw, children, read, used: HashSet::new(), root: String::new(), opened: 0, limit: PAGE_LAYERS, closed: 0, open: Vec::new() };
    expander.expand(pages);
    let closed = expander.closed;
    (expander.opened, expander.limit) = (0, LIBRARY_LAYERS);
    expander.expand(library);
    closed
}

impl Expander<'_> {
    /// In the order of the file, so the first screens are the last to reach the limit.
    fn expand(&mut self, roots: &mut [FigNode]) {
        let mut pending: Vec<_> = roots.iter_mut().rev().collect();
        while let Some(node) = pending.pop() {
            match self.raw.get(&node.id).copied().filter(|c| node.children.is_empty() && c["type"] == "INSTANCE") {
                Some(change) => {
                    self.root.clone_from(&node.id);
                    self.open_instance(node, change, &[]);
                }
                None => pending.extend(node.children.iter_mut().rev()),
            }
        }
    }

    /// `outer` holds the changes made by the instances around this one, from the closest to the
    /// farthest, each with the path that leads here. The farthest has the last word.
    fn open_instance(&mut self, node: &mut FigNode, change: &Value, outer: &[Around]) {
        let Some(id) = symbol_of(node).map(str::to_owned) else { return };
        let Some(symbol) = self.raw.get(&id).copied().filter(|c| c["type"] == "SYMBOL") else { return };
        if self.open.contains(&id) {
            return;
        }
        let in_set = guid_value_to_string(&symbol["parentIndex"]["guid"])
            .and_then(|parent| self.raw.get(&parent)).is_some_and(|parent| parent["isStateGroup"] == true);
        if self.opened > self.limit && !(outer.is_empty() && in_set) {
            self.closed += usize::from(self.children.contains_key(&id));
            return;
        }
        let scale = scale::of(node);
        let Some(master) = (self.read)(&id, symbol).map(|master| scale::enlarged(&master, scale)) else { return };
        node.component_key = master.component_key.clone().or(node.component_key.take().filter(|_| !in_set));
        node.variant_properties = master.variant_properties.clone();
        if change.get("cornerRadius").is_none() {
            node.corner_radius = master.corner_radius;
        }
        if change.get("cornerRadius").is_none() && change.get("rectangleCornerRadiiIndependent").is_none() {
            node.corner_radii = master.corner_radii;
        }
        if change.get("effects").is_none() {
            node.effects = master.effects.clone();
        }
        if change.get("frameMaskDisabled").is_none() {
            node.clips_content = master.clips_content;
        }
        if change.get("strokeWeight").is_none() {
            node.stroke_weight = master.stroke_weight;
        }
        let has_fill_style = change.get("styleIdForFill").is_some() || change.get("inheritFillStyleID").is_some()
            || change.get("inheritFillStyleIDForBackground").is_some();
        if !has_fill_style && master.fill_style.is_some() {
            node.fill_style = master.fill_style.clone();
            node.fills = master.fills.clone();
        } else if change.get("fillPaints").is_none() && node.fill_style.is_none() {
            node.fills = master.fills.clone();
        }
        let has_stroke_style = change.get("styleIdForStrokeFill").is_some() || change.get("inheritFillStyleIDForStroke").is_some();
        if !has_stroke_style && master.stroke_style.is_some() {
            node.stroke_style = master.stroke_style.clone();
            node.strokes = master.strokes.clone();
        } else if change.get("strokePaints").is_none() && node.stroke_style.is_none() {
            node.strokes = master.strokes.clone();
        }
        node.playback.complete(&master.playback);
        // Paints that came from the component bring the IDs of their variables.
        for (paints, inherited) in [("fills/", node.fills == master.fills), ("strokes/", node.strokes == master.strokes)] {
            for (field, id) in master.playback.variable_bindings.iter().filter(|(field, _)| inherited && field.starts_with(paints)) {
                node.playback.variable_bindings.entry(field.clone()).or_insert_with(|| id.clone());
            }
        }
        if change.get("stackMode").is_none() && get_braid_plugin_data(change, "gridContainer") != Some("true") {
            node.auto_layout = master.auto_layout.clone();
        }
        if node.vector_paths.is_empty() && !master.vector_paths.is_empty() {
            node.vector_paths = master.vector_paths.clone();
        }
        let own = edits_of(change);
        let outer = outer.iter().map(|(list, path, around)| (*list, path.clone(), around.map(|grows| grows * scale)));
        let edits: Vec<Around> = std::iter::once((&own, String::new(), [1., scale])).chain(outer).collect();
        let mut texts = HashMap::new();
        self.open.push(id.clone());
        node.children = self.layers(&id, &change["componentPropAssignments"], &edits, &mut texts);
        self.open.pop();
        if scale != 1. {
            node.children.iter_mut().for_each(|child| *child = scale::enlarged(child, scale));
        }
        let node = &mut **node;
        if let Some(link) = &mut node.instance_ref {
            link.component_key.clone_from(&node.component_key);
            link.component_name = Some(master.name.clone());
            link.set_name = crate::figma::parser::component_set_name(symbol, self.raw);
            link.overrides = texts;
        }
        let first = self.children.get(&id).filter(|list| list.len() == 1).and_then(|list| self.raw.get(&list[0].1));
        if first.is_some_and(|c| c["stackChildPrimaryGrow"].as_f64() == Some(1.))
            && centered_label(&FigNode::new(crate::figma::parser::Layer { children: node.children.clone(), ..master.into_inner() })).is_some()
        {
            if let Some(layout) = &node.auto_layout {
                let label = &mut node.children[0];
                label.x = layout.padding_left;
                label.width = (node.width - layout.padding_left - layout.padding_right).max(0.);
            }
        }
    }

    /// `given` has the values of the properties of the component, in the instance that is right around the layers.
    fn layers(&mut self, parent: &str, given: &Value, edits: &[Around], texts: &mut HashMap<String, Value>) -> Vec<FigNode> {
        let ids = self.children.get(parent).map(Vec::as_slice).unwrap_or_default();
        ids.iter().filter_map(|(_, id)| self.layer(id, given, edits, texts)).collect()
    }

    fn layer(&mut self, id: &str, given: &Value, edits: &[Around], texts: &mut HashMap<String, Value>) -> Option<FigNode> {
        let source = *self.raw.get(id)?;
        let key = guid_value_to_string(source.get("overrideKey").unwrap_or(&source["guid"]))?;
        let mut change = source.clone();
        if let Some(symbol) = props::fill(&mut change, given) {
            self.apply(&mut change, &json!({ "overriddenSymbolID": symbol }), 1.);
        }
        if change["textData"] != source["textData"] {
            texts.insert(source["name"].as_str().unwrap_or("Layer").into(), change["textData"]["characters"].clone());
        }
        let mut drawn = 1.;
        for (list, prefix, scale) in edits {
            for (edit, laid_out) in list.get(&format!("{prefix}{key}")).into_iter().flatten() {
                let scale = scale[usize::from(*laid_out)];
                self.apply(&mut change, edit, scale);
                if edit.get("fillGeometry").or(edit.get("strokeGeometry")).is_some() {
                    drawn = scale;
                }
                if let Some(text) = edit["textData"]["characters"].as_str() {
                    texts.insert(source["name"].as_str().unwrap_or("Layer").into(), json!(text));
                }
            }
        }
        // The outline of a plain shape in the component is of another size.
        if is_plain_shape(source) && change["fillGeometry"] == source["fillGeometry"] && outline_source(&change) != outline_source(source) {
            change.as_object_mut().and_then(|change| change.remove("fillGeometry"));
        }
        let mut node = (self.read)(id, &change)?;
        if drawn != 1. {
            scale::enlarge_paths(&mut node, 1. / drawn);
        }
        prototype::set_inherited(&mut node, true);
        for (i, (list, prefix, _)) in edits.iter().enumerate() {
            let component = node.interactions.clone();
            for (edit, _) in list.get(&format!("{prefix}{key}")).into_iter().flatten() {
                if prototype::changes_links(&component, edit) {
                    node.interactions = prototype::resolve(&component, edit);
                    // Only the instance on the page owns its changes. The others belong to a component.
                    let own = i + 1 == edits.len();
                    node.interactions.iter_mut().for_each(|link| link.inherited = !own);
                }
            }
        }
        if change["type"] == "INSTANCE" {
            let inner: Vec<_> = edits.iter().map(|(list, prefix, scale)| (*list, format!("{prefix}{key}/"), *scale)).collect();
            self.open_instance(&mut node, &change, &inner);
        } else {
            node.children = self.layers(id, given, edits, texts);
        }
        crate::figma::parser::sync_visible_texts(&mut node, source);
        self.opened += 1;
        let outermost = edits.last().map_or("", |(_, prefix, _)| prefix);
        let path = format!("{}/{outermost}{key}", self.root);
        node.id = (0..).map(|attempt| crate::figma::parser::instance_layer_id(&path, attempt))
            .find(|id| !self.raw.contains_key(id) && self.used.insert(id.clone()))?;
        Some(node)
    }

    /// `scale` is how much bigger the measures of the edit are than the ones of the component.
    fn apply(&self, change: &mut Value, edit: &Value, scale: f64) {
        // Another component brings its own look. The rest of the instance stays.
        let swapped = guid_value_to_string(&edit["overriddenSymbolID"]).and_then(|id| self.raw.get(&id));
        if let Some(symbol) = swapped.filter(|_| change["type"] == "INSTANCE") {
            // The instance takes these from its component when it opens, in its own scale.
            for key in ["fillPaints", "strokePaints", "styleIdForFill", "styleIdForStrokeFill",
                "inheritFillStyleID", "inheritFillStyleIDForBackground", "inheritFillStyleIDForStroke",
                "strokeWeight", "effects", "rectangleCornerRadiiIndependent", "frameMaskDisabled"].iter().chain(&CORNERS).chain(&STACK)
            {
                change.as_object_mut().unwrap().remove(*key);
            }
            for key in ["opacity", "blendMode"] {
                match symbol.get(key) {
                    Some(value) => change[key] = value.clone(),
                    None => {
                        change.as_object_mut().unwrap().remove(key);
                    }
                }
            }
            if change["symbolData"]["symbolID"] != edit["overriddenSymbolID"] {
                change["name"] = crate::figma::parser::component_set_name(symbol, self.raw).map_or_else(|| symbol["name"].clone(), Value::from);
            }
            change["symbolData"]["symbolID"] = edit["overriddenSymbolID"].clone();
        }
        for (key, value) in edit.as_object().into_iter().flatten() {
            let value = scale::saved_measure(key, value, &change[key], scale);
            let value = &*value;
            match key.as_str() {
                // Links are completed with the fields of the component by the caller.
                "guidPath" | "overriddenSymbolID" | "derivedTextData" => {}
                key if prototype::is_link_field(key) => {}
                "pluginData" => {
                    // The reader takes the first matching key. Keep the component's other keys
                    // available when the instance overrides only a control or a legacy grid.
                    let mut entries = value.as_array().cloned().unwrap_or_default();
                    if let Some(inherited) = change[key].as_array_mut() {
                        entries.append(inherited);
                    }
                    change[key] = Value::Array(entries);
                }
                "componentPropAssignments" => props::merge(&mut change[key], value.as_array().map_or(&[], Vec::as_slice)),
                "textData" if value["characters"].is_null() => {
                    for (field, value) in value.as_object().into_iter().flatten() {
                        change["textData"][field] = value.clone();
                    }
                }
                _ => change[key] = value.clone(),
            }
        }
    }
}

/// Bring the links of an instance into the overrides that the edited component breaks, even if nobody
/// edited the instance. The others stay as they are in the file.
fn update_links<'a>(change: &mut Value, instance: &'a FigNode, master: &'a FigNode, pairing: &Pairing<'a, '_>, schema: &KiwiSchema) {
    let own = prototype::adopt(&instance.interactions, &master.interactions);
    let mut layers = vec![(vec![(pairing.key)(master)], [master.interactions.clone(), own.clone()])];
    layers.extend(pairing.layers(master, instance).iter().map(|pair| (pair.path.clone(), pairing.links(pair))));
    let mut root_changed = false;
    for edit in change["symbolData"]["symbolOverrides"].as_array_mut().into_iter().flatten().filter(|edit| prototype::has_links(edit)) {
        let Some(at) = layers.iter().position(|(path, _)| edit["guidPath"]["guids"] == json!(path)) else { continue };
        let [inherited, links] = &layers[at].1;
        if !prototype::loses_component(edit, inherited) {
            continue;
        }
        let was = edit.clone();
        prototype::write_override(edit.as_object_mut().unwrap(), inherited, links, schema);
        root_changed |= at == 0 && *edit != was;
    }
    if root_changed {
        prototype::write_links(change.as_object_mut().unwrap(), &own, schema);
    }
}

pub(super) fn update_saved_instances(
    doc: &ParsedFigDocument,
    changes: &mut Vec<Value>,
    mutated: &HashSet<String>,
    archived: &HashSet<String>,
    schema: &KiwiSchema,
) {
    let masters = masters_of(doc);
    if masters.is_empty() {
        return;
    }
    let edited: HashSet<&str> = masters.iter().filter(|(id, master)| {
        let mut layers = Vec::new();
        walk(master, &mut layers);
        mutated.contains(**id) || layers.iter().any(|layer| mutated.contains(&layer.id))
    }).map(|(id, _)| *id).collect();
    let mut groups = Vec::new();
    for p in doc.pages.iter().chain(&doc.internal_sets) {
        sets(p, &mut groups);
    }
    let native: HashSet<String> = changes
        .iter()
        .filter(|c| c["type"] == "SYMBOL")
        .filter_map(|c| guid_value_to_string(&c["guid"]))
        .collect();
    let mut virtual_ids = HashSet::new();
    let paths: Ids = changes
        .iter()
        .filter_map(|c| {
            Some((
                guid_value_to_string(&c["guid"])?,
                c.get("overrideKey")?.clone(),
            ))
        })
        .collect();
    let properties: HashMap<String, Properties> = changes
        .iter()
        .filter_map(|c| Some((guid_value_to_string(&c["guid"])?, Properties::read(c)?)))
        .collect();
    let pairing = Pairing {
        nested: &|n| n.node_type == "INSTANCE",
        component: &|n| masters.get(symbol_of(n)?).copied(),
        key: &|n| paths.get(&n.id).cloned().unwrap_or_else(|| parse_guid_to_value(&n.id)),
        symbol: &|n| parse_guid_to_value(&n.id),
        properties: &|n| properties.get(&n.id),
        saving: true,
    };
    for c in changes.iter_mut().filter(|c| c["type"] == "INSTANCE" || c["type"] == "FRAME") {
        let Some(n) = guid_value_to_string(&c["guid"]).and_then(|id| find_node(doc, &id)) else {
            continue;
        };
        if n.node_type != "INSTANCE" || virtual_ids.contains(&n.id) {
            continue;
        }
        let local = n.instance_ref.as_ref().is_some_and(|link| link.source_doc_id.as_ref() == Some(&doc.id));
        let Some(master) = find_variant(n, &groups).map(|(_, master)| master)
            .or_else(|| masters.get(symbol_of(n).filter(|_| local)?).copied())
            .filter(|master| native.contains(&master.id))
        else {
            continue;
        };
        // New instances arrive as frames. They stay so when changes alone cannot describe them.
        if c["type"] == "FRAME" && (archived.contains(&n.id) || !follows_component(master, n, &masters)) {
            continue;
        }
        let mut children = Vec::new();
        walk(n, &mut children);
        if c["symbolData"]["symbolOverrides"].as_array().into_iter().flatten().any(prototype::has_links)
            && std::iter::once(master.id.as_str()).chain(children.iter().filter_map(|node| symbol_of(node)))
                .any(|id| edited.contains(id))
        {
            update_links(c, n, master, &pairing, schema);
        }
        if mutated.contains(&n.id)
            || !archived.contains(&n.id)
            || children.iter().any(|node| mutated.contains(&node.id))
        {
            bind(c, n, master, &pairing, &HashMap::new(), schema);
        }
        virtual_ids.extend(children.iter().map(|n| n.id.clone()));
    }
    changes
        .retain(|c| !guid_value_to_string(&c["guid"]).is_some_and(|id| virtual_ids.contains(&id)));
}

#[cfg(test)]
mod tests;
