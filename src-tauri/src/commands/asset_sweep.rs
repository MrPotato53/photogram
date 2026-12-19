//! Deleting embedded photo assets that nothing refers to any more.
//!
//! Every photo element gets its own copy of its image in
//! `<app data>/assets/<project id>/`. The frontend deletes a copy once undo
//! can no longer bring its element back — but undo history only lives in
//! memory, so copies pending deletion when a project unloads or the app
//! quits were never deleted, and leaked.
//!
//! The sweep runs at startup, before any project is open (so no undo history
//! exists that could still need a file). It keeps every file whose name
//! appears anywhere in any project file (live or in the trash) or in the
//! template library, and deletes the rest.
//!
//! Safety rules:
//! - if ANY project or template file can't be read or parsed, nothing is
//!   deleted: an unreadable document might reference anything;
//! - only regular files directly inside `<app data>/assets/<dir>/` are ever
//!   deleted — never a symlink, never anything outside that folder (checked
//!   on canonical paths), never a user's original photo;
//! - "referenced" is decided by file NAME across all documents, not by full
//!   path, so a file is kept even if a document spells its folder differently.

use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime};
use tauri::{command, AppHandle, Manager};
use super::utils::blocking::run_blocking;
use super::utils::locks::asset_gate;

/// How many example paths a report carries.
const SAMPLE_LIMIT: usize = 20;

/// Leftover temp files from an interrupted atomic write are removed once
/// they are at least this old — far longer than any write takes.
const STALE_TEMP_AGE: Duration = Duration::from_secs(60 * 60);

/// The real (non-dry-run) sweep runs at most once per process. A webview
/// reload re-runs the frontend's startup code while the backend may be
/// mid-save; the first run (at launch) is the only one known to be safe.
static SWEPT: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SweepReport {
    /// Files deleted (or, in a dry run, that would be).
    pub files: usize,
    pub bytes: u64,
    /// Asset folders of projects that no longer exist anywhere.
    pub orphan_dirs: usize,
    /// Asset files kept because something references them.
    pub kept_files: usize,
    pub kept_bytes: u64,
    /// Files that matched but failed to delete.
    pub failed: usize,
    /// Stale temp files from interrupted saves (counted in files/bytes too).
    pub temp_files: usize,
    /// True when this run did nothing because the sweep already ran.
    pub skipped: bool,
    pub dry_run: bool,
    /// A few of the affected paths, for logs.
    pub sample: Vec<String>,
}

/// One file the sweep would remove.
struct Doomed {
    path: PathBuf,
    bytes: u64,
}

struct SweepPlan {
    doomed: Vec<Doomed>,
    orphan_dirs: Vec<PathBuf>,
    kept_files: usize,
    kept_bytes: u64,
}

#[command]
pub async fn sweep_orphaned_assets(app: AppHandle, dry_run: Option<bool>) -> Result<SweepReport, String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?;
    let dry_run = dry_run.unwrap_or(false);
    if !dry_run && SWEPT.swap(true, Ordering::SeqCst) {
        return Ok(SweepReport { skipped: true, ..SweepReport::default() });
    }
    run_blocking(move || {
        let report = sweep(&app_data_dir, dry_run)?;
        log::info!(
            "Asset sweep{}: {} files ({} bytes) in {} orphaned folders and elsewhere; kept {} files; {} failures",
            if dry_run { " (dry run)" } else { "" },
            report.files,
            report.bytes,
            report.orphan_dirs,
            report.kept_files,
            report.failed
        );
        Ok(report)
    })
    .await
}

/// Plan, and unless `dry_run`, delete. Holds the asset gate exclusively so
/// no asset is copied in (or a project moved to/from the trash) meanwhile.
pub fn sweep(app_data_dir: &Path, dry_run: bool) -> Result<SweepReport, String> {
    let _gate = asset_gate().write().unwrap_or_else(|p| p.into_inner());
    let mut plan = plan_sweep(app_data_dir)?;
    let temps = stale_temp_files(app_data_dir);
    let temp_count = temps.len();
    plan.doomed.extend(temps);
    let mut report = SweepReport {
        orphan_dirs: plan.orphan_dirs.len(),
        temp_files: temp_count,
        kept_files: plan.kept_files,
        kept_bytes: plan.kept_bytes,
        dry_run,
        ..SweepReport::default()
    };
    for doomed in &plan.doomed {
        if report.sample.len() < SAMPLE_LIMIT {
            report.sample.push(doomed.path.to_string_lossy().to_string());
        }
        if dry_run {
            report.files += 1;
            report.bytes += doomed.bytes;
            continue;
        }
        match fs::remove_file(&doomed.path) {
            Ok(()) => {
                report.files += 1;
                report.bytes += doomed.bytes;
            }
            Err(e) => {
                report.failed += 1;
                log::warn!("Asset sweep could not delete {}: {}", doomed.path.display(), e);
            }
        }
    }
    if !dry_run {
        // Only removes folders the deletes above left empty.
        for dir in &plan.orphan_dirs {
            let _ = fs::remove_dir(dir);
        }
    }
    Ok(report)
}

