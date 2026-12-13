use crate::models::{AspectRatio, Project, ProjectSummary};
use chrono::Utc;
use std::fs;
use std::path::PathBuf;
use tauri::{command, AppHandle, Emitter, Manager};
use super::utils::paths::{get_projects_dir, get_thumbnails_dir, get_assets_dir, get_project_thumbnail_path};
use super::utils::fs_atomic::write_atomic;
use super::utils::image_processing::{generate_thumbnail, get_image_dimensions, THUMBNAIL_MAX_SIDE};

/// The project's home-screen thumbnail, if one has been saved: its path and
/// the file's modification time (ms since epoch). The time is handed to the
/// frontend as a cache-buster — the path never changes between saves, so
/// without it the webview keeps showing the first image it ever loaded.
fn saved_project_thumbnail(app: &AppHandle, project_id: &str) -> Option<(String, i64)> {
    let path = get_project_thumbnail_path(app, project_id);
    let modified = fs::metadata(&path).ok()?.modified().ok()?;
    let millis = modified
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    Some((path.to_string_lossy().to_string(), millis))
}

#[command]
pub fn get_all_projects(app: AppHandle) -> Result<Vec<ProjectSummary>, String> {
    let projects_dir = get_projects_dir(&app);
    let mut projects: Vec<ProjectSummary> = vec![];

    if let Ok(entries) = fs::read_dir(&projects_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().map_or(false, |ext| ext == "json") {
                if let Ok(contents) = fs::read_to_string(&path) {
                    if let Ok(project) = serde_json::from_str::<Project>(&contents) {
                        let mut summary = ProjectSummary::from(&project);
                        // The file decides, not the JSON field: projects whose
                        // field was wiped by a stale frontend write still have
                        // their thumbnail on disk, and get it back here.
                        let saved = saved_project_thumbnail(&app, &project.id);
                        summary.thumbnail = saved.as_ref().map(|(p, _)| p.clone());
                        summary.thumbnail_version = saved.map(|(_, v)| v);
                        projects.push(summary);
                    }
                }
            }
        }
    }

    Ok(projects)
}

