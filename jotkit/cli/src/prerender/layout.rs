//! A checked layout is usable before JavaScript and on a static page.
//! All selectors are generated. Never interpolate arbitrary attribute values.
use super::Result;
use crate::presentation::value;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fmt::Write,
};

fn length(v: &Value) -> Result<f64> {
    v.as_f64()
        .filter(|n| n.is_finite() && *n >= 0.)
        .ok_or_else(|| "Invalid grid length.".into())
}

fn tracks(v: &Value) -> Result<String> {
    if let Some(list) = v.as_array() {
        let mut out = Vec::new();
        for track in list {
            let px = |k: &str| length(&track[k]);
            out.push(match track["kind"].as_str() {
                Some("flex") => format!(
                    "minmax({}px,{}fr)",
                    if track["min"].is_null() {
                        0.
                    } else {
                        px("min")?
                    },
                    px("factor")?
                ),
                Some("fixed") if track["size"].is_number() => format!("{}px", px("size")?),
                Some("fixed") => format!("minmax({}px,{}px)", px("min")?, px("max")?),
                Some("auto") => "auto".into(),
                _ => return Err("Unsupported grid track for initial HTML.".into()),
            });
        }
        return Ok(out.join(" "));
    }
    match v["mode"].as_str() {
        Some("count") => Ok(format!(
            "repeat({},minmax(0,1fr))",
            v["max"].as_u64().ok_or("Invalid column count.")?
        )),
        Some("fit") => Ok(format!(
            "repeat(auto-fit,minmax(min(100%,{}px),1fr))",
            length(&v["min"])?
        )),
        Some("fixed") => Ok(format!("{}px", length(&v["size"])?)),
        Some("auto") => Ok("auto".into()),
        _ => Err("Unsupported grid track for initial HTML.".into()),
    }
}

fn declarations(tag: &str, a: &Value) -> Result<String> {
    let mut css = String::new();
    for (k, prop) in [
        ("gap", "gap"),
        ("pad", "padding"),
        ("fontSize", "font-size"),
        ("fontWeight", "font-weight"),
        ("color", "color"),
        ("radius", "border-radius"),
        ("bg", "background-color"),
        ("borderColor", "border-color"),
    ] {
        if let Some(v) = value(k, &a[k]) {
            write!(css, "{prop}:{v};")?;
            if k == "bg" {
                css.push_str("background-image:none;");
            }
            if k == "borderColor" {
                css.push_str("border-style:solid;border-width:1px;");
            }
        }
    }
    if let Some(grow) = a["grow"].as_f64() {
        write!(css, "flex-grow:{grow};")?;
    }
    if tag == "flex" {
        if let Some(dir @ ("row" | "col")) = a["dir"].as_str() {
            write!(
                css,
                "flex-direction:{};",
                if dir == "row" { "row" } else { "column" }
            )?;
        }
        if let Some(wrap) = a["wrap"].as_bool() {
            write!(css, "flex-wrap:{};", if wrap { "wrap" } else { "nowrap" })?;
        }
        if let Some(align @ ("start" | "center" | "end" | "baseline" | "stretch")) =
            a["align"].as_str()
        {
            write!(css, "align-items:{align};")?;
        }
        match a["justify"].as_str() {
            Some(v @ ("between" | "around" | "evenly")) => {
                write!(css, "justify-content:space-{v};")?
            }
            Some(v @ ("end" | "center" | "start")) => write!(css, "justify-content:{v};")?,
            _ => {}
        }
    }
    if matches!(tag, "heading" | "text") {
        if let Some(align @ ("start" | "center" | "end")) = a["align"].as_str() {
            write!(css, "text-align:{align};")?;
        }
    }
    if tag == "grid" {
        for (attr, prop) in [
            ("cols", "grid-template-columns"),
            (
                "rows",
                if a["rows"]["mode"].is_string() {
                    "grid-auto-rows"
                } else {
                    "grid-template-rows"
                },
            ),
        ] {
            if !a[attr].is_null() {
                write!(css, "{prop}:{};", tracks(&a[attr])?)?;
            }
        }
        for (attr, prop) in [("gap-row", "row-gap"), ("gap-col", "column-gap")] {
            if let Some(v) = value(attr, &a[attr]) {
                write!(css, "{prop}:{v};")?;
            }
        }
    }
    if tag == "image" {
        for k in ["width", "height"] {
            if let Some(v) = value(k, &a[k]) {
                write!(css, "{k}:{v};")?;
            }
        }
        if let Some(ratio) = a["ratio"].as_f64().filter(|n| *n > 0.0) {
            write!(css, "aspect-ratio:{ratio};")?;
        }
        if let Some(fit @ ("cover" | "contain" | "fill")) = a["fit"].as_str() {
            write!(css, "object-fit:{fit};")?;
        }
    }
    Ok(css)
}

#[derive(Default)]
pub(super) struct Rules {
    pub css: String,
    container: bool,
    seen: HashSet<String>,
}

impl Rules {
    pub fn new(container: bool) -> Self {
        let mut rules = Self {
            container,
            ..Default::default()
        };
        if container {
            rules
                .css
                .push_str(".jot-screen[data-jot-container]{container:jot / inline-size;}\n");
        }
        rules
    }

    pub fn write(&mut self, out: &mut String, tag: &str, n: &Value) -> Result<()> {
        let a = &n["attrs"];
        if tag == "flex" && a["wrap"] == true {
            out.push_str(" data-wrap");
        }
        if ["color", "borderColor", "bg"]
            .iter()
            .any(|k| !a[*k].is_null())
        {
            out.push_str(" data-styled");
        }
        if !a["color"].is_null() {
            out.push_str(" data-ink");
        }
        let base = declarations(tag, a)?;
        let Some(responsive) = n["responsive"].as_object().filter(|map| !map.is_empty()) else {
            if !base.is_empty() {
                write!(out, " style=\"{base}\"")?;
            }
            return Ok(());
        };
        let mut widths = BTreeMap::<u64, String>::new();
        for (key, items) in responsive {
            for entry in items.as_array().ok_or("Invalid breakpoint list.")? {
                let min = entry["min"]
                    .as_u64()
                    .ok_or("Expected a breakpoint in pixels.")?;
                let mut attrs = Value::Null;
                attrs[key] = entry["value"].clone();
                let css = declarations(tag, &attrs)?;
                if css.is_empty() {
                    return Err(format!(
                        "Cannot render responsive {key} on {tag} in initial HTML."
                    )
                    .into());
                }
                let rule = widths.entry(min).or_default();
                rule.push_str(&css);
                if key == "wrap" {
                    let basis = if entry["value"] == true { "7em" } else { "0%" };
                    write!(rule, "--jot-button-basis:{basis};")?;
                }
            }
        }
        let test = if self.container {
            "@container jot "
        } else {
            "@media "
        };
        let selector = ".jot-screen [data-jot][data-jot-rule=\"@key\"]";
        let mut block = String::new();
        if !base.is_empty() {
            writeln!(block, "{selector}{{{base}}}")?;
        }
        for (width, css) in widths {
            writeln!(block, "{test}(min-width:{width}px){{{selector}{{{css}}}}}")?;
        }
        let key = format!("{:x}", Sha256::digest(&block));
        let id = &key[..24];
        if self.seen.insert(id.to_string()) {
            self.css.push_str(&block.replace("@key", id));
        }
        write!(out, " data-jot-rule=\"{id}\"")?;
        Ok(())
    }
}
