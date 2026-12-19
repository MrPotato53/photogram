//! Running command bodies off the main thread.
//!
//! In Tauri 2 a synchronous `#[command] fn` runs on the main thread, so a
//! slow one (a big project JSON, an image decode, a directory scan) freezes
//! the window — and every other IPC call — until it returns. Heavy commands
//! are `async` and hand their body to the blocking thread pool instead.

/// Run a blocking command body on Tauri's blocking pool and wait for it.
pub async fn run_blocking<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("Background task failed: {}", e))?
}
