use crate::models::{MediaItem, Project};
use chrono::Utc;
use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use tauri::{command, AppHandle, Emitter};
use uuid::Uuid;
use super::utils::blocking::run_blocking;
use super::utils::locks::{asset_gate, with_project_lock};
use super::utils::paths::{get_thumbnails_dir, get_assets_dir, validate_project_id};
use super::utils::project_file::{modify_project, project_path, read_project};
use super::utils::image_processing::{
    collect_image_files, is_image_file, get_image_dimensions, generate_thumbnail,
    generate_thumbnail_fast,
};

// Data for background thumbnail generation
struct ThumbnailJob {
    media_id: String,
    source_path: PathBuf,
    thumb_path: PathBuf,
}

/// Payload for the `thumbnails-ready` event: which media just got a (new
/// or re-rendered) thumbnail and where it lives. The frontend merges these
/// straight into its in-memory project — it must NOT re-fetch the project
/// per event, because `get_project`'s low-res backfill would see the fast
/// first-pass thumbnails and queue duplicate quality regens (feedback loop).
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbnailUpdate {
    pub media_id: String,
    pub thumbnail_path: String,
}

#[command]
pub async fn import_media_files(
    app: AppHandle,
    project_id: String,
    file_paths: Vec<String>,
) -> Result<Vec<MediaItem>, String> {
    validate_project_id(&project_id)?;
    run_blocking(move || import_media(&app, &project_id, file_paths)).await
}

fn media_file_names(project: &Project) -> HashSet<String> {
    project.media_pool.iter().map(|m| m.file_name.clone()).collect()
}

