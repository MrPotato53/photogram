use std::path::PathBuf;
use tauri::{AppHandle, Manager};

/// Get the projects directory path
pub fn get_projects_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("Failed to get app data dir")
        .join("projects")
}

/// Get the thumbnails directory path for a specific project
pub fn get_thumbnails_dir(app: &AppHandle, project_id: &str) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("Failed to get app data dir")
        .join("thumbnails")
        .join(project_id)
}

/// Get the assets directory path for a specific project
pub fn get_assets_dir(app: &AppHandle, project_id: &str) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("Failed to get app data dir")
        .join("assets")
        .join(project_id)
}

/// Get the preferences file path
pub fn get_preferences_path(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("Failed to get app data dir")
        .join("preferences.json")
}

/// Get the templates file path
pub fn get_templates_path(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("Failed to get app data dir")
        .join("templates.json")
}


/// Where a project's home-screen thumbnail lives. One file per project,
/// always at this path — so the FILE is the source of truth for whether a
/// thumbnail exists, not the `thumbnail` field in the project JSON (which the
/// frontend can hold a stale copy of and write back).
pub fn get_project_thumbnail_path(app: &AppHandle, project_id: &str) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("Failed to get app data dir")
        .join("project_thumbnails")
        .join(format!("{}.jpg", project_id))
}

/// Project ids are UUIDs. Refuse anything else so an id can never walk out
/// of the app data directory when it is joined onto a path.
pub fn validate_project_id(id: &str) -> Result<(), String> {
    let is_safe = !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if is_safe {
        Ok(())
    } else {
        Err(format!("Invalid project id: {}", id))
    }
}
