//! Plan first. Adding Jot to an existing directory never requires replacing
//! a user's source, configuration, readme, ignore rules or version history.
use super::templates;
use crate::{
    project::{self, Inputs, Project},
    scenarios, Result,
};
use std::{
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};

pub(super) struct Plan {
    pub files: Vec<(String, String)>,
    pub kept: Vec<String>,
    pub test: Option<String>,
    pub guide: Option<&'static str>,
    pub title: String,
    pub kind: String,
    pub existing: bool,
    inputs: Inputs,
}

fn info(path: &Path) -> Result<Option<fs::Metadata>> {
    match path.symlink_metadata() {
        Ok(metadata) => Ok(Some(metadata)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Could not inspect {}. {e}", path.display()).into()),
    }
}

pub(super) fn check_folder(path: &Path) -> Result<()> {
    if info(path)?.is_some_and(|entry| !entry.is_dir()) {
        return Err(format!(
            "{} already exists and is not a regular directory. Choose a project folder.",
            path.display()
        )
        .into());
    }
    Ok(())
}

// A project may use another entry point, including one under a subdirectory.
// Recognize only repository metadata here. Do not walk unrelated trees.
fn has_other_content(folder: &Path) -> Result<bool> {
    for item in fs::read_dir(folder)? {
        let name = item?.file_name().to_string_lossy().to_ascii_lowercase();
        if !matches!(
            name.as_str(),
            "jotkit.jd"
                | "jotkit.json"
                | ".git"
                | ".gitignore"
                | ".gitattributes"
                | ".github"
                | ".editorconfig"
                | ".vscode"
                | ".ds_store"
                | "readme"
                | "readme.md"
                | "license"
                | "license.md"
                | "license.txt"
                | "agents.md"
        ) {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(super) fn needs_starter_choice(folder: &Path) -> Result<bool> {
    Ok(Inputs::default().manifest(folder)?.is_some() && has_other_content(folder)?)
}

// Prefer a fresh repository or an existing Jot project. Never silently fill
// a home directory or a folder already in use by an unrelated app.
pub(super) fn suggested_folder() -> Result<String> {
    let here = std::env::current_dir()?;
    let home = std::env::home_dir().and_then(|dir| dir.canonicalize().ok());
    if here.parent().is_some() && home.as_ref() != Some(&here) {
        for marker in ["main.jot", "jotkit.jd", "jotkit.json"] {
            if info(&here.join(marker))?.is_some() {
                return Ok(".".into());
            }
        }
        if !has_other_content(&here)? {
            return Ok(".".into());
        }
    }
    for i in 1..=1000 {
        let name = if i == 1 {
            "my-app".to_owned()
        } else {
            format!("my-app-{i}")
        };
        if info(&here.join(&name))?.is_none() {
            return Ok(name);
        }
    }
    Err("Choose a project folder with jot init <folder>.".into())
}

pub(super) fn has_entry(folder: &Path) -> Result<bool> {
    Ok(info(&folder.join("main.jot"))?.is_some())
}

impl Plan {
    // A missing starter means reuse the existing entry without replacing it.
    pub fn prepare(folder: &Path, starter: Option<(&str, &str)>) -> Result<Self> {
        check_folder(folder)?;
        let inputs = Inputs::default();
        let entry = folder.join("main.jot");
        let manifest = inputs.manifest(folder)?;
        let existing = starter.is_none();
        let (kind, title) = if let Some((name, title)) = starter {
            if has_entry(folder)? {
                return Err(format!("{} already exists. Run jot init without a starter to check the existing app or choose another folder. Nothing was written.",entry.display()).into());
            }
            (name.to_owned(), title.to_owned())
        } else {
            let source = inputs.read(&entry)?;
            let (kind, title) =
                templates::recognize(&source)?.unwrap_or(("existing", String::new()));
            (
                kind.to_owned(),
                if title.is_empty() {
                    super::default_title(folder)
                } else {
                    title
                },
            )
        };
        for name in ["jot.config.json", "jotl.config.jot"] {
            let path = folder.join(name);
            inputs.watch(&path);
            if let Some(file) = info(&path)? {
                if !existing || manifest.is_none() || !file.is_file() {
                    return Err(format!("{} already exists. Preserve the project settings and choose a different folder.", path.display()).into());
                }
            }
        }
        let mut kept = Vec::new();
        let mut files = Vec::new();
        let mut guide = None;
        let mut test = None;
        let mut manifest_name = "jotkit.jd";
        if let Some(path) = &manifest {
            let configured = Project::for_setup(path, &inputs)?;
            if configured.profile != "local" && (!existing || kind != "existing") {
                return Err("This project uses a non-local profile. Choose another folder for a local starter.".into());
            }
            if path.ends_with("jotkit.json") {
                manifest_name = "jotkit.json";
            }
            kept.push(manifest_name.to_owned());
        } else {
            // Adopting a screen inside another project would change its import
            // boundary and could hide project-wide settings.
            if existing {
                let here = folder.canonicalize()?;
                for dir in here.ancestors().skip(1) {
                    if let Some(owner) = inputs.manifest(dir)? {
                        return Err(format!("This screen already belongs to {}. Use jot check here or run jot init at the project root.", owner.display()).into());
                    }
                }
            }
            let preset = matches!(kind.as_str(), "market" | "launch").then_some(kind.as_str());
            files.push((
                manifest_name.to_owned(),
                project::starter_manifest(project::new_app_id(folder)?, preset)?,
            ));
        }
        if kind != "existing" {
            for (name, source) in templates::sources(&kind, &title)? {
                let path = folder.join(&name);
                if let Some(parent) = path.parent() {
                    check_folder(parent)?;
                }
                if name.ends_with(".test.jd") {
                    test = Some(name.clone());
                }
                if existing {
                    if let Some(meta) = info(&path)? {
                        if !meta.is_file() {
                            return Err(
                                format!("Expected a regular file at {}.", path.display()).into()
                            );
                        }
                        inputs.watch(&path);
                        kept.push(name);
                        continue;
                    }
                }
                files.push((name, source));
            }
            let scenario = test.as_deref().ok_or("The starter is missing a test.")?;
            for file in ["README.md", "JOT-START.md"] {
                if info(&folder.join(file))?.is_none() {
                    files.push((
                        file.into(),
                        templates::guide(&kind, &title, scenario, manifest_name),
                    ));
                    guide = Some(file);
                    break;
                }
                kept.push(file.into());
                if existing {
                    break;
                }
            }
        } else {
            kept.push("main.jot".into());
        }
        if !existing || kind != "existing" || manifest.is_none() {
            if info(&folder.join(".gitignore"))?.is_none() {
                files.push((".gitignore".into(), "/build/\n".into()));
            } else {
                kept.push(".gitignore".into());
            }
        }
        let plan = Self {
            files,
            kept,
            test,
            guide,
            kind,
            title,
            existing,
            inputs,
        };
        plan.check(folder)?;
        Ok(plan)
    }

    fn check(&self, folder: &Path) -> Result<()> {
        check_folder(folder)?;
        if self.inputs.files().changed() {
            return Err(
                "Project files changed during setup. Run jot init again to review the new plan."
                    .into(),
            );
        }
        let mut conflicts = vec![];
        for (file, _) in &self.files {
            let path = folder.join(file);
            if let Some(parent) = path.parent() {
                check_folder(parent)?;
            }
            if info(&path)?.is_some() {
                conflicts.push(file.as_str());
            }
        }
        if !conflicts.is_empty() {
            return Err(format!(
                "A project file already exists in {}. Nothing was written.\n  {}\nChoose another folder or move the conflicting files first.",
                folder.display(),
                conflicts.join("\n  ")
            ).into());
        }
        Ok(())
    }

    pub fn create(&self, folder: &Path) -> Result<()> {
        // The user may have left a prompt open for a long time.
        self.check(folder)?;
        let mut created = Created::default();
        created.directory(folder)?;
        for (file, body) in &self.files {
            let path = folder.join(file);
            if let Some(parent) = path.parent() {
                created.directory(parent)?;
            }
            let mut handle = fs::File::create_new(&path)
                .map_err(|e| format!("Could not create {}. {e}", path.display()))?;
            created.files.push(path);
            handle.write_all(body.as_bytes())?;
        }
        Project::check(&folder.join("main.jot"), None, true)?;
        if let Some(test) = &self.test {
            scenarios::check_fixture(&folder.join(test))?;
        }
        created.finished = true;
        Ok(())
    }
}

#[derive(Default)]
struct Created {
    files: Vec<PathBuf>,
    dirs: Vec<PathBuf>,
    finished: bool,
}

impl Created {
    fn directory(&mut self, dir: &Path) -> Result<()> {
        check_folder(dir)?;
        if info(dir)?.is_none() {
            if let Some(parent) = dir.parent().filter(|p| !p.as_os_str().is_empty()) {
                if !parent.try_exists()? {
                    self.directory(parent)?;
                }
            }
            fs::create_dir(dir).map_err(|e| format!("Could not create {}. {e}", dir.display()))?;
            self.dirs.push(dir.to_owned());
        }
        Ok(())
    }
}

impl Drop for Created {
    fn drop(&mut self) {
        if self.finished {
            return;
        }
        // Every file was opened with create_new. Never remove a directory
        // recursively. A pre-existing folder or a concurrently added file stays.
        for path in self.files.iter().rev() {
            if let Err(e) = fs::remove_file(path) {
                eprintln!("Could not clean up {}. {e}", path.display());
            }
        }
        for path in self.dirs.iter().rev() {
            let _ = fs::remove_dir(path);
        }
    }
}
