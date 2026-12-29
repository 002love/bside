fn main() {
    // What pages may call at all. Which of them, is in `capabilities/`.
    let commands = tauri_build::AppManifest::new().commands(&[
        "page_fullscreen",
        "open_mini",
        "mini_layout",
        "mini_action",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands))
        .expect("could not prepare the desktop app");
}
