use crate::{metadata::Page, prerender, presentation::Styles, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;
use std::collections::HashMap;
use std::fmt::Write;

const DOM: &str = include_str!(concat!(env!("OUT_DIR"), "/dom.mjs"));
const WASM: &str = include_str!("../../host/wasm.mjs");
const THEME: &str = include_str!("../../host/theme.css");
const LUMA: &str = include_str!("../../citrilith/tokens.css");
const INTER: &[u8] = include_bytes!("../../citrilith/inter.woff2");
const INTER_LICENSE: &str = include_str!("../../citrilith/inter-license.txt");

pub const SHARED: &[(&str, &str)] = &[
    ("host/dom.mjs", DOM),
    ("host/wasm.mjs", WASM),
    ("host/lazy.mjs", include_str!("../../host/lazy.mjs")),
    ("host/theme.css", THEME),
    ("host/tokens.css", LUMA),
];

pub fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn head(title: &str, layout: &str, metadata: Option<&Page>) -> String {
    let lang = metadata.and_then(|m| m.lang.as_deref()).unwrap_or("en");
    let mut tags = if metadata.is_some_and(|m| m.has_title) {
        String::new()
    } else {
        format!("<title>{}</title>", escape(title))
    };
    if let Some(page) = metadata {
        tags.push_str(&page.tags);
    }
    let font = STANDARD.encode(INTER);
    format!(
        r#"<!doctype html>
<html lang="{lang}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
{tags}
<style>
/* {INTER_LICENSE} */
@font-face{{font-family:Inter;src:url("data:font/woff2;base64,{font}") format("woff2");font-weight:400 800;font-display:swap}}
{LUMA}
*{{box-sizing:border-box}}body{{margin:0;min-height:100svh;display:grid;place-items:center;padding:clamp(12px,4vw,44px);background:var(--paper)}}
#page{{width:min(100%,480px);background:var(--raised);box-shadow:var(--shadow);border:1px solid var(--rim);border-radius:24px;padding:clamp(18px,5vw,36px)}}
#notice{{font:14px system-ui;color:var(--danger-ink)}}{THEME}
{layout}</style></head><body><div id="page">"#
    )
}

// An opt-in developer file containing one escaped copy of the already built
// screen. Both sandboxes use their own model and cannot access parent storage.
pub fn previews(title: &str, html: &str) -> Result<String> {
    let app = serde_json::to_string(html)?.replace('<', "\\u003c");
    Ok(developer_page(
        include_str!("../previews.html"),
        title,
        &app,
    ))
}

pub fn developer_page(shell: &str, title: &str, body: &str) -> String {
    let light = STANDARD.encode(include_bytes!("../../citrilith/light/Jot.svg"));
    let dark = STANDARD.encode(include_bytes!("../../citrilith/dark/Jot.svg"));
    let font = STANDARD.encode(INTER);
    let tokens = format!(
        r#"/* {INTER_LICENSE} */
@font-face{{font-family:Inter;src:url("data:font/woff2;base64,{font}") format("woff2");font-weight:400 800;font-display:swap}}
{LUMA}"#
    );
    let (header, script) = shell
        .split_once("%%SCREEN%%")
        .expect("developer page needs one content slot");
    let header = header
        .replace("%%TOKENS%%", &tokens)
        .replace("%%LIGHT%%", &light)
        .replace("%%DARK%%", &dark)
        .replace("%%NAME%%", &escape(title));
    format!("{header}{body}{script}")
}

pub fn static_page(title: &str, fragment: &crate::prerender::Initial) -> String {
    format!(
        "{}{}</div></body></html>\n",
        head(title, &fragment.css, Some(&fragment.page)),
        fragment.html
    )
}

pub fn app(
    title: &str,
    bytes: &[u8],
    program: Option<&Value>,
    storage_key: Option<String>,
    initial: Option<&crate::prerender::Initial>,
    preset: Option<(&str, &str)>,
    update: Option<&mut Option<Value>>,
) -> Result<String> {
    let attach = if initial.is_some() {
        "hydrate"
    } else {
        "mount"
    };
    let mut head = head(
        title,
        initial.map_or("", |v| &v.css),
        initial.map(|v| &v.page),
    );
    // Parse public input as JSON to preserve literal keys and escape HTML script terminators.
    let props = if let Some(values) = initial.and_then(|v| v.props.as_ref()) {
        let encoded = serde_json::to_string(&values.to_string())?.replace('<', "\\u003c");
        format!("props:JSON.parse({encoded}),")
    } else {
        String::new()
    };
    let diagnostics = if let Some(map) = initial.and_then(|v| v.map.as_ref()) {
        format!(
            "diagnostics:{},",
            serde_json::to_string(map)?.replace('<', "\\u003c")
        )
    } else {
        String::new()
    };
    let images = if let Some(catalog) = initial.and_then(|v| v.images.as_ref()) {
        format!(
            "images:{},",
            serde_json::to_string(catalog)?.replace('<', "\\u003c")
        )
    } else {
        String::new()
    };
    let initial = initial.map_or("", |v| v.html.as_str());
    let persist = storage_key.is_some();
    let key = serde_json::to_string(&storage_key.unwrap_or_default())?.replace('<', "\\u003c");
    // Match the shipped responsive examples only for explicitly selected
    // starter projects. No filename or user text is interpreted as CSS.
    let mut attributes = String::new();
    if let Some((sample, icons)) = preset {
        let demo = include_str!("../../site/demo.css");
        let apps = include_str!("../../site/apps.css");
        let shell = "body{display:block;padding:0}#page{width:100%;min-width:0;padding:0;border:0;background:transparent;box-shadow:none}#app{min-height:100svh;padding:clamp(16px,3vw,32px);align-content:start}#storage-notice:not(:empty),#notice:not(:empty){position:sticky;bottom:0;background:var(--paper);color:var(--danger-ink);padding:14px;font:14px/1.5 var(--sans);z-index:4}";
        let end = head.rfind("</style>").ok_or("Missing app style block.")?;
        head.insert_str(end, &format!("{icons}\n{demo}\n{apps}\n{shell}"));
        attributes = format!(" class=\"demo\" data-sample=\"{}\"", escape(sample));
    }
    let module = STANDARD.encode(bytes);
    let (hot, setup, sender, after) = if let Some(slot) = update {
        use sha2::{Digest, Sha256};
        // Only swap models within the same host, shell, storage key and preset styles.
        let mut digest = Sha256::new();
        for item in [
            head.as_str(),
            attributes.as_str(),
            key.as_str(),
            if program.is_some() { "preview" } else { "web" },
        ] {
            digest.update(item.as_bytes());
            digest.update([0]);
        }
        let id = format!("{:x}", digest.finalize());
        *slot = Some(
            serde_json::json!({"id":id,"program":program,"wasm":program.is_none().then_some(&module)}),
        );
        let setup = format!("const devBridge = devSession(send,bytes,openModel,'{id}',document.querySelector('#app'))\n  const devApp = ");
        (
            include_str!("../hot.mjs"),
            setup,
            "devBridge.send",
            "devBridge.start(devApp)",
        )
    } else {
        ("", String::new(), "send", "")
    };
    let plan = serde_json::to_string(&program)?.replace('<', "\\u003c");
    Ok(format!(
        r#"{head}<div id="app"{attributes}>{initial}</div><div id="storage-notice" role="status"></div><div id="notice" role="status"></div></div>
<script type="module">
{WASM}
{DOM}
{hot}
if (!document.documentElement.hasAttribute('data-theme')) systemTheme()
const notice = document.querySelector('#notice')
const storage = {persist} ? 'local' : undefined
try {{
  const bytes = Uint8Array.from(atob('{module}'), c => c.charCodeAt(0))
  const send = await openModel(bytes)
  const program = {plan}
  if (program) {{
    const out = send({{ op:'load', program }})
    if (!out.ok) throw new Error(out.error.detail || out.error.code)
  }}
  {setup}{attach}(document.querySelector('#app'), {sender}, {{
    ownModel:true,{props}{diagnostics}{images}
    paletteRoot:document.documentElement, storage, storageKey:{key} + location.pathname, storageNotice:document.querySelector('#storage-notice'),
    onEffect(effect) {{ notice.textContent = 'This action requires a host adapter. ' + effect.action }},
  }})
  {after}
}} catch (e) {{ notice.textContent = e.message }}
</script></body></html>
"#
    ))
}

/// Server pages are escaped, readable HTML before any client script runs.
/// Template documents have no local model. Interactive builds render the compiled frame in prerender.rs.
pub fn document(title: &str, ir: &Value) -> Result<String> {
    document_page(title, ir, None, None)
}

pub fn document_page(
    title: &str,
    ir: &Value,
    page_meta: Option<&Value>,
    images: Option<&crate::images::Catalog>,
) -> Result<String> {
    let mut styles = Styles::default();
    let mut body = String::new();
    let mut counts = HashMap::new();
    prerender::ids(
        ir["children"]
            .as_array()
            .ok_or("Expected document children.")?,
        &mut counts,
    );
    nodes(&mut body, ir, &mut styles, &counts, images)?;
    let meta = Page::new(&ir["meta"], page_meta)?;
    let mut page = head(title, "", Some(&meta));
    if let Some(name) = ir["meta"]["theme"].as_str() {
        page = page.replacen(
            "<html ",
            &format!("<html data-palette=\"{}\" ", escape(name)),
            1,
        );
    }
    if !styles.css.is_empty() {
        let end = page
            .rfind("</style>")
            .ok_or("Missing server style block.")?;
        page.insert_str(end, &styles.css);
    }
    page.push_str("<div class=\"jot-screen\">");
    page.push_str(&body);
    page.push_str("</div></div></body></html>\n");
    Ok(page)
}

fn nodes(
    out: &mut String,
    parent: &Value,
    styles: &mut Styles,
    counts: &HashMap<&str, usize>,
    images: Option<&crate::images::Catalog>,
) -> Result<()> {
    prerender::html_children(out, parent, |out, n, table_element| {
        if let Some(text) = n.as_str() {
            out.push_str(&escape(text));
            return Ok(());
        }
        let tag = n["tag"]
            .as_str()
            .ok_or("Render references with a template project and --data.")?;
        if !n["on"].is_null() || matches!(tag, "form" | "field" | "button") {
            return Err("Server HTML currently supports read-only pages. Use a local screen for actions and forms.".into());
        }
        let variant = n["variant"].as_str().unwrap_or("");
        let element = match tag {
            "heading" => match variant {
                "2" => "h2",
                "3" => "h3",
                "4" => "h4",
                "5" => "h5",
                "6" => "h6",
                _ => "h1",
            },
            "text" => "p",
            "progress" => "progress",
            "link" => "a",
            "badge" => "span",
            "table" => "table",
            "headers" | "entry" => table_element.ok_or("Table rows must be inside a table.")?,
            "item" => table_element.unwrap_or("li"),
            "list" if variant == "number" => "ol",
            "list" | "links" => "ul",
            "codeblock" => "pre",
            "image" => "img",
            "main" | "nav" | "section" | "aside" | "footer" | "header" | "article" | "strong"
            | "em" | "span" | "code" => tag,
            "flex" | "card" | "grid" | "brand" | "box" | "icon" => "div",
            _ => return Err(format!("The server HTML adapter does not support {tag} yet.").into()),
        };
        write!(
            out,
            "<{element} data-jot=\"{}\" data-variant=\"{}\"",
            escape(tag),
            escape(variant)
        )?;
        if element == "th" {
            out.push_str(" scope=\"col\"");
        }
        if let Some(id) = styles.insert(n)? {
            write!(out, " data-jot-style=\"{id}\"")?;
        }
        let attrs = &n["attrs"];
        if let Some(part) = attrs["part"].as_str() {
            write!(out, " data-part=\"{}\"", escape(part))?;
        }
        prerender::semantics(out, n, counts)?;
        if tag == "progress" {
            let value = attrs["value"]
                .as_number()
                .ok_or("Missing progress value.")?;
            let max = attrs["max"].as_number().ok_or("Missing progress max.")?;
            write!(out, " value=\"{value}\" max=\"{max}\"")?;
        }
        if matches!(tag, "image" | "link") {
            let image = tag == "image";
            let url = attrs[if image { "src" } else { "url" }]
                .as_str()
                .ok_or("Expected a static URL.")?;
            let web = url.starts_with("https://")
                || url.starts_with("http://")
                || (url.starts_with('/') && !url.starts_with("//"));
            let contact = !image
                && (url.starts_with("mailto:") || url.starts_with("tel:") || url.starts_with('#'));
            if !(web || contact) || url.contains('\\') || url.chars().any(char::is_control) {
                return Err("Use a web URL or root-relative path on a server page.".into());
            }
            if image {
                crate::images::attributes(out, url, images)?;
                writeln!(
                    out,
                    " src=\"{}\" alt=\"{}\">",
                    escape(url),
                    escape(attrs["alt"].as_str().unwrap_or(""))
                )?;
                return Ok(());
            }
            write!(out, " href=\"{}\"", escape(url))?;
        }
        out.push('>');
        nodes(out, n, styles, counts, images)?;
        write!(out, "</{element}>")?;
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn document_renders_the_table_fixture_with_inline_price_and_stock() {
        let ir: Value = serde_json::from_str(include_str!(
            "../../../conformance/cases/034-tables.ir.json"
        ))
        .unwrap();
        let html = document("Stock", &ir).unwrap();
        assert_eq!(html.matches("<th ").count(), 3);
        assert_eq!(html.matches("<td ").count(), 6);
        assert!(html.contains(">$48</strong></td>"));
        assert!(
            html.contains(r#"<span data-jot="badge" data-variant="danger">Sold out</span></td>"#)
        );
    }
}