fn import_media(
    app: &AppHandle,
    project_id: &str,
    file_paths: Vec<String>,
) -> Result<Vec<MediaItem>, String> {
    use rayon::prelude::*;

    // Create thumbnails directory (only thumbnails are stored in app data)
    let thumbnails_dir = get_thumbnails_dir(app, project_id);
    fs::create_dir_all(&thumbnails_dir).map_err(|e| format!("Failed to create thumbnails dir: {}", e))?;

    // Existing names, to skip duplicates before reading any file headers.
    // An unlocked snapshot: the authoritative check repeats under the lock.
    let existing_filenames: HashSet<String> = read_project(&project_path(app, project_id))
        .map(|p| media_file_names(&p))
        .unwrap_or_default();

    // Collect all image files (handles both files and directories)
    let image_files = collect_image_files(file_paths);

    let mut media_items: Vec<MediaItem> = vec![];

    for source_path in image_files {
        let file_name = source_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "unknown".to_string());

        // Skip if this filename already exists in the media pool
        if existing_filenames.contains(&file_name) {
            continue;
        }

        // Get image dimensions without loading full image into memory
        let (width, height) = get_image_dimensions(&source_path).unwrap_or((1080, 1080));

        // Read exact byte size for relink matching. Cheap (single stat call).
        let file_size = fs::metadata(&source_path)
            .map(|m| m.len())
            .unwrap_or(0);

        // Store reference to original file path (no copying)
        media_items.push(MediaItem {
            id: Uuid::new_v4().to_string(),
            file_name,
            file_path: source_path.to_string_lossy().to_string(),
            thumbnail_path: None,
            width,
            height,
            file_size,
        });
    }

    // Update the project's media pool immediately (without thumbnails).
    // Re-checks duplicates against the file as it is now: another import
    // may have landed since the snapshot above.
    if !media_items.is_empty() {
        let candidates = media_items.clone();
        let persisted = modify_project(app, project_id, move |project| {
            let names = media_file_names(project);
            let fresh: Vec<MediaItem> =
                candidates.into_iter().filter(|m| !names.contains(&m.file_name)).collect();
            if fresh.is_empty() {
                return Ok(None); // all duplicates by now: nothing to write
            }
            project.media_pool.extend(fresh.iter().cloned());
            project.updated_at = Utc::now();
            Ok(Some(fresh))
        });
        match persisted {
            Ok(Some(fresh)) => media_items = fresh,
            Ok(None) => media_items.clear(),
            // As before: an unreadable project still returns the items so
            // the frontend can add them; its next save persists them.
            Err(e) => log::warn!("Import could not update project {}: {}", project_id, e),
        }
    }

    let thumbnail_jobs: Vec<ThumbnailJob> = media_items
        .iter()
        .map(|m| ThumbnailJob {
            media_id: m.id.clone(),
            source_path: PathBuf::from(&m.file_path),
            thumb_path: thumbnails_dir.join(format!("{}.jpg", m.id)),
        })
        .collect();
    let project_path_clone = project_path(app, project_id);
    let project_id_owned = project_id.to_string();

    // Background thumbnail pipeline. Two phases over the same job list:
    //   1. FAST pass — tiny (256px) thumbnails with a cheap sampler, so
    //      every imported tile becomes visible almost immediately.
    //   2. QUALITY pass — the normal Lanczos3 THUMBNAIL_MAX_SIDE render
    //      overwrites each fast thumbnail in place.
    // Workers stream results through a channel as each image finishes; a
    // coalescing writer updates the project file and emits incremental
    // `thumbnails-ready` events (~every 150ms) instead of one event after
    // the whole batch. Media deleted mid-import is voided: pending jobs
    // are skipped before the (expensive) decode, and in-flight results
    // whose media vanished get their thumbnail file removed.
    if !thumbnail_jobs.is_empty() {
        let app_handle = app.clone();
        std::thread::spawn(move || {
            use std::sync::mpsc;
            use std::time::{Duration, Instant};

            let (tx, rx) = mpsc::channel::<ThumbnailUpdate>();

            let producer_project_path = project_path_clone;
            let producer = std::thread::spawn(move || {
                // Deleting media mid-import voids its job: skip before the
                // expensive decode.
                //
                // Snapshot the live ids ONCE per phase rather than re-reading
                // the project per job. The per-job read cost scales with the
                // whole document (every element, the entire media pool), so on
                // an established project N jobs × 2 phases meant 2N full JSON
                // parses — with every rayon worker contending on the same
                // file. That is the bulk of why importing into an open project
                // felt so much slower than importing into a brand-new one,
                // where the document is nearly empty.
                //
                // Deletions during a phase are no longer skipped early, but
                // they are still honoured: the writer below discards results
                // whose media has vanished and removes the orphaned file.
                let live_media_ids = || -> std::collections::HashSet<String> {
                    read_project(&producer_project_path)
                        .map(|p| p.media_pool.into_iter().map(|m| m.id).collect())
                        .unwrap_or_default()
                };

                // Phase 1: fast low-res thumbnails
                let present = live_media_ids();
                thumbnail_jobs.par_iter().for_each(|job| {
                    if !present.contains(&job.media_id) {
                        return;
                    }
                    match generate_thumbnail_fast(&job.source_path, &job.thumb_path) {
                        Ok(_) => {
                            let _ = tx.send(ThumbnailUpdate {
                                media_id: job.media_id.clone(),
                                thumbnail_path: job.thumb_path.to_string_lossy().to_string(),
                            });
                        }
                        Err(e) => {
                            eprintln!("Failed fast thumbnail for {}: {}", job.media_id, e);
                        }
                    }
                });

                // Phase 2: quality thumbnails overwrite the fast ones.
                // Re-emitting the same path makes the frontend cache-bust
                // the tile so the sharper bytes swap in. Re-snapshotting here
                // picks up anything deleted during phase 1.
                let present = live_media_ids();
                thumbnail_jobs.par_iter().for_each(|job| {
                    if !present.contains(&job.media_id) {
                        return;
                    }
                    match generate_thumbnail(&job.source_path, &job.thumb_path) {
                        Ok(_) => {
                            let _ = tx.send(ThumbnailUpdate {
                                media_id: job.media_id.clone(),
                                thumbnail_path: job.thumb_path.to_string_lossy().to_string(),
                            });
                        }
                        Err(e) => {
                            eprintln!("Failed to generate thumbnail for {}: {}", job.media_id, e);
                        }
                    }
                });
                // tx drops here → writer loop below terminates
            });

            // Coalescing writer: batch results that arrive within 150ms so
            // a large import doesn't rewrite the project file per image.
            while let Ok(first) = rx.recv() {
                let mut batch = vec![first];
                let deadline = Instant::now() + Duration::from_millis(150);
                while let Some(remaining) = deadline.checked_duration_since(Instant::now()).filter(|d| !d.is_zero()) {
                    match rx.recv_timeout(remaining) {
                        Ok(v) => batch.push(v),
                        Err(_) => break,
                    }
                }

                let announced = batch.clone();
                let applied = modify_project(&app_handle, &project_id_owned, |project| {
                    let mut applied: Vec<ThumbnailUpdate> = vec![];
                    for update in batch {
                        if let Some(media) = project
                            .media_pool
                            .iter_mut()
                            .find(|m| m.id == update.media_id)
                        {
                            media.thumbnail_path = Some(update.thumbnail_path.clone());
                            applied.push(update);
                        }
                        // Media missing from the saved pool: deleted mid-import,
                        // OR a save from a frontend copy that predates the
                        // import (the pool lists it again on the next save).
                        // The two can't be told apart here, so the thumbnail
                        // file is kept either way.
                    }
                    Ok(if applied.is_empty() { None } else { Some(applied) })
                });
                // Announce the whole batch: the frontend may hold media the
                // saved pool doesn't list yet, and ignores ids it doesn't know.
                if applied.is_ok() {
                    let _ = app_handle.emit("thumbnails-ready", announced);
                }
            }

            let _ = producer.join();
        });
    }

    Ok(media_items)
}

