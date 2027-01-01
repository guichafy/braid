//! The scale tool of Figma saves how much an instance grows, and its layers and overrides stay in the
//! measures of the component. The editor has every layer as it is on the screen. `src/lib/scale.ts` does
//! the same while a prototype plays.
use super::{
    compat::{get_braid_plugin_data, set_braid_plugin_data},
    grid::{Grid, Kind},
    parser::{scaled_line_height, FigNode, Layer, ParsedFigDocument},
};
use serde_json::{json, Value};
use std::{borrow::Cow, cell::RefCell};

/// How much an instance enlarges what comes from its component.
pub(crate) fn of(node: &FigNode) -> f64 {
    node.instance_ref.as_ref().filter(|_| node.node_type == "INSTANCE").and_then(|link| link.scale_factor).unwrap_or(1.0)
}

/// The instances inside a layer that is not an instance anymore have to enlarge what it did.
pub(crate) fn pass_on(node: &mut FigNode, scale: f64) {
    for child in &mut node.children {
        let own = of(child);
        let nested = child.node_type == "INSTANCE";
        match child.instance_ref.as_mut().filter(|_| nested) {
            Some(link) => link.scale_factor = Some(own * scale),
            None => pass_on(child, scale),
        }
    }
}

/// How much a layer is enlarged by the instances around it and by itself.
pub(crate) fn at(doc: &ParsedFigDocument, id: &str) -> f64 {
    fn find(node: &FigNode, id: &str, around: f64) -> Option<f64> {
        let scale = around * of(node);
        if node.id == id { Some(scale) } else { node.children.iter().find_map(|child| find(child, id, scale)) }
    }
    doc.pages.iter().find_map(|page| find(page, id, 1.0)).unwrap_or(1.0)
}

/// A layer of a component and the ones inside it, as an instance with this scale shows them.
pub(crate) fn enlarged(node: &FigNode, scale: f64) -> FigNode {
    let mut node = node.clone();
    if scale != 1.0 {
        enlarge(&mut node, scale);
    }
    node
}

fn enlarge(node: &mut FigNode, scale: f64) {
    let node = &mut **node;
    // The points of the network stay in the size it was drawn with.
    if let Some(network) = &mut node.vector_network {
        network.drawn_size.get_or_insert([node.width, node.height]);
    }
    measure(node, &|value| value * scale);
    enlarge_paths(node, scale);
    node.children.iter_mut().for_each(|child| enlarge(child, scale));
}

/// Paths read from a file only have commands followed by points.
pub(crate) fn enlarge_paths(node: &mut Layer, scale: f64) {
    for path in &mut node.vector_paths {
        path.data = path.data.split_whitespace()
            .map(|token| token.parse::<f64>().map_or_else(|_| token.to_owned(), |number| format!("{}", (number * scale * 1e3).round() / 1e3)))
            .collect::<Vec<_>>().join(" ");
    }
}

/// Whether only the rounding tells a measure apart from this one.
pub(super) fn rounds_to(value: f64, same: f64) -> bool {
    (same - value).abs() <= 1e-6 * same.abs().max(1.0)
}

