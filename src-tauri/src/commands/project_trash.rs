//! Undoable project deletion.
//!
//! Deleting a project moves its files into `<app data>/trash/<id>/` instead
//! of removing them, so the frontend's undo can move them straight back.
//! Undo history lives in memory only, so nothing can restore a trashed
//! project after a restart: the trash is emptied at the next launch.

use std::fs;
use std::path::{Path, PathBuf};
use tauri::{command, AppHandle, Manager};
use super::utils::paths::{
    get_assets_dir, get_project_thumbnail_path, get_projects_dir, get_thumbnails_dir,
};

/// Every on-disk piece of a project: (live location, name inside its trash folder).
fn project_parts(app: &AppHandle, id: &str) -> Vec<(PathBuf, &'static str)> {
    vec![
        (get_projects_dir(app).join(format!("{}.json", id)), "project.json"),
        (get_thumbnails_dir(app, id), "thumbnails"),
        (get_assets_dir(app, id), "assets"),
        (get_project_thumbnail_path(app, id), "project_thumbnail.jpg"),
    ]
}

fn trash_root(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("Failed to get app data dir")
        .join("trash")
}

/// Project ids are UUIDs. Refuse anything else so an id can never walk out
/// of the app data directory when it is joined onto a path.
fn validate_id(id: &str) -> Result<(), String> {
    let is_safe = !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if is_safe {
        Ok(())
    } else {
        Err(format!("Invalid project id: {}", id))
    }
}

fn move_if_exists(from: &Path, to: &Path) -> Result<(), String> {
    if !from.exists() {
        return Ok(());
    }
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create {}: {}", parent.display(), e))?;
    }
    fs::rename(from, to).map_err(|e| format!("Failed to move {}: {}", from.display(), e))
}

/// Move a project into the trash. Original media files are never touched.
#[command]
pub fn delete_project(app: AppHandle, id: String) -> Result<(), String> {
    validate_id(&id)?;
    let trash_dir = trash_root(&app).join(&id);
    // A stale copy from an earlier delete of the same id would block the moves.
    if trash_dir.exists() {
        fs::remove_dir_all(&trash_dir).map_err(|e| format!("Failed to clear old trash: {}", e))?;
    }
    for (live, name) in project_parts(&app, &id) {
        move_if_exists(&live, &trash_dir.join(name))?;
    }
    Ok(())
}

/// Undo a delete: move a trashed project's files back where they were.
#[command]
pub fn restore_project(app: AppHandle, id: String) -> Result<(), String> {
    validate_id(&id)?;
    let trash_dir = trash_root(&app).join(&id);
    if !trash_dir.join("project.json").exists() {
        return Err("This project can no longer be restored".to_string());
    }
    for (live, name) in project_parts(&app, &id) {
        move_if_exists(&trash_dir.join(name), &live)?;
    }
    let _ = fs::remove_dir_all(&trash_dir);
    Ok(())
}

/// Empty the trash. Called once at startup, when no undo stack can reach it.
pub fn purge_project_trash(app: &AppHandle) {
    let root = trash_root(app);
    if root.exists() {
        if let Err(e) = fs::remove_dir_all(&root) {
            log::warn!("Failed to empty project trash: {}", e);
        }
    }
}
