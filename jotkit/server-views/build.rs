use std::{env, path::PathBuf, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=compiler.ts");
    println!("cargo:rerun-if-changed=../../packages/compiler/src");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("template.js");
    // CI already installs the repository's pinned esbuild. Like the CLI,
    // accept an explicitly prepared, trusted compiler bundle at build time.
    println!("cargo:rerun-if-env-changed=JOT_SERVER_VIEWS_BUNDLE");
    if let Some(bundle) = env::var_os("JOT_SERVER_VIEWS_BUNDLE") {
        let path = PathBuf::from(bundle);
        println!("cargo:rerun-if-changed={}", path.display());
        std::fs::copy(path, out).expect("Copy the Jot template compiler");
        return;
    }
    let status = Command::new("bun")
        .args([
            "build",
            "compiler.ts",
            "--target=browser",
            "--format=iife",
            "--minify",
            "--outfile",
        ])
        .arg(out)
        .status()
        .expect("Install Bun to build the Jot server template compiler.");
    assert!(status.success(), "Could not bundle the Jot compiler.");
}
