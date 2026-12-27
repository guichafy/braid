fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let file = "src/design_systems/registry_preview/surface.m";
        println!("cargo:rerun-if-changed={file}");
        cc::Build::new()
            .file(file)
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("registry_surface");
        println!("cargo:rustc-link-lib=framework=WebKit");
    }
    // `include_dir!` does not notice files added to embedded directories.
    println!("cargo:rerun-if-changed=templates/web");
    println!("cargo:rerun-if-changed=marketplace");
    tauri_build::build()
}
