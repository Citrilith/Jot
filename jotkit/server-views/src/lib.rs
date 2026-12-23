//! Render trusted, standalone Jot 0.6 templates and JSON data as Jot IR.
#![forbid(unsafe_code)]

use rquickjs::{function::Func, Context, Function, Runtime};
use serde_json::Value;
use std::{
    cell::RefCell,
    fmt,
    time::{Duration, Instant},
};
use unicode_segmentation::UnicodeSegmentation;

const COMPILER: &str = include_str!(concat!(env!("OUT_DIR"), "/template.js"));
const MAX_SOURCE: usize = 128 * 1024;
const MAX_DATA: usize = 512 * 1024;
const MAX_IR: usize = 2 * 1024 * 1024;

/// Diagnostics intentionally omit source text, request values and JS exceptions.
#[derive(Debug, PartialEq, Eq)]
pub enum Error {
    Limit,
    UnsafeInteger,
    Compiler,
    Template {
        code: String,
        line: u64,
        column: u64,
    },
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Limit => f.write_str("Jot server view exceeds a size or depth limit"),
            Self::UnsafeInteger => f.write_str("Jot server view requires safe JSON integers"),
            Self::Compiler => {
                f.write_str("Jot server view compilation failed or exceeded its budget")
            }
            Self::Template { code, line, column } => write!(f, "Jot {code} at {line}:{column}"),
        }
    }
}

impl std::error::Error for Error {}

// Bound recursion and allocation even when a caller constructed a Value
// directly. Never silently round a numeric ID crossing the JS boundary.
fn validate(value: &Value, depth: usize, left: &mut usize) -> Result<(), Error> {
    if depth > 64 || *left == 0 {
        return Err(Error::Limit);
    }
    *left -= 1;
    let cost = match value {
        Value::Number(n)
            if n.as_i64().is_some_and(|n| n.unsigned_abs() > (1 << 53) - 1)
                || n.as_u64().is_some_and(|n| n > (1 << 53) - 1) =>
        {
            return Err(Error::UnsafeInteger);
        }
        Value::String(s) => s.len(),
        Value::Array(items) => {
            for item in items {
                validate(item, depth + 1, left)?;
            }
            0
        }
        Value::Object(fields) => {
            for (name, item) in fields {
                *left = left.checked_sub(name.len()).ok_or(Error::Limit)?;
                validate(item, depth + 1, left)?;
            }
            0
        }
        _ => 0,
    };
    *left = left.checked_sub(cost).ok_or(Error::Limit)?;
    Ok(())
}

struct Engine {
    context: Context,
    runtime: Runtime,
}

fn deadline(runtime: &Runtime) {
    let end = Instant::now() + Duration::from_secs(1);
    runtime.set_interrupt_handler(Some(Box::new(move || Instant::now() >= end)));
}

impl Engine {
    fn new() -> rquickjs::Result<Self> {
        let runtime = Runtime::new()?;
        runtime.set_memory_limit(48 * 1024 * 1024);
        runtime.set_max_stack_size(512 * 1024);
        deadline(&runtime);
        let context = Context::full(&runtime)?;
        context.with(|ctx| {
            let globals = ctx.globals();
            globals.set(
                "jotLength",
                Func::from(|s: String| s.graphemes(true).count() as u32),
            )?;
            globals.set("jotBytes", Func::from(|s: String| s.len() as u32))?;
            ctx.eval::<(), _>(COMPILER)
        })?;
        Ok(Self { context, runtime })
    }

    fn render(&self, source: &str, input: &str) -> Result<Value, Error> {
        deadline(&self.runtime);
        let output = self
            .context
            .with(|ctx| -> rquickjs::Result<String> {
                let render: Function = ctx.globals().get("jotRender")?;
                render.call((source, input))
            })
            .map_err(|_| Error::Compiler)?;
        if output.len() > MAX_IR {
            return Err(Error::Limit);
        }
        let ir: Value = serde_json::from_str(&output).map_err(|_| Error::Compiler)?;
        if ir["jotl"] == "0.6" && ir["children"].is_array() {
            return Ok(ir);
        }
        Err(Error::Template {
            code: ir["code"].as_str().ok_or(Error::Compiler)?.to_owned(),
            line: ir["line"].as_u64().ok_or(Error::Compiler)?,
            column: ir["column"].as_u64().ok_or(Error::Compiler)?,
        })
    }
}

thread_local! {
    static ENGINE: RefCell<Option<Engine>> = const { RefCell::new(None) };
}

/// Render operator-supplied Jot source with fresh JSON data. Each calling
/// thread caches one compiled template and has its own bounded runtime.
/// Host code must authorize all data and validate action destinations.
pub fn render(source: &str, data: &Value) -> Result<Value, Error> {
    if source.len() > MAX_SOURCE {
        return Err(Error::Limit);
    }
    let mut left = MAX_DATA;
    validate(data, 0, &mut left)?;
    let input = serde_json::to_string(data).map_err(|_| Error::Compiler)?;
    if input.len() > MAX_DATA {
        return Err(Error::Limit);
    }
    ENGINE.with(|slot| {
        let mut engine = slot.try_borrow_mut().map_err(|_| Error::Compiler)?;
        if engine.is_none() {
            *engine = Some(Engine::new().map_err(|_| Error::Compiler)?);
        }
        let result = engine
            .as_ref()
            .ok_or(Error::Compiler)?
            .render(source, &input);
        if matches!(result, Err(Error::Compiler | Error::Limit)) {
            // Drop an interrupted or over-budget VM before serving another request.
            *engine = None;
        }
        result
    })
}
