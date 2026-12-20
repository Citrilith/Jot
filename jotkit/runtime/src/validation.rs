//! Form rules run in the model, independent of browser or platform widget validation.
use crate::{json, length, Fault, Model, Value};
use std::collections::HashSet;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Timing {
    Adaptive,
    Input,
    Blur,
    Submit,
}

impl Timing {
    pub fn read(value: &Value, inherited: Self) -> Result<Self, Fault> {
        match value.as_str() {
            Some("adaptive") => Ok(Self::Adaptive),
            Some("input") => Ok(Self::Input),
            Some("blur") => Ok(Self::Blur),
            Some("submit") => Ok(Self::Submit),
            None if value.is_null() => Ok(inherited),
            _ => Err(Fault::new("invalid-validation-mode", value.clone())),
        }
    }
}

#[derive(Clone)]
pub(crate) struct Rules {
    pub kind: String,
    pub timing: Timing,
    attrs: Value,
    choices: HashSet<Value>,
    #[cfg(feature = "patterns")]
    pattern: Option<regex::Regex>,
}

fn date(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' || !s.is_ascii() {
        return false;
    }
    if !bytes
        .iter()
        .enumerate()
        .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
    {
        return false;
    }
    let year = s[..4].parse::<u32>().unwrap_or_default();
    let month = s[5..7].parse::<u32>().unwrap_or_default();
    let day = s[8..].parse::<u32>().unwrap_or_default();
    let max = match month {
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => 0,
    };
    year > 0 && day > 0 && day <= max
}

// These are input hints. An application's service still validates its own requests.
fn email(s: &str) -> bool {
    let Some((user, domain)) = s.split_once('@') else {
        return false;
    };
    !user.is_empty()
        && !domain.is_empty()
        && !domain.contains('@')
        && !s.chars().any(|c| c.is_whitespace() || c.is_control())
        && domain
            .split('.')
            .all(|part| !part.is_empty() && !part.starts_with('-') && !part.ends_with('-'))
}
fn url(s: &str) -> bool {
    let Some((scheme, value)) = s.split_once(':') else {
        return false;
    };
    scheme.starts_with(|c: char| c.is_ascii_alphabetic())
        && scheme
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c))
        && !value.is_empty()
        && !s.chars().any(|c| c.is_whitespace() || c.is_control())
        && (!matches!(scheme.to_lowercase().as_str(), "http" | "https")
            || value
                .strip_prefix("//")
                .is_some_and(|rest| !rest.is_empty() && !rest.starts_with(['/', '?', '#'])))
}

impl Rules {
    pub fn read(attrs: &Value, inherited: Timing) -> Result<Self, Fault> {
        let kind = attrs["type"].as_str().unwrap_or("text").to_owned();
        let timing = Timing::read(&attrs["validateOn"], inherited)?;
        let mut choices = HashSet::new();
        if matches!(kind.as_str(), "select" | "radio") {
            let options = attrs["options"]
                .as_array()
                .ok_or_else(|| Fault::new("invalid-options", "Missing choices."))?;
            for option in options {
                let (value, label) = if option.is_string() {
                    (option, option)
                } else {
                    (&option["value"], &option["label"])
                };
                if !label.as_str().is_some_and(|s| !s.trim().is_empty())
                    || !(value.is_string() || value.is_i64())
                    || !choices.insert(value.clone())
                {
                    return Err(Fault::new(
                        "invalid-options",
                        "Expected unique values and nonempty labels.",
                    ));
                }
            }
        }
        let invalid = |key: &str| Fault::new("invalid-constraint", key.to_owned());
        for key in ["min", "max", "step", "minLength", "maxLength", "pattern"] {
            let Some(value) = attrs.get(key) else {
                continue;
            };
            let valid = match key {
                "min" | "max" if kind == "date" => value.as_str().is_some_and(date),
                "min" | "max" => kind == "number" && value.is_number(),
                "step" => kind == "number" && value.as_f64().is_some_and(|n| n > 0.0),
                "minLength" | "maxLength" | "pattern"
                    if matches!(
                        kind.as_str(),
                        "checkbox" | "select" | "radio" | "number" | "date"
                    ) =>
                {
                    false
                }
                "minLength" | "maxLength" => value.is_u64(),
                "pattern" => value.is_string(),
                _ => false,
            };
            if !valid {
                return Err(invalid(key));
            }
        }
        if matches!((attrs["min"].as_f64(), attrs["max"].as_f64()), (Some(a), Some(b)) if a > b)
            || matches!((attrs["min"].as_str(), attrs["max"].as_str()), (Some(a), Some(b)) if a > b)
            || matches!((attrs["minLength"].as_u64(), attrs["maxLength"].as_u64()), (Some(a), Some(b)) if a > b)
        {
            return Err(invalid("minimum exceeds maximum"));
        }
        #[cfg(feature = "patterns")]
        let pattern = attrs["pattern"]
            .as_str()
            .map(|source| {
                regex::RegexBuilder::new(&format!(r"\A(?:{source})\z"))
                    .size_limit(2 * 1024 * 1024)
                    .build()
                    .map_err(|e| Fault::new("invalid-pattern", e.to_string()))
            })
            .transpose()?;
        #[cfg(not(feature = "patterns"))]
        if attrs.get("pattern").is_some() {
            return Err(Fault::new(
                "unsupported-constraint",
                "Enable the patterns feature to use pattern.",
            ));
        }
        Ok(Self {
            kind,
            timing,
            choices,
            attrs: attrs.clone(),
            #[cfg(feature = "patterns")]
            pattern,
        })
    }

