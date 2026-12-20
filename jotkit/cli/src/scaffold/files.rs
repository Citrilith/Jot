//! Plan first. Adding Jot to an existing directory never requires replacing
//! a user's source, configuration, readme, ignore rules or version history.
use super::templates;
use crate::{
    project::{self, Project},
    scenarios, Result,
};
use std::{
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};

pub(super) struct Plan {
    pub files: Vec<(String, String)>,
    pub kept: Vec<&'static str>,
    pub test: String,
    pub guide: Option<&'static str>,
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

impl Plan {
    pub fn prepare(folder: &Path, kind: &str, title: &str) -> Result<Self> {
        check_folder(folder)?;
        let mut files = templates::sources(kind, title)?;
        let test = files
            .iter()
            .find(|(path, _)| path.ends_with(".test.jd"))
            .ok_or("The starter is missing a test.")?
            .0
            .clone();
        let preset = matches!(kind, "market" | "launch").then_some(kind);
        files.push((
            "jotkit.jd".into(),
            project::starter_manifest(project::new_app_id(folder)?, preset)?,
        ));
        let mut kept = Vec::new();
        let mut guide = None;
        for file in ["README.md", "JOT-START.md"] {
            if info(&folder.join(file))?.is_none() {
                files.push((file.into(), templates::guide(kind, title, &test)));
                guide = Some(file);
                break;
            }
            kept.push(file);
        }
        if info(&folder.join(".gitignore"))?.is_none() {
            files.push((".gitignore".into(), "/build/\n".into()));
        } else {
            kept.push(".gitignore");
        }
        let plan = Self {
            files,
            kept,
            test,
            guide,
        };
        plan.check(folder)?;
        Ok(plan)
    }

    fn check(&self, folder: &Path) -> Result<()> {
        check_folder(folder)?;
        let mut conflicts = vec![];
        // An older manifest or override would change how these files compile.
        for file in ["jotkit.json", "jot.config.json", "jotl.config.jot"] {
            if info(&folder.join(file))?.is_some() {
                conflicts.push(file);
            }
        }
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
            let how = if conflicts.contains(&"main.jot") {
                "Try jot check in that folder or choose a different folder."
            } else {
                "Choose another folder or move the conflicting files first."
            };
            return Err(format!(
                "A project file already exists in {}. Nothing was written.\n  {}\n{how}",
                folder.display(),
                conflicts.join("\n  ")
            )
            .into());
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
        scenarios::check_fixture(&folder.join(&self.test))?;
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
