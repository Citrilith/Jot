//! The compiled model owns conditionals, loops and initial state.
//! Request one frame from the same generated Rust used by the Wasm build.
mod field;
mod ids;
mod layout;

use crate::{web::escape, Result};
pub(super) use ids::Fragments;
use serde_json::Value;
use std::{
    fmt::Write,
    io::Write as _,
    path::Path,
    process::{Command, Stdio},
};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Hydrate,
    Static,
}

pub struct Initial {
    pub html: String,
    pub css: String,
    pub page: crate::metadata::Page,
    pub props: Option<Value>,
    pub map: Option<Value>,
    pub images: Option<crate::images::Catalog>,
}

impl Initial {
    pub fn write(&self, out: &crate::build::Output) -> Result<()> {
        // Overwrite even an empty sheet so an earlier build cannot style a new fragment.
        out.write("initial.css", &self.css)?;
        out.write("head.html", &self.page.tags)?;
        if let Some(map) = &self.map {
            out.write("hydration.map.json", serde_json::to_string(map)?)?;
        } else if out.0.join("hydration.map.json").try_exists()? {
            // A later build in this directory must not keep an old location map.
            out.write("hydration.map.json", "{}")?;
        }
        out.write("initial.html", &self.html)?;
        Ok(())
    }
}

pub fn first_frame(runner: &Path, props: Option<&Value>) -> Result<Value> {
    let mut child = Command::new(runner)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let request = match props {
        Some(values) => serde_json::json!({"op":"props","revision":0,"values":values}),
        None => serde_json::json!({"op":"view"}),
    };
    let sent = writeln!(child.stdin.take().unwrap(), "{request}");
    let output = child.wait_with_output()?;
    sent?;
    if !output.status.success() {
        return Err("The native model failed while rendering initial HTML.".into());
    }
    let frame: Value = serde_json::from_slice(&output.stdout)?;
    if frame["ok"] != true || frame["view"]["jotl"] != "0.6" {
        return Err(format!("Cannot prerender this screen: {}", frame["error"]).into());
    }
    Ok(frame)
}

pub fn render(
    frame: &Value,
    mode: Mode,
    field_scope: Option<&str>,
    container: bool,
    props: Option<Value>,
    page_meta: Option<&Value>,
    images: Option<crate::images::Catalog>,
) -> Result<Initial> {
    let mut initial = render_view(&frame["view"], mode, field_scope, container, images)?;
    initial.page = crate::metadata::Page::new(&frame["view"]["meta"], page_meta)?;
    initial.props = props;
    Ok(initial)
}

