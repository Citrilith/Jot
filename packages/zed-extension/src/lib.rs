//! Zed extension for JOTL: starts the JOTL language server (`jotlang-lsp`).
//!
//! The server is looked for, in order:
//! 1. `lsp.jotlang-lsp.binary.path` in Zed's settings;
//! 2. `jotlang-lsp` on the PATH (`npm install -g <JOTL>/packages/lsp`);
//! 3. in the project: `node_modules/jotlang-lsp`, or `packages/lsp` when the
//!    project is the JOTL repository itself, run with Zed's own Node.js.

use zed_extension_api::{self as zed, settings::LspSettings, LanguageServerId, Result};

const SERVER: &str = "jotlang-lsp";

/// Where a project may hold the server's package, relative to its root.
const PACKAGE_DIRS: &[&str] = &["node_modules/jotlang-lsp", "packages/lsp"];

struct JotlExtension;

impl JotlExtension {
    /// The server's script inside the project, if the project has one.
    fn project_server(worktree: &zed::Worktree) -> Option<String> {
        PACKAGE_DIRS.iter().find_map(|dir| {
            let manifest = worktree.read_text_file(&format!("{dir}/package.json")).ok()?;
            let is_server = manifest.contains(&format!("\"name\": \"{SERVER}\""));
            is_server.then(|| format!("{}/{dir}/dist/server.js", worktree.root_path()))
        })
    }
}

impl zed::Extension for JotlExtension {
    fn new() -> Self {
        JotlExtension
    }

    fn language_server_command(&mut self, language_server_id: &LanguageServerId, worktree: &zed::Worktree) -> Result<zed::Command> {
        let binary = LspSettings::for_worktree(language_server_id.as_ref(), worktree)
            .ok()
            .and_then(|settings| settings.binary);
        let args = binary
            .as_ref()
            .and_then(|b| b.arguments.clone())
            .unwrap_or_else(|| vec!["--stdio".to_string()]);
        let env = worktree.shell_env();

        if let Some(path) = binary.and_then(|b| b.path) {
            return Ok(zed::Command { command: path, args, env });
        }
        if let Some(path) = worktree.which(SERVER) {
            return Ok(zed::Command { command: path, args, env });
        }
        if let Some(script) = Self::project_server(worktree) {
            return Ok(zed::Command {
                command: zed::node_binary_path()?,
                args: std::iter::once(script).chain(args).collect(),
                env,
            });
        }
        Err(format!(
            "The JOTL language server ({SERVER}) was not found. Install it with \
             `npm install -g <path to JOTL>/packages/lsp`, or set `lsp.{SERVER}.binary.path` in Zed's settings."
        ))
    }
}

zed::register_extension!(JotlExtension);