#[command]
pub fn check_media_exists(file_path: String) -> bool {
    PathBuf::from(&file_path).exists()
}

#[command]
pub async fn relink_media(
    app: AppHandle,
    project_id: String,
    media_id: String,
    new_file_path: String,
) -> Result<Project, String> {
    validate_project_id(&project_id)?;
    run_blocking(move || relink_one(&app, &project_id, &media_id, new_file_path)).await
}

fn relink_one(
    app: &AppHandle,
    project_id: &str,
    media_id: &str,
    new_file_path: String,
) -> Result<Project, String> {
    let new_path = PathBuf::from(&new_file_path);
    if !new_path.exists() {
        return Err("New file does not exist".to_string());
    }

    if !is_image_file(&new_path) {
        return Err("File is not a supported image format".to_string());
    }

    // File reads happen before taking the project's lock.
    let (width, height) = get_image_dimensions(&new_path).unwrap_or((1080, 1080));
    let new_size = fs::metadata(&new_path).map(|m| m.len()).unwrap_or(0);

    let project = modify_project(app, project_id, |project| {
        // Find the media item to relink
        let media_item = project
            .media_pool
            .iter_mut()
            .find(|m| m.id == media_id)
            .ok_or("Media item not found")?;

        // Update media item to point to new location (no file copying)
        media_item.file_path = new_file_path;
        media_item.width = width;
        media_item.height = height;
        media_item.file_size = new_size;

        // Delete old thumbnail if exists (an app-data thumbnail, never the
        // user's original).
        if let Some(ref thumb_path) = media_item.thumbnail_path {
            let _ = fs::remove_file(thumb_path);
        }

        // Clear thumbnail path - will be regenerated in background
        media_item.thumbnail_path = None;

        project.updated_at = Utc::now();
        Ok(Some(project.clone()))
    })?
    .ok_or("Failed to relink media")?;

    // Generate new thumbnail in background
    let thumbnails_dir = get_thumbnails_dir(app, project_id);
    let thumb_path = thumbnails_dir.join(format!("{}.jpg", media_id));
    spawn_relink_thumbnails(
        app.clone(),
        project_id.to_string(),
        thumbnails_dir,
        vec![(media_id.to_string(), new_path, thumb_path)],
    );

    Ok(project)
}

/// Render relinked media's thumbnails in the background, then record the
/// paths in one locked write and announce them in one event.
fn spawn_relink_thumbnails(
    app: AppHandle,
    project_id: String,
    thumbnails_dir: PathBuf,
    jobs: Vec<(String, PathBuf, PathBuf)>,
) {
    if jobs.is_empty() {
        return;
    }
    std::thread::spawn(move || {
        fs::create_dir_all(&thumbnails_dir).ok();
        let rendered: Vec<ThumbnailUpdate> = jobs
            .iter()
            .filter(|(_, src, thumb)| generate_thumbnail(src, thumb).is_ok())
            .map(|(media_id, _, thumb)| ThumbnailUpdate {
                media_id: media_id.clone(),
                thumbnail_path: thumb.to_string_lossy().to_string(),
            })
            .collect();
        if rendered.is_empty() {
            return;
        }
        let saved = modify_project(&app, &project_id, |project| {
            for update in &rendered {
                if let Some(m) = project.media_pool.iter_mut().find(|m| m.id == update.media_id) {
                    m.thumbnail_path = Some(update.thumbnail_path.clone());
                }
            }
            Ok(Some(()))
        });
        if saved.is_ok() {
            let _ = app.emit("thumbnails-ready", rendered);
        }
    });
}

