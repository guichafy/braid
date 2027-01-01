//! Component properties. In the file, an instance has only the value it gives to each property, and a layer of
//! the component has only the property that it follows.
use super::parser::{follows_variable, guid_to_string};
use serde_json::{json, Value};

/// The fields of a layer that follow a property, with the property. Files from before the variables of
/// properties only have `componentPropRefs`.
pub(super) fn followed(layer: &Value) -> Vec<(&str, &Value)> {
    let bound = layer["parameterConsumptionMap"]["entries"].as_array().into_iter().flatten()
        .map(|entry| (&entry["variableField"], &entry["variableData"]["value"]["propRefValue"]["defId"]));
    let older = layer["componentPropRefs"].as_array().into_iter().flatten().filter(|entry| entry["isDeleted"] != true)
        .map(|entry| (&entry["componentPropNodeField"], &entry["defID"]));
    let mut out: Vec<(&str, &Value)> = Vec::new();
    for (field, property) in bound.chain(older) {
        if let Some(field) = field.as_str().filter(|field| property.is_object() && !out.iter().any(|(known, _)| known == field)) {
            out.push((field, property));
        }
    }
    out
}

/// What the file says about properties in a layer of a component.
pub(super) struct Properties {
    /// The fields of the layer that follow a property of the component around it.
    pub followed: Vec<(String, Value)>,
    /// The values that the layer gives as an instance, each list with the path that leads to who takes them.
    given: Vec<(Value, Value)>,
}

impl Properties {
    pub(super) fn read(layer: &Value) -> Option<Self> {
        let followed: Vec<_> = followed(layer).into_iter().map(|(field, property)| (field.to_owned(), property.clone())).collect();
        let own = [(json!([]), &layer["componentPropAssignments"])];
        let inside = layer["symbolData"]["symbolOverrides"].as_array().into_iter().flatten()
            .map(|edit| (edit["guidPath"]["guids"].clone(), &edit["componentPropAssignments"]));
        let given: Vec<_> = own.into_iter().chain(inside).filter(|(_, list)| list.is_array()).map(|(path, list)| (path, list.clone())).collect();
        (!followed.is_empty() || !given.is_empty()).then_some(Self { followed, given })
    }

    fn item(&self, path: &[Value], property: &Value) -> Option<&Value> {
        given(&self.given.iter().find(|(to, _)| to.as_array().is_some_and(|to| to == path))?.1, property)
    }
}

/// The instance that has the value of a property, and the property there. A nested instance can pass on a property of
/// the component that it is in. `around` is the path of the instance that the property belongs to, `own` tells what the
/// saved instance gives to the one in a path, and `layer` finds what the file says of the instance in a path.
pub(super) fn holder<'a>(
    around: &[Value], property: &'a Value, own: &dyn Fn(&[Value]) -> &'a Value, layer: &dyn Fn(&[Value]) -> Option<&'a Properties>,
) -> (Vec<Value>, &'a Value) {
    let (mut path, mut property) = (around.to_vec(), property);
    while !path.is_empty() && given(own(&path), property).is_none() {
        // The farthest instance has the last word.
        let item = (1..=path.len()).find_map(|at| Some((at, layer(&path[..at])?.item(&path[at..], property)?)));
        match item.filter(|(at, _)| *at == path.len()).and_then(|(_, item)| passed_on(item)) {
            Some(outer) => property = outer,
            None => break,
        }
        path.pop();
    }
    (path, property)
}

/// The property of the component around a nested instance that this value comes from.
fn passed_on(item: &Value) -> Option<&Value> {
    Some(&item["varValue"]["value"]["propRefValue"]["defId"]).filter(|property| property.is_object())
}

/// The properties of a nested instance that take the value of one of the component around it, by ID.
pub(super) fn passed(layer: &Value) -> impl Iterator<Item = (String, String)> + '_ {
    layer["componentPropAssignments"].as_array().into_iter().flatten().filter_map(|item| {
        let outer = item.get(PASSED).or_else(|| passed_on(item))?;
        Some((guid_to_string(&item["defID"])?, guid_to_string(outer)?))
    })
}