fn children(node: &Value) -> &[Value] {
    node.get("children")
        .or_else(|| node.get("content"))
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

// The DOM host mirrors these two untagged wrappers. Emit them explicitly so
// parsing the initial HTML cannot insert a tbody and break hydration. Keep
// rendering each Jot node normally for its ID, key, style and accessibility.
pub(super) fn html_children(
    out: &mut String,
    parent: &Value,
    mut emit: impl FnMut(&mut String, &Value, Option<&'static str>) -> Result<()>,
) -> Result<()> {
    let nodes = match parent.get("children").or_else(|| parent.get("content")) {
        Some(value) => value
            .as_array()
            .ok_or("Expected a list of document nodes.")?
            .as_slice(),
        None => &[],
    };
    match parent["tag"].as_str() {
        Some("table") => {
            let width = nodes.first().map(|row| children(row).len()).unwrap_or(0);
            let rows = match nodes {
                [head, body @ ..] if head["tag"] == "headers" => {
                    emit(out, head, Some("thead"))?;
                    body
                }
                _ => nodes,
            };
            out.push_str("<tbody>");
            for row in rows {
                if row["tag"] != "entry" {
                    return Err("A table accepts optional headers first, then entry rows.".into());
                }
                if children(row).len() != width {
                    return Err("Each table row must have the same number of cells.".into());
                }
                emit(out, row, Some("tr"))?;
            }
            out.push_str("</tbody>");
        }
        Some("headers" | "entry") => {
            let header = parent["tag"] == "headers";
            if header {
                out.push_str("<tr>");
            }
            for cell in nodes {
                if cell["tag"] != "item" {
                    return Err("Table rows accept only item cells.".into());
                }
                emit(out, cell, Some(if header { "th" } else { "td" }))?;
            }
            if header {
                out.push_str("</tr>");
            }
        }
        _ => {
            for child in nodes {
                emit(out, child, None)?;
            }
        }
    }
    Ok(())
}

// Analyze only the first reachable tree. A screen with no events, pending
// reads or external inputs cannot transition to a different model branch.
pub fn activation(frame: &Value) -> Result<Option<&str>> {
    if ["reads", "writes", "session", "needsProps"]
        .iter()
        .any(|k| !frame[k].is_null())
    {
        return Err("Static HTML needs complete public data. Use --target web or wasm for host inputs, resources or sessions.".into());
    }
    fn visit(nodes: &[Value]) -> Option<&str> {
        for node in nodes {
            let tag = node["tag"].as_str().unwrap_or_default();
            if matches!(tag, "form" | "field" | "dialog")
                || node["on"].as_object().is_some_and(|map| !map.is_empty())
                || node.get("drag").is_some()
                || node.get("drop").is_some()
            {
                return Some(tag);
            }
            if let Some(dependency) = visit(children(node)) {
                return Some(dependency);
            }
        }
        None
    }
    Ok(visit(children(&frame["view"])))
}

pub fn check_static(frame: &Value) -> Result<()> {
    if let Some(tag) = activation(frame)? {
        return Err(format!("Static HTML cannot activate {tag}. Use --target web --prerender for model interactions.").into());
    }
    Ok(())
}

#[cfg(test)]
fn fragment(view: &Value) -> Result<String> {
    Ok(render_view(view, Mode::Hydrate, None, false, None)?.html)
}

struct Ids<'a> {
    fragments: Fragments<'a>,
    field_scope: Option<&'a str>,
    layout: layout::Rules,
    images: Option<&'a crate::images::Catalog>,
}

fn render_view(
    view: &Value,
    mode: Mode,
    field_scope: Option<&str>,
    container: bool,
    images: Option<crate::images::Catalog>,
) -> Result<Initial> {
    let nodes = view["children"]
        .as_array()
        .ok_or("Expected a screen frame.")?;
    let mut out = String::from("<div class=\"jot-screen\"");
    if container {
        out.push_str(" data-jot-container");
    }
    if mode == Mode::Hydrate {
        out.push_str(" data-jot-hydrate=\"1\"");
        if images.is_some() {
            out.push_str(" data-jot-images");
        }
        if let Some(scope) = field_scope {
            write!(out, " data-jot-field-scope=\"{}\"", escaped(scope)?)?;
        }
    }
    attr(&mut out, "data-palette", &view["meta"]["theme"])?;
    out.push('>');
    let mut ids = Ids {
        fragments: Fragments::new(nodes, field_scope),
        field_scope,
        layout: layout::Rules::new(container),
        images: images.as_ref(),
    };
    for node in nodes {
        element(&mut out, node, false, &mut ids, None)?;
    }
    out.push_str("</div>");
    if mode == Mode::Hydrate {
        out.push_str("<div class=\"jot-error\" role=\"alert\"></div>");
    }
    Ok(Initial {
        html: out,
        css: ids.layout.css,
        page: Default::default(),
        props: None,
        images,
        map: view.get("_jot_position").map(|_| location_map(view)),
    })
}

// Mirror htmlChildren and matchInitial. Text nodes use their nearest tagged
// parent. The sidecar contains no text, keys, identifiers or field values.
fn location_map(view: &Value) -> Value {
    type Locations = serde_json::Map<String, Value>;
    fn visit(owner: &Value, path: &str, locations: &mut Locations) {
        if let Some(location) = owner.get("_jot_position") {
            locations.insert(path.to_owned(), location.clone());
        }
        let nodes = children(owner);
        let disclosure = owner["tag"] == "disclosure";
        let dialog = owner["tag"] == "dialog";
        if owner["tag"] == "field" {
            return;
        }
        let mut i = 0;
        let mut text = false;
        for n in nodes {
            if (dialog || disclosure) && n["tag"] == "slot" && n["variant"] == "trigger" {
                let branch = if disclosure { "summary" } else { "trigger" };
                visit(n, &format!("{path}/{branch}/0"), locations);
                continue;
            }
            if dialog {
                continue;
            }
            if let Some(s) = n.as_str() {
                if !s.is_empty() && !text {
                    i += 1;
                    text = true;
                }
                continue;
            }
            text = false;
            let branch = if disclosure { "/content" } else { "" };
            visit(n, &format!("{path}{branch}/{i}"), locations);
            i += 1;
        }
    }
    let mut nodes = Locations::new();
    visit(view, "screen", &mut nodes);
    serde_json::json!({"version":1,"nodes":nodes})
}

fn escaped(s: &str) -> Result<String> {
    if s.contains('\0') {
        return Err("HTML cannot represent a null character.".into());
    }
    // HTML parsers normalize literal CR to LF before decoding references.
    Ok(escape(s).replace('\r', "&#13;"))
}

fn attr(out: &mut String, name: &str, v: &Value) -> Result<()> {
    if !v.is_null() {
        let text = match v {
            Value::String(s) => escaped(s)?,
            Value::Number(_) | Value::Bool(_) => v.to_string(),
            _ => return Err(format!("Invalid {name} attribute.").into()),
        };
        write!(out, " {name}=\"{text}\"")?;
    }
    Ok(())
}

pub(super) fn reference_attr(
    out: &mut String,
    name: &str,
    node: &Value,
    fragments: &Fragments<'_>,
) -> Result<()> {
    if let Some(names) = fragments.references(node, name) {
        write!(out, " aria-{name}=\"{}\"", escaped(&names)?)?;
    }
    Ok(())
}

// Local and template renderers share one explicit vocabulary. Don't emit
// ambiguous ID references from repeated components or an absent branch.
pub(super) fn semantics(out: &mut String, n: &Value, fragments: &Fragments<'_>) -> Result<()> {
    let a = &n["attrs"];
    let tag = n["tag"].as_str().unwrap_or("");
    attr(out, "data-id", &a["id"])?;
    if let Some(id) = fragments.id(n) {
        write!(out, " id=\"{}\"", escaped(id)?)?;
    }
    if n["on"]["press"].is_null() || tag == "button" {
        attr(out, "role", &n["aria"]["role"])?;
    }
    for k in [
        "label", "pressed", "expanded", "hidden", "live", "current", "haspopup", "busy", "atomic",
        "selected",
    ] {
        if !matches!(tag, "dialog" | "disclosure") || k != "label" {
            attr(out, &format!("aria-{k}"), &n["aria"][k])?;
        }
    }
    if tag != "field" {
        for k in ["controls", "labelledby", "describedby"] {
            reference_attr(out, k, n, fragments)?;
        }
    }
    if tag == "image" {
        for (k, attr_name) in [
            ("loading", "loading"),
            ("decoding", "decoding"),
            ("fetchPriority", "fetchpriority"),
        ] {
            attr(out, attr_name, &a[k])?;
        }
        for k in ["width", "height"] {
            if let Some(size) = a[k]
                .as_f64()
                .filter(|v| *v > 0. && v.fract() == 0. && *v <= u32::MAX as f64)
            {
                write!(out, " {k}=\"{size}\"")?;
            }
        }
    }
    Ok(())
}

// Only plain relative references and explicitly allowed schemes. In particular
// browsers can otherwise strip tabs or leading ASCII spaces before parsing a URL.
fn destination(out: &mut String, url: &Value, image: bool) -> Result<()> {
    let raw = url.as_str().ok_or("Missing initial URL.")?;
    let scheme = raw.split(['/', '?', '#']).next().unwrap_or_default();
    let lower = raw.to_ascii_lowercase();
    if raw.trim().is_empty()
        || raw != raw.trim()
        || raw.chars().any(char::is_control)
        || raw.contains('\\')
        || raw.starts_with("//")
        || (scheme.contains(':')
            && !lower.starts_with("https://")
            && !lower.starts_with("http://")
            && (image || !(lower.starts_with("mailto:") || lower.starts_with("tel:"))))
    {
        return Err("Use a web URL, a relative path or a contact link in initial HTML.".into());
    }
    attr(out, if image { "src" } else { "href" }, url)
}

// A closed dialog needs only its trigger. A marked link inside the dialog
// supplies an explicit, useful no-script destination even in a keyed loop.
fn fallback<'a>(nodes: &'a [Value], found: &mut Option<&'a Value>) -> Result<()> {
    for n in nodes {
        if n["attrs"]["disabled"] == true || n["tag"] == "dialog" {
            continue;
        }
        if n["tag"] == "link"
            && n["data"]["fallback"] == true
            && found.replace(&n["attrs"]["url"]).is_some()
        {
            return Err("Mark only one dialog link with data.fallback=true.".into());
        }
        fallback(children(n), found)?;
    }
    Ok(())
}

