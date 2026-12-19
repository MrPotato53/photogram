use crate::models::Preferences;
use std::fs;
use super::utils::blocking::run_blocking;
use super::utils::fs_atomic::write_atomic;
use super::utils::locks::with_preferences_lock;
use tauri::{command, AppHandle};
use super::utils::paths::get_preferences_path;

#[command]
pub async fn get_preferences(app: AppHandle) -> Result<Preferences, String> {
    run_blocking(move || {
        let prefs_path = get_preferences_path(&app);

        if !prefs_path.exists() {
            return Ok(Preferences::default_preferences());
        }

        let contents = fs::read_to_string(&prefs_path)
            .map_err(|e| format!("Failed to read preferences: {}", e))?;

        serde_json::from_str(&contents).map_err(|e| format!("Failed to parse preferences: {}", e))
    })
    .await
}

#[command]
pub async fn save_preferences(app: AppHandle, preferences: Preferences) -> Result<(), String> {
    run_blocking(move || {
        let prefs_path = get_preferences_path(&app);

        let json = serde_json::to_string_pretty(&preferences)
            .map_err(|e| format!("Failed to serialize preferences: {}", e))?;

        with_preferences_lock(|| write_atomic(&prefs_path, &json))
    })
    .await
}
