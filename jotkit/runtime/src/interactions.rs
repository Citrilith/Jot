//! Drag capabilities are local to a single validated frame. The host receives two
//! handles to pair, never a serialized object it must round-trip or expose to the OS.
use crate::{frame::Command, json, Fault, Model, Value};

#[derive(Clone)]
struct Endpoint<T> {
    kind: String,
    blocked: bool,
    data: T,
}

#[derive(Clone, Default)]
pub(crate) struct Transfers {
    sources: Vec<Endpoint<Value>>,
    targets: Vec<Endpoint<Command>>,
}

fn text(value: &Value) -> Result<&str, Fault> {
    value
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| Fault::new("invalid-interaction", "Expected a nonempty name."))
}

impl Transfers {
    pub fn register(&mut self, node: &mut Value, blocked: bool) -> Result<(), Fault> {
        let tag = &node["tag"];
        if matches!(
            tag.as_str(),
            Some("popover" | "drawer" | "dialog" | "disclosure")
        ) {
            text(&node["attrs"]["label"])?;
            if let Some(label) = node["aria"].get("label") {
                text(label)?;
            }
            for key in ["title", "cancel"] {
                if let Some(value) = node["attrs"].get(key) {
                    text(value)?;
                }
            }
            if node["on"].get("press").is_some() {
                return Err(Fault::new(
                    "invalid-interaction",
                    "The trigger opens its content.",
                ));
            }
        }

        let source = node.get("_drag").is_some();
        let target = node["on"].get("drop").is_some();
        if node.get("drag").is_some() || node.get("drop").is_some() {
            return Err(Fault::new(
                "invalid-interaction",
                "Only JotKit issues transfer handles.",
            ));
        }
        if !source && !target {
            return Ok(());
        }
        if !matches!(tag.as_str(), Some("flex" | "card" | "section" | "article"))
            || node["on"].get("press").is_some()
            || node["aria"]["hidden"] == true
        {
            return Err(Fault::new(
                "invalid-interaction",
                "Use a labeled layout for drag and drop.",
            ));
        }
        text(&node["aria"]["label"])?;
        if source {
            let mut item = node.as_object_mut().unwrap().remove("_drag").unwrap();
            let kind = text(&item["kind"])?.to_owned();
            let value = item
                .as_object_mut()
                .and_then(|o| o.remove("value"))
                .ok_or_else(|| Fault::new("invalid-interaction", "A drag needs a value."))?;
            node["drag"] = json!({"id":self.sources.len(),"kind":kind});
            self.sources.push(Endpoint {
                kind,
                blocked,
                data: value,
            });
        }
        if target {
            let action = node["on"].as_object_mut().unwrap().remove("drop").unwrap();
            if node["on"].as_object().is_some_and(|on| on.is_empty()) {
                node.as_object_mut().unwrap().remove("on");
            }
            let kind = text(&action["kind"])?.to_owned();
            let command = Command::read(&action, true)?
                .ok_or_else(|| Fault::new("invalid-interaction", "A drop needs an action."))?;
            if action.get("payload").is_some() || command.name.starts_with("form.") {
                return Err(Fault::new(
                    "invalid-interaction",
                    "A drop needs a local action with a final parameter.",
                ));
            }
            node["drop"] = json!({"id":self.targets.len(),"kind":kind});
            self.targets.push(Endpoint {
                kind,
                blocked,
                data: command,
            });
        }
        Ok(())
    }

    pub fn dispatch<M: Model>(
        &self,
        model: &mut M,
        source: usize,
        target: usize,
    ) -> Result<(), Fault> {
        let item = self
            .sources
            .get(source)
            .ok_or_else(|| Fault::new("unknown-source", source))?;
        let zone = self
            .targets
            .get(target)
            .ok_or_else(|| Fault::new("unknown-target", target))?;
        if item.blocked || zone.blocked {
            return Err(Fault::new(
                "disabled",
                if item.blocked { source } else { target },
            ));
        }
        if item.kind != zone.kind {
            return Err(Fault::new(
                "incompatible-drop",
                "This target accepts a different type.",
            ));
        }
        if zone.data.run(model, Some(&item.data))?.is_some() {
            return Err(Fault::new(
                "invalid-interaction",
                "Use a local action for a drop.",
            ));
        }
        Ok(())
    }
}

/// Bounds and bindings belong to the frame that rendered the control. A host
/// may select a page in range, never supply the name of a state cell or action.
#[derive(Clone)]
pub(crate) struct Pager {
    pages: i32,
    blocked: bool,
    binding: Option<String>,
    change: Option<Command>,
}

