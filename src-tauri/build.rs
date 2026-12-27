fn main() {
    // `include_dir!` does not notice files added to embedded directories.
    println!("cargo:rerun-if-changed=templates/web");
    println!("cargo:rerun-if-changed=marketplace");
    tauri_build::build()
}