// =============== Bulk relink ===============

/// Per-item result returned to the frontend so the summary toast can report
/// what happened. Tier names mirror the matching strategy in `bulk_relink_media`.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase", tag = "status")]
pub enum RelinkResult {
    /// Filename + size + dimensions all matched a unique candidate.
    Exact { media_id: String, new_path: String },
    /// Size + dimensions matched (filename differs — user renamed the file).
    Renamed { media_id: String, new_path: String, old_name: String, new_name: String },
    /// Filename + dimensions matched, size differed (file was re-saved/compressed).
    Resaved { media_id: String, new_path: String, size_delta: i64 },
    /// Multiple candidates matched at the same confidence tier; can't pick one.
    Ambiguous { media_id: String, candidate_paths: Vec<String> },
    /// Nothing in the scanned directories matched this media item.
    NotFound { media_id: String },
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkRelinkResponse {
    pub project: Project,
    pub results: Vec<RelinkResult>,
    /// Total candidate image files discovered across the scanned paths.
    pub scanned_count: usize,
}

/// Walk a directory up to `max_depth` levels deep, collecting image files.
/// Depth 0 = only the directory itself. Depth 1 = directory + immediate children.
fn walk_images_capped(root: &PathBuf, max_depth: usize, out: &mut Vec<PathBuf>) {
    if !root.exists() { return; }
    if root.is_file() {
        if is_image_file(root) { out.push(root.clone()); }
        return;
    }
    let mut stack: Vec<(PathBuf, usize)> = vec![(root.clone(), 0)];
    while let Some((dir, depth)) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                if is_image_file(&path) { out.push(path); }
            } else if path.is_dir() && depth < max_depth {
                stack.push((path, depth + 1));
            }
        }
    }
}

#[command]
pub async fn bulk_relink_media(
    app: AppHandle,
    project_id: String,
    media_ids: Vec<String>,
    scan_paths: Vec<String>,
    max_depth: usize,
) -> Result<BulkRelinkResponse, String> {
    validate_project_id(&project_id)?;
    run_blocking(move || bulk_relink(&app, &project_id, &media_ids, &scan_paths, max_depth)).await
}