impl Pager {
    pub fn read(node: &Value, blocked: bool) -> Result<Self, Fault> {
        let attrs = &node["attrs"];
        let count = |name: &str| {
            attrs[name]
                .as_i64()
                .and_then(|v| i32::try_from(v).ok())
                .filter(|v| *v > 0)
                .ok_or_else(|| Fault::new("invalid-pagination", "Use positive Int page numbers."))
        };
        let pages = count("pages")?;
        if count("value")? > pages {
            return Err(Fault::new(
                "invalid-pagination",
                "The page exceeds the total.",
            ));
        }
        let binding = attrs.get("bind").map(text).transpose()?.map(str::to_owned);
        let change = Command::read(&node["on"]["change"], true)?;
        if binding.is_none() && change.is_none() {
            return Err(Fault::new(
                "invalid-pagination",
                "Supply a binding or change handler.",
            ));
        }
        Ok(Self {
            pages,
            blocked,
            binding,
            change,
        })
    }

    pub fn select<M: Model>(&self, model: &mut M, page: i32) -> Result<(), Fault> {
        if self.blocked {
            return Err(Fault::new("disabled", "Pagination is disabled."));
        }
        if !(1..=self.pages).contains(&page) {
            return Err(Fault::new("page-out-of-range", page));
        }
        let value = json!(page);
        if let Some(name) = &self.binding {
            model.bind(name, value.clone())?;
        }
        if let Some(change) = &self.change {
            if change.run(model, Some(&value))?.is_some() {
                return Err(Fault::new(
                    "invalid-pagination",
                    "Use a local action for a page change.",
                ));
            }
        }
        Ok(())
    }
}

pub(crate) fn validate_group(node: &Value) -> Result<(), Fault> {
    let tag = node["tag"].as_str().unwrap_or_default();
    let kids = node["children"].as_array().map_or(&[][..], Vec::as_slice);
    let invalid = |detail: &str| Fault::new("invalid-interaction", detail.to_owned());
    let attrs = &node["attrs"];
    let variant = node.get("variant");
    if let Some(kind) = variant {
        let valid = match tag {
            "tabs" => matches!(
                kind.as_str(),
                Some("segmented" | "underline" | "pills" | "tiles")
            ),
            "accordion" => matches!(kind.as_str(), Some("grouped" | "cards" | "plain")),
            "pagination" => kind == "compact",
            "carousel" => matches!(
                kind.as_str(),
                Some("snap" | "slideshow" | "paged" | "gallery" | "spotlight")
            ),
            _ => true,
        };
        if !valid {
            return Err(invalid("Unsupported control layout."));
        }
    }
    match tag {
        "drawer" => {
            if attrs
                .get("edge")
                .is_some_and(|v| !matches!(v.as_str(), Some("start" | "end" | "bottom")))
                || attrs
                    .get("presentation")
                    .is_some_and(|v| !matches!(v.as_str(), Some("attached" | "floating" | "full")))
                || attrs.get("keepOpen").is_some_and(|v| !v.is_boolean())
                || attrs.get("width").is_some_and(|v| {
                    !v.as_f64().is_some_and(|w| w > 0.0) || attrs["presentation"] == "full"
                })
            {
                return Err(invalid("Invalid drawer configuration."));
            }
        }
        "carousel" => {
            if attrs.get("fullscreen").is_some_and(|v| !v.is_boolean()) {
                return Err(invalid("Use a boolean for fullscreen."));
            }
            if attrs.get("viewer").is_some_and(|v| {
                !matches!(
                    v.as_str(),
                    Some("full" | "lightbox" | "filmstrip" | "details")
                )
            }) {
                return Err(invalid("Invalid carousel viewer."));
            }
            if matches!(node["variant"].as_str(), Some("gallery" | "spotlight"))
                && attrs.get("item-width").is_some()
            {
                return Err(invalid("This carousel shows a full slide."));
            }
        }
        "pagination" => {
            if attrs
                .get("window")
                .is_some_and(|w| node["variant"] == "compact" || !matches!(w.as_u64(), Some(1..=7)))
            {
                return Err(invalid("Use 1 to 7 numbered pages or a compact count."));
            }
        }
        "accordion" | "tabs" => {
            let (child, key) = if tag == "tabs" {
                ("tab", "selected")
            } else {
                ("disclosure", "open")
            };
            if kids.iter().any(|c| c["tag"] != child) {
                return Err(invalid("Unexpected child in group."));
            }
            if node["attrs"]["multiple"] != true
                && kids.iter().filter(|c| c["attrs"][key] == true).count() > 1
            {
                return Err(invalid("Choose one initial section."));
            }
        }
        "tab" => {
            text(&node["attrs"]["label"])?;
        }
        "breadcrumbs" => {
            let mut items = kids.iter().filter(|c| c["tag"] != "slot");
            if let Some(last) = items.next_back() {
                if last["tag"] != "text"
                    || items.any(|n| n["tag"] != "button" && n["tag"] != "link")
                {
                    return Err(invalid(
                        "Use links or buttons, then text for the current page.",
                    ));
                }
            }
        }
        _ => {}
    }
    Ok(())
}
