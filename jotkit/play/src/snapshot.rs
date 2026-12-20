//! Validate persisted data against the newly compiled program, never against
//! a type supplied by storage. An empty list still has a checked element type.
use super::{invalid, Eval, Fault, Value, MAX_DEPTH, MAX_LIST, MAX_STRING};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

type Fields = BTreeMap<String, Shape>;

#[derive(Deserialize, Serialize)]
enum Shape {
    Int,
    Float,
    Bool,
    String,
    Unit,
    Option(Box<Shape>),
    List(Box<Shape>),
    Tuple(Vec<Shape>),
    Record(String),
    Result(Box<Shape>, Box<Shape>),
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Layout {
    cells: Fields,
    records: BTreeMap<String, Fields>,
}

impl Layout {
    pub(super) fn read(plan: &mut Value) -> Eval<Option<Self>> {
        plan.get_mut("stateTypes")
            .map(|v| serde_json::from_value(v.take()).map_err(|_| invalid()))
            .transpose()
    }

    fn object(&self, fields: &Fields, value: &Value, depth: u32) -> bool {
        value.as_object().is_some_and(|data| {
            data.len() == fields.len()
                && fields.iter().all(|(key, ty)| {
                    data.get(key)
                        .is_some_and(|item| self.matches(ty, item, depth + 1))
                })
        })
    }

    fn matches(&self, ty: &Shape, value: &Value, depth: u32) -> bool {
        if depth > MAX_DEPTH {
            return false;
        }
        let check = |kind, item| self.matches(kind, item, depth + 1);
        match ty {
            Shape::Int => value.as_i64().is_some_and(|n| i32::try_from(n).is_ok()),
            Shape::Float => value.as_f64().is_some_and(f64::is_finite),
            Shape::Bool => value.is_boolean(),
            Shape::String => value.as_str().is_some_and(|s| s.len() <= MAX_STRING),
            Shape::Unit => value.is_null(),
            Shape::Option(inner) => value.is_null() || check(inner, value),
            Shape::List(inner) => value
                .as_array()
                .is_some_and(|xs| xs.len() <= MAX_LIST && xs.iter().all(|v| check(inner, v))),
            Shape::Tuple(types) => value.as_array().is_some_and(|xs| {
                xs.len() == types.len() && types.iter().zip(xs).all(|(kind, v)| check(kind, v))
            }),
            Shape::Record(name) => self
                .records
                .get(name)
                .is_some_and(|fields| self.object(fields, value, depth)),
            Shape::Result(ok, err) => value.as_object().is_some_and(|obj| {
                obj.len() == 1
                    && (obj.get("$ok").is_some_and(|v| check(ok, v))
                        || obj.get("$err").is_some_and(|v| check(err, v)))
            }),
        }
    }

    fn encoded(&self) -> Result<Value, Fault> {
        serde_json::to_value(self).map_err(|_| Fault::new("invalid-save", "Invalid state layout."))
    }

    pub(super) fn attach(&self, saved: &mut Value) -> Result<(), Fault> {
        saved["layout"] = self.encoded()?;
        self.check(saved)
    }

    pub(super) fn check(&self, saved: &Value) -> Result<(), Fault> {
        if saved["layout"] != self.encoded()? {
            return Err(Fault::new("incompatible-save", "The saved fields changed."));
        }
        if !self.object(&self.cells, &saved["model"], 0) {
            return Err(Fault::new(
                "invalid-save",
                "The saved data has an invalid field.",
            ));
        }
        // Leave room for the restore command at the Wasm transport boundary.
        // Refuse the write while the browser still has the previous good copy.
        if !serde_json::to_vec(saved).is_ok_and(|data| data.len() <= super::MAX_INPUT - 128) {
            return Err(Fault::new(
                "save-too-large",
                "The preview save is too large.",
            ));
        }
        Ok(())
    }
}
