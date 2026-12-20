//! Native controls participate in the form before startup. The browser owns
//! live values, Rust owns the defaults and typed validation.
use super::{attr, escaped, Ids, Result};
use serde_json::Value;
use std::fmt::Write;

fn option(entry: &Value) -> Result<(&Value, &str)> {
    if let Some(label) = entry.as_str() {
        return Ok((entry, label));
    }
    Ok((
        &entry["value"],
        entry["label"].as_str().ok_or("Missing option label.")?,
    ))
}

pub(super) fn render(out: &mut String, node: &Value, disabled: bool, ids: &Ids<'_>) -> Result<()> {
    let a = &node["attrs"];
    let kind = a["type"].as_str().unwrap_or("text");
    let number = node["field"].as_u64().ok_or("Missing field handle.")?;
    let id = match ids.field_scope {
        Some(scope) => format!("jot-initial-{scope}-{number}"),
        None => format!("jot-initial-{number}"),
    };
    for suffix in ["", "-label", "-help", "-error"] {
        if ids.counts.contains_key(format!("{id}{suffix}").as_str()) {
            return Err("A page ID conflicts with a generated form control. Change the ID or use --field-scope.".into());
        }
    }
    let label = escaped(
        a["label"]
            .as_str()
            .or_else(|| a["name"].as_str())
            .unwrap_or(""),
    )?;
    let help = escaped(a["help"].as_str().unwrap_or(""))?;
    let mut description = String::new();
    let mut descriptions = Vec::new();
    if let Some(names) = super::references(&node["aria"]["describedby"], &ids.counts) {
        descriptions.push(names);
    }
    if !help.is_empty() {
        descriptions.push(format!("{id}-help"));
    }
    if !descriptions.is_empty() {
        write!(
            description,
            " aria-describedby=\"{}\"",
            escaped(&descriptions.join(" "))?
        )?;
    }
    let mut common = description.clone();
    let group = kind == "radio";
    let readonly = a["readonly"] == true;
    let choices = a["options"].as_array();
    let value = &a["value"];
    if disabled || readonly && matches!(kind, "select" | "radio" | "checkbox") {
        common.push_str(" disabled");
    }
    if readonly {
        common.push_str(" readonly");
    }
    if a["required"] == true {
        common.push_str(" required");
    }
    if group {
        // A radio group must not accidentally select an option in a sibling
        // group when the Jot collection name is shared.
        write!(common, " name=\"{id}\"")?;
        let names = super::references(&node["aria"]["labelledby"], &ids.counts)
            .unwrap_or_else(|| format!("{id}-label"));
        write!(out,"<div id=\"{id}-label\">{label}</div><div id=\"{id}\" role=\"radiogroup\" aria-labelledby=\"{}\"{description}",escaped(&names)?)?;
        super::reference_attr(out, "controls", &node["aria"]["controls"], &ids.counts)?;
        attr(out, "aria-label", &node["aria"]["label"])?;
        out.push('>');
        for item in choices.ok_or("Missing radio options.")? {
            let (v, text) = option(item)?;
            write!(out, "<label><input type=\"radio\"{common}")?;
            attr(out, "value", v)?;
            if v == value {
                out.push_str(" checked");
            }
            write!(out, ">{}</label>", escaped(text)?)?;
        }
        out.push_str("</div>");
    } else {
        write!(out, "<label for=\"{id}\">{label}</label>")?;
        write!(common, " id=\"{id}\"")?;
        attr(&mut common, "name", &a["name"])?;
        attr(&mut common, "placeholder", &a["placeholder"])?;
        attr(&mut common, "aria-label", &node["aria"]["label"])?;
        for k in ["controls", "labelledby"] {
            super::reference_attr(&mut common, k, &node["aria"][k], &ids.counts)?;
        }
        let hint = node["data"]["autocomplete"]
            .as_str()
            .or_else(|| matches!(kind, "email" | "tel" | "url").then_some(kind));
        if let Some(hint) = hint {
            write!(common, " autocomplete=\"{}\"", escaped(hint)?)?;
        }
        match kind {
            "select" => {
                write!(out, "<span data-piece=\"select\"><select{common}>")?;
                // A browser otherwise selects the first option when Rust has no choice.
                if value.is_null() {
                    out.push_str(
                        "<option value=\"\" disabled hidden selected data-jot-empty></option>",
                    );
                }
                for item in choices.ok_or("Missing select options.")? {
                    let (v, text) = option(item)?;
                    out.push_str("<option");
                    attr(out, "value", v)?;
                    if v == value {
                        out.push_str(" selected");
                    }
                    write!(out, ">{}</option>", escaped(text)?)?;
                }
                out.push_str("</select></span>");
            }
            "textarea" => {
                let rows = a["rows"].as_u64().unwrap_or(3);
                // The first line feed is discarded by the HTML parser.
                write!(
                    out,
                    "<textarea{common} rows=\"{rows}\">\n{}</textarea>",
                    escaped(value.as_str().unwrap_or_default())?
                )?;
            }
            "text" | "email" | "tel" | "search" | "url" | "password" | "number" | "date"
            | "checkbox" => {
                write!(out, "<input type=\"{kind}\"{common}")?;
                if kind == "checkbox" {
                    if value == true {
                        out.push_str(" checked");
                    }
                } else if kind == "password" {
                    if value != "" {
                        return Err("Password defaults cannot be included in initial HTML.".into());
                    }
                } else {
                    attr(out, "value", value)?;
                }
                if matches!(kind, "number" | "date") {
                    attr(out, "min", &a["min"])?;
                    attr(out, "max", &a["max"])?;
                    if kind == "number" && a["step"].is_null() {
                        out.push_str(" step=\"any\"");
                    } else {
                        attr(out, "step", &a["step"])?;
                    }
                }
                out.push('>');
            }
            _ => return Err("Unsupported field type for initial HTML.".into()),
        }
    }
    write!(out,"<small id=\"{id}-help\">{help}</small><small id=\"{id}-error\" class=\"jot-issue\" aria-live=\"polite\"></small>")?;
    Ok(())
}
