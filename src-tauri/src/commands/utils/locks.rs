//! Per-file locks for read-modify-write of the app's JSON documents.
//!
//! Every project lives in one JSON file that several writers touch: the
//! frontend's `update_project`, `get_project` (stamps `accessed_at`, heals
//! thumbnail paths), media import, relink, and the background thumbnail
//! threads. Each of those reads the file, changes it and writes it back. Two
//! of them interleaving lose whichever write lands first, so each holds the
//! file's lock across its whole read → modify → write.
//!
//! Rules that keep this deadlock-free:
//! - a caller holds at most ONE of these locks at a time;
//! - nothing slow (image decoding, directory scans) runs under a lock —
//!   only the JSON read, the in-memory edit and the atomic write;
//! - locks are never held across an `.await`; every holder runs on a
//!   blocking thread (see `blocking::run_blocking`) or a plain std thread.
//!
//! Plain reads need no lock: writes go through `write_atomic` (write a temp
//! file, then rename), so a reader always sees one complete version.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, RwLock};

type LockMap = Mutex<HashMap<String, Arc<Mutex<()>>>>;

fn registry() -> &'static LockMap {
    static REGISTRY: OnceLock<LockMap> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The lock for one key. Entries are never removed: one tiny entry per
/// project id touched in this run is cheaper than the bookkeeping needed to
/// drop them safely.
fn lock_for(key: &str) -> Arc<Mutex<()>> {
    // A panic while holding the registry can't leave the map inconsistent
    // (insert is the only mutation), so a poisoned registry is still usable.
    let mut map = registry().lock().unwrap_or_else(|p| p.into_inner());
    map.entry(key.to_string())
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

/// Run `f` while holding the lock for `key`.
pub fn with_lock<T>(key: &str, f: impl FnOnce() -> T) -> T {
    let lock = lock_for(key);
    // The guarded data is `()`: a writer that panicked mid-write left at
    // worst a stray temp file, never a half-written document, so carrying on
    // after poisoning is safe.
    let _guard: MutexGuard<'_, ()> = lock.lock().unwrap_or_else(|p| p.into_inner());
    f()
}

/// Run `f` while holding the lock for one project's JSON file.
pub fn with_project_lock<T>(project_id: &str, f: impl FnOnce() -> T) -> T {
    with_lock(&format!("project:{}", project_id), f)
}

/// Run `f` while holding the lock for the template library file.
pub fn with_templates_lock<T>(f: impl FnOnce() -> T) -> T {
    with_lock("templates", f)
}

/// Run `f` while holding the lock for the preferences file.
pub fn with_preferences_lock<T>(f: impl FnOnce() -> T) -> T {
    with_lock("preferences", f)
}

/// Gate between writers of element asset files (shared) and the orphaned
/// asset sweep (exclusive), so the sweep never sees a freshly copied asset
/// that no project file mentions yet.
pub fn asset_gate() -> &'static RwLock<()> {
    static GATE: OnceLock<RwLock<()>> = OnceLock::new();
    GATE.get_or_init(|| RwLock::new(()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::thread;

    #[test]
    fn same_key_is_mutually_exclusive() {
        let inside = Arc::new(AtomicUsize::new(0));
        let max_seen = Arc::new(AtomicUsize::new(0));
        let handles: Vec<_> = (0..8)
            .map(|_| {
                let inside = inside.clone();
                let max_seen = max_seen.clone();
                thread::spawn(move || {
                    for _ in 0..50 {
                        with_project_lock("same", || {
                            let now = inside.fetch_add(1, Ordering::SeqCst) + 1;
                            max_seen.fetch_max(now, Ordering::SeqCst);
                            thread::yield_now();
                            inside.fetch_sub(1, Ordering::SeqCst);
                        });
                    }
                })
            })
            .collect();
        for h in handles {
            h.join().unwrap();
        }
        assert_eq!(max_seen.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn different_keys_do_not_block_each_other() {
        // Holding one project's lock must not stop another project's writer.
        with_project_lock("a", || {
            let handle = thread::spawn(|| with_project_lock("b", || 42));
            assert_eq!(handle.join().unwrap(), 42);
        });
    }
}