#[command]
pub fn get_project(app: AppHandle, id: String) -> Result<Project, String> {
    let projects_dir = get_projects_dir(&app);
    let project_path = projects_dir.join(format!("{}.json", id));

    let contents = fs::read_to_string(&project_path)
        .map_err(|e| format!("Failed to read project: {}", e))?;

    let mut project: Project =
        serde_json::from_str(&contents).map_err(|e| format!("Failed to parse project: {}", e))?;
    project.thumbnail = saved_project_thumbnail(&app, &id).map(|(p, _)| p);

    // Backfill file_size for media imported before this field existed. One
    // stat() per entry — only fills entries with file_size == 0 to avoid
    // repeated work and to skip already-broken links (which stat as missing).
    let mut backfilled = false;
    for media in project.media_pool.iter_mut() {
        if media.file_size == 0 {
            if let Ok(meta) = fs::metadata(&media.file_path) {
                media.file_size = meta.len();
                backfilled = true;
            }
        }
    }

    // Heal media whose thumbnail_path is missing (e.g. an undo past an
    // import persisted a pre-thumbnail media pool). If the expected file
    // (<thumbnails_dir>/<media_id>.jpg — the name every generator uses)
    // already exists, just restore the path; otherwise queue generation.
    let thumbnails_dir = get_thumbnails_dir(&app, &id);
    let mut heal_jobs: Vec<(String, PathBuf, PathBuf)> = Vec::new();
    for media in project.media_pool.iter_mut() {
        if media.thumbnail_path.is_none() {
            let expected = thumbnails_dir.join(format!("{}.jpg", media.id));
            if expected.exists() {
                media.thumbnail_path = Some(expected.to_string_lossy().to_string());
                backfilled = true;
            } else {
                let source = PathBuf::from(&media.file_path);
                if source.exists() {
                    heal_jobs.push((media.id.clone(), source, expected));
                }
            }
        }
    }

    // Detect thumbnails generated at the old smaller resolution. Reading
    // dimensions is cheap (the image crate does a header-only decode). Any
    // thumbnail whose largest side is meaningfully smaller than the current
    // THUMBNAIL_MAX_SIDE gets queued for background regeneration so the
    // upgraded media-pool zoom range (up to 500%) isn't blurry. The
    // tolerance avoids re-queueing thumbnails generated from narrow source
    // images (where the largest side can legitimately be < the target).
    let mut regen_jobs: Vec<(String, PathBuf, PathBuf)> = Vec::new();
    for media in project.media_pool.iter() {
        let Some(ref thumb_path_str) = media.thumbnail_path else { continue };
        let thumb_pb = PathBuf::from(thumb_path_str);
        if !thumb_pb.exists() { continue }
        let Some((tw, th)) = get_image_dimensions(&thumb_pb) else { continue };
        // Source might itself be small. Take the smaller of THUMBNAIL_MAX_SIDE
        // and source-largest-side as the required floor.
        let source_pb = PathBuf::from(&media.file_path);
        let source_largest = get_image_dimensions(&source_pb)
            .map(|(w, h)| w.max(h))
            .unwrap_or(THUMBNAIL_MAX_SIDE);
        let required = THUMBNAIL_MAX_SIDE.min(source_largest);
        if tw.max(th) + 64 < required {
            regen_jobs.push((media.id.clone(), source_pb, thumb_pb));
        }
    }

    // Update accessed_at timestamp
    project.accessed_at = Utc::now();
    let json = serde_json::to_string_pretty(&project)
        .map_err(|e| format!("Failed to serialize project: {}", e))?;
    write_atomic(&project_path, &json)?;

    // Silence unused warning when no backfill occurred — write happens
    // regardless because accessed_at changed.
    let _ = backfilled;

    // Run regeneration in the background. The frontend's existing
    // `thumbnails-ready` listener re-fetches the project once the batch
    // finishes, which (combined with the cache-bust versioning the media
    // pool applies on file path changes) swaps the higher-res bytes in.
    if !regen_jobs.is_empty() || !heal_jobs.is_empty() {
        let app_handle = app.clone();
        let project_path_clone = project_path.clone();
        std::thread::spawn(move || {
            let _ = fs::create_dir_all(&thumbnails_dir);
            let mut updates: Vec<crate::commands::media::ThumbnailUpdate> = vec![];
            for (media_id, source_path, thumb_path) in regen_jobs.iter().chain(heal_jobs.iter()) {
                if source_path.exists() && generate_thumbnail(source_path, thumb_path).is_ok() {
                    // For regens the path is unchanged (rewritten in place)
                    // but the payload still carries it so the frontend can
                    // cache-bust the tile; for heals it's a brand-new path.
                    updates.push(crate::commands::media::ThumbnailUpdate {
                        media_id: media_id.clone(),
                        thumbnail_path: thumb_path.to_string_lossy().to_string(),
                    });
                }
            }
            if !updates.is_empty() {
                // Persist the paths (heal jobs start as None on disk; the
                // frontend merge only fixes the in-memory copy).
                if let Ok(contents) = fs::read_to_string(&project_path_clone) {
                    if let Ok(mut p) = serde_json::from_str::<Project>(&contents) {
                        for u in &updates {
                            if let Some(m) = p.media_pool.iter_mut().find(|m| m.id == u.media_id) {
                                m.thumbnail_path = Some(u.thumbnail_path.clone());
                            }
                        }
                        if let Ok(j) = serde_json::to_string_pretty(&p) {
                            let _ = write_atomic(&project_path_clone, &j);
                        }
                    }
                }
                let _ = app_handle.emit("thumbnails-ready", updates);
            }
        });
    }

    Ok(project)
}

#[command]
pub fn create_project(
    app: AppHandle,
    name: String,
    aspect_ratio: AspectRatio,
) -> Result<Project, String> {
    let project = Project::new(name, aspect_ratio);
    let projects_dir = get_projects_dir(&app);
    let project_path = projects_dir.join(format!("{}.json", project.id));

    let json = serde_json::to_string_pretty(&project)
        .map_err(|e| format!("Failed to serialize project: {}", e))?;
    write_atomic(&project_path, &json)?;

    Ok(project)
}

