//! Quitting waits for unsaved work.
//!
//! Closing the window, ⌘Q and the Dock's Quit all land here instead of
//! ending the process. The frontend is told (`app:quit-requested`), writes
//! any pending save, then calls `finish_quit` — or `cancel_quit` when the
//! user chooses to stay after a save that failed.
//!
//! The frontend can't keep the app open by accident: if it never answers
//! (hung, crashed, mid-reload), the app quits anyway after
//! `FRONTEND_TIMEOUT`. Asking a second time while waiting quits at once.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::thread;
use std::time::Duration;
use tauri::{command, AppHandle, Emitter};

const FRONTEND_TIMEOUT: Duration = Duration::from_secs(15);

/// True while a quit request is waiting on the frontend.
static PENDING: AtomicBool = AtomicBool::new(false);
/// Bumped by every request and cancel, so a stale timeout can't fire.
static GENERATION: AtomicU64 = AtomicU64::new(0);
/// Set once we decide to exit, so our own `exit` isn't intercepted again.
static EXITING: AtomicBool = AtomicBool::new(false);

pub fn is_exiting() -> bool {
    EXITING.load(Ordering::SeqCst)
}

fn exit_now(app: &AppHandle) {
    EXITING.store(true, Ordering::SeqCst);
    app.exit(0);
}

/// Begin a quit: ask the frontend to save first.
pub fn request_quit(app: &AppHandle) {
    if is_exiting() {
        return;
    }
    if PENDING.swap(true, Ordering::SeqCst) {
        // Asked again while waiting: the user means it.
        exit_now(app);
        return;
    }
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    if app.emit("app:quit-requested", ()).is_err() {
        exit_now(app);
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(FRONTEND_TIMEOUT);
        if PENDING.load(Ordering::SeqCst) && GENERATION.load(Ordering::SeqCst) == generation {
            log::warn!("Frontend didn't answer the quit request; quitting anyway");
            exit_now(&app);
        }
    });
}

/// Pending work is saved (or the user chose to quit without it).
#[command]
pub fn finish_quit(app: AppHandle) {
    exit_now(&app);
}

/// The user chose to keep the app open after a failed save.
#[command]
pub fn cancel_quit() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
    PENDING.store(false, Ordering::SeqCst);
}