/// Where `fill` leaves the property that a value came from. It never reaches the file.
const PASSED: &str = "braidPassedOn";

fn position(given: &[Value], property: &Value) -> Option<usize> {
    let property = guid_to_string(property)?;
    given.iter().position(|item| guid_to_string(&item["defID"]).as_ref() == Some(&property))
}

/// What a saved value says for a field of a layer.
pub(super) fn value_for(field: &str, value: &Value) -> Option<Value> {
    match field {
        "TEXT_DATA" => text_of(value).map(|words| json!(words)),
        "VISIBLE" => Some(value["boolValue"].clone()).filter(Value::is_boolean),
        _ => Some(value["guidValue"].clone()).filter(Value::is_object),
    }
}

pub(super) fn text_of(value: &Value) -> Option<&str> {
    value["textValue"].as_str().or(value["textValue"]["characters"].as_str())
}

/// Give a layer of the component the values that the instance around it has. Returns the component that takes
/// the place of a nested instance.
pub(super) fn fill(layer: &mut Value, given: &Value) -> Option<Value> {
    let given = given.as_array()?;
    let mut swapped = None;
    let followed: Vec<(String, usize)> = followed(layer).into_iter()
        .filter_map(|(field, property)| Some((field.to_owned(), position(given, property)?))).collect();
    for (field, at) in followed {
        let item = &given[at];
        match field.as_str() {
            "TEXT_DATA" => {
                if let Some(words) = text_of(&item["value"]).filter(|words| layer["textData"]["characters"] != *words) {
                    layer["textData"] = json!({ "characters": words });
                }
            }
            "VISIBLE" if item["value"]["boolValue"].is_boolean() => layer["visible"] = item["value"]["boolValue"].clone(),
            "OVERRIDDEN_SYMBOL_ID" if item["value"]["guidValue"].is_object() => swapped = Some(item["value"]["guidValue"].clone()),
            _ => continue,
        }
        if follows_variable(&item["varValue"]) {
            if let Some(entries) = layer["parameterConsumptionMap"]["entries"].as_array_mut() {
                entries.push(json!({ "variableField": field, "variableData": item["varValue"] }));
            }
        }
    }
    for item in layer["componentPropAssignments"].as_array_mut().into_iter().flatten() {
        let Some(outer) = passed_on(item).cloned() else { continue };
        if let Some(at) = position(given, &outer) {
            item["value"] = given[at]["value"].clone();
            item["varValue"] = given[at]["varValue"].clone();
            item[PASSED] = outer;
        }
    }
    swapped
}

/// The value of a property in a list of them, with the variable or the property that it follows.
pub(super) fn given<'a>(list: &'a Value, property: &Value) -> Option<&'a Value> {
    let list = list.as_array()?;
    Some(&list[position(list, property)?])
}

/// Change only the properties that `edits` has.
pub(super) fn merge(given: &mut Value, edits: &[Value]) {
    if !given.is_array() {
        *given = json!([]);
    }
    let given = given.as_array_mut().unwrap();
    for edit in edits {
        match position(given, &edit["defID"]) {
            Some(at) => given[at] = edit.clone(),
            None => given.push(edit.clone()),
        }
    }
}

/// The value that an instance gives to a property, as Figma saves it.
pub(super) fn assignment(property: &Value, field: &str, value: Value) -> Value {
    let (kind, saved, variable) = match field {
        "TEXT_DATA" => ("TEXT_DATA", json!({ "textValue": { "characters": value } }), json!({ "textDataValue": { "characters": value } })),
        "VISIBLE" => ("BOOLEAN", json!({ "boolValue": value }), json!({ "boolValue": value })),
        _ => ("SYMBOL_ID", json!({ "guidValue": value }), json!({ "symbolIdValue": { "guid": value } })),
    };
    json!({ "defID": property, "value": saved, "varValue": { "dataType": kind, "resolvedDataType": kind, "value": variable } })
}