#[command]
pub fn update_project(app: AppHandle, project: Project) -> Result<Project, String> {
    let projects_dir = get_projects_dir(&app);
    let project_path = projects_dir.join(format!("{}.json", project.id));

    let mut updated_project = project;
    updated_project.updated_at = Utc::now();
    // The thumbnail is generated in the background and is never the
    // frontend's to set. Its in-memory copy is whatever was current when the
    // project was loaded — null for a project that had none yet — so trusting
    // it here erased every thumbnail saved since, on the very next edit.
    updated_project.thumbnail = saved_project_thumbnail(&app, &updated_project.id).map(|(p, _)| p);

    let json = serde_json::to_string_pretty(&updated_project)
        .map_err(|e| format!("Failed to serialize project: {}", e))?;
    write_atomic(&project_path, &json)?;

    Ok(updated_project)
}

#[command]
pub fn delete_project(app: AppHandle, id: String) -> Result<(), String> {
    let projects_dir = get_projects_dir(&app);
    let project_path = projects_dir.join(format!("{}.json", id));

    // Delete project file
    if project_path.exists() {
        fs::remove_file(&project_path).map_err(|e| format!("Failed to delete project: {}", e))?;
    }

    // Delete thumbnails directory (original media files are not touched)
    let thumbnails_dir = get_thumbnails_dir(&app, &id);
    if thumbnails_dir.exists() {
        fs::remove_dir_all(&thumbnails_dir)
            .map_err(|e| format!("Failed to delete thumbnails directory: {}", e))?;
    }

    // Delete the home-screen thumbnail
    let project_thumb = get_project_thumbnail_path(&app, &id);
    if project_thumb.exists() {
        let _ = fs::remove_file(&project_thumb);
    }

    // Delete assets directory (embedded element images)
    let assets_dir = get_assets_dir(&app, &id);
    if assets_dir.exists() {
        fs::remove_dir_all(&assets_dir)
            .map_err(|e| format!("Failed to delete assets directory: {}", e))?;
    }

    Ok(())
}

#[command]
pub fn rename_project(app: AppHandle, id: String, new_name: String) -> Result<Project, String> {
    let mut project = get_project(app.clone(), id)?;
    project.name = new_name;
    project.updated_at = Utc::now();
    update_project(app, project)
}

#[command]
pub fn save_project_thumbnail(
    app: AppHandle,
    project_id: String,
    image_data: String,
) -> Result<String, String> {
    use base64::Engine;
    use base64::engine::general_purpose::STANDARD;

    // The id becomes a filename; refuse anything that could escape the dir.
    if project_id.is_empty() || project_id.contains(['/', '\\']) || project_id.contains("..") {
        return Err("Invalid project id".to_string());
    }

    // Create thumbnails directory for project previews
    let thumbnails_dir = app.path()
        .app_data_dir()
        .expect("Failed to get app data dir")
        .join("project_thumbnails");
    fs::create_dir_all(&thumbnails_dir)
        .map_err(|e| format!("Failed to create project thumbnails dir: {}", e))?;

    // Decode base64 image data (strip data URL prefix if present)
    let base64_data = if image_data.starts_with("data:image") {
        image_data.split(',').nth(1).unwrap_or(&image_data)
    } else {
        &image_data
    };

    let image_bytes = STANDARD.decode(base64_data)
        .map_err(|e| format!("Failed to decode base64 image: {}", e))?;

    let thumb_path = get_project_thumbnail_path(&app, &project_id);

    // Load and resize the image for consistent thumbnail size
    let img = image::load_from_memory(&image_bytes)
        .map_err(|e| format!("Failed to load image: {}", e))?;

    // Resize to max 400x400 for project thumbnail (larger than media thumbnails)
    let resized = img.resize(400, 400, image::imageops::FilterType::Lanczos3);

    // Write-then-rename so the home screen can never read a half-written
    // file, and a failed save leaves the previous thumbnail intact.
    let tmp_path = thumbnails_dir.join(format!("{}.tmp.jpg", project_id));
    resized
        .save(&tmp_path)
        .map_err(|e| format!("Failed to save project thumbnail: {}", e))?;
    fs::rename(&tmp_path, &thumb_path).map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        format!("Failed to replace project thumbnail: {}", e)
    })?;

    // No project-JSON rewrite: `get_all_projects`, `get_project` and
    // `update_project` all read the thumbnail from the file, so the old
    // read-modify-write here (which could race with `update_project` and
    // drop its changes) is no longer needed.
    let thumb_path_str = thumb_path.to_string_lossy().to_string();

    Ok(thumb_path_str)
}

