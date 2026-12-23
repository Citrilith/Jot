// Private artwork is supplied explicitly. A normal checkout has no font dependency.
fn main() {
    println!("cargo::rerun-if-env-changed=CITRUSCON_FONTS");
    println!("cargo::rustc-check-cfg=cfg(citruscon_fonts)");
    if let Some(dir) = std::env::var_os("CITRUSCON_FONTS").filter(|s| !s.is_empty()) {
        let root = std::fs::canonicalize(dir).expect("CITRUSCON_FONTS must name a font directory");
        println!("cargo::rustc-env=CITRUSCON_FONT_DIR={}", root.display());
        println!("cargo::rustc-cfg=citruscon_fonts");
    }
}
