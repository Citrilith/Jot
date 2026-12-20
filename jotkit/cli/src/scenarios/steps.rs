//! JD fixtures select the current view, never a generated event number or
//! action name. A disabled ancestor blocks activation just as in the runtime.
use super::{Model, Result};
use serde_json::{json, Value};

const SELECTORS: &[&str] = &["tag", "part", "id", "name", "text", "testid", "key"];
const OPS: &[&str] = &[
    "expect", "absent", "press", "edit", "focus", "blur", "submit",
];

pub(super) fn validate(steps: &[Value]) -> Result<()> {
    if steps.is_empty() || steps.len() > 256 {
        return Err("needs 1 to 256 steps.".into());
    }
    let mut assertions = 0;
    let mut saved = false;
    for (i, step) in steps.iter().enumerate() {
        let at = i + 1;
        let op = step["op"]
            .as_str()
            .ok_or_else(|| format!("step {at} needs an op."))?;
        let selector = OPS.contains(&op);
        let extra: &[&str] = match op {
            "expect" => {
                assertions += 1;
                &["disabled", "value"]
            }
            "absent" | "idle" => {
                assertions += 1;
                &[]
            }
            "press" | "submit" | "focus" | "blur" => &[],
            "edit" | "props" => &["value"],
            "session" => &["active"],
            "state" => {
                assertions += 1;
                &["name", "value"]
            }
            "save" => {
                saved = true;
                &[]
            }
            "restore" if saved => &[],
            "restore" => return Err(format!("step {at} needs an earlier save.").into()),
            "refresh" => &["resource"],
            "resolve" | "confirm" | "decline" | "reject" => &["resource", "method", "value"],
            "pending" => {
                assertions += 1;
                &["resource", "method", "effect", "args"]
            }
            _ => {
                return Err(
                    format!("step {at} uses an unknown operation. Run jot test --help.").into(),
                )
            }
        };
        if selector && !SELECTORS.iter().any(|k| step.get(*k).is_some()) {
            return Err(format!("step {at} needs a selector such as part or text.").into());
        }
        for (key, v) in step.as_object().unwrap() {
            let k = key.as_str();
            if k == "op" {
                continue;
            }
            if !(extra.contains(&k) || selector && SELECTORS.contains(&k)) {
                return Err(format!("step {at} has an unexpected field for {op}.").into());
            }
            let valid = match k {
                "disabled" | "active" => v.is_boolean(),
                "effect" => matches!(v.as_str(), Some("read" | "write")),
                "key" => v.is_i64() || v.is_u64() || v.as_str().is_some_and(|s| !s.is_empty()),
                "args" => v.is_array(),
                "value" if op == "props" => v.is_object(),
                "value" => true,
                _ => v.as_str().is_some_and(|s| !s.is_empty() || k == "text"),
            };
            if !valid {
                return Err(format!("step {at} has an invalid {k}.").into());
            }
        }
        for &key in extra {
            if !matches!(key, "disabled" | "method" | "args")
                && op != "expect"
                && step.get(key).is_none()
            {
                return Err(format!("step {at} needs {key}.").into());
            }
        }
    }
    if assertions == 0 {
        return Err("needs an assertion. Try an expect step.".into());
    }
    Ok(())
}

struct Hit<'a> {
    node: &'a Value,
    disabled: bool,
}

fn content(node: &Value, out: &mut String) {
    if let Some(items) = node["content"].as_array() {
        for item in items {
            if let Some(text) = item.as_str() {
                out.push_str(text)
            } else if item["tag"].is_string() {
                content(item, out)
            }
        }
    }
}

fn matches(step: &Value, node: &Value, key: &Value) -> bool {
    let a = &node["attrs"];
    for (name, value) in [
        ("tag", &node["tag"]),
        ("part", &a["part"]),
        ("id", &a["id"]),
        ("name", &a["name"]),
        ("key", key),
        ("testid", &node["data"]["testid"]),
    ] {
        if step.get(name).is_some_and(|wanted| wanted != value) {
            return false;
        }
    }
    if let Some(label) = step["text"].as_str() {
        let mut text = String::new();
        content(node, &mut text);
        if text != label {
            return false;
        }
    }
    true
}

fn search<'a>(node: &'a Value, step: &Value, key: &Value, disabled: bool, hits: &mut Vec<Hit<'a>>) {
    if hits.len() > 1 {
        return;
    }
    let attrs = &node["attrs"];
    let key = attrs.get("key").unwrap_or(key);
    let disabled = disabled || attrs["disabled"] == true;
    if node["tag"].is_string() && matches(step, node, key) {
        hits.push(Hit { node, disabled })
    }
    for group in ["content", "children"] {
        if let Some(children) = node[group].as_array() {
            for child in children.iter().filter(|n| n.is_object()) {
                search(child, step, key, disabled, hits)
            }
        }
    }
}

