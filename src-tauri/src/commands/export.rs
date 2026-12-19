use std::fs;
use std::path::{Path, PathBuf};
use tauri::{command, ipc::InvokeBody, ipc::Request, AppHandle, Manager};
use uuid::Uuid;
use super::utils::blocking::run_blocking;

/*
 * Export streams one slide at a time:
 *
 *   begin_export        → a staging folder for this export
 *   write_export_slide  → one encoded slide, as raw bytes (no base64, no
 *                         JSON), written into staging
 *   commit_export       → staged files moved into the output folder
 *   abort_export        → staging deleted (cancel / failure)
 *
 * Peak memory is one or two slides instead of every slide at once, and
 * cancel still leaves nothing behind: files only reach the output folder in
 * the final commit. Staging lives in the app's data folder; anything left by
 * a crash is deleted at the next launch (`clear_export_staging`).
 */

const STAGING_DIR: &str = "export_staging";
/// More than any carousel can have; bounds the slide-number header.
const MAX_SLIDE_POSITION: usize = 1000;

fn staging_root(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("Failed to get app data dir")
        .join(STAGING_DIR)
}

/// The staging folder for an export id, which must be a UUID (it is part of
/// a path: never trust it as-is).
fn staging_dir(app: &AppHandle, export_id: &str) -> Result<PathBuf, String> {
    let id = Uuid::parse_str(export_id).map_err(|_| "Invalid export id".to_string())?;
    Ok(staging_root(app).join(id.to_string()))
}

fn extension_for(format: &str) -> Result<&'static str, String> {
    match format {
        "png" => Ok("png"),
        "jpeg" => Ok("jpg"),
        _ => Err(format!("Invalid format: {}. Must be 'png' or 'jpeg'", format)),
    }
}

fn staged_path(dir: &Path, position: usize, extension: &str) -> PathBuf {
    dir.join(format!("{}.{}", position, extension))
}

/// Delete every staging folder. At launch no export can be running.
pub fn clear_export_staging(app: &AppHandle) {
    let _ = fs::remove_dir_all(staging_root(app));
}

/// Start an export: check the output folder and make a staging folder.
#[command]
pub async fn begin_export(app: AppHandle, output_folder: String) -> Result<String, String> {
    run_blocking(move || {
        if !Path::new(&output_folder).is_dir() {
            return Err(format!("Output folder does not exist: {}", output_folder));
        }
        let export_id = Uuid::new_v4().to_string();
        let dir = staging_dir(&app, &export_id)?;
        fs::create_dir_all(&dir).map_err(|e| format!("Failed to prepare export: {}", e))?;
        Ok(export_id)
    })
    .await
}

fn header<'a>(request: &'a Request<'_>, name: &str) -> Result<&'a str, String> {
    request
        .headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| format!("Missing {} header", name))
}

/// One encoded slide. Body: the image file's bytes. Headers: `x-export-id`,
/// `x-slide-position` (0-based position in this export), `x-format`.
#[command]
pub async fn write_export_slide(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Slide data must be sent as raw bytes".to_string());
    };
    let dir = staging_dir(&app, header(&request, "x-export-id")?)?;
    let position: usize = header(&request, "x-slide-position")?
        .parse()
        .map_err(|_| "Invalid slide position".to_string())?;
    if position >= MAX_SLIDE_POSITION {
        return Err("Invalid slide position".to_string());
    }
    let extension = extension_for(header(&request, "x-format")?)?;
    let bytes = bytes.clone();
    run_blocking(move || {
        if !dir.is_dir() {
            return Err("This export was cancelled".to_string());
        }
        fs::write(staged_path(&dir, position, extension), bytes)
            .map_err(|e| format!("Failed to write slide {}: {}", position + 1, e))
    })
    .await
}

/// Move the staged slides into the output folder as
/// `<Project>_<slide>.<ext>` (versioned on conflict). Returns their paths.
#[command]
pub async fn commit_export(
    app: AppHandle,
    export_id: String,
    project_name: String,
    slide_indices: Vec<usize>,
    output_folder: String,
    format: String,
) -> Result<Vec<String>, String> {
    let dir = staging_dir(&app, &export_id)?;
    run_blocking(move || {
        let result = move_staged(&dir, &project_name, &slide_indices, &output_folder, &format);
        let _ = fs::remove_dir_all(&dir);
        result
    })
    .await
}

