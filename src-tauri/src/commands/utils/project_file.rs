//! Reading and writing one project's JSON file.
//!
//! Anything that changes a project file on disk goes through
//! `modify_project` (read → edit → write under the project's lock) or, for a
//! whole-document replace, takes `with_project_lock` itself — see `locks`.

use crate::models::Project;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::AppHandle;
use super::fs_atomic::{unique_temp_path, write_atomic};
use super::locks::with_project_lock;
use super::paths::get_projects_dir;

pub fn project_path(app: &AppHandle, project_id: &str) -> PathBuf {
    get_projects_dir(app).join(format!("{}.json", project_id))
}

/// The previous good copy of a project file: `<id>.json.bak`.
pub fn backup_path(path: &Path) -> PathBuf {
    path.with_extension("json.bak")
}

fn read_project_file(path: &Path) -> Result<Project, String> {
    let contents = fs::read_to_string(path).map_err(|e| format!("Failed to read project: {}", e))?;
    serde_json::from_str(&contents).map_err(|e| format!("Failed to parse project: {}", e))
}

/// Read a project, falling back to its last good copy when the file exists
/// but can't be read or parsed (damaged by something outside the app). The
/// next save rewrites the main file, so the project heals itself. A file
/// that is missing stays missing: a deleted project must not come back.
pub fn read_project(path: &Path) -> Result<Project, String> {
    let main_error = match read_project_file(path) {
        Ok(project) => return Ok(project),
        Err(error) => error,
    };
    if !path.exists() {
        return Err(main_error);
    }
    match read_project_file(&backup_path(path)) {
        Ok(project) => {
            log::warn!("{} is unreadable ({}); using its backup", path.display(), main_error);
            Ok(project)
        }
        Err(_) => Err(main_error),
    }
}

pub fn write_project(path: &Path, project: &Project) -> Result<(), String> {
    let json = serde_json::to_string_pretty(project)
        .map_err(|e| format!("Failed to serialize project: {}", e))?;
    keep_backup(path);
    write_atomic(path, &json)
}

/// Keep the file about to be replaced as the backup. Best effort: a backup
/// that can't be made never blocks a save. A file that doesn't parse is
/// never promoted, so damage can't overwrite the last good copy.
fn keep_backup(path: &Path) {
    if read_project_file(path).is_err() {
        return;
    }
    let backup = backup_path(path);
    let tmp = unique_temp_path(&backup);
    // write_atomic renames a new file over `path`, so a hard link keeps the
    // old contents without copying them.
    if fs::hard_link(path, &tmp).is_err() && fs::copy(path, &tmp).is_err() {
        return;
    }
    if fs::rename(&tmp, &backup).is_err() {
        let _ = fs::remove_file(&tmp);
    }
}

/// Read the project, let `edit` change it, and write it back — all under the
/// project's lock so no other writer can land in between. `edit` returns
/// `Ok(None)` to skip the write (nothing changed) or `Ok(Some(value))` to
/// write and return `value`. It must stay cheap: no image work in here.
pub fn modify_project<T>(
    app: &AppHandle,
    project_id: &str,
    edit: impl FnOnce(&mut Project) -> Result<Option<T>, String>,
) -> Result<Option<T>, String> {
    let path = project_path(app, project_id);
    with_project_lock(project_id, || {
        let mut project = read_project(&path)?;
        match edit(&mut project)? {
            Some(value) => {
                write_project(&path, &project)?;
                Ok(Some(value))
            }
            None => Ok(None),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::AspectRatio;
    use uuid::Uuid;

    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("photogram-project-file-{}", Uuid::new_v4()));
            fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn project(name: &str) -> Project {
        Project::new(name.to_string(), AspectRatio { width: 4, height: 5, name: "4:5".to_string() })
    }

    #[test]
    fn a_save_keeps_the_previous_version_as_backup() {
        let t = TempDir::new();
        let path = t.0.join("p.json");
        write_project(&path, &project("first")).unwrap();
        assert!(!backup_path(&path).exists(), "nothing to back up on the first write");
        write_project(&path, &project("second")).unwrap();
        assert_eq!(read_project(&path).unwrap().name, "second");
        assert_eq!(read_project_file(&backup_path(&path)).unwrap().name, "first");
    }

    #[test]
    fn a_damaged_file_is_read_from_its_backup() {
        let t = TempDir::new();
        let path = t.0.join("p.json");
        write_project(&path, &project("first")).unwrap();
        write_project(&path, &project("second")).unwrap();
        fs::write(&path, "{ truncated").unwrap();
        assert_eq!(read_project(&path).unwrap().name, "first");
    }

    #[test]
    fn a_damaged_file_never_replaces_the_backup() {
        let t = TempDir::new();
        let path = t.0.join("p.json");
        write_project(&path, &project("first")).unwrap();
        write_project(&path, &project("second")).unwrap();
        fs::write(&path, "garbage").unwrap();
        write_project(&path, &project("third")).unwrap();
        assert_eq!(read_project(&path).unwrap().name, "third");
        assert_eq!(read_project_file(&backup_path(&path)).unwrap().name, "first");
    }

    #[test]
    fn a_missing_file_is_not_resurrected_from_its_backup() {
        let t = TempDir::new();
        let path = t.0.join("p.json");
        write_project(&path, &project("first")).unwrap();
        write_project(&path, &project("second")).unwrap();
        fs::remove_file(&path).unwrap();
        assert!(read_project(&path).is_err());
    }
}