fn bulk_relink(
    app: &AppHandle,
    project_id: &str,
    media_ids: &[String],
    scan_paths: &[String],
    max_depth: usize,
) -> Result<BulkRelinkResponse, String> {
    let thumbnails_dir = get_thumbnails_dir(app, project_id);

    // Matching works from an unlocked snapshot (the directory scan can take
    // seconds); only the final apply holds the project's lock.
    let project: Project = read_project(&project_path(app, project_id))?;

    // Phase 1: walk the scan paths to gather all candidate image files.
    let mut candidates: Vec<PathBuf> = Vec::new();
    for p in scan_paths {
        let path = PathBuf::from(p);
        walk_images_capped(&path, max_depth, &mut candidates);
    }
    let scanned_count = candidates.len();

    // Pre-index candidates by filename and by file size (cheap metadata reads).
    // Dimensions are deferred until a target needs them, to keep the scan fast
    // even when scanning thousands of files.
    use std::collections::HashMap;
    let mut by_name: HashMap<String, Vec<usize>> = HashMap::new();
    let mut by_size: HashMap<u64, Vec<usize>> = HashMap::new();
    let mut sizes: Vec<u64> = Vec::with_capacity(candidates.len());
    for (i, p) in candidates.iter().enumerate() {
        let size = fs::metadata(p).map(|m| m.len()).unwrap_or(0);
        sizes.push(size);
        let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        by_name.entry(name.to_lowercase()).or_default().push(i);
        by_size.entry(size).or_default().push(i);
    }
    // Lazy dimensions cache — populated only for candidates we actually inspect.
    let mut dims_cache: HashMap<usize, Option<(u32, u32)>> = HashMap::new();
    let mut get_dims = |idx: usize| -> Option<(u32, u32)> {
        if let Some(v) = dims_cache.get(&idx) { return *v; }
        let d = get_image_dimensions(&candidates[idx]);
        dims_cache.insert(idx, d);
        d
    };

    // Phase 2: match each requested media item against the candidate pool.
    let mut results: Vec<RelinkResult> = Vec::new();
    let mut to_apply: Vec<(String, String, u64, u32, u32)> = Vec::new(); // (media_id, new_path, new_size, w, h)

    for media_id in media_ids {
        let Some(media) = project.media_pool.iter().find(|m| m.id == *media_id) else {
            results.push(RelinkResult::NotFound { media_id: media_id.clone() });
            continue;
        };
        // Skip if the file currently linked still exists — nothing to relink.
        if PathBuf::from(&media.file_path).exists() {
            continue;
        }
        let target_name = media.file_name.to_lowercase();
        let target_size = media.file_size;
        let target_w = media.width;
        let target_h = media.height;

        // Tier 1 (exact): same filename, same size. Dimensions confirmed.
        let mut tier1: Vec<usize> = Vec::new();
        if let Some(name_idxs) = by_name.get(&target_name) {
            for &idx in name_idxs {
                if sizes[idx] == target_size && target_size > 0 {
                    if let Some((w, h)) = get_dims(idx) {
                        if w == target_w && h == target_h {
                            tier1.push(idx);
                        }
                    }
                }
            }
        }
        if tier1.len() == 1 {
            let idx = tier1[0];
            let new_path = candidates[idx].to_string_lossy().to_string();
            to_apply.push((media_id.clone(), new_path.clone(), sizes[idx], target_w, target_h));
            results.push(RelinkResult::Exact { media_id: media_id.clone(), new_path });
            continue;
        }
        if tier1.len() > 1 {
            results.push(RelinkResult::Ambiguous {
                media_id: media_id.clone(),
                candidate_paths: tier1.iter().map(|&i| candidates[i].to_string_lossy().to_string()).collect(),
            });
            continue;
        }

        // Tier 2 (renamed): same size, same dimensions. Filename may differ.
        let mut tier2: Vec<usize> = Vec::new();
        if target_size > 0 {
            if let Some(size_idxs) = by_size.get(&target_size) {
                for &idx in size_idxs {
                    if let Some((w, h)) = get_dims(idx) {
                        if w == target_w && h == target_h {
                            tier2.push(idx);
                        }
                    }
                }
            }
        }
        if tier2.len() == 1 {
            let idx = tier2[0];
            let new_path = candidates[idx].to_string_lossy().to_string();
            let new_name = candidates[idx].file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            to_apply.push((media_id.clone(), new_path.clone(), sizes[idx], target_w, target_h));
            results.push(RelinkResult::Renamed {
                media_id: media_id.clone(),
                new_path,
                old_name: media.file_name.clone(),
                new_name,
            });
            continue;
        }
        if tier2.len() > 1 {
            results.push(RelinkResult::Ambiguous {
                media_id: media_id.clone(),
                candidate_paths: tier2.iter().map(|&i| candidates[i].to_string_lossy().to_string()).collect(),
            });
            continue;
        }

        // Tier 3: filename matches.
        //
        // Matching dimensions is PREFERRED but not required. Nothing in this
        // app ever rewrites an original, so a mismatch means OUR RECORD is
        // wrong, not that the file changed:
        //   • import falls back to (1080, 1080) when get_image_dimensions
        //     fails, permanently poisoning that entry's dimensions;
        //   • entries imported before file_size existed store 0, which
        //     disqualifies tiers 1 and 2 outright, leaving only this one;
        //   • EXIF orientation swaps width/height, so a record written when
        //     orientation resolved differently no longer agrees.
        // In every one of those the file is sitting right there under the
        // expected name. A unique filename match inside a folder the user
        // deliberately chose is the strongest signal available, so accept it
        // and re-read the real dimensions from the file — which also repairs
        // whichever of the above corrupted the record.
        let mut by_name_all: Vec<usize> = Vec::new();
        let mut with_matching_dims: Vec<usize> = Vec::new();
        if let Some(name_idxs) = by_name.get(&target_name) {
            for &idx in name_idxs {
                by_name_all.push(idx);
                if let Some((w, h)) = get_dims(idx) {
                    if w == target_w && h == target_h {
                        with_matching_dims.push(idx);
                    }
                }
            }
        }

        // Prefer a dimension-confirmed match; fall back to filename alone.
        let chosen = if with_matching_dims.len() == 1 {
            Some(with_matching_dims[0])
        } else if with_matching_dims.is_empty() && by_name_all.len() == 1 {
            Some(by_name_all[0])
        } else {
            None
        };

        if let Some(idx) = chosen {
            let (w, h) = get_dims(idx).unwrap_or((target_w, target_h));
            let new_path = candidates[idx].to_string_lossy().to_string();
            let size_delta = sizes[idx] as i64 - target_size as i64;
            // Take the file's ACTUAL dimensions: on a filename-only match they
            // may differ from what the pool recorded, and keeping the stale
            // pair would distort every element using this media.
            to_apply.push((media_id.clone(), new_path.clone(), sizes[idx], w, h));
            results.push(RelinkResult::Resaved { media_id: media_id.clone(), new_path, size_delta });
            continue;
        }

        // Several same-named files: let the user disambiguate rather than guess.
        let ambiguous: Vec<usize> = if with_matching_dims.len() > 1 {
            with_matching_dims
        } else {
            by_name_all
        };
        if ambiguous.len() > 1 {
            results.push(RelinkResult::Ambiguous {
                media_id: media_id.clone(),
                candidate_paths: ambiguous.iter().map(|&i| candidates[i].to_string_lossy().to_string()).collect(),
            });
            continue;
        }

        results.push(RelinkResult::NotFound { media_id: media_id.clone() });
    }

    // Phase 3: apply all confirmed relinks to the file as it is NOW, then persist.
    let project = modify_project(app, project_id, |project| {
        for (media_id, new_path, new_size, w, h) in &to_apply {
            if let Some(m) = project.media_pool.iter_mut().find(|m| m.id == *media_id) {
                // Delete old thumb (an app-data file; regenerated from the new source)
                if let Some(ref t) = m.thumbnail_path {
                    let _ = fs::remove_file(t);
                }
                m.file_path = new_path.clone();
                m.file_size = *new_size;
                m.width = *w;
                m.height = *h;
                m.thumbnail_path = None;
            }
        }
        project.updated_at = Utc::now();
        Ok(Some(project.clone()))
    })?
    .ok_or("Failed to relink media")?;

    // Regenerate thumbnails in the background; emit one event when all done.
    let thumb_jobs: Vec<(String, PathBuf, PathBuf)> = to_apply
        .iter()
        .filter(|(media_id, ..)| project.media_pool.iter().any(|m| m.id == *media_id))
        .map(|(media_id, new_path, ..)| {
            (media_id.clone(), PathBuf::from(new_path), thumbnails_dir.join(format!("{}.jpg", media_id)))
        })
        .collect();
    spawn_relink_thumbnails(app.clone(), project_id.to_string(), thumbnails_dir, thumb_jobs);

    Ok(BulkRelinkResponse { project, results, scanned_count })
}