fn plan_sweep(app_data_dir: &Path) -> Result<SweepPlan, String> {
    let mut plan = SweepPlan { doomed: vec![], orphan_dirs: vec![], kept_files: 0, kept_bytes: 0 };
    let assets_root = app_data_dir.join("assets");
    if !assets_root.is_dir() {
        return Ok(plan);
    }
    let assets_root = assets_root
        .canonicalize()
        .map_err(|e| format!("Failed to resolve assets folder: {}", e))?;

    let (referenced, project_ids) = collect_references(app_data_dir)?;

    for entry in read_dir_sorted(&assets_root)? {
        // symlink_metadata: a symlinked folder is skipped, never followed.
        let Ok(meta) = fs::symlink_metadata(&entry) else { continue };
        if !meta.is_dir() {
            continue;
        }
        let dir_name = entry.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let is_orphan_dir = !project_ids.contains(&dir_name);
        let mut doomed_here = 0;
        for file in read_dir_sorted(&entry)? {
            let Ok(meta) = fs::symlink_metadata(&file) else { continue };
            if !meta.is_file() {
                continue;
            }
            let name = file.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            if referenced.contains(&name) {
                plan.kept_files += 1;
                plan.kept_bytes += meta.len();
                continue;
            }
            if !is_strictly_inside(&file, &assets_root) {
                continue;
            }
            plan.doomed.push(Doomed { path: file, bytes: meta.len() });
            doomed_here += 1;
        }
        if is_orphan_dir && doomed_here > 0 {
            plan.orphan_dirs.push(entry);
        }
    }
    Ok(plan)
}

