//! A checked local API reference. Only the compiler's declaration model is
//! rendered here. Never embed project source as HTML, JS or an event handler.
use crate::{
    build::Output,
    project::Project,
    web::{developer_page, escape},
    Result,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{fmt::Write, path::Path};

#[derive(Deserialize)]
struct File {
    file: String,
    description: String,
    symbols: Vec<Item>,
}

#[derive(Deserialize)]
struct Item {
    name: String,
    kind: String,
    signature: String,
    summary: String,
    line: usize,
    exported: Option<bool>,
    documentation: Option<Documentation>,
    children: Vec<Item>,
}

#[derive(Deserialize)]
struct Documentation {
    returns: Option<String>,
    deprecated: Option<String>,
    examples: Vec<String>,
}

impl Item {
    fn is_field(&self) -> bool {
        matches!(self.kind.as_str(), "field" | "parameter" | "prop")
    }

    fn render(
        &self,
        parent: &str,
        scope: &str,
        nav: &mut String,
        body: &mut String,
    ) -> std::fmt::Result {
        let name = escape(&self.name);
        let id = format!("{parent}--{name}");
        let kind = match self.kind.as_str() {
            "record" => "type".to_string(),
            _ => escape(&self.kind),
        };
        let label = format!("{scope}{name}");
        write!(
            nav,
            r##"<a href="#{id}"><span>{label}</span><small>{kind}</small></a>"##
        )?;
        write!(
            body,
            r##"<article id="{id}" data-kind="{kind}"><header><h3><a href="#{id}">{label}</a></h3>"##
        )?;
        if self.exported == Some(true) {
            body.push_str("<small>Exported</small>");
        }
        write!(
            body,
            r#"<span class="line">Line {}</span></header><pre><code>{}</code></pre>"#,
            self.line,
            escape(&self.signature).replace("-&gt;", r#"<span class="arrow">-&gt;</span>"#)
        )?;
        if let Some(message) = self
            .documentation
            .as_ref()
            .and_then(|d| d.deprecated.as_deref())
        {
            write!(
                body,
                r#"<p class="deprecated"><b>Deprecated</b> {}</p>"#,
                escape(message)
            )?;
        }
        if !self.summary.is_empty() {
            write!(body, "<p>{}</p>", escape(&self.summary))?;
        }
        if self.children.iter().any(Item::is_field) {
            body.push_str(if self.kind == "record" {
                "<h4>Fields</h4>"
            } else {
                "<h4>Parameters</h4>"
            });
            body.push_str("<dl>");
            for c in self.children.iter().filter(|c| c.is_field()) {
                write!(
                    body,
                    "<div><dt><code>{}</code></dt><dd>{}</dd></div>",
                    escape(&c.signature),
                    escape(&c.summary)
                )?;
            }
            body.push_str("</dl>");
        }
        if let Some(doc) = &self.documentation {
            if let Some(value) = &doc.returns {
                if !value.is_empty() {
                    write!(body, "<h4>Returns</h4><p>{}</p>", escape(value))?;
                }
            }
            for example in &doc.examples {
                write!(
                    body,
                    r#"<h4>Example</h4><pre class="example"><code>{}</code></pre>"#,
                    escape(example)
                )?;
            }
        }
        body.push_str("</article>\n");
        for child in self.children.iter().filter(|c| !c.is_field()) {
            child.render(&id, &format!("{label}."), nav, body)?;
        }
        Ok(())
    }
}

fn page(files: &[File]) -> Result<String> {
    let title = &files.first().ok_or("Expected a documentation entry.")?.file;
    let mut nav = String::new();
    let mut body = String::new();
    for file in files {
        let name = escape(&file.file);
        // Preserve readable, stable links and encode unusual path bytes.
        let mut id = String::from("file-");
        for b in file.file.bytes() {
            if b.is_ascii_alphanumeric() || b"/.-_".contains(&b) {
                id.push(b as char);
            } else {
                write!(id, "~{b:02x}")?;
            }
        }
        write!(nav, r##"<div><a class="file" href="#{id}">{name}</a>"##)?;
        write!(body, r#"<section id="{id}"><h2>{name}</h2>"#)?;
        if !file.description.is_empty() {
            write!(
                body,
                r#"<p class="intro">{}</p>"#,
                escape(&file.description)
            )?;
        }
        if file.symbols.is_empty() {
            body.push_str("<p>This file has no local declarations.</p>");
        }
        for symbol in &file.symbols {
            symbol.render(&id, "", &mut nav, &mut body)?;
        }
        nav.push_str("</div>");
        body.push_str("</section>");
        body.push('\n');
    }
    let content = format!(
        r#"<details open><summary>Browse declarations</summary><nav aria-label="Declarations">{nav}</nav></details></aside><main id="declarations"><div id="empty" hidden>No matching declarations.</div>{body}</main>"#
    );
    Ok(developer_page(
        include_str!("../reference.html"),
        title,
        &content,
    ))
}

pub fn generate(file: &Path, requested: Option<&Path>) -> Result<()> {
    let project = Project::for_docs(file)?;
    let compiled = project.compile("docs", None)?;
    let api = &compiled["api"];
    let files: Vec<File> = serde_json::from_value(api["files"].clone())?;
    let html = page(&files)?;
    let markdown = compiled["markdown"]
        .as_str()
        .ok_or("Missing Markdown reference.")?;
    let mut default = file.parent().unwrap_or(Path::new(".")).join("build/docs");
    if let Some(name) = file.file_name().filter(|n| *n != "main.jot") {
        default.push(name);
    }
    // Do not let docs and app builds replace one another's index.html.
    let key = format!(
        "docs:{:x}",
        Sha256::digest(project.file.as_os_str().as_encoded_bytes())
    );
    let out = Output::owned(requested.unwrap_or(&default), &key)?;
    out.write("api.json", serde_json::to_string_pretty(api)? + "\n")?;
    out.write("API.md", markdown)?;
    let index = out.write("index.html", html)?;
    println!(
        "Documented {} {} at {}",
        files.len(),
        if files.len() == 1 { "file" } else { "files" },
        index.display()
    );
    Ok(())
}
