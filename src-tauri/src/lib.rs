mod commands;
mod models;

use tauri::{Emitter, Manager};
use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use commands::{
    bulk_relink_media, cancel_quit, check_media_exists, finish_quit, create_project, delete_element_asset,
    delete_project, delete_template, embed_element_asset, begin_export, write_export_slide, commit_export, abort_export, get_all_projects,
    get_preferences, get_project, get_templates, import_media_files, relink_media, rename_project,
    reorder_templates, replace_templates, restore_project, sample_screen_color, sweep_orphaned_assets, save_preferences, save_project_thumbnail, save_template, show_in_folder,
    update_project,
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            // Ensure data directories exist
            let app_data_dir = app
                .path()
                .app_data_dir()
                .expect("Failed to get app data dir");
            std::fs::create_dir_all(app_data_dir.join("projects"))?;
            std::fs::create_dir_all(app_data_dir.join("thumbnails"))?;
            std::fs::create_dir_all(app_data_dir.join("project_thumbnails"))?;
            std::fs::create_dir_all(app_data_dir.join("assets"))?;
            std::fs::create_dir_all(app_data_dir.join("templates"))?;
            // Deleted projects wait in the trash only while an undo could
            // still bring them back, and undo history doesn't survive a restart.
            commands::project_trash::purge_project_trash(app.handle());
            // No export survives a restart: drop anything a crash left staged.
            commands::export::clear_export_staging(app.handle());

            // Build native menu. On macOS the first submenu becomes the app
            // menu (named after the bundle). On other platforms the menu
            // shows up under the window. We reconstruct the conventional
            // app/edit/window items because setting a custom menu replaces
            // the platform default — otherwise we'd lose Cut/Copy/Paste etc.
            let handle = app.handle();
            let shortcuts_item = MenuItemBuilder::with_id("open_shortcuts", "Keyboard Shortcuts…")
                .accelerator("CmdOrCtrl+/")
                .build(handle)?;

            // Our own Quit, not the predefined one: that ends the process
            // without asking the frontend to write pending saves first.
            let quit_item = MenuItemBuilder::with_id("quit", "Quit Photogram")
                .accelerator("CmdOrCtrl+Q")
                .build(handle)?;

            let app_submenu = SubmenuBuilder::new(handle, "Photogram")
                .item(&PredefinedMenuItem::about(handle, None, None)?)
                .separator()
                .item(&shortcuts_item)
                .separator()
                .item(&PredefinedMenuItem::hide(handle, None)?)
                .item(&PredefinedMenuItem::hide_others(handle, None)?)
                .item(&PredefinedMenuItem::show_all(handle, None)?)
                .separator()
                .item(&quit_item)
                .build()?;

            let edit_submenu = SubmenuBuilder::new(handle, "Edit")
                .item(&PredefinedMenuItem::undo(handle, None)?)
                .item(&PredefinedMenuItem::redo(handle, None)?)
                .separator()
                .item(&PredefinedMenuItem::cut(handle, None)?)
                .item(&PredefinedMenuItem::copy(handle, None)?)
                .item(&PredefinedMenuItem::paste(handle, None)?)
                .item(&PredefinedMenuItem::select_all(handle, None)?)
                .build()?;

            let window_submenu = SubmenuBuilder::new(handle, "Window")
                .item(&PredefinedMenuItem::minimize(handle, None)?)
                .item(&PredefinedMenuItem::fullscreen(handle, None)?)
                .build()?;

            let menu = MenuBuilder::new(handle)
                .items(&[&app_submenu, &edit_submenu, &window_submenu])
                .build()?;
            app.set_menu(menu)?;

            // Bridge menu clicks → frontend. The webview listens for this
            // event and opens the Keyboard Shortcuts modal.
            app.on_menu_event(move |app, event| {
                match event.id().as_ref() {
                    "open_shortcuts" => {
                        let _ = app.emit("menu:open-shortcuts", ());
                    }
                    "quit" => commands::quit::request_quit(app),
                    _ => {}
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_all_projects,
            get_project,
            create_project,
            update_project,
            delete_project,
            rename_project,
            save_project_thumbnail,
            import_media_files,
            get_preferences,
            save_preferences,
            show_in_folder,
            check_media_exists,
            relink_media,
            bulk_relink_media,
            embed_element_asset,
            delete_element_asset,
            get_templates,
            save_template,
            delete_template,
            reorder_templates,
            replace_templates,
            restore_project,
            begin_export,
            write_export_slide,
            commit_export,
            abort_export,
            sample_screen_color,
            sweep_orphaned_assets,
            finish_quit,
            cancel_quit,
        ])
        // Closing the (only) window quits: save first.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if !commands::quit::is_exiting() {
                    api.prevent_close();
                    commands::quit::request_quit(window.app_handle());
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // The last window is being destroyed by something other than
            // our close handler: save first. `code` is None only for that,
            // never for our own exit(). Note: macOS Dock Quit and logout
            // terminate without raising this (tao has no
            // applicationShouldTerminate), so the frontend also flushes
            // pending saves when the window blurs or hides.
            if let tauri::RunEvent::ExitRequested { api, code: None, .. } = event {
                if !commands::quit::is_exiting() {
                    api.prevent_exit();
                    commands::quit::request_quit(app);
                }
            }
        });
}