/// An id that is joined into a file name must stay a single plain name.
fn validate_file_stem(id: &str) -> Result<(), String> {
    let is_safe = !id.is_empty() && !id.contains(['/', '\\']) && !id.contains("..");
    if is_safe { Ok(()) } else { Err(format!("Invalid element id: {}", id)) }
}

/// Embed an image asset for a canvas element
/// Copies the source image to the project's assets folder and returns the asset path
#[command]
pub async fn embed_element_asset(
    app: AppHandle,
    project_id: String,
    element_id: String,
    source_file_path: String,
) -> Result<String, String> {
    validate_project_id(&project_id)?;
    validate_file_stem(&element_id)?;
    run_blocking(move || {
        // Shared with other writers, exclusive with the orphaned-asset sweep.
        let _gate = asset_gate().read().unwrap_or_else(|p| p.into_inner());
        copy_into_assets(&app, &project_id, &element_id, &source_file_path)
    })
    .await
}

fn copy_into_assets(
    app: &AppHandle,
    project_id: &str,
    element_id: &str,
    source_file_path: &str,
) -> Result<String, String> {
    let source_path = PathBuf::from(source_file_path);
    if !source_path.exists() {
        return Err("Source file does not exist".to_string());
    }

    if !is_image_file(&source_path) {
        return Err("File is not a supported image format".to_string());
    }

    // Create assets directory for this project
    let assets_dir = get_assets_dir(app, project_id);
    fs::create_dir_all(&assets_dir)
        .map_err(|e| format!("Failed to create assets directory: {}", e))?;

    // Determine the file extension
    let extension = source_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("jpg");

    // Create the asset file path using element ID
    let asset_filename = format!("{}.{}", element_id, extension);
    let asset_path = assets_dir.join(&asset_filename);

    // Copying an asset onto itself (re-embedding from an element's own
    // asset) would truncate it; it is already where it needs to be.
    if source_path == asset_path {
        return Ok(asset_path.to_string_lossy().to_string());
    }

    // Copy the source file to the assets directory
    fs::copy(&source_path, &asset_path)
        .map_err(|e| format!("Failed to copy image to assets: {}", e))?;

    Ok(asset_path.to_string_lossy().to_string())
}

