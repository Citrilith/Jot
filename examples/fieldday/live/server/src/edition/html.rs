//! Fieldday's deliberately small, script-free HTML host for Jot 0.6 IR.
//! Only the paths and fields below can be used by an operator's template.
use crate::{random_id, Result, BUSY};
use serde_json::Value;

fn esc(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn attrs(n: &Value) -> String {
    let mut out = String::new();
    for (key, value) in [
        ("class", &n["attrs"]["part"]),
        ("aria-label", &n["aria"]["label"]),
        ("aria-live", &n["aria"]["live"]),
        ("aria-current", &n["aria"]["current"]),
    ] {
        if let Some(value) = value.as_str() {
            out.push_str(&format!(" {key}=\"{}\"", esc(value)));
        }
    }
    out
}

fn hidden(out: &mut String, key: &str, value: &str) {
    out.push_str(&format!(
        "<input type=hidden name={key} value=\"{}\">",
        esc(value)
    ));
}

fn start_form(out: &mut String, n: &Value, csrf: &str) -> Result<()> {
    let action = &n["on"]["submit"];
    if action["action"] != "post" {
        return Err(BUSY);
    }
    let args = action["args"].as_array().ok_or(BUSY)?;
    let url = args.first().and_then(Value::as_str).ok_or(BUSY)?;
    let expected = match url {
        "/desk/login" | "/desk/logout" => 1,
        "/desk/book" | "/desk/cancel" | "/desk/checkin" | "/desk/undo" | "/desk/find" => 2,
        "/desk/create" | "/desk/pause" | "/desk/open" | "/desk/edit" => 3,
        _ => return Err(BUSY),
    };
    if args.len() != 3 || !args[expected..].iter().all(|value| value == 0) {
        return Err(BUSY);
    }
    out.push_str(&format!("<form method=post action=\"{url}\"{}>", attrs(n)));
    if url != "/desk/login" {
        if csrf.is_empty() {
            return Err(BUSY);
        }
        hidden(out, "csrf", csrf);
        if !matches!(url, "/desk/logout" | "/desk/find") {
            hidden(out, "request", &random_id().map_err(|_| BUSY)?);
        }
    }
    for (arg, key) in args[1..expected].iter().zip(["id", "version"]) {
        hidden(out, key, &arg.as_u64().ok_or(BUSY)?.to_string());
    }
    Ok(())
}

fn field(out: &mut String, n: &Value) -> Result<()> {
    let a = &n["attrs"];
    let name = a["name"].as_str().ok_or(BUSY)?;
    if name == "remember" && a["type"] == "checkbox" {
        out.push_str(&format!(
            "<label{}><input type=checkbox name=remember value=true><span>{}</span></label>",
            attrs(n),
            esc(a["label"].as_str().ok_or(BUSY)?)
        ));
        return Ok(());
    }
    let auto = match name {
        "account" => "username",
        "password" => "current-password",
        "name" => "name",
        "email" => "email",
        "title" | "place" | "time" | "category" | "seats" | "detail" | "search" => "off",
        _ => return Err(BUSY),
    };
    let kind = a["type"].as_str().unwrap_or("text");
    if (name == "password") != (kind == "password") {
        return Err(BUSY);
    }
    let mut attr = format!("name={name} autocomplete={auto}");
    if a["required"] == true {
        attr.push_str(" required");
    }
    if a["disabled"] == true {
        attr.push_str(" disabled");
    }
    if let Some(max) = a["maxLength"].as_u64() {
        attr.push_str(&format!(" maxlength={max}"));
    }
    let value = a["value"].as_str().unwrap_or_default();
    out.push_str(&format!(
        "<label{}><span>{}</span>",
        attrs(n),
        esc(a["label"].as_str().ok_or(BUSY)?)
    ));
    match kind {
        "select" => {
            out.push_str(&format!("<select {attr}>"));
            for item in a["options"].as_array().ok_or(BUSY)? {
                let key = item
                    .as_str()
                    .or_else(|| item["value"].as_str())
                    .ok_or(BUSY)?;
                let label = item["label"].as_str().unwrap_or(key);
                let selected = if key == value { " selected" } else { "" };
                out.push_str(&format!(
                    "<option value=\"{}\"{selected}>{}</option>",
                    esc(key),
                    esc(label)
                ));
            }
            out.push_str("</select>");
        }
        "textarea" => out.push_str(&format!(
            "<textarea {attr} rows=4>{}</textarea>",
            esc(value)
        )),
        "password" => out.push_str(&format!("<input type=password {attr}>")),
        "email" | "text" => out.push_str(&format!(
            "<input type={kind} {attr} value=\"{}\">",
            esc(value)
        )),
        _ => return Err(BUSY),
    }
    out.push_str("</label>");
    Ok(())
}

fn node(
    out: &mut String,
    n: &Value,
    csrf: &str,
    form: bool,
    inline: bool,
    depth: u8,
) -> Result<()> {
    if depth > 48 || out.len() > 3 * 1024 * 1024 {
        return Err(BUSY);
    }
    if let Some(text) = n.as_str() {
        out.push_str(&esc(text));
        return Ok(());
    }
    let tag = n["tag"].as_str().ok_or(BUSY)?;
    let element = match tag {
        "header" | "footer" | "nav" | "main" | "section" | "aside" | "article" | "span" => tag,
        "flex" | "grid" | "bare" => "div",
        "heading" => match n["variant"].as_str() {
            Some("1") => "h1",
            Some("2") => "h2",
            Some("3") => "h3",
            Some("4") => "h4",
            _ => return Err(BUSY),
        },
        "text" if inline => "span",
        "text" => "p",
        "link" if !inline => "a",
        "form" if !form && !inline => "form",
        "button" if form && n["on"]["press"]["action"] == "form.submit" => "button",
        "field" if form => return field(out, n),
        _ => return Err(BUSY),
    };
    if !n["on"].is_null() && !matches!(element, "button" | "form") {
        return Err(BUSY);
    }
    if element == "form" {
        start_form(out, n, csrf)?;
    } else {
        out.push_str(&format!("<{element}{}", attrs(n)));
        if element == "a" {
            let url = n["attrs"]["url"].as_str().ok_or(BUSY)?;
            if !(url == "/desk" || url.starts_with("/desk?")) || url.contains(['\\', '\r', '\n']) {
                return Err(BUSY);
            }
            out.push_str(&format!(" href=\"{}\"", esc(url)));
        }
        if element == "button" {
            out.push_str(" type=submit");
            if n["attrs"]["disabled"] == true {
                out.push_str(" disabled");
            }
        }
        out.push('>');
    }
    for child in n
        .get("children")
        .or_else(|| n.get("content"))
        .and_then(Value::as_array)
        .ok_or(BUSY)?
    {
        node(
            out,
            child,
            csrf,
            form || element == "form",
            inline || matches!(element, "a" | "button" | "span"),
            depth + 1,
        )?;
    }
    out.push_str(&format!("</{element}>"));
    Ok(())
}

const TOAST: &str = r#"
html{scroll-padding-bottom:calc(6rem + env(safe-area-inset-bottom))}
body:has(.fd-update:not(.compact)){padding-bottom:calc(6rem + env(safe-area-inset-bottom))}
.fd-update{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap;align-self:flex-end;
position:fixed;bottom:max(1rem,env(safe-area-inset-bottom));right:1.5rem;z-index:10;
width:max-content;max-width:calc(100vw - 1.5rem);padding:.375rem .5rem .375rem .875rem;border:1px solid #455466;
background:#172334;color:white;box-shadow:0 5px 22px #0003;border-radius:1rem;font-size:.9rem}
.fd-update button{border-radius:.75rem;min-height:2.5rem;padding:.4rem .625rem;font-weight:600;color:white}
.fd-update button:first-of-type{background:#dbf5e6;color:#172334}
.fd-update button:focus-visible{outline:2px solid white;outline-offset:2px}
.fd-update.compact{position:static;margin:.75rem 0;padding:.25rem}
@media(max-width:40rem){.fd-update:not(.compact){inset-inline:0;margin-inline:auto;justify-content:center}}
@media(max-width:23rem){body:has(.fd-update:not(.compact)){padding-bottom:calc(9rem + env(safe-area-inset-bottom))}}
"#;

fn toast(out: &mut String, csrf: &str, current: &str, update: super::Update<'_>) {
    let compact = if update.dismissed { " compact" } else { "" };
    out.push_str(&format!(
        r#"<form class="fd-update{compact}" method=post action="/desk/layout">"#
    ));
    hidden(out, "csrf", csrf);
    hidden(out, "current", current);
    hidden(out, "target", update.target);
    hidden(out, "page", update.page);
    hidden(out, "filter", update.filter);
    if !update.dismissed {
        out.push_str(r#"<span role="status">Update available</span>"#);
    }
    out.push_str("<button type=submit>Update</button>");
    if !update.dismissed {
        out.push_str("<button type=submit name=dismiss value=true>Dismiss</button>");
    }
    out.push_str("</form>");
}

pub(super) fn document(
    doc: &Value,
    style: &str,
    csrf: &str,
    current: &str,
    update: Option<super::Update<'_>>,
) -> Result<String> {
    if doc["jotl"] != "0.6" || style.contains('<') {
        return Err(BUSY);
    }
    let toast_css = if update.is_some() { TOAST } else { "" };
    let title = esc(doc["meta"]["title"].as_str().unwrap_or("Fieldday"));
    let mut out = format!(
        r#"<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>{title}</title><style>{style}{toast_css}</style></head><body>"#
    );
    for item in doc["children"].as_array().ok_or(BUSY)? {
        node(&mut out, item, csrf, false, false, 0)?;
    }
    if let Some(update) = update {
        toast(&mut out, csrf, current, update);
    }
    out.push_str("</body></html>");
    Ok(out)
}
