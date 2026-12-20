use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

fn main() {
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    println!("cargo:rerun-if-changed=compiler.ts");
    println!("cargo:rerun-if-changed=../site/icons.ts");
    println!("cargo:rerun-if-changed=../../packages/compiler/src");
    println!("cargo:rerun-if-changed=../runtime");
    println!("cargo:rerun-if-changed=../host");
    println!("cargo:rerun-if-env-changed=JOT_DOM_BUNDLE");
    let adapter = out.join("dom.mjs");
    if let Some(file) = env::var_os("JOT_DOM_BUNDLE") {
        println!("cargo:rerun-if-changed={}", Path::new(&file).display());
        fs::copy(file, adapter).expect("copy browser adapter");
    } else {
        let built = Command::new("bun")
            .args([
                "build",
                "../host/dom.mjs",
                "--target=browser",
                "--format=esm",
                "--outfile",
            ])
            .arg(adapter)
            .status()
            .expect("For a source build, install Bun or set JOT_DOM_BUNDLE.");
        assert!(built.success(), "Could not bundle the browser adapter");
    }
    println!("cargo:rerun-if-env-changed=JOT_COMPILER_BUNDLE");
    println!("cargo:rerun-if-env-changed=JOT_PLAY_WASM");
    let bundle = out.join("compiler.js");
    if let Some(file) = env::var_os("JOT_COMPILER_BUNDLE") {
        println!("cargo:rerun-if-changed={}", Path::new(&file).display());
        fs::copy(file, bundle).expect("copy compiler bundle");
    } else {
        let built = Command::new("bun")
            .args([
                "build",
                "compiler.ts",
                "--target=browser",
                "--format=iife",
                "--minify",
                "--outfile",
            ])
            .arg(bundle)
            .status()
            .expect("For a source build, install Bun or set JOT_COMPILER_BUNDLE.");
        assert!(built.success(), "Could not bundle the Jot compiler");
    }
    let play = env::var_os("JOT_PLAY_WASM")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from("../play/target/wasm32-unknown-unknown/release/jot_play.wasm")
        });
    println!("cargo:rerun-if-changed={}", play.display());
    fs::copy(play, out.join("play.wasm"))
        .expect("Build jotkit/play for wasm32-unknown-unknown --release or set JOT_PLAY_WASM.");
    let mut files = vec![PathBuf::from("Cargo.toml")];
    for item in fs::read_dir("../runtime/src").unwrap() {
        let file = item.unwrap().file_name();
        if Path::new(&file).extension().is_some_and(|s| s == "rs") {
            files.push(Path::new("src").join(file));
        }
    }
    files.sort();
    let mut table = String::from("&[\n");
    for file in files {
        let path = Path::new("../runtime").join(&file).canonicalize().unwrap();
        table.push_str(&format!(
            "({:?}, include_str!({:?})),\n",
            file.to_str().unwrap().replace('\\', "/"),
            path
        ));
    }
    fs::write(out.join("sources.rs"), table + "]").unwrap();
}