fn dialog(out: &mut String, n: &Value, disabled: bool, ids: &mut Ids<'_>) -> Result<()> {
    let a = &n["attrs"];
    let mut url = None;
    if !disabled {
        fallback(children(n), &mut url)?;
    }
    let trigger = if url.is_some() { "a" } else { "button" };
    write!(
        out,
        "<{trigger} data-piece=\"trigger\" part=\"trigger\" data-control"
    )?;
    if let Some(link) = url {
        destination(out, link, false)?;
    } else {
        out.push_str(" type=\"button\" disabled");
    }
    let slot = children(n)
        .iter()
        .find(|child| child["tag"] == "slot" && child["variant"] == "trigger");
    let label = n["aria"].get("label").unwrap_or(&a["label"]);
    attr(out, "aria-label", label)?;
    attr(out, "data-variant", &n["variant"])?;
    attr(out, "data-size", &a["size"])?;
    out.push('>');
    if let Some(slot) = slot {
        element(out, slot, disabled, ids, None)?;
    } else {
        out.push_str(&escaped(
            a["label"].as_str().ok_or("Missing dialog label.")?,
        )?);
    }
    write!(out, "</{trigger}>")?;
    Ok(())
}

fn disclosure(out: &mut String, n: &Value, disabled: bool, ids: &mut Ids<'_>) -> Result<()> {
    let a = &n["attrs"];
    let slot = children(n)
        .iter()
        .find(|child| child["tag"] == "slot" && child["variant"] == "trigger");
    out.push_str("<summary data-piece=\"trigger\" part=\"trigger\" data-control");
    if disabled {
        out.push_str(" inert aria-disabled=\"true\"");
    }
    attr(
        out,
        "aria-label",
        n["aria"].get("label").unwrap_or(if slot.is_some() {
            &a["label"]
        } else {
            &Value::Null
        }),
    )?;
    attr(out, "data-variant", &n["variant"])?;
    attr(out, "data-size", &a["size"])?;
    out.push('>');
    if let Some(trigger) = slot {
        element(out, trigger, disabled, ids, None)?;
    } else {
        out.push_str(&escaped(
            a["label"].as_str().ok_or("Missing disclosure label.")?,
        )?);
    }
    out.push_str("</summary><div data-piece=\"content\" part=\"content\">");
    for node in children(n) {
        if node["tag"] != "slot" || node["variant"] != "trigger" {
            element(out, node, disabled, ids, None)?;
        }
    }
    out.push_str("</div>");
    Ok(())
}