fn move_staged(
    dir: &Path,
    project_name: &str,
    slide_indices: &[usize],
    output_folder: &str,
    format: &str,
) -> Result<Vec<String>, String> {
    let extension = extension_for(format)?;
    let output_path = PathBuf::from(output_folder);
    if !output_path.is_dir() {
        return Err(format!("Output folder does not exist: {}", output_folder));
    }
    // Every slide must be staged before any is moved: never a partial set.
    let staged: Vec<PathBuf> = (0..slide_indices.len())
        .map(|position| staged_path(dir, position, extension))
        .collect();
    if let Some(missing) = staged.iter().position(|p| !p.is_file()) {
        return Err(format!("Slide {} was not rendered", slide_indices[missing] + 1));
    }

    let mut exported_files = Vec::with_capacity(staged.len());
    for (from, slide_index) in staged.iter().zip(slide_indices) {
        let base_filename = format!("{}_{}", sanitize_filename(project_name), slide_index + 1);
        let to = find_available_filename(&output_path, &base_filename, extension)?;
        move_file(from, &to)?;
        exported_files.push(to.to_string_lossy().to_string());
    }
    Ok(exported_files)
}

/// Rename, or copy-then-delete when the output is on another volume.
fn move_file(from: &Path, to: &Path) -> Result<(), String> {
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    fs::copy(from, to).map_err(|e| format!("Failed to write file {}: {}", to.display(), e))?;
    let _ = fs::remove_file(from);
    Ok(())
}

/// Cancel or failure: drop everything staged for this export.
#[command]
pub async fn abort_export(app: AppHandle, export_id: String) -> Result<(), String> {
    let dir = staging_dir(&app, &export_id)?;
    run_blocking(move || {
        let _ = fs::remove_dir_all(&dir);
        Ok(())
    })
    .await
}

/// Sanitize filename by removing/replacing invalid characters
fn sanitize_filename(name: &str) -> String {
    name.chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            _ => c,
        })
        .collect()
}

/// Find an available filename by checking for conflicts and auto-versioning
/// Returns: ProjectName_slide1.png, or ProjectName_slide1 (1).png, ProjectName_slide1 (2).png, etc.
fn find_available_filename(
    dir: &std::path::Path,
    base_name: &str,
    extension: &str,
) -> Result<PathBuf, String> {
    // Try the base filename first
    let mut path = dir.join(format!("{}.{}", base_name, extension));

    if !path.exists() {
        return Ok(path);
    }

    // File exists, find the smallest non-existing version number
    let mut version = 1;
    loop {
        path = dir.join(format!("{} ({}).{}", base_name, version, extension));

        if !path.exists() {
            return Ok(path);
        }

        version += 1;

        // Safety check to prevent infinite loop (reasonable limit)
        if version > 9999 {
            return Err(format!("Too many versions of file: {}", base_name));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("photogram-export-{}", Uuid::new_v4()));
            fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn setup() -> (TempDir, PathBuf, PathBuf) {
        let t = TempDir::new();
        let staging = t.0.join("staging");
        let out = t.0.join("out");
        fs::create_dir_all(&staging).unwrap();
        fs::create_dir_all(&out).unwrap();
        (t, staging, out)
    }

    #[test]
    fn commit_moves_every_staged_slide_with_its_slide_number() {
        let (_t, staging, out) = setup();
        fs::write(staged_path(&staging, 0, "png"), b"first").unwrap();
        fs::write(staged_path(&staging, 1, "png"), b"second").unwrap();
        let files = move_staged(&staging, "Trip/1", &[2, 4], out.to_str().unwrap(), "png").unwrap();
        assert_eq!(files.len(), 2);
        assert_eq!(fs::read(out.join("Trip_1_3.png")).unwrap(), b"first");
        assert_eq!(fs::read(out.join("Trip_1_5.png")).unwrap(), b"second");
    }

    #[test]
    fn commit_writes_nothing_when_a_slide_is_missing() {
        let (_t, staging, out) = setup();
        fs::write(staged_path(&staging, 0, "jpg"), b"only one").unwrap();
        let err = move_staged(&staging, "P", &[0, 1], out.to_str().unwrap(), "jpeg").unwrap_err();
        assert!(err.contains("Slide 2"), "{}", err);
        assert_eq!(fs::read_dir(&out).unwrap().count(), 0, "partial set written");
    }

    #[test]
    fn commit_versions_names_instead_of_overwriting() {
        let (_t, staging, out) = setup();
        fs::write(out.join("P_1.png"), b"old").unwrap();
        fs::write(staged_path(&staging, 0, "png"), b"new").unwrap();
        let files = move_staged(&staging, "P", &[0], out.to_str().unwrap(), "png").unwrap();
        assert!(files[0].ends_with("P_1 (1).png"), "{}", files[0]);
        assert_eq!(fs::read(out.join("P_1.png")).unwrap(), b"old");
    }

    #[test]
    fn invalid_format_is_rejected() {
        assert!(extension_for("gif").is_err());
        assert_eq!(extension_for("jpeg").unwrap(), "jpg");
    }
}
