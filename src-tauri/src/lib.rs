mod error;
mod fs_ops;
mod path_policy;
mod session;

use fs_ops::{
    authorize_new_file, canonicalize_path, copy_entry, create_file, create_folder, list_directory,
    move_entry, read_image_file, read_text_file, rename_entry, restore_project_roots,
    search_in_project, set_project_roots, stat_path, trash_entry, write_text_file,
};
use path_policy::PathPolicy;
use session::{session_load, session_save, SessionDb};
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .manage(PathPolicy::default())
        .setup(|app| {
            let database = SessionDb::initialize(app.handle());
            app.manage(database);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            authorize_new_file,
            canonicalize_path,
            copy_entry,
            create_file,
            create_folder,
            list_directory,
            move_entry,
            read_image_file,
            read_text_file,
            rename_entry,
            restore_project_roots,
            search_in_project,
            session_load,
            session_save,
            set_project_roots,
            stat_path,
            trash_entry,
            write_text_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod http_proxy_tests {
    use std::path::Path;
    use std::fs;

    fn manifest_dir() -> &'static Path {
        Path::new(env!("CARGO_MANIFEST_DIR"))
    }

    #[test]
    fn app_registers_the_http_plugin() {
        let source =
            fs::read_to_string(manifest_dir().join("src/lib.rs")).expect("read lib.rs");
        assert!(
            source.contains("tauri_plugin_http::init()"),
            "Swagger 'Try it out' requests rely on the http plugin being registered"
        );
    }

    #[test]
    fn capabilities_grant_http_fetch_scope() {
        let raw = fs::read_to_string(manifest_dir().join("capabilities/default.json"))
            .expect("read capabilities/default.json");
        let value: serde_json::Value = serde_json::from_str(&raw).expect("valid capabilities json");
        let permissions = value["permissions"]
            .as_array()
            .expect("permissions is an array");
        let http = permissions
            .iter()
            .find(|permission| {
                permission
                    .get("identifier")
                    .and_then(|identifier| identifier.as_str())
                    == Some("http:default")
            })
            .expect("capabilities grant http:default");

        let allowed: Vec<&str> = http["allow"]
            .as_array()
            .expect("http:default carries an allow scope")
            .iter()
            .filter_map(|entry| entry["url"].as_str())
            .collect();
        assert!(
            allowed.contains(&"http://**"),
            "http origin scope missing: {allowed:?}"
        );
        assert!(
            allowed.contains(&"https://**"),
            "https origin scope missing: {allowed:?}"
        );
    }
}
