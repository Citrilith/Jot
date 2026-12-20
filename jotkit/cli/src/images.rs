//! Target-specific image candidates. The host owns the assets and any resizing.
use crate::{metadata::web_url, web::escape, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, fmt::Write};

pub type Catalog = BTreeMap<String, Image>;
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Image {
    sizes: String,
    sources: Vec<Source>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Source {
    src: String,
    width: u32,
}

fn image_url(s: &str) -> bool {
    s.bytes().all(|b| b.is_ascii_graphic())
        && !s.contains([',', '\\', '<', '>', '"', '#', '`'])
        && ((s.starts_with('/') && !s.starts_with("//"))
            || (s.starts_with("https://") && web_url(s)))
}

fn size(token: &str, viewport: bool) -> bool {
    ["px", "rem", "vw"].iter().any(|unit| {
        if !viewport && *unit == "vw" {
            return false;
        }
        token.strip_suffix(unit).is_some_and(|n| {
            !n.starts_with('0')
                && n.bytes().all(|b| b.is_ascii_digit())
                && n.parse::<u32>().is_ok_and(|x| (1..=65535).contains(&x))
        })
    })
}

fn valid_sizes(value: &str) -> bool {
    if !value.is_ascii() || value.len() > 512 || value.contains(char::is_control) {
        return false;
    }
    let mut parts = value.rsplit(',');
    if !size(parts.next().unwrap().trim(), true) {
        return false;
    }
    parts.all(|entry| {
        let entry = entry.trim();
        let Some(query) = entry
            .strip_prefix("(max-width:")
            .or_else(|| entry.strip_prefix("(min-width:"))
        else {
            return false;
        };
        let Some((boundary, length)) = query.split_once(')') else {
            return false;
        };
        size(boundary.trim(), false) && size(length.trim(), true)
    })
}

pub fn read(value: Value) -> Result<Catalog> {
    let catalog: Catalog = serde_json::from_value(value).map_err(|_| {
        "Expected an image manifest with sizes and a list of {src,width} sources per URL."
    })?;
    for (url, image) in &catalog {
        if !image_url(url) || !valid_sizes(&image.sizes) || !(1..=32).contains(&image.sources.len())
        {
            return Err("Expected an image URL, sizes in px, rem or vw, and 1-32 sources.".into());
        }
        let mut last = 0;
        for source in &image.sources {
            if !image_url(&source.src) || source.width <= last || source.width > 65535 {
                return Err("Use root-relative or HTTPS image URLs and increasing integer widths up to 65535.".into());
            }
            last = source.width;
        }
    }
    Ok(catalog)
}

pub fn attributes(out: &mut String, src: &str, images: Option<&Catalog>) -> Result<()> {
    if let Some(image) = images.and_then(|catalog| catalog.get(src)) {
        let candidates = image
            .sources
            .iter()
            .map(|s| format!("{} {}w", s.src, s.width))
            .collect::<Vec<_>>()
            .join(", ");
        write!(
            out,
            " sizes=\"{}\" srcset=\"{}\"",
            escape(&image.sizes),
            escape(&candidates)
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validate_candidates_as_single_urls_and_lengths() {
        for url in [
            "x",
            "javascript:run()",
            "//site/x",
            "/a,b",
            "/a b",
            "/a\nb",
            "/a\\b",
            "https://name@site/path",
            "https:///path",
        ] {
            assert!(!image_url(url), "{url}");
        }
        assert!(image_url("https://example.org/a%20b?x=2&h=4"));
        assert!(valid_sizes(
            "(max-width: 40rem) 100vw, (min-width: 1024px) 50vw, 480px"
        ));
        for bad in [
            "0px",
            "50%",
            "(min-width: 5px)",
            "(max-width: 0px) 2px, 80vw",
            "url(test)",
            "2px, 3px",
        ] {
            assert!(!valid_sizes(bad), "{bad}");
        }
        let image = json!({"/a":{"sources":[{"src":"/x","width":20},{"src":"/y","width":20}],"sizes":"100vw"}});
        assert!(read(image).is_err());
    }
}