fn control(frame: &Value, step: &Value, op: &str) -> Result<Option<Value>> {
    let mut hits = vec![];
    search(&frame["view"], step, &Value::Null, false, &mut hits);
    if op == "absent" {
        if !hits.is_empty() {
            return Err("Expected this element to be absent.".into());
        }
        return Ok(None);
    }
    let hit = match hits.as_slice() {
        [] => {
            // Explain a failed assertion without printing the actual display
            // text or guessing which control should receive an interaction.
            if op == "expect"
                && step.get("text").is_some()
                && SELECTORS
                    .iter()
                    .any(|&k| k != "text" && step.get(k).is_some())
            {
                let mut selector = step.clone();
                selector.as_object_mut().unwrap().remove("text");
                search(&frame["view"], &selector, &Value::Null, false, &mut hits);
                if hits.len() == 1 {
                    return Err("One element matched the other selectors, but its displayed text differs. Check the text expected at this step.".into());
                }
            }
            return Err(
                "No matching element in this frame. Check its text, part or row key.".into(),
            );
        }
        [hit] => hit,
        _ => return Err("Several elements matched. Add a distinct part or row key.".into()),
    };
    if op == "expect" {
        if step
            .get("value")
            .is_some_and(|value| hit.node["attrs"].get("value") != Some(value))
        {
            return Err("The rendered value is missing or differs.".into());
        }
        if step["disabled"]
            .as_bool()
            .is_some_and(|v| v != hit.disabled)
        {
            return Err("The disabled state differs.".into());
        }
        return Ok(None);
    }
    if hit.disabled {
        return Err("This control is disabled.".into());
    }
    let mut message = json!({"op":op,"revision":frame["revision"]});
    let (token, value) = match op {
        "press" => ("event", &hit.node["on"]["press"]["event"]),
        "submit" => ("form", &hit.node["form"]),
        _ => ("field", &hit.node["field"]),
    };
    message[token] = json!(value
        .as_u64()
        .ok_or("This element does not support the requested interaction.")?);
    if op == "edit" {
        message["value"] = step["value"].clone()
    }
    Ok(Some(message))
}

fn service<'a>(frame: &'a Value, step: &Value, writes: bool) -> Result<&'a Value> {
    let slots = &frame[if writes { "writes" } else { "reads" }];
    let mut pending = slots.as_array().into_iter().flatten().filter(|item| {
        item["resource"] == step["resource"]
            && step.get("method").is_none_or(|m| *m == item["method"])
    });
    let first = pending
        .next()
        .ok_or("No matching service request in this frame.")?;
    if pending.next().is_some() {
        return Err("Several service requests matched. Specify the method.".into());
    }
    Ok(first)
}

fn valid_frame(frame: &Value) -> Result<()> {
    if frame["view"]["jotl"] != "0.6" || !frame["revision"].is_u64() {
        return Err("Expected a Jot 0.6 model frame.".into());
    }
    Ok(())
}

