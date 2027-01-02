//! A question that the agent asks during a request, as a form (`elicitation/create`).
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::error::{AppError, AppResult};

const MAX_FIELDS: usize = 32;
const MAX_OPTIONS: usize = 128;
const MAX_TEXT: usize = 4_096;
const MAX_ANSWER: usize = 16 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Text,
    Number,
    Integer,
    Boolean,
    /// One of the options.
    One,
    /// Any of the options.
    Many,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Choice {
    /// What goes back to the agent, exactly as it came.
    pub value: String,
    pub title: String,
    pub description: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Field {
    pub key: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub kind: Kind,
    pub options: Vec<Choice>,
    pub required: bool,
    /// A text that goes with the answer to the field before it, or takes its place.
    pub note: bool,
    /// The person must not see it while typing.
    pub secret: bool,
}

pub(super) fn text(value: &Value) -> Option<String> {
    let text = value.as_str()?.trim();
    (!text.is_empty()).then(|| text.chars().take(MAX_TEXT).collect())
}

fn choices(schema: &Value) -> Option<Vec<Choice>> {
    let titled = ["oneOf", "anyOf"].iter().find_map(|key| schema[*key].as_array());
    let list: Vec<Choice> = match (titled, schema["enum"].as_array()) {
        (Some(options), _) => options
            .iter()
            .map(|option| {
                let value = option["const"].as_str()?.to_owned();
                let title = text(&option["title"]).unwrap_or_else(|| value.clone());
                Some(Choice { value, title, description: text(&option["description"]) })
            })
            .collect::<Option<_>>()?,
        (None, Some(values)) => values
            .iter()
            .enumerate()
            .map(|(at, value)| {
                let value = value.as_str()?.to_owned();
                let title = text(&schema["enumNames"][at]).unwrap_or_else(|| value.clone());
                Some(Choice { value, title, description: None })
            })
            .collect::<Option<_>>()?,
        (None, None) => return None,
    };
    (1..=MAX_OPTIONS).contains(&list.len()).then_some(list)
}

/// `None` for a form that Braid cannot show whole.
pub(super) fn fields(params: &Value) -> Option<Vec<Field>> {
    if params["mode"].as_str().is_some_and(|mode| mode != "form") {
        return None;
    }
    let schema = &params["requestedSchema"];
    let properties = schema["properties"].as_object()?;
    if properties.len() > MAX_FIELDS {
        return None;
    }
    let required = |key: &str| schema["required"].as_array().is_some_and(|keys| keys.iter().any(|it| it == key));
    properties
        .iter()
        .map(|(key, field)| {
            let (kind, options) = match field["type"].as_str()? {
                "array" => (Kind::Many, choices(&field["items"])?),
                "boolean" => (Kind::Boolean, Vec::new()),
                "number" => (Kind::Number, Vec::new()),
                "integer" => (Kind::Integer, Vec::new()),
                "string" => match choices(field) {
                    Some(options) => (Kind::One, options),
                    // Without it the person would type what the agent does not take.
                    None if ["oneOf", "anyOf", "enum"].iter().any(|key| !field[*key].is_null()) => return None,
                    None => (Kind::Text, Vec::new()),
                },
                _ => return None,
            };
            let meta = &field["_meta"]["codex"];
            // Claude Code only tells it in the name of the field, and Codex in its data.
            let note = meta["role"] == "user_note"
                || key.strip_suffix("_custom").is_some_and(|it| properties.contains_key(it));
            Some(Field {
                key: key.clone(),
                title: text(&field["title"]),
                description: text(&field["description"]),
                kind,
                options,
                required: required(key),
                note,
                secret: meta["isSecret"] == true,
            })
        })
        .collect()
}

/// What the agent gets. Without an answer, the person skipped the question.
pub(super) fn response(fields: &[Field], answer: Option<Map<String, Value>>) -> AppResult<Value> {
    let Some(answer) = answer else {
        return Ok(json!({"action": "decline"}));
    };
    let invalid = || AppError::InvalidInput("Esta resposta não serve para a pergunta do agente.".into());
    for (key, value) in &answer {
        let field = fields.iter().find(|field| field.key == *key).ok_or_else(invalid)?;
        let offered = |value: &Value| field.options.iter().any(|option| value == option.value.as_str());
        let fits = match field.kind {
            Kind::Text => value.as_str().is_some_and(|text| text.len() <= MAX_ANSWER),
            Kind::Number => value.is_number(),
            Kind::Integer => value.is_i64() || value.is_u64(),
            Kind::Boolean => value.is_boolean(),
            Kind::One => offered(value),
            Kind::Many => value.as_array().is_some_and(|values| values.iter().all(offered)),
        };
        if !fits {
            return Err(invalid());
        }
    }
    if fields.iter().any(|field| field.required && !answer.contains_key(&field.key)) {
        return Err(AppError::InvalidInput("Responda a todas as perguntas obrigatórias.".into()));
    }
    Ok(json!({"action": "accept", "content": answer}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn form(properties: Value) -> Value {
        json!({"mode": "form", "requestedSchema": {"type": "object", "properties": properties, "required": ["size"]}})
    }

    #[test]
    fn each_type_of_field_only_takes_its_own_answer() {
        let options = json!([{"const": "a", "title": "A"}, {"const": "b"}]);
        let fields = fields(&form(json!({
            "one": {"type": "string", "oneOf": options},
            "one_custom": {"type": "string", "title": "Other"},
            "old": {"type": "string", "enum": ["x", "y"], "enumNames": ["X"]},
            "many": {"type": "array", "items": {"anyOf": options}},
            "size": {"type": "integer"},
            "ratio": {"type": "number"},
            "ok": {"type": "boolean"},
            "code": {"type": "string", "_meta": {"codex": {"isSecret": true}}},
            "code_note": {"type": "string", "_meta": {"codex": {"role": "user_note"}}},
        })))
        .unwrap();
        let of = |key: &str| fields.iter().find(|field| field.key == key).unwrap();
        assert_eq!(of("one").options[1].title, "b");
        assert_eq!(of("old").options.iter().map(|it| it.title.as_str()).collect::<Vec<_>>(), ["X", "y"]);
        assert!(of("one_custom").note && of("code_note").note && !of("code").note);
        assert!(of("code").secret && of("size").required && !of("one").required);
        let answer = |value: Value| response(&fields, value.as_object().cloned());
        let whole = json!({"one": "a", "one_custom": "c", "many": ["a", "b"], "size": 2, "ratio": 0.5, "ok": false});
        assert_eq!(answer(whole.clone()).unwrap(), json!({"action": "accept", "content": whole}));
        for wrong in [
            json!({"size": 1, "one": "c"}),
            json!({"size": 1, "many": ["a", "c"]}),
            json!({"size": 1, "many": "a"}),
            json!({"size": 1.5}),
            json!({"size": "1"}),
            json!({"size": 1, "ok": "true"}),
            json!({"size": 1, "one_custom": "x".repeat(MAX_ANSWER + 1)}),
            json!({"size": 1, "another": "a"}),
            json!({"one": "a"}),
        ] {
            assert!(answer(wrong.clone()).is_err(), "{wrong}");
        }
    }

    #[test]
    fn a_form_that_cannot_be_shown_whole_is_refused() {
        for properties in [
            json!({"a": {"type": "object"}}),
            json!({"a": {"type": "string", "oneOf": []}}),
            json!({"a": {"type": "string", "oneOf": [{"const": 1}]}}),
            json!({"a": {"type": "array", "items": {"type": "string"}}}),
            json!({"a": {"title": "No type"}}),
        ] {
            assert!(fields(&form(properties.clone())).is_none(), "{properties}");
        }
        assert!(fields(&json!({"mode": "url", "url": "https://example.com"})).is_none());
        assert!(fields(&form(json!({}))).unwrap().is_empty());
    }
}
