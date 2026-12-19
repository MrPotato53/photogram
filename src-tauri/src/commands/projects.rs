use crate::models::{AspectRatio, Project, ProjectSummary};
use chrono::Utc;
use std::fs;
use std::path::PathBuf;
use tauri::{command, AppHandle, Emitter};
use super::utils::blocking::run_blocking;
use super::utils::fs_atomic::unique_temp_path;
use super::utils::image_processing::{generate_thumbnail, get_image_dimensions, THUMBNAIL_MAX_SIDE};
use super::utils::locks::{asset_gate, with_project_lock};
use super::utils::paths::{
    get_projects_dir, get_thumbnails_dir, get_project_thumbnail_path, validate_project_id,
};
use super::utils::project_file::{modify_project, project_path, read_project, write_project};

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
pub async fn get_all_projects(app: AppHandle) -> Result<Vec<ProjectSummary>, String> {
    run_blocking(move || Ok(list_projects(&app))).await
}

fn list_projects(app: &AppHandle) -> Vec<ProjectSummary> {
    let projects_dir = get_projects_dir(app);
    let mut projects: Vec<ProjectSummary> = vec![];

    if let Ok(entries) = fs::read_dir(&projects_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().is_some_and(|ext| ext == "json") {
                if let Ok(project) = read_project(&path) {
                    let mut summary = ProjectSummary::from(&project);
                    // The file decides, not the JSON field: projects whose
                    // field was wiped by a stale frontend write still have
                    // their thumbnail on disk, and get it back here.
                    let saved = saved_project_thumbnail(app, &project.id);
                    summary.thumbnail = saved.as_ref().map(|(p, _)| p.clone());
                    summary.thumbnail_version = saved.map(|(_, v)| v);
                    projects.push(summary);
                }
            }
        }
    }

    projects
}

/// (media id, source file, thumbnail file) for one background render.
type ThumbJob = (String, PathBuf, PathBuf);

#[command]
pub async fn get_project(app: AppHandle, id: String) -> Result<Project, String> {
    validate_project_id(&id)?;
    run_blocking(move || load_project(&app, &id)).await
}

/// Open a project: stamp `accessed_at`, repair what can be repaired cheaply,
/// and queue thumbnail renders for what can't.
fn load_project(app: &AppHandle, id: &str) -> Result<Project, String> {
    let thumbnails_dir = get_thumbnails_dir(app, id);

    // The read-modify-write holds the project's lock; only stat() calls run
    // inside it. Thumbnail renders are queued and run after it's released.
    let (project, heal_jobs) = modify_project(app, id, |project| {
        project.thumbnail = saved_project_thumbnail(app, id).map(|(p, _)| p);
        backfill_file_sizes(project);
        let heal_jobs = heal_thumbnail_paths(project, &thumbnails_dir);
        // Always written: accessed_at changes on every open.
        project.accessed_at = Utc::now();
        Ok(Some((project.clone(), heal_jobs)))
    })?
    .ok_or("Failed to load project")?;

    // Header-only image reads, but one or two per media item: outside the lock.
    let regen_jobs = find_low_res_thumbnails(&project);
    if !regen_jobs.is_empty() || !heal_jobs.is_empty() {
        spawn_thumbnail_repair(app.clone(), id.to_string(), thumbnails_dir, regen_jobs, heal_jobs);
    }

    Ok(project)
}

/// Backfill file_size for media imported before this field existed. One
/// stat() per entry — only fills entries with file_size == 0 to avoid
/// repeated work and to skip already-broken links (which stat as missing).
fn backfill_file_sizes(project: &mut Project) {
    for media in project.media_pool.iter_mut() {
        if media.file_size == 0 {
            if let Ok(meta) = fs::metadata(&media.file_path) {
                media.file_size = meta.len();
            }
        }
    }
}

