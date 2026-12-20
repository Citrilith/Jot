//! Server styles are generated from checked properties. No selector, CSS fragment or arbitrary
//! string supplied by templates enters the stylesheet. Identical rows share one set of rules.
use crate::Result;
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashMap},
    fmt::Write,
};

#[derive(Default)]
pub struct Styles {
    pub css: String,
    cache: HashMap<String, usize>,
}

pub(crate) fn value(name: &str, input: &Value) -> Option<String> {
    let token = input.as_str().unwrap_or("");
    match name {
        "bg" | "color" | "borderColor" => match token {
            "primary" | "muted" | "accent" | "brand" | "onBrand" | "surface" | "canvas"
            | "line" | "success" | "warning" | "danger" => {
                Some(format!("var(--jot-color-{token})"))
            }
            v if v.len() == 7
                && v.starts_with('#')
                && v[1..].bytes().all(|b| b.is_ascii_hexdigit()) =>
            {
                Some(v.into())
            }
            _ => None,
        },
        "fontWeight" => Some(
            match token {
                "regular" => "400",
                "medium" => "500",
                "semibold" => "600",
                "bold" => "700",
                "heavy" => "800",
                _ => return None,
            }
            .into(),
        ),
        "dir" => match token {
            "row" => Some(token.into()),
            "col" => Some("column".into()),
            _ => None,
        },
        _ => {
            if let Some(length) = input.as_f64().filter(|n| n.is_finite() && *n >= 0.0) {
                return Some(if name == "fontSize" {
                    format!("{}rem", length / 16.0)
                } else {
                    format!("{length}px")
                });
            }
            let category = match name {
                "fontSize" => "font-",
                "radius" => "radius-",
                _ => "",
            };
            match token {
                "none" | "xs" | "sm" | "md" | "lg" | "xl" | "xxl" => {
                    Some(format!("var(--jot-{category}{token})"))
                }
                _ => None,
            }
        }
    }
}

fn declaration(out: &mut String, key: &str, v: &Value) -> Result<()> {
    let prop = match key {
        "bg" => "background",
        "color" => "color",
        "borderColor" => "border",
        "fontSize" => "font-size",
        "fontWeight" => "font-weight",
        "gap" => "gap",
        "pad" => "padding",
        "radius" => "border-radius",
        "dir" => "flex-direction",
        _ => return Ok(()),
    };
    let token =
        value(key, v).ok_or_else(|| format!("Expected a static {key} for server rendering."))?;
    let prefix = if key == "borderColor" {
        "1px solid "
    } else {
        ""
    };
    write!(out, "{prop}:{prefix}{token};")?;
    Ok(())
}

impl Styles {
    pub fn insert(&mut self, node: &Value) -> Result<Option<usize>> {
        let mut base = String::new();
        if let Some(attrs) = node["attrs"].as_object() {
            for (k, v) in attrs {
                declaration(&mut base, k, v)?;
            }
        }
        let mut widths: BTreeMap<u64, String> = BTreeMap::new();
        if let Some(map) = node["responsive"].as_object() {
            for (k, values) in map {
                for rule in values.as_array().into_iter().flatten() {
                    if let Some(min) = rule["min"].as_u64() {
                        declaration(widths.entry(min).or_default(), k, &rule["value"])?;
                    }
                }
            }
        }
        let mut rules = String::new();
        if !base.is_empty() {
            writeln!(rules, "#page [data-jot-style=\"@id\"]{{{base}}}")?;
        }
        for (width, entry) in widths {
            if !entry.is_empty() {
                writeln!(
                    rules,
                    "@media(min-width:{width}px){{#page [data-jot-style=\"@id\"]{{{entry}}}}}"
                )?;
            }
        }
        if rules.is_empty() {
            return Ok(None);
        }
        if let Some(id) = self.cache.get(&rules) {
            return Ok(Some(*id));
        }
        let id = self.cache.len();
        self.css.push_str(&rules.replace("@id", &id.to_string()));
        self.cache.insert(rules, id);
        Ok(Some(id))
    }
}
