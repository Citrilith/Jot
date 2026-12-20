//! A small shared set of page fields. No raw head markup or executable URLs.
use crate::{web::escape, Result};
use axum::http::Uri;
use serde_json::Value;
use std::fmt::Write;

const FIELDS: &[&str] = &[
    "title",
    "description",
    "canonical",
    "image",
    "imageAlt",
    "lang",
];

#[derive(Default)]
pub struct Page {
    pub tags: String,
    pub has_title: bool,
    pub lang: Option<String>,
}

pub(super) fn web_url(url: &str) -> bool {
    if !url.is_ascii() || url.contains(['\\', '#', '<', '>', '"', '`']) {
        return false;
    }
    let Ok(uri) = url.parse::<Uri>() else {
        return false;
    };
    let Some(authority) = uri.authority() else {
        return false;
    };
    let host = authority.host();
    let tail = authority.as_str().strip_prefix(host);
    matches!(uri.scheme_str(), Some("https" | "http"))
        && !host.is_empty()
        && !authority.as_str().contains(['@', '%'])
        && (tail == Some("") || uri.port_u16().is_some())
}

impl Page {
    pub fn new(source: &Value, overrides: Option<&Value>) -> Result<Self> {
        if let Some(values) = overrides {
            let map = values
                .as_object()
                .ok_or("Expected a JSON object for --page-meta.")?;
            if map.keys().any(|k| !FIELDS.contains(&k.as_str())) {
                return Err("Unknown page metadata. Use title, description, canonical, image, imageAlt or lang.".into());
            }
        }
        let field = |key: &str| -> Result<Option<&str>> {
            match overrides
                .and_then(|v| v.get(key))
                .or_else(|| source.get(key))
            {
                None | Some(Value::Null) => Ok(None),
                Some(Value::String(value))
                    if !value.trim().is_empty() && !value.contains(char::is_control) =>
                {
                    Ok(Some(value))
                }
                _ => Err(format!(
                    "Page {key} must be a non-empty string without control characters."
                )
                .into()),
            }
        };
        let title = field("title")?;
        let description = field("description")?;
        let canonical = field("canonical")?;
        let image = field("image")?;
        let alt = field("imageAlt")?;
        let lang = field("lang")?;
        if [canonical, image]
            .into_iter()
            .flatten()
            .any(|s| !web_url(s))
        {
            return Err("Use absolute HTTP(S) URLs without credentials or fragments for canonical and image.".into());
        }
        if alt.is_some() && image.is_none() {
            return Err("Page imageAlt requires image.".into());
        }
        if lang.is_some_and(|s| {
            s.len() > 64
                || !s.as_bytes()[0].is_ascii_alphabetic()
                || s.split('-')
                    .any(|part| part.is_empty() || !part.bytes().all(|b| b.is_ascii_alphanumeric()))
        }) {
            return Err("Use a language tag such as en or en-GB for lang.".into());
        }
        let mut tags = String::new();
        if let Some(s) = title {
            writeln!(tags, "<title>{}</title>", escape(s))?;
        }
        if let Some(s) = description {
            writeln!(tags, r#"<meta name="description" content="{}">"#, escape(s))?;
        }
        if let Some(s) = canonical {
            writeln!(tags, r#"<link rel="canonical" href="{}">"#, escape(s))?;
        }
        for (key, value) in [
            ("title", title),
            ("description", description),
            ("url", canonical),
            ("image", image),
            ("image:alt", alt),
        ] {
            if let Some(s) = value {
                writeln!(
                    tags,
                    r#"<meta property="og:{key}" content="{}">"#,
                    escape(s)
                )?;
            }
        }
        if image.is_some() {
            writeln!(
                tags,
                r#"<meta name="twitter:card" content="summary_large_image">"#
            )?;
        }
        Ok(Self {
            tags,
            has_title: title.is_some(),
            lang: lang.map(str::to_owned),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn overrides_escape_text_and_inherit_only_known_fields() {
        let page = Page::new(&json!({"theme":"dark","title":"First","description":"x & y","other":"<script>"}),
          Some(&json!({"title":"</title><script>","canonical":"https://example.org/1?q=a&x=4","lang":"en-US"}))).unwrap();
        assert_eq!(page.lang.as_deref(), Some("en-US"));
        assert!(page
            .tags
            .contains("<title>&lt;/title&gt;&lt;script&gt;</title>"));
        assert!(page.tags.contains("x &amp; y"));
        assert!(page.tags.contains("q=a&amp;x=4"));
        assert!(!page.tags.contains("<script>"));
        assert!(!page.tags.contains("First"));
    }
    #[test]
    fn invalid_metadata_fails_closed() {
        for url in [
            "javascript:alert(1)",
            "//example.org",
            "https:///no",
            "https://name:pass@example.org/",
            "https://example.org/#frag",
            "https://example.org:99999",
            "https://a\\b",
            "https://a.com\nx",
            "data:image/png,abc",
        ] {
            assert!(Page::new(&json!({"image":url}), None).is_err(), "{url}");
        }
        for value in [
            json!(false),
            json!({"theme":"x"}),
            json!({"canonical":42}),
            json!({"lang":"a b"}),
            json!({"imageAlt":"alone"}),
        ] {
            assert!(Page::new(&Value::Null, Some(&value)).is_err());
        }
    }
}
