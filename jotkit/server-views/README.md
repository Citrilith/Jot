# Jot server views

Render a trusted, standalone [Jot 0.6 template](../../spec/EDITION-0.6.md) with fresh JSON data for each request. This unpublished Rust library bundles the repository compiler with Bun at build time. The server runs the fixed bundle in QuickJS. No Bun or Node process runs during requests.

```rust
let ir = jot_server_views::render(
    ">> document:\n  > heading.1: &title <\n<< document",
    &serde_json::json!({"title":"Today’s program"}),
)?;
assert_eq!(ir["children"][0]["content"][0], "Today’s program");
```

The host chooses the template and which fields the requester may see. This library expands loops, expressions and bindings into **data-only IR**. Text remains plain text, including literal angle brackets. An HTML host must escape it in the appropriate context, validate all destinations and explicitly authorize every action. No script, import loader or action dispatcher is available to the template. Error reports omit request values.

Each calling thread caches its most recently compiled template. A source change replaces it on the next call. Use a bounded worker pool for request handling. The source limit is 128 KiB, the JSON input limit is 512 KiB with 64 levels of nesting, and the result limit is 2 MiB. Each QuickJS instance has a 48 MiB heap limit, a 512 KiB stack limit and a one-second interrupt deadline per render. The deadline is cooperative. Resource limits do not make arbitrary visitor-supplied templates safe.

For a working HTTP example, see [Fieldday's server-rendered edition](../../examples/fieldday/live/README.md#server-rendered-edition). Its Rust host supplies the role-specific model, converts the expanded elements to HTML and implements form submission.

Run `cargo test --locked` in this directory. The checks exercise the actual compiler and interpreter, including form actions, Unicode, changed templates, failed renders and isolation between requests. To build without Bun, set `JOT_SERVER_VIEWS_BUNDLE` to an absolute path to a trusted bundle built from this revision of `compiler.ts`. The [CI workflow](../../.github/workflows/ci.yml) uses the repository's pinned esbuild for this.