    pub fn initial(&self) -> Result<Value, Fault> {
        let value = self
            .attrs
            .get("value")
            .cloned()
            .unwrap_or_else(|| match self.kind.as_str() {
                "checkbox" => json!(false),
                "number" | "select" | "radio" => Value::Null,
                _ => json!(""),
            });
        self.check_type(&value)?;
        Ok(value)
    }

    /// Structural errors reject a transaction. User-correctable errors remain in the draft.
    pub fn check_type(&self, value: &Value) -> Result<(), Fault> {
        let ok = match self.kind.as_str() {
            "checkbox" => value.is_boolean(),
            "number" => value.is_null() || value.is_number(),
            "select" | "radio" => value.is_null() || self.choices.contains(value),
            _ => value.is_string(),
        };
        if ok {
            Ok(())
        } else {
            Err(Fault::new(
                "type-mismatch",
                format!("Invalid {} field value.", self.kind),
            ))
        }
    }

    pub fn check<M: Model>(&self, value: &Value, model: &M) -> Result<(), Fault> {
        let attrs = &self.attrs;
        let empty =
            value.is_null() || (value.as_str() == Some("") && !self.choices.contains(value));
        if attrs["required"] == true && (empty || value == false) {
            return Err(Fault::new("required", "This field is required."));
        }
        if !empty {
            if let Some(n) = value.as_f64() {
                let min = attrs["min"].as_f64();
                if let Some(v) = min.filter(|v| n < *v) {
                    return Err(Fault::new("min", format!("Enter at least {v}.")));
                }
                if let Some(v) = attrs["max"].as_f64().filter(|v| n > *v) {
                    return Err(Fault::new("max", format!("Enter at most {v}.")));
                }
                if let Some(v) = attrs["step"].as_f64() {
                    let steps = (n - min.unwrap_or(0.0)) / v;
                    if !steps.is_finite() || (steps - steps.round()).abs() > 1e-9 {
                        return Err(Fault::new("step", format!("Use increments of {v}.")));
                    }
                }
            }
            if let Some(s) = value.as_str() {
                match self.kind.as_str() {
                    "email" if !email(s) => {
                        return Err(Fault::new("email", "Enter an email address."))
                    }
                    "url" if !url(s) => return Err(Fault::new("url", "Enter an absolute URL.")),
                    "date" => {
                        if !date(s) {
                            return Err(Fault::new("date", "Enter a valid date."));
                        }
                        if let Some(min) = attrs["min"].as_str().filter(|v| s < *v) {
                            return Err(Fault::new("min", format!("Choose {min} or later.")));
                        }
                        if let Some(max) = attrs["max"].as_str().filter(|v| s > *v) {
                            return Err(Fault::new("max", format!("Choose {max} or earlier.")));
                        }
                    }
                    _ => {}
                }
                if let Some(min) = attrs["minLength"]
                    .as_u64()
                    .filter(|v| (length(s) as u64) < *v)
                {
                    return Err(Fault::new(
                        "minLength",
                        format!("Enter at least {min} characters."),
                    ));
                }
                if let Some(max) = attrs["maxLength"]
                    .as_u64()
                    .filter(|v| (length(s) as u64) > *v)
                {
                    return Err(Fault::new(
                        "maxLength",
                        format!("Enter at most {max} characters."),
                    ));
                }
                #[cfg(feature = "patterns")]
                if self.pattern.as_ref().is_some_and(|p| !p.is_match(s)) {
                    return Err(Fault::new("pattern", "Use the requested format."));
                }
            }
        }
        if let Some(name) = attrs["validate"].as_str() {
            model.validate_field(name, value.clone())?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::{Deserialize, Serialize};
    #[derive(Clone, Default, Serialize, Deserialize)]
    struct Sample;

    impl Model for Sample {
        const SCHEMA: &'static str = "test";
        fn render(&self) -> Result<Value, Fault> {
            Ok(json!({"jotl":"0.6","children":[]}))
        }
        fn call(&mut self, _: &str, _: &[Value]) -> Result<(), Fault> {
            unreachable!()
        }
        fn validate_field(&self, name: &str, value: Value) -> Result<(), Fault> {
            assert_eq!(name, "noSpaces");
            if value.as_str().unwrap().contains(' ') {
                return Err(Fault::new("custom", json!({"reason":"space"})));
            }
            Ok(())
        }
    }
    fn result(attrs: Value, value: Value) -> Result<(), Fault> {
        let rules = Rules::read(&attrs, Timing::Adaptive)?;
        rules.check_type(&value)?;
        rules.check(&value, &Sample)
    }
    #[test]
    fn constraints_respect_value_types_and_grapheme_length() {
        let username = json!({"minLength":2,"maxLength":6,"required":true,"validate":"noSpaces"});
        assert_eq!(
            result(username.clone(), json!("")).unwrap_err().code,
            "required"
        );
        assert_eq!(
            result(username.clone(), json!("👩‍💻")).unwrap_err().code,
            "minLength"
        );
        assert_eq!(
            result(username.clone(), json!("A B")).unwrap_err().detail["reason"],
            "space"
        );
        result(username, json!("A👩‍💻")).unwrap();
        assert_eq!(
            result(json!({"type":"checkbox","required":true}), json!(false))
                .unwrap_err()
                .code,
            "required"
        );
        result(json!({"type":"checkbox"}), json!(false)).unwrap();
        let field = json!({"type":"number","min":0.1,"max":6,"step":0.1});
        result(field.clone(), json!(0.3)).unwrap();
        assert_eq!(result(field.clone(), json!(9)).unwrap_err().code, "max");
        assert_eq!(result(field.clone(), json!(-1)).unwrap_err().code, "min");
        assert_eq!(result(field, json!(0.25)).unwrap_err().code, "step");
    }
    #[test]
    fn dates_email_and_url_shape() {
        assert!(!date("2019-02-29"));
        assert!(!date("2024-12-32"));
        assert!(date("2024-02-29"));
        assert!(!date("0000-01-01"));
        assert!(!date("2022-04-31"));
        assert_eq!(
            result(
                json!({"type":"date","max":"2020-01-01"}),
                json!("2024-02-29")
            )
            .unwrap_err()
            .code,
            "max"
        );
        assert!(email("jacob@example.com"));
        assert!(!email("a@@example.com"));
        assert!(!email("a@"));
        assert!(url("https://example.org"));
        assert!(!url("https://"));
        assert!(!url("https:"));
    }
    #[test]
    fn choice_keys_preserve_their_types() {
        let attrs =
            json!({"type":"radio","options":[{"label":"A","value":1},{"label":"B","value":"1"}]});
        result(attrs.clone(), json!(1)).unwrap();
        result(attrs.clone(), json!("1")).unwrap();
        assert_eq!(result(attrs, json!(2)).unwrap_err().code, "type-mismatch");
        assert_eq!(
            result(json!({"type":"select","options":["x","x"]}), json!("x"))
                .unwrap_err()
                .code,
            "invalid-options"
        );
    }
    #[cfg(feature = "patterns")]
    #[test]
    fn patterns_match_the_entire_value_and_invalid_patterns_fail() {
        let attrs = json!({"pattern":"[a-z]{2}|[0-9]{3}"});
        result(attrs.clone(), json!("ab")).unwrap();
        result(attrs.clone(), json!("123")).unwrap();
        assert_eq!(result(attrs, json!("ab!")).unwrap_err().code, "pattern");
        assert_eq!(
            result(json!({"pattern":"["}), json!("abc"))
                .unwrap_err()
                .code,
            "invalid-pattern"
        );
    }
    #[cfg(not(feature = "patterns"))]
    #[test]
    fn missing_optional_support_is_explicit() {
        assert_eq!(
            result(json!({"pattern":"a"}), json!("a")).unwrap_err().code,
            "unsupported-constraint"
        );
    }
}