/// A field of an override in the measures of the component of its layer, when the instances in between enlarge the layer.
/// A number that only the rounding tells apart from the one in `was` is the same, so that the layer still follows it.
pub(super) fn saved_measure<'a>(key: &str, value: &'a Value, was: &Value, scale: f64) -> Cow<'a, Value> {
    const NUMBERS: [&str; 28] = [
        "x", "y", "m02", "m12", "radius", "spread", "fontSize", "paragraphSpacing", "paragraphIndent", "dashPattern", "strokeWeight",
        "borderTopWeight", "borderRightWeight", "borderBottomWeight", "borderLeftWeight", "cornerRadius", "rectangleTopLeftCornerRadius",
        "rectangleTopRightCornerRadius", "rectangleBottomLeftCornerRadius", "rectangleBottomRightCornerRadius",
        "gridColumnGap", "gridRowGap", "stackCounterSpacing", "stackSpacing", "stackHorizontalPadding", "stackVerticalPadding", "stackPaddingRight", "stackPaddingBottom",
    ];
    const AROUND: [&str; 14] = ["size", "transform", "minSize", "maxSize", "value", "effects", "offset", "textData", "styleOverrideTable", "dashPattern",
        "gridColumnsSizing", "gridRowsSizing", "entries", "trackSize"];
    fn divide(key: &str, value: &mut Value, was: &Value, scale: f64) {
        match value {
            Value::Number(number) if NUMBERS.contains(&key) => {
                let number = number.as_f64().unwrap() / scale;
                *value = json!(was.as_f64().filter(|was| rounds_to(number, *was)).unwrap_or(number));
            }
            Value::Array(items) if AROUND.contains(&key) => items.iter_mut().enumerate().for_each(|(i, item)| divide(key, item, &was[i], scale)),
            Value::Object(fields) if matches!(key, "lineHeight" | "letterSpacing" | "minSizing" | "maxSizing") => {
                let in_pixels = fields.get("units").is_some_and(|unit| unit == "PIXELS") || fields.get("type").is_some_and(|kind| kind == "FIXED");
                if let Some(value) = fields.get_mut("value").filter(|_| in_pixels) {
                    divide("x", value, &was["value"], scale);
                }
            }
            Value::Object(fields) if AROUND.contains(&key) => fields.iter_mut().for_each(|(field, item)| divide(field, item, &was[field.as_str()], scale)),
            _ => {}
        }
    }
    if scale == 1.0 {
        return Cow::Borrowed(value);
    }
    if key == "pluginData" {
        // A file from before the grid of Figma has it as text.
        let mut saved = json!({ key: value });
        let Some(mut grid) = get_braid_plugin_data(&saved, "grid").and_then(|grid| serde_json::from_str(grid).ok()) else { return Cow::Borrowed(value) };
        measure_grid(&mut grid, &|value| (value / scale * 1e6).round() / 1e6);
        set_braid_plugin_data(saved.as_object_mut().unwrap(), "grid", &json!(grid).to_string());
        return Cow::Owned(saved[key].take());
    }
    let mut value = value.clone();
    divide(key, &mut value, was, scale);
    Cow::Owned(value)
}

/// The layer, without the ones inside it, in the measures that an override has, which are the ones of the
/// component around it. A measure that only the rounding tells apart from one in `like` is the same.
pub(super) fn in_component(node: &FigNode, scale: f64, like: &[&FigNode]) -> FigNode {
    let mut node = node.clone();
    if scale == 1.0 {
        return node;
    }
    let known = RefCell::new(Vec::new());
    for layer in like {
        let note = |value| { known.borrow_mut().push(value); value };
        measure(&mut (*layer).clone(), &note);
    }
    let known = known.into_inner();
    let divide = |value: f64| {
        let exact = value / scale;
        known.iter().copied().find(|same| rounds_to(exact, *same)).unwrap_or((exact * 1e6).round() / 1e6)
    };
    measure(&mut node, &divide);
    node
}

fn measure_grid(grid: &mut Grid, look: &dyn Fn(f64) -> f64) {
    let tracks = grid.columns.iter_mut().chain(&mut grid.rows).filter(|track| track.kind == Kind::Fixed).map(|track| &mut track.value);
    tracks.chain([&mut grid.column_gap, &mut grid.row_gap]).for_each(|value| *value = look(*value));
}

fn measure(node: &mut Layer, look: &dyn Fn(f64) -> f64) {
    let change = |values: &mut [&mut f64]| values.iter_mut().for_each(|value| **value = look(**value));
    change(&mut [&mut node.x, &mut node.y, &mut node.width, &mut node.height, &mut node.corner_radius, &mut node.stroke_weight]);
    node.corner_radii.iter_mut().flatten().for_each(|value| *value = look(*value));
    for effect in &mut node.effects {
        change(&mut [&mut effect.radius, &mut effect.offset_x, &mut effect.offset_y, &mut effect.spread]);
    }
    if let Some(flow) = &mut node.auto_layout {
        change(&mut [&mut flow.spacing, &mut flow.padding_top, &mut flow.padding_right, &mut flow.padding_bottom, &mut flow.padding_left]);
    }
    if let Some(grid) = node.grid.as_deref_mut() {
        measure_grid(grid, look);
    }
    if let Some(text) = &mut node.text {
        change(&mut [&mut text.font_size]);
        text.styled_segments.iter_mut().filter_map(|part| part.font_size.as_mut()).for_each(|value| *value = look(*value));
        for (ratio, pixels) in [(text.line_height_ratio, &mut text.line_height), (text.letter_spacing_ratio, &mut text.letter_spacing)] {
            *pixels = ratio.map(|ratio| scaled_line_height(ratio, text.font_size)).or(pixels.map(look));
        }
    }
}
