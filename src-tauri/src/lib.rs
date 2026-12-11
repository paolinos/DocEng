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