pub(super) async fn perform(
    model: &mut Model,
    frame: &mut Value,
    saved: &mut Option<Value>,
    step: &Value,
) -> Result<()> {
    valid_frame(frame)?;
    let op = step["op"].as_str().unwrap();
    let revision = &frame["revision"];
    let request = match op {
        "idle" => {
            if ["reads", "writes"]
                .iter()
                .any(|k| frame[*k].as_array().is_some_and(|items| !items.is_empty()))
            {
                return Err("Unexpected pending service work.".into());
            }
            return Ok(());
        }
        "save" | "state" => {
            let reply = model.request(json!({"op":"save"})).await?;
            if !reply["saved"]["model"].is_object() {
                return Err("Expected a model snapshot.".into());
            }
            if op == "state" {
                if reply["saved"]["model"].get(step["name"].as_str().unwrap())
                    != Some(&step["value"])
                {
                    return Err(
                        "The saved state field is missing or differs from its expected value."
                            .into(),
                    );
                }
            } else {
                *saved = Some(reply["saved"].clone())
            }
            return Ok(());
        }
        "restore" => json!({"op":op,"saved":saved.as_ref().ok_or("Save before restoring.")?}),
        "props" => json!({"op":op,"revision":revision,"values":step["value"]}),
        "session" => json!({"op":op,"revision":revision,"active":step["active"]}),
        "refresh" => json!({"op":op,"revision":revision,"resource":step["resource"]}),
        "pending" => {
            let request = service(frame, step, step["effect"] == "write")?;
            if step
                .get("args")
                .is_some_and(|args| request.get("args") != Some(args))
            {
                return Err("The service arguments differ.".into());
            }
            return Ok(());
        }
        "resolve" | "reject" | "confirm" | "decline" => {
            let pending = service(frame, step, matches!(op, "confirm" | "decline"))?;
            let key = if matches!(op, "reject" | "decline") {
                "error"
            } else {
                "value"
            };
            json!({"op":op,"request":pending["request"],(key):step["value"]})
        }
        _ => match control(frame, step, op)? {
            None => return Ok(()),
            Some(request) => request,
        },
    };
    *frame = model.request(request).await?;
    valid_frame(frame)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_mismatch_explains_an_identified_row_without_disclosing_values_or_retargeting() {
        let frame = json!({"view":{"children":[
            {"tag":"button","attrs":{"part":"choice","key":2},"content":["private output"],"on":{"press":{"event":1}}},
            {"tag":"button","attrs":{"part":"choice","key":3},"content":["secret"]}
        ]}});
        let mut step = json!({"part":"choice","key":2,"text":"sensitive input"});
        let msg = control(&frame, &step, "expect").unwrap_err().to_string();
        assert!(msg.contains("displayed text differs"));
        assert!(!msg.contains("private") && !msg.contains("sensitive"));
        assert!(control(&frame, &step, "press").is_err());
        step.as_object_mut().unwrap().remove("key");
        assert!(!control(&frame, &step, "expect")
            .unwrap_err()
            .to_string()
            .contains("displayed text differs"));
    }

    #[test]
    fn uses_live_handles_and_typed_row_keys_instead_of_guessing_among_duplicate_labels() {
        let row = |key, event| {
            json!({"tag":"flex","attrs":{"key":key},"children":[{"tag":"button","attrs":{"part":"play"},
            "content":["Play"],"on":{"press":{"event":event,"action":"not-a-selector"}}}]})
        };
        let mut frame =
            json!({"revision":9,"view":{"children":[row(json!(2),99),row(json!("2"),77)]}});
        let button = json!({"op":"press","text":"Play","key":2});
        assert!(control(&frame, &json!({"text":"Play"}), "press").is_err());
        assert!(control(&frame, &json!({"text":"unknown"}), "press").is_err());
        assert_eq!(
            control(&frame, &button, "press").unwrap(),
            Some(json!({"op":"press","event":99,"revision":9}))
        );
        assert_eq!(
            control(&frame, &json!({"part":"play","key":"2"}), "press")
                .unwrap()
                .unwrap()["event"],
            77
        );
        frame["view"]["children"][0]["attrs"]["disabled"] = json!(true);
        assert!(control(&frame, &button, "press").is_err());
        assert!(control(
            &frame,
            &json!({"key":2,"part":"play","disabled":true}),
            "expect"
        )
        .is_ok());
    }

    #[test]
    fn rejects_programs_without_a_real_check_and_unknown_or_untyped_fields() {
        let expected = json!({"op":"expect","text":"Undo"});
        assert!(validate(&[expected.clone(), json!({"op":"idle"})]).is_ok());
        for bad in [
            json!({"op":"expect"}),
            json!({"op":"press","action":"undo"}),
            json!({"op":"edit","name":"draft"}),
            json!({"op":"expect","tag":"heading","key":false}),
            json!({"op":"restore"}),
            json!({"op":"exec","cmd":"ignored"}),
            json!({"op":"resolve","resource":"feed"}),
            json!({"op":"pending","resource":"me","effect":"erase"}),
        ] {
            assert!(validate(&[bad, expected.clone()]).is_err());
        }
        assert!(validate(&[json!({"op":"press","part":"undo"})]).is_err());
        assert!(validate(&vec![expected; 257]).is_err());
    }

    #[test]
    fn checks_for_a_unique_outstanding_operation_and_requires_exact_field_values() {
        let frame = json!({"reads":[{"resource":"store.items","method":"first"},{"resource":"store.items","method":"second"}],
            "view":{"children":[{"tag":"field","attrs":{"name":"edit","value":"unchanged"},"field":2}]}});
        let step = json!({"resource":"store.items"});
        assert!(service(&frame, &step, false).is_err());
        assert!(service(&frame, &step, true).is_err());
        assert_eq!(
            service(
                &frame,
                &json!({"resource":"store.items","method":"second"}),
                false
            )
            .unwrap()["method"],
            "second"
        );
        let value = json!({"name":"edit","value":"typed text"});
        assert!(!control(&frame, &value, "expect")
            .unwrap_err()
            .to_string()
            .contains("typed text"));
        assert_eq!(
            control(&frame, &value, "edit").unwrap().unwrap()["field"],
            2
        );
        assert!(control(&frame, &json!({"text":"missing"}), "absent").is_ok());
    }
}