fn element(
    out: &mut String,
    n: &Value,
    blocked: bool,
    ids: &mut Ids<'_>,
    table_element: Option<&str>,
) -> Result<()> {
    if let Some(text) = n.as_str() {
        out.push_str(&escaped(text)?);
        return Ok(());
    }
    let tag = n["tag"].as_str().ok_or("Expected a Jot node.")?;
    let a = &n["attrs"];
    let disabled = blocked || a["disabled"] == true;
    let name = match tag {
        "heading" => match n["variant"].as_str() {
            Some("2") => "h2",
            Some("3") => "h3",
            Some("4") => "h4",
            Some("5") => "h5",
            Some("6") => "h6",
            _ => "h1",
        },
        "text" => "p",
        "codeblock" => "pre",
        "image" => "img",
        "disclosure" => "details",
        "form" => "form",
        "field" => "div",
        "link" => "a",
        "table" => "table",
        "headers" | "entry" => table_element.ok_or("Table rows must be inside a table.")?,
        "item" => table_element.unwrap_or("li"),
        "list" if n["variant"] == "number" => "ol",
        "list" => "ul",
        "span" | "badge" | "avatar" | "icon" => "span",
        "header" | "main" | "section" | "footer" | "article" | "aside" | "nav" | "strong"
        | "em" | "code" | "button" | "progress" => tag,
        "flex" | "grid" | "card" | "box" | "brand" | "slot" | "dialog" | "divider" | "spacer" => {
            "div"
        }
        _ => {
            return Err(format!(
                "Initial HTML does not support {tag} yet. Build without --prerender."
            )
            .into())
        }
    };
    if n.get("drag").is_some()
        || n.get("drop").is_some()
        || a.get("tooltip").is_some()
        || a["tooltip.help"] == true
    {
        return Err("Build drag and tooltip screens without --prerender.".into());
    }
    write!(out, "<{name} data-jot=\"{tag}\"")?;
    if name == "th" {
        out.push_str(" scope=\"col\"");
    }
    attr(out, "data-variant", &n["variant"])?;
    semantics(out, n, &ids.fragments)?;
    attr(out, "data-part", &a["part"])?;
    if tag == "link" {
        for key in ["gallery", "photo"] {
            if n["data"][key].is_string() {
                attr(out, &format!("data-{key}"), &n["data"][key])?;
            }
        }
    }
    if let Some(key) = a.get("key") {
        write!(out, " data-jot-key=\"{}\"", escaped(&key.to_string())?)?;
    }
    if !n["on"]["press"].is_null() && tag != "button" {
        out.push_str(" data-control role=\"button\" tabindex=\"-1\" aria-disabled=\"true\"");
    }
    ids.layout.write(out, tag, n)?;
    match tag {
        "image" => {
            crate::images::attributes(out, a["src"].as_str().unwrap_or_default(), ids.images)?;
            destination(out, &a["src"], true)?;
            let alt = if a["decorative"] == true {
                ""
            } else {
                a["alt"].as_str().unwrap_or_default()
            };
            write!(out, " alt=\"{}\">", escaped(alt)?)?;
            return Ok(());
        }
        "link" => {
            out.push_str(" data-control");
            if !disabled {
                destination(out, &a["url"], false)?;
            }
        }
        // Never let implicit submission send a draft as a GET before the
        // model loads. Only the hydrated host can dispatch a form action.
        "form" => out.push_str(" method=\"dialog\" novalidate"),
        "field" => {
            out.push_str(" data-control");
            write!(
                out,
                " data-editor=\"{}\">",
                escaped(a["type"].as_str().unwrap_or("text"))?
            )?;
            field::render(out, n, disabled, ids)?;
            out.push_str("</div>");
            return Ok(());
        }
        "disclosure" if a["open"] == true => out.push_str(" open"),
        "button" => {
            let kind = if n["on"]["press"]["action"] == "form.submit" {
                "submit"
            } else {
                "button"
            };
            write!(out, " data-control type=\"{kind}\" disabled")?;
            attr(out, "data-size", &a["size"])?;
        }
        "progress" => {
            attr(out, "value", &a["value"])?;
            attr(out, "max", &a["max"])?;
        }
        _ => (),
    }
    out.push('>');
    if tag == "dialog" {
        dialog(out, n, disabled, ids)?;
    } else if tag == "disclosure" {
        disclosure(out, n, disabled, ids)?;
    } else {
        // The HTML parser discards the first LF after <pre>.
        if name == "pre" {
            out.push('\n');
        }
        html_children(out, n, |out, child, name| {
            element(out, child, disabled, ids, name)
        })?;
    }
    if tag == "form" {
        out.push_str("<small role=\"status\" data-jot-waiting>Submitting requires JavaScript and WebAssembly.</small>");
    }
    write!(out, "</{name}>")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn html_semantics_keep_ordered_and_bullet_lists_distinct() {
        let view = json!({"children":[
            {"tag":"list","variant":"number","children":[{"tag":"item","content":["First"]}]},
            {"tag":"list","children":[{"tag":"item","content":["Other"]}]}
        ]});
        for html in [
            fragment(&view).unwrap(),
            crate::web::document("Lists", &view).unwrap(),
        ] {
            assert!(html.contains("<ol data-jot=\"list\" data-variant=\"number\"><li "));
            assert!(html.contains(">First</li></ol><ul "));
            assert!(html.contains(">Other</li></ul>"));
        }
    }

    #[test]
    fn html_semantics_preserve_table_structure_escaping_and_identity() {
        let view = json!({"children":[
            {"tag":"table","aria":{"label":"Seat <count>"},"children":[
                {"tag":"headers","children":[{"tag":"item","content":["Name & ID"]}]},
                {"tag":"entry","attrs":{"part":"attendee","key":12},"children":[
                    {"tag":"item","content":[{"tag":"strong","content":["<Ada>"]}]}
                ]},
                {"tag":"entry","children":[{"tag":"item","content":["Ben"]}]}
            ]},
            {"tag":"table","children":[{"tag":"entry","children":[{"tag":"item","content":["No heading"]}]}]},
            {"tag":"table","children":[]}
        ]});
        let hydrated = fragment(&view).unwrap();
        assert!(hydrated.contains("data-jot-key=\"12\""));
        for html in [
            hydrated,
            render_view(&view, Mode::Static, None, false, None)
                .unwrap()
                .html,
            crate::web::document("Seats", &view).unwrap(),
        ] {
            assert!(html.contains("aria-label=\"Seat &lt;count&gt;\"><thead "));
            assert!(html.contains("><tr><th "));
            assert!(html.contains("scope=\"col\""));
            assert!(html.contains(">Name &amp; ID</th></tr></thead><tbody><tr "));
            assert!(html.contains("data-part=\"attendee\""));
            assert!(html.contains(">&lt;Ada&gt;</strong></td></tr><tr "));
            assert!(html.contains(">Ben</td></tr></tbody></table>"));
            assert!(html.contains(">No heading</td></tr></tbody></table>"));
            assert!(html.contains("<tbody></tbody></table>"));
            assert_eq!(html.matches("<tbody>").count(), 3);
            assert_eq!(html.matches("<thead ").count(), 1);
            assert!(!html.contains("<li "));
        }
    }

    #[test]
    fn html_semantics_reject_malformed_table_rows_in_both_profiles() {
        let header = json!({"tag":"headers","children":[{"tag":"item","content":["Name"]}]});
        let row = json!({"tag":"entry","children":[{"tag":"item","content":["Ada"]}]});
        for rows in [
            json!([header, header]),
            json!([row, header]),
            json!([{"tag":"text","content":["not a row"]}]),
            json!([{"tag":"entry","children":[{"tag":"text","content":["not a cell"]}]}]),
            json!([header,{"tag":"entry","children":[]}]),
        ] {
            let view = json!({"children":[{"tag":"table","children":rows}]});
            assert!(fragment(&view).is_err());
            assert!(crate::web::document("Bad table", &view).is_err());
        }
    }

    #[test]
    fn static_pages_keep_links_and_native_questions_and_reject_model_dependencies() {
        let view = json!({"children":[
            {"tag":"disclosure","attrs":{"label":"Questions"},"children":[
                {"tag":"link","attrs":{"url":"#map"},"content":["A & B"]}
            ]},
            {"tag":"section","attrs":{"id":"map"}},
            {"tag":"button","content":["Host control"]}
        ]});
        check_static(&json!({"view":view})).unwrap();
        let output = render_view(&view, Mode::Static, None, false, None)
            .unwrap()
            .html;
        assert!(!output.contains("data-jot-hydrate") && !output.contains("jot-error"));
        assert!(output.contains("<details") && output.contains("href=\"#map\""));
        assert!(output.contains("A &amp; B") && output.contains("disabled>Host control"));
        for name in ["session", "needsProps", "reads", "writes"] {
            assert!(check_static(&json!({"view":view,name:true})).is_err());
        }
        for control in [
            json!({"tag":"button","on":{"press":{"event":0}}}),
            json!({"tag":"form"}),
            json!({"tag":"dialog"}),
            json!({"tag":"field"}),
            json!({"tag":"text","on":{"press":{"event":1}}}),
        ] {
            assert!(check_static(
                &json!({"view":{"children":[{"tag":"section","children":[control]}]}})
            )
            .is_err());
        }
    }

    #[test]
    fn restrict_destinations_before_script_startup() {
        for url in [
            "javascript:alert(1)",
            "JaVaScRipt:alert(1)",
            "java\nscript:x",
            " data:x",
            "file:///x",
            "data:text/html,x",
            "//elsewhere",
            "/\\elsewhere",
            "\0https://x",
        ] {
            assert!(
                destination(&mut String::new(), &json!(url), false).is_err(),
                "{url}"
            );
        }
        for url in [
            "#projects",
            "/a?q=one&b=two",
            "next.html",
            "https://example.test",
            "mailto:a@example.test",
            "tel:123",
        ] {
            assert!(
                destination(&mut String::new(), &json!(url), false).is_ok(),
                "{url}"
            );
        }
        assert!(destination(&mut String::new(), &json!("mailto:a@example.test"), true).is_err());
    }

    #[test]
    fn escape_each_context_and_keep_scoped_ids_out_of_the_fragment_namespace() {
        let html = fragment(&json!({"children":[
            {"tag":"heading","attrs":{"id":"projects"},"content":["<script>&\r"]},
            {"tag":"image","attrs":{"src":"/a\"b","alt":"a\" onerror=\"x"}},
            {"tag":"article","attrs":{"key":"<one>","id":"title"}},
            {"tag":"article","attrs":{"key":"two","id":"title"}},
            {"tag":"button","on":{"press":{"action":"privateName","event":0}},"content":["OK"]},
            {"tag":"card","attrs":{"disabled":true},"children":[{"tag":"link","attrs":{"url":"/blocked"}}]}
        ]})).unwrap();
        assert!(html.contains(" id=\"projects\""));
        assert_eq!(html.matches(" data-id=\"title\"").count(), 2);
        assert!(!html.contains(" id=\"title\""));
        assert!(html.contains("&lt;script&gt;&amp;&#13;"));
        assert!(html.contains("src=\"/a&quot;b\" alt=\"a&quot; onerror=&quot;x\""));
        assert!(html.contains("data-jot-key=\"&quot;&lt;one&gt;&quot;\""));
        assert!(html.contains(" disabled>OK</button>"));
        assert!(!html.contains("privateName") && !html.contains("/blocked"));
    }

    #[test]
    fn repeated_labels_belong_to_their_rows_in_static_and_hydratable_html() {
        let row = |key| {
            json!({"tag":"section","attrs":{"key":key},
                "aria":{"labelledby":"name","describedby":"shared"},
                "children":[{"tag":"heading","attrs":{"id":"name"},"content":["Guest"]}]
            })
        };
        let view = json!({"children":[
            {"tag":"text","attrs":{"id":"shared"},"aria":{"controls":"name"}},
            {"tag":"text","attrs":{"id":"jot-ref-1"}},
            row(0), row(1)
        ]});
        for html in [
            fragment(&view).unwrap(),
            crate::web::document("Guests", &view).unwrap(),
        ] {
            assert!(!html.contains("aria-controls="));
            assert!(!html.contains(" id=\"name\""));
            assert_eq!(html.matches(" data-id=\"name\"").count(), 2);
            assert_eq!(html.matches(" aria-describedby=\"shared\"").count(), 2);
            for n in [2, 3] {
                assert_eq!(html.matches(&format!(" id=\"jot-ref-{n}\"")).count(), 1);
                assert_eq!(
                    html.matches(&format!(" aria-labelledby=\"jot-ref-{n}\""))
                        .count(),
                    1
                );
            }
        }
    }

    #[test]
    fn native_fields_escape_text_and_never_embed_password_defaults() {
        let form = |kind: &str, value: Value| {
            fragment(&json!({"children":[
                {"tag":"form","children":[
                    {"tag":"field","field":1,"attrs":{"name":"body","label":"A & B","type":kind,"value":value},
                     "data":{"autocomplete":"off\" autofocus=\"true"}}
                ]}
            ]}))
        };
        let html = form("textarea", json!("\n</textarea><script>&")).unwrap();
        assert!(html.contains(">A &amp; B</label>"));
        assert!(html.contains("autocomplete=\"off&quot; autofocus=&quot;true\""));
        assert!(html.contains(">\n\n&lt;/textarea&gt;&lt;script&gt;&amp;</textarea>"));
        assert!(html.contains("method=\"dialog\" novalidate"));
        assert!(!html.contains("<script>"));
        assert!(form("password", json!("secret")).is_err());
        assert!(!form("password", json!("")).unwrap().contains(" value="));
        assert!(form("checkbox", json!(true)).unwrap().contains(" checked>"));
    }

    #[test]
    fn unsupported_or_ambiguous_controls_fail_the_build() {
        for tag in ["script", "tabs", "carousel"] {
            assert!(fragment(&json!({"children":[{"tag":tag}]})).is_err());
        }
        let link = json!({"tag":"link","attrs":{"url":"/test"},"data":{"fallback":true}});
        assert!(fragment(
            &json!({"children":[{"tag":"dialog","attrs":{"label":"Test"},"children":[link,link]}]})
        )
        .is_err());
    }
}
