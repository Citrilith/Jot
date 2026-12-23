//! HTML adapter for the closed subset of server views used in the demo.
//! Uses the same tag/attribute allowlist as the Fieldday example.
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

struct Host<'a> {
    csrf: &'a str,
    from: &'a str,
}

fn start_form(out: &mut String, n: &Value, host: &Host) -> Result<()> {
    let action = &n["on"]["submit"];
    let args = action["args"].as_array().ok_or(BUSY)?;
    if action["action"] != "post" || args.len() != 3 {
        return Err(BUSY);
    }
    let url = args[0].as_str().ok_or(BUSY)?;
    if !matches!(
        url,
        "/desk/book" | "/desk/cancel" | "/desk/find" | "/desk/profile"
    ) {
        return Err(BUSY);
    }
    out.push_str(&format!(
        r#"<form method="post" action="{url}"{}>"#,
        attrs(n)
    ));
    hidden(out, "csrf", host.csrf);
    hidden(out, "from", host.from);
    hidden(out, "request", &random_id()?);
    for (value, key) in args[1..].iter().zip(["id", "version"]) {
        hidden(out, key, &value.as_u64().ok_or(BUSY)?.to_string());
    }
    Ok(())
}

fn field(out: &mut String, n: &Value) -> Result<()> {
    let a = &n["attrs"];
    if a["name"] != "search" {
        return Err(BUSY);
    }
    let label = esc(a["label"].as_str().ok_or(BUSY)?);
    let value = esc(a["value"].as_str().unwrap_or_default());
    out.push_str(&format!(r#"<label><span>{label}</span><input type="text" name="search" maxlength="40" placeholder="{label}" enterkeyhint="search" value="{value}"></label>"#));
    Ok(())
}

fn node(
    out: &mut String,
    n: &Value,
    host: &Host,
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
        start_form(out, n, host)?;
    } else {
        out.push_str(&format!("<{element}{}", attrs(n)));
        if element == "section" && n["attrs"]["part"] == "directory" {
            out.push_str(r#" id="exhibitors" tabindex="-1""#);
        }
        if element == "a" {
            let url = n["attrs"]["url"].as_str().ok_or(BUSY)?;
            if !(url == "/desk" || url.starts_with("/desk?")) || url.contains(['\\', '\r', '\n']) {
                return Err(BUSY);
            }
            out.push_str(&crate::expo::meta(url, esc));
            out.push_str(&format!(" href=\"{}\"", esc(url)));
        }
        if element == "button" {
            out.push_str(" type=submit");
            if n["attrs"]["part"] == "switch" {
                out.push_str(r#" title="Switch demo attendee""#);
            }
            if n["attrs"]["disabled"] == true {
                out.push_str(" disabled");
            }
        }
        out.push('>');
    }
    if n["attrs"]["part"] == "atlasBoard" {
        let route = crate::ui::Route::parse(host.from)?;
        crate::expo::markup(out, route.expo_hall(), &route.booth, esc);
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
            host,
            form || element == "form",
            inline || matches!(element, "a" | "button" | "span"),
            depth + 1,
        )?;
    }
    out.push_str(&format!("</{element}>"));
    Ok(())
}

pub fn document(doc: &Value, csrf: &str, from: &str) -> Result<String> {
    if doc["jotl"] != "0.6" {
        return Err(BUSY);
    }
    let title = esc(doc["meta"]["title"].as_str().ok_or(BUSY)?);
    let mut out = format!(
        r##"<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title><meta name="theme-color" content="#071f21"><link rel="stylesheet" href="/style.css"><script type="module" src="/arcade.js"></script><script type="module" src="/badge.js"></script><script type="module" src="/motion.js"></script><script type="module" src="/atlas.js"></script></head><body>"##
    );
    for item in doc["children"].as_array().ok_or(BUSY)? {
        node(&mut out, item, &Host { csrf, from }, false, false, 0)?;
    }
    out.push_str("</body></html>");
    Ok(out)
}
