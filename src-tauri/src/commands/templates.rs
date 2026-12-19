use crate::models::Template;
use std::fs;
use std::path::Path;
use super::utils::blocking::run_blocking;
use super::utils::fs_atomic::write_atomic;
use super::utils::locks::with_templates_lock;
use tauri::{command, AppHandle};
use super::utils::paths::get_templates_path;

/// The template library on disk; empty when the file doesn't exist yet.
fn read_templates(path: &Path) -> Result<Vec<Template>, String> {
    if !path.exists() {
        return Ok(vec![]);
    }
    let contents = fs::read_to_string(path)
        .map_err(|e| format!("Failed to read templates: {}", e))?;
    serde_json::from_str(&contents).map_err(|e| format!("Failed to parse templates: {}", e))
}

fn write_templates(path: &Path, templates: &[Template]) -> Result<(), String> {
    let json = serde_json::to_string_pretty(templates)
        .map_err(|e| format!("Failed to serialize templates: {}", e))?;
    write_atomic(path, &json).map_err(|e| format!("Failed to save templates: {}", e))
}

/// Read the library, let `edit` produce the new list, write it back — all
/// under the templates lock. Runs on the blocking pool.
async fn modify_templates(
    app: AppHandle,
    edit: impl FnOnce(Vec<Template>) -> Vec<Template> + Send + 'static,
) -> Result<Vec<Template>, String> {
    run_blocking(move || {
        let path = get_templates_path(&app);
        with_templates_lock(|| {
            let next = edit(read_templates(&path)?);
            write_templates(&path, &next)?;
            Ok(next)
        })
    })
    .await
}

#[command]
pub async fn get_templates(app: AppHandle) -> Result<Vec<Template>, String> {
    run_blocking(move || read_templates(&get_templates_path(&app))).await
}

#[command]
pub async fn save_template(app: AppHandle, template: Template) -> Result<Vec<Template>, String> {
    modify_templates(app, move |mut templates| {
        // Check if template with same ID exists (update) or add new
        if let Some(existing) = templates.iter_mut().find(|t| t.id == template.id) {
            *existing = template;
        } else {
            templates.push(template);
        }
        templates
    })
    .await
}

#[command]
pub async fn delete_template(app: AppHandle, template_id: String) -> Result<Vec<Template>, String> {
    modify_templates(app, move |mut templates| {
        templates.retain(|t| t.id != template_id);
        templates
    })
    .await
}

#[command]
pub async fn reorder_templates(app: AppHandle, template_ids: Vec<String>) -> Result<Vec<Template>, String> {
    modify_templates(app, move |templates| reorder(templates, &template_ids)).await
}

/// `templates` in the order of `template_ids`; any not listed keep their
/// relative order at the end (shouldn't happen, but nothing is dropped).
fn reorder(templates: Vec<Template>, template_ids: &[String]) -> Vec<Template> {
    let mut reordered: Vec<Template> = vec![];
    for id in template_ids {
        if let Some(template) = templates.iter().find(|t| &t.id == id) {
            reordered.push(template.clone());
        }
    }
    for template in &templates {
        if !template_ids.contains(&template.id) {
            reordered.push(template.clone());
        }
    }
    reordered
}

/// Overwrite the whole template library in one write. Undo/redo uses this to
/// put back an exact earlier list (order, names and deleted entries included).
#[command]
pub async fn replace_templates(app: AppHandle, templates: Vec<Template>) -> Result<Vec<Template>, String> {
    // No read first: the old contents don't matter, even an unreadable file.
    run_blocking(move || {
        let path = get_templates_path(&app);
        with_templates_lock(|| write_templates(&path, &templates))?;
        Ok(templates)
    })
    .await
}