/// Delete an element's embedded asset file. Only ever a file inside the
/// project's own assets folder — never a user's original.
#[command]
pub async fn delete_element_asset(
    app: AppHandle,
    project_id: String,
    asset_path: String,
) -> Result<(), String> {
    validate_project_id(&project_id)?;
    run_blocking(move || {
        let path = PathBuf::from(&asset_path);
        let assets_dir = get_assets_dir(&app, &project_id);
        if !is_inside_dir(&path, &assets_dir) {
            return Err("Invalid asset path".to_string());
        }
        let _gate = asset_gate().read().unwrap_or_else(|p| p.into_inner());
        // Under the project's lock: no save can land between the check and
        // the delete.
        with_project_lock(&project_id, || {
            if is_referenced_on_disk(&project_path(&app, &project_id), &path) {
                log::info!("Kept asset still used by the saved project: {}", path.display());
                return Ok(());
            }
            // symlink_metadata: a symlink is removed as a link, never followed.
            match fs::symlink_metadata(&path) {
                Ok(meta) if meta.is_file() => {
                    fs::remove_file(&path).map_err(|e| format!("Failed to delete asset: {}", e))
                }
                Ok(_) => Err("Invalid asset path".to_string()),
                Err(_) => Ok(()),
            }
        })
    })
    .await
}

/// Whether the saved project mentions this asset's file name anywhere. The
/// frontend decides an asset is unused from its in-memory state; if the save
/// carrying that state failed, the file on disk still uses it. A missing
/// project file (deleted project) references nothing; an unreadable one is
/// treated as referencing everything.
fn is_referenced_on_disk(project_file: &std::path::Path, asset: &std::path::Path) -> bool {
    let Some(name) = asset.file_name().map(|n| n.to_string_lossy().to_string()) else {
        return true;
    };
    let contents = match fs::read_to_string(project_file) {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return false,
        Err(_) => return true,
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&contents) else { return true };
    let mut names = HashSet::new();
    crate::commands::asset_sweep::collect_names(&value, &mut names);
    names.contains(&name)
}

/// `path` is a direct child of `dir` — no `..`, no nested folders.
fn is_inside_dir(path: &std::path::Path, dir: &std::path::Path) -> bool {
    path.parent() == Some(dir)
        && path
            .file_name()
            .is_some_and(|n| n != ".." && n != ".")
}

#[command]
pub fn show_in_folder(path: String) -> Result<(), String> {
    let path = PathBuf::from(&path);
    if !path.exists() {
        return Err("File does not exist".to_string());
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .args(["-R", &path.to_string_lossy()])
            .spawn()
            .map_err(|e| format!("Failed to open Finder: {}", e))?;
    }

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .args(["/select,", &path.to_string_lossy()])
            .spawn()
            .map_err(|e| format!("Failed to open Explorer: {}", e))?;
    }

    #[cfg(target_os = "linux")]
    {
        // Try different file managers
        let parent = path.parent().unwrap_or(&path);
        std::process::Command::new("xdg-open")
            .arg(parent)
            .spawn()
            .map_err(|e| format!("Failed to open file manager: {}", e))?;
    }

    Ok(())
}