/// `.<name>.<uuid>.tmp` files (see fs_atomic::unique_temp_path; older builds
/// used `<name>.json.tmp`) left in the
/// projects folder or the app data root by a write that never finished.
/// Same safety rules as assets: regular files only, never through a symlink,
/// only directly inside those two folders, and only once clearly abandoned.
fn stale_temp_files(app_data_dir: &Path) -> Vec<Doomed> {
    let mut doomed = vec![];
    let now = SystemTime::now();
    for dir in [app_data_dir.to_path_buf(), app_data_dir.join("projects")] {
        let Ok(root) = dir.canonicalize() else { continue };
        let Ok(entries) = read_dir_sorted(&root) else { continue };
        for path in entries {
            let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            // Current naming, plus the fixed `<name>.json.tmp` of older builds.
            let is_temp = name.ends_with(".tmp") && (name.starts_with('.') || name.ends_with(".json.tmp"));
            if !is_temp {
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(&path) else { continue };
            if !meta.is_file() || path.parent() != Some(root.as_path()) {
                continue;
            }
            let age = meta.modified().ok().and_then(|m| now.duration_since(m).ok());
            if age.is_some_and(|a| a >= STALE_TEMP_AGE) {
                doomed.push(Doomed { path, bytes: meta.len() });
            }
        }
    }
    doomed
}

/// The file names every document mentions, and the ids of every project
/// that still exists (live or in the trash). Fails if any document is
/// unreadable — the caller then deletes nothing.
fn collect_references(app_data_dir: &Path) -> Result<(HashSet<String>, HashSet<String>), String> {
    let mut names = HashSet::new();
    let mut project_ids = HashSet::new();

    let projects_dir = app_data_dir.join("projects");
    if projects_dir.is_dir() {
        for path in read_dir_sorted(&projects_dir)? {
            if path.extension().is_some_and(|ext| ext == "json") {
                if let Some(stem) = path.file_stem() {
                    project_ids.insert(stem.to_string_lossy().to_string());
                }
                collect_names_from_file(&path, &mut names)?;
            }
        }
    }

    let trash_dir = app_data_dir.join("trash");
    if trash_dir.is_dir() {
        for dir in read_dir_sorted(&trash_dir)? {
            let doc = dir.join("project.json");
            if doc.is_file() {
                if let Some(id) = dir.file_name() {
                    project_ids.insert(id.to_string_lossy().to_string());
                }
                collect_names_from_file(&doc, &mut names)?;
            }
        }
    }

    let templates = app_data_dir.join("templates.json");
    if templates.exists() {
        collect_names_from_file(&templates, &mut names)?;
    }

    Ok((names, project_ids))
}

fn collect_names_from_file(path: &Path, names: &mut HashSet<String>) -> Result<(), String> {
    let contents = fs::read_to_string(path)
        .map_err(|e| format!("Asset sweep aborted, cannot read {}: {}", path.display(), e))?;
    let value: Value = serde_json::from_str(&contents)
        .map_err(|e| format!("Asset sweep aborted, cannot parse {}: {}", path.display(), e))?;
    collect_names(&value, names);
    Ok(())
}

/// Every string anywhere in the document contributes its last path
/// component (split on `/`, `\` and URL-encoded slashes). Over-inclusive on
/// purpose: keeping an unused file is harmless, deleting a used one is not.
pub(crate) fn collect_names(value: &Value, names: &mut HashSet<String>) {
    match value {
        Value::String(s) => {
            let decoded = s.replace("%2F", "/").replace("%2f", "/").replace("%5C", "/").replace("%5c", "/");
            if let Some(last) = decoded.rsplit(['/', '\\']).next() {
                if !last.is_empty() {
                    names.insert(last.to_string());
                }
            }
        }
        Value::Array(items) => items.iter().for_each(|v| collect_names(v, names)),
        Value::Object(map) => map.values().for_each(|v| collect_names(v, names)),
        _ => {}
    }
}

fn read_dir_sorted(dir: &Path) -> Result<Vec<PathBuf>, String> {
    let mut paths: Vec<PathBuf> = fs::read_dir(dir)
        .map_err(|e| format!("Asset sweep aborted, cannot list {}: {}", dir.display(), e))?
        .map(|entry| entry.map(|e| e.path()))
        .collect::<Result<_, _>>()
        .map_err(|e| format!("Asset sweep aborted, cannot list {}: {}", dir.display(), e))?;
    paths.sort();
    Ok(paths)
}

/// `file` resolves to somewhere strictly below `root` (already canonical).
fn is_strictly_inside(file: &Path, root: &Path) -> bool {
    let Some(parent) = file.parent() else { return false };
    let Ok(parent) = parent.canonicalize() else { return false };
    parent.starts_with(root) && parent != root
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("photogram-sweep-{}", Uuid::new_v4()));
            fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn write(path: &Path, body: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, body).unwrap();
    }

    fn project_json(id: &str, asset_paths: &[&str]) -> String {
        let elements: Vec<Value> = asset_paths
            .iter()
            .map(|p| serde_json::json!({ "id": "e", "assetPath": p }))
            .collect();
        serde_json::json!({ "id": id, "elements": elements }).to_string()
    }

    /// root/assets/<p>/a.jpg referenced, b.jpg not; <gone>/c.jpg orphan dir.
    fn fixture() -> TempDir {
        let t = TempDir::new();
        let root = &t.0;
        let a = root.join("assets/p1/a.jpg");
        write(&a, "aaaa");
        write(&root.join("assets/p1/b.jpg"), "bb");
        write(&root.join("assets/gone/c.jpg"), "c");
        write(&root.join("assets/p2/kept-by-trash.jpg"), "t");
        write(&root.join("projects/p1.json"), &project_json("p1", &[a.to_str().unwrap()]));
        write(
            &root.join("trash/p2/project.json"),
            &project_json("p2", &["/elsewhere/assets/p2/kept-by-trash.jpg"]),
        );
        write(&root.join("templates.json"), "[]");
        t
    }

    #[test]
    fn deletes_only_unreferenced_files() {
        let t = fixture();
        let report = sweep(&t.0, false).unwrap();
        assert_eq!(report.files, 2);
        assert_eq!(report.bytes, 3);
        assert_eq!(report.orphan_dirs, 1);
        assert!(t.0.join("assets/p1/a.jpg").exists());
        assert!(!t.0.join("assets/p1/b.jpg").exists());
        assert!(!t.0.join("assets/gone").exists(), "emptied orphan folder removed");
        assert!(t.0.join("assets/p2/kept-by-trash.jpg").exists(), "trash references count");
    }

    #[test]
    fn dry_run_deletes_nothing() {
        let t = fixture();
        let report = sweep(&t.0, true).unwrap();
        assert_eq!(report.files, 2);
        assert!(report.dry_run);
        assert!(t.0.join("assets/p1/b.jpg").exists());
        assert!(t.0.join("assets/gone/c.jpg").exists());
    }

    #[test]
    fn unreadable_project_aborts_everything() {
        let t = fixture();
        write(&t.0.join("projects/broken.json"), "{ not json");
        assert!(sweep(&t.0, false).is_err());
        assert!(t.0.join("assets/p1/b.jpg").exists());
        assert!(t.0.join("assets/gone/c.jpg").exists());
    }

    #[test]
    fn unreadable_templates_abort_everything() {
        let t = fixture();
        write(&t.0.join("templates.json"), "[");
        assert!(sweep(&t.0, false).is_err());
        assert!(t.0.join("assets/p1/b.jpg").exists());
    }

    #[test]
    fn a_reference_from_another_project_keeps_the_file() {
        let t = fixture();
        write(&t.0.join("projects/p3.json"), &project_json("p3", &["/x/assets/p1/b.jpg"]));
        sweep(&t.0, false).unwrap();
        assert!(t.0.join("assets/p1/b.jpg").exists());
    }

    #[test]
    fn nested_folders_and_loose_files_are_left_alone() {
        let t = fixture();
        write(&t.0.join("assets/p1/nested/deep.jpg"), "d");
        write(&t.0.join("assets/loose.jpg"), "l");
        sweep(&t.0, false).unwrap();
        assert!(t.0.join("assets/p1/nested/deep.jpg").exists());
        assert!(t.0.join("assets/loose.jpg").exists());
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_are_never_followed() {
        let t = fixture();
        let outside = TempDir::new();
        let precious = outside.0.join("original.jpg");
        write(&precious, "user photo");
        std::os::unix::fs::symlink(&precious, t.0.join("assets/p1/link.jpg")).unwrap();
        std::os::unix::fs::symlink(&outside.0, t.0.join("assets/linked-dir")).unwrap();
        sweep(&t.0, false).unwrap();
        assert!(precious.exists());
        assert!(fs::symlink_metadata(t.0.join("assets/p1/link.jpg")).is_ok());
    }

    /// The user's original photos are never ours to delete: only copies in
    /// app data's assets folder are swept, even when no element uses an
    /// original any more.
    #[test]
    fn originals_and_other_app_data_are_never_touched() {
        let t = fixture();
        let outside = TempDir::new();
        let original = outside.0.join("Pictures/IMG_0001.jpg");
        write(&original, "user photo");
        let project = serde_json::json!({
            "id": "p3",
            "elements": [],
            "mediaPool": [{ "id": "m", "filePath": original.to_str().unwrap() }],
        });
        write(&t.0.join("projects/p3.json"), &project.to_string());
        let thumbnail = t.0.join("thumbnails/m.jpg");
        let loose = t.0.join("unreferenced.jpg");
        write(&thumbnail, "thumb");
        write(&loose, "x");

        sweep(&t.0, false).unwrap();

        assert!(original.exists(), "an original photo was deleted");
        assert!(thumbnail.exists(), "files outside assets/ are out of scope");
        assert!(loose.exists(), "files outside assets/ are out of scope");
    }

    #[test]
    fn only_old_temp_files_are_removed() {
        let t = fixture();
        let old = t.0.join("projects/.p1.json.abc.tmp");
        let fresh = t.0.join("projects/.p1.json.def.tmp");
        let not_temp = t.0.join("projects/.hidden");
        write(&old, "x");
        write(&fresh, "x");
        write(&not_temp, "x");
        let two_hours_ago = SystemTime::now() - Duration::from_secs(2 * 60 * 60);
        fs::File::options().write(true).open(&old).unwrap().set_modified(two_hours_ago).unwrap();
        let report = sweep(&t.0, false).unwrap();
        assert_eq!(report.temp_files, 1);
        assert!(!old.exists());
        assert!(fresh.exists());
        assert!(not_temp.exists());
        assert!(t.0.join("projects/p1.json").exists());
    }

    #[test]
    fn missing_assets_folder_is_a_no_op() {
        let t = TempDir::new();
        let report = sweep(&t.0, false).unwrap();
        assert_eq!(report.files, 0);
    }

    /// Read-only report against a real app data folder:
    /// `PHOTOGRAM_SWEEP_DRY_RUN_DIR=<dir> cargo test dry_run_real -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn dry_run_real_app_data() {
        let Ok(dir) = std::env::var("PHOTOGRAM_SWEEP_DRY_RUN_DIR") else { return };
        let report = sweep(Path::new(&dir), true).unwrap();
        println!("{}", serde_json::to_string_pretty(&report).unwrap());
    }
}
