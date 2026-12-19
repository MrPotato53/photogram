use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

/// A temp path next to `path`, unique to this call. Concurrent writers of
/// the same target must never share a temp file: one could rename the other's
/// half-written bytes into place.
pub fn unique_temp_path(path: &Path) -> PathBuf {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".to_string());
    path.with_file_name(format!(".{}.{}.tmp", name, Uuid::new_v4()))
}

/// Write a file atomically: write to a sibling temp file, then rename over
/// the target. `fs::rename` within the same directory is atomic on macOS /
/// Linux (and effectively so on Windows), so a crash or power loss mid-write
/// can never leave a truncated/corrupt file at the target path — the project
/// JSON is the entire user document, so plain `fs::write` is not acceptable
/// for it.
pub fn write_atomic(path: &Path, contents: &str) -> Result<(), String> {
    let tmp_path = unique_temp_path(path);
    fs::write(&tmp_path, contents)
        .map_err(|e| format!("Failed to write temp file: {}", e))?;
    fs::rename(&tmp_path, path).map_err(|e| {
        // Best effort: don't leave the temp file behind on failure
        let _ = fs::remove_file(&tmp_path);
        format!("Failed to replace file: {}", e)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn temp_paths_are_unique_and_hidden_siblings() {
        let target = Path::new("/tmp/x/project.json");
        let a = unique_temp_path(target);
        let b = unique_temp_path(target);
        assert_ne!(a, b);
        assert_eq!(a.parent(), target.parent());
        let name = a.file_name().unwrap().to_string_lossy().to_string();
        assert!(name.starts_with(".project.json."));
        assert!(name.ends_with(".tmp"));
        // Never mistaken for a project file by the `.json` directory scans.
        assert_ne!(a.extension().unwrap(), "json");
    }

    #[test]
    fn concurrent_writers_never_corrupt_the_target() {
        let dir = std::env::temp_dir().join(format!("photogram-atomic-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("doc.json");
        let handles: Vec<_> = (0..8)
            .map(|i| {
                let target = target.clone();
                std::thread::spawn(move || {
                    let body = format!("{{\"writer\":{},\"pad\":\"{}\"}}", i, "x".repeat(100_000));
                    for _ in 0..20 {
                        write_atomic(&target, &body).unwrap();
                    }
                })
            })
            .collect();
        for h in handles {
            h.join().unwrap();
        }
        let contents = fs::read_to_string(&target).unwrap();
        serde_json::from_str::<serde_json::Value>(&contents).expect("target is one whole document");
        let leftovers = fs::read_dir(&dir).unwrap().count();
        assert_eq!(leftovers, 1, "no temp files left behind");
        let _ = fs::remove_dir_all(&dir);
    }
}
