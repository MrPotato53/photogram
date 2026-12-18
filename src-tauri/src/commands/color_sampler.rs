//! Screen colour dropper.
//!
//! macOS: the system colour sampler (`NSColorSampler`), the same magnifier
//! loupe the system colour panel uses. It picks from anywhere on screen,
//! other apps included, and needs no screen-recording permission: the user
//! makes the pick in system UI and only the chosen colour reaches the app.

/// Lets the user pick a colour anywhere on screen. Resolves to `#rrggbb`
/// (sRGB), or `None` if they cancel (Esc).
#[tauri::command]
pub async fn sample_screen_color(app: tauri::AppHandle) -> Result<Option<String>, String> {
    sample(app).await
}

#[cfg(target_os = "macos")]
async fn sample(app: tauri::AppHandle) -> Result<Option<String>, String> {
    use std::sync::mpsc;

    let (tx, rx) = mpsc::channel::<Option<String>>();
    // AppKit UI must start on the main thread; the handler also runs there.
    app.run_on_main_thread(move || macos::show_sampler(tx))
        .map_err(|e| format!("Could not open the colour sampler: {e}"))?;

    // Wait off the async runtime; the sampler is open until the user picks.
    tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| format!("Colour sampler failed: {e}"))?
        .map_err(|_| "Colour sampler closed without an answer".to_string())
}

#[cfg(not(target_os = "macos"))]
async fn sample(_app: tauri::AppHandle) -> Result<Option<String>, String> {
    Err("The screen colour dropper is only available on macOS".to_string())
}

#[cfg(target_os = "macos")]
mod macos {
    use std::sync::mpsc::Sender;

    use block2::RcBlock;
    use objc2_app_kit::{NSColor, NSColorSampler, NSColorSpace};

    pub fn show_sampler(tx: Sender<Option<String>>) {
        let handler = RcBlock::new(move |color: *mut NSColor| {
            // SAFETY: AppKit passes either nil (cancelled) or a valid NSColor
            // that stays alive for the duration of this call.
            let picked = unsafe { color.as_ref() }.and_then(to_srgb_hex);
            // The command may have given up waiting; nothing to do then.
            let _ = tx.send(picked);
        });
        let sampler = NSColorSampler::new();
        // SAFETY: called on the main thread (run_on_main_thread); the sampler
        // retains itself until the session ends and copies the block.
        unsafe { sampler.showSamplerWithSelectionHandler(&handler) };
    }

    fn to_srgb_hex(color: &NSColor) -> Option<String> {
        // Screen colours come in the display's space; convert so the hex
        // means the same thing everywhere else in the app.
        let srgb = color.colorUsingColorSpace(&NSColorSpace::sRGBColorSpace())?;
        let channel = |c: f64| (c.clamp(0.0, 1.0) * 255.0).round() as u8;
        Some(format!(
            "#{:02x}{:02x}{:02x}",
            channel(srgb.redComponent()),
            channel(srgb.greenComponent()),
            channel(srgb.blueComponent())
        ))
    }
}
