fn main() {
    // `update_cezar_command` lets the cockpit request a shell update (the title strip's
    // "Update cezar" pill on cockpits that predate the desktop-aware build). Declaring app
    // commands generates their permissions. The review receipt grant is scoped at runtime.
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&["update_cezar_command", "restart_app", "show_versions_menu", "send_error_report", "review_receipt", "restart_to_update", "notch_ready", "notch_report_shape", "notch_expand", "notch_open_manager", "notch_enabled", "set_notch_enabled"])),
    )
    .expect("failed to run tauri-build");
}