/// Heal media whose thumbnail_path is missing (e.g. an undo past an import
/// persisted a pre-thumbnail media pool). If the expected file
/// (<thumbnails_dir>/<media_id>.jpg — the name every generator uses) already
/// exists, just restore the path; otherwise return a job to generate it.
fn heal_thumbnail_paths(project: &mut Project, thumbnails_dir: &std::path::Path) -> Vec<ThumbJob> {
    let mut heal_jobs: Vec<ThumbJob> = Vec::new();
    for media in project.media_pool.iter_mut() {
        if media.thumbnail_path.is_some() {
            continue;
        }
        let expected = thumbnails_dir.join(format!("{}.jpg", media.id));
        if expected.exists() {
            media.thumbnail_path = Some(expected.to_string_lossy().to_string());
        } else {
            let source = PathBuf::from(&media.file_path);
            if source.exists() {
                heal_jobs.push((media.id.clone(), source, expected));
            }
        }
    }
    heal_jobs
}

/// Detect thumbnails generated at the old smaller resolution. Reading
/// dimensions is cheap (the image crate does a header-only decode). Any
/// thumbnail whose largest side is meaningfully smaller than the current
/// THUMBNAIL_MAX_SIDE gets queued for background regeneration so the
/// upgraded media-pool zoom range (up to 500%) isn't blurry. The tolerance
/// avoids re-queueing thumbnails generated from narrow source images (where
/// the largest side can legitimately be < the target).
fn find_low_res_thumbnails(project: &Project) -> Vec<ThumbJob> {
    let mut regen_jobs: Vec<ThumbJob> = Vec::new();
    for media in project.media_pool.iter() {
        let Some(ref thumb_path_str) = media.thumbnail_path else { continue };
        let thumb_pb = PathBuf::from(thumb_path_str);
        if !thumb_pb.exists() { continue }
        let Some((tw, th)) = get_image_dimensions(&thumb_pb) else { continue };
        // `required` below is at most THUMBNAIL_MAX_SIDE, so a thumbnail this
        // large can never qualify — skip reading the source file entirely.
        if tw.max(th) + 64 >= THUMBNAIL_MAX_SIDE { continue }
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
    regen_jobs
}

/// Run regeneration in the background. The frontend's `thumbnails-ready`
/// listener merges the paths in, which (combined with the cache-bust
/// versioning the media pool applies on file path changes) swaps the
/// higher-res bytes in.
fn spawn_thumbnail_repair(
    app: AppHandle,
    project_id: String,
    thumbnails_dir: PathBuf,
    regen_jobs: Vec<ThumbJob>,
    heal_jobs: Vec<ThumbJob>,
) {
    std::thread::spawn(move || {
        let _ = fs::create_dir_all(&thumbnails_dir);
        let mut updates: Vec<crate::commands::media::ThumbnailUpdate> = vec![];
        for (media_id, source_path, thumb_path) in regen_jobs.iter().chain(heal_jobs.iter()) {
            if source_path.exists() && generate_thumbnail(source_path, thumb_path).is_ok() {
                // For regens the path is unchanged (rewritten in place) but
                // the payload still carries it so the frontend can cache-bust
                // the tile; for heals it's a brand-new path.
                updates.push(crate::commands::media::ThumbnailUpdate {
                    media_id: media_id.clone(),
                    thumbnail_path: thumb_path.to_string_lossy().to_string(),
                });
            }
        }
        if updates.is_empty() {
            return;
        }
        // Persist the paths (heal jobs start as None on disk; the frontend
        // merge only fixes the in-memory copy).
        let _ = modify_project(&app, &project_id, |p| {
            for u in &updates {
                if let Some(m) = p.media_pool.iter_mut().find(|m| m.id == u.media_id) {
                    m.thumbnail_path = Some(u.thumbnail_path.clone());
                }
            }
            Ok(Some(()))
        });
        let _ = app.emit("thumbnails-ready", updates);
    });
}

#[command]
pub async fn create_project(
    app: AppHandle,
    name: String,
    aspect_ratio: AspectRatio,
) -> Result<Project, String> {
    run_blocking(move || {
        let project = Project::new(name, aspect_ratio);
        with_project_lock(&project.id, || write_project(&project_path(&app, &project.id), &project))?;
        Ok(project)
    })
    .await
}

#[command]
pub async fn update_project(app: AppHandle, project: Project) -> Result<Project, String> {
    validate_project_id(&project.id)?;
    run_blocking(move || save_project(&app, project)).await
}

/// Replace the project file with the frontend's copy.
fn save_project(app: &AppHandle, project: Project) -> Result<Project, String> {
    let path = project_path(app, &project.id);
    let id = project.id.clone();
    // A save can add references to fresh assets: keep the sweep out.
    let _gate = asset_gate().read().unwrap_or_else(|p| p.into_inner());
    with_project_lock(&id, || {
        // A save for a project that has been deleted (a debounced write
        // landing after the delete) must not bring its JSON back without
        // its assets and thumbnails.
        if !path.exists() {
            return Err("Project no longer exists".to_string());
        }
        let mut updated_project = project;
        updated_project.updated_at = Utc::now();
        // The thumbnail is generated in the background and is never the
        // frontend's to set. Its in-memory copy is whatever was current when
        // the project was loaded — null for a project that had none yet — so
        // trusting it here erased every thumbnail saved since, on the very
        // next edit.
        updated_project.thumbnail = saved_project_thumbnail(app, &updated_project.id).map(|(p, _)| p);
        write_project(&path, &updated_project)?;
        Ok(updated_project)
    })
}

#[command]
pub async fn rename_project(app: AppHandle, id: String, new_name: String) -> Result<Project, String> {
    validate_project_id(&id)?;
    run_blocking(move || {
        modify_project(&app, &id, |project| {
            project.name = new_name;
            project.updated_at = Utc::now();
            project.thumbnail = saved_project_thumbnail(&app, &project.id).map(|(p, _)| p);
            Ok(Some(project.clone()))
        })?
        .ok_or_else(|| "Failed to rename project".to_string())
    })
    .await
}

#[command]
pub async fn save_project_thumbnail(
    app: AppHandle,
    project_id: String,
    image_data: String,
) -> Result<String, String> {
    // The id becomes a filename; refuse anything that could escape the dir.
    validate_project_id(&project_id)?;
    run_blocking(move || write_project_thumbnail(&app, &project_id, &image_data)).await
}

fn write_project_thumbnail(app: &AppHandle, project_id: &str, image_data: &str) -> Result<String, String> {
    use base64::Engine;
    use base64::engine::general_purpose::STANDARD;

    // Create thumbnails directory for project previews
    let thumb_path = get_project_thumbnail_path(app, project_id);
    if let Some(dir) = thumb_path.parent() {
        fs::create_dir_all(dir)
            .map_err(|e| format!("Failed to create project thumbnails dir: {}", e))?;
    }

    // Decode base64 image data (strip data URL prefix if present)
    let base64_data = if image_data.starts_with("data:image") {
        image_data.split(',').nth(1).unwrap_or(image_data)
    } else {
        image_data
    };

    let image_bytes = STANDARD.decode(base64_data)
        .map_err(|e| format!("Failed to decode base64 image: {}", e))?;

    // Load and resize the image for consistent thumbnail size
    let img = image::load_from_memory(&image_bytes)
        .map_err(|e| format!("Failed to load image: {}", e))?;

    // Resize to max 400x400 for project thumbnail (larger than media thumbnails)
    let resized = img.resize(400, 400, image::imageops::FilterType::Lanczos3);

    // Write-then-rename so the home screen can never read a half-written
    // file, and a failed save leaves the previous thumbnail intact. The temp
    // name is unique per call and keeps the .jpg extension the encoder
    // picks its format from.
    let tmp_path = unique_temp_path(&thumb_path).with_extension("tmp.jpg");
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
    Ok(thumb_path.to_string_lossy().to_string())
}
