//! Read one key as data. Never evaluate shell syntax or include the input in an error.
use crate::screen::Checked;
use std::{fs::File, io::Read, path::Path};

pub fn key_file(path: &Path) -> Checked<String> {
    let bad = "Open your private .env file and save a SONIOX_API_KEY entry.";
    let meta = path.symlink_metadata().map_err(|_| bad)?;
    if !meta.is_file() || meta.len() > 16384 {
        return Err(bad);
    }
    let file = File::open(path).map_err(|_| bad)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if file.metadata().map_err(|_| bad)?.permissions().mode() & 0o077 != 0 {
            return Err("Restrict the private .env file to your account (chmod 600).");
        }
    }
    let mut raw = String::new();
    file.take(16385).read_to_string(&mut raw).map_err(|_| bad)?;
    if raw.len() > 16384 {
        return Err(bad);
    }
    parse(&raw)
}

pub fn parse(raw: &str) -> Checked<String> {
    let mut result = None;
    for line in raw.trim_start_matches('\u{feff}').lines() {
        let line = line.trim();
        let line = line.strip_prefix("export ").unwrap_or(line).trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((name, value)) = line.split_once('=') else {
            return Err("Use SONIOX_API_KEY= in your private .env file.");
        };
        if name.trim() != "SONIOX_API_KEY" {
            continue;
        }
        if result.is_some() {
            return Err("Keep a single SONIOX_API_KEY entry.");
        }
        let mut s = value.trim();
        for (a, b) in [('"', '"'), ('\'', '\''), ('“', '”'), ('‘', '’')] {
            if let Some(inner) = s.strip_prefix(a).and_then(|t| t.strip_suffix(b)) {
                s = inner.trim();
                break;
            }
        }
        if s.get(..7)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("bearer "))
        {
            s = s[7..].trim()
        }
        if s.is_empty()
            || s.len() > 2048
            || s.starts_with("SONIOX_API_KEY=")
            || !s
                .bytes()
                .all(|b| b.is_ascii_graphic() && b != b'"' && b != b'\'')
        {
            return Err("Check the SONIOX_API_KEY line. Use only a complete project key.");
        }
        result = Some(s.to_owned());
    }
    result.ok_or("Missing SONIOX_API_KEY in .env.")
}
