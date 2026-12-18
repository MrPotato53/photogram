use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AspectRatio {
    pub width: u32,
    pub height: u32,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaItem {
    pub id: String,
    pub file_name: String,
    pub file_path: String,
    pub thumbnail_path: Option<String>,
    pub width: u32,
    pub height: u32,
    // Exact byte size from fs::metadata. Used for matching during relink
    // (filename + size + dimensions = high-confidence match). Zero for
    // legacy entries imported before this field existed — backfilled
    // lazily when the project loads.
    #[serde(default)]
    pub file_size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Element {
    pub id: String,
    #[serde(rename = "type")]
    pub element_type: String,
    pub media_id: Option<String>,
    // Embedded asset path (copy of image stored in project for portability)
    pub asset_path: Option<String>,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub rotation: f64,
    pub scale: f64,
    pub locked: bool,
    pub z_index: i32,
    pub span_frames: Option<Vec<String>>,
    // Crop (normalized 0-1, relative to original image)
    pub crop_x: Option<f64>,
    pub crop_y: Option<f64>,
    pub crop_width: Option<f64>,
    pub crop_height: Option<f64>,
    // Flip/mirror
    pub flip_x: Option<bool>,
    pub flip_y: Option<bool>,
    // Last used crop aspect ratio (to remember for next crop)
    pub last_crop_ratio: Option<f64>,
    // Rotation of the image content inside its (upright) frame, degrees.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_rotation: Option<f64>,
    // Solid border drawn outside the photo's edges.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub border: Option<ElementBorder>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ElementBorder {
    // Thickness in design pixels, extending outward from the photo edge.
    pub width: f64,
    // CSS hex colour, e.g. "#ffffff".
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Slide {
    pub id: String,
    pub order: i32,
    // CSS hex colour. None = the default (white).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_color: Option<String>,
}

// Template element (same as Element but without media-specific fields)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateElement {
    pub id: String,
    #[serde(rename = "type")]
    pub element_type: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub rotation: f64,
    pub scale: f64,
    pub locked: bool,
    pub z_index: i32,
    pub span_frames: Option<Vec<String>>,
    pub crop_x: Option<f64>,
    pub crop_y: Option<f64>,
    pub crop_width: Option<f64>,
    pub crop_height: Option<f64>,
    pub flip_x: Option<bool>,
    pub flip_y: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_rotation: Option<f64>,
    // Border of the slot; carried onto the frames the template creates.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub border: Option<ElementBorder>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Template {
    pub id: String,
    pub name: String,
    pub aspect_ratio: AspectRatio,
    pub elements: Vec<TemplateElement>,
    // Background of the slide it was saved from (hex). None on templates
    // saved before backgrounds existed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_color: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapCanvasSettings {
    pub enabled: bool,
    pub show: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapMarginSettings {
    pub enabled: bool,
    pub show: bool,
    pub value: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapGridSettings {
    pub enabled: bool,
    pub show: bool,
    pub horizontal: u32,
    pub vertical: u32,
    pub margin: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapSettings {
    pub snap_enabled: bool,
    pub canvas: SnapCanvasSettings,
    pub elements: bool,
    pub margin: SnapMarginSettings,
    pub grid: SnapGridSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub aspect_ratio: AspectRatio,
    pub slides: Vec<Slide>,
    // Global elements - x coordinates span across all slides
    pub elements: Vec<Element>,
    pub media_pool: Vec<MediaItem>,
    pub templates: Vec<Template>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub accessed_at: DateTime<Utc>,
    pub thumbnail: Option<String>,
    #[serde(default)]
    pub snap_settings: Option<SnapSettings>,
}

impl Project {
    pub fn new(name: String, aspect_ratio: AspectRatio) -> Self {
        let now = Utc::now();
        let slide_id = Uuid::new_v4().to_string();

        Project {
            id: Uuid::new_v4().to_string(),
            name,
            aspect_ratio,
            slides: vec![Slide {
                id: slide_id,
                order: 0,
                background_color: None,
            }],
            elements: vec![],
            media_pool: vec![],
            templates: vec![],
            created_at: now,
            updated_at: now,
            accessed_at: now,
            thumbnail: None,
            snap_settings: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub id: String,
    pub name: String,
    pub aspect_ratio: AspectRatio,
    pub slide_count: usize,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub accessed_at: DateTime<Utc>,
    pub thumbnail: Option<String>,
    /// Modification time (ms) of the thumbnail file. The path is the same for
    /// every save, so the frontend appends this to bust the webview's cache.
    #[serde(default)]
    pub thumbnail_version: Option<i64>,
}

impl From<&Project> for ProjectSummary {
    fn from(project: &Project) -> Self {
        ProjectSummary {
            id: project.id.clone(),
            name: project.name.clone(),
            aspect_ratio: project.aspect_ratio.clone(),
            slide_count: project.slides.len(),
            created_at: project.created_at,
            updated_at: project.updated_at,
            accessed_at: project.accessed_at,
            thumbnail: project.thumbnail.clone(),
            thumbnail_version: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    pub theme: String,
    pub sort_by: String,
    // Stable preset key (e.g. "instagram2x") chosen by user as the export
    // default. Empty string falls back to the app default. Stored as string
    // (not enum) so adding new presets later doesn't break older configs.
    #[serde(default)]
    pub default_export_resolution: String,
    // User-customized keyboard shortcuts. Map of action-id → normalized
    // binding string (e.g. "mod+shift+t"). Only contains overrides — actions
    // not present here use the registry default. Empty value means the
    // action was explicitly cleared by the user (no binding fires it).
    #[serde(default)]
    pub keyboard_shortcuts: std::collections::HashMap<String, String>,
    // User-saved custom aspect-ratio presets. Shown in the New Project
    // modal's dropdown alongside the built-ins. Persisted as full
    // AspectRatio structs (name + dimensions).
    #[serde(default)]
    pub custom_aspect_ratios: Vec<AspectRatio>,
    // On-canvas working resolution preset key (e.g. "1080" / "2160" / "full").
    // Controls only the resolution photos are rasterized at on the editing
    // canvas, not the design coordinates or export. Empty falls back to "1080".
    #[serde(default)]
    pub canvas_resolution: String,
    // Global memory of each snap guide's last visibility while enabled. Lets
    // re-enabling a snap restore its guide to the remembered state. Persists
    // across projects and sessions.
    #[serde(default)]
    pub snap_guide_visibility: SnapGuideVisibility,
    // Seconds an inactive project stays loaded in memory after the user
    // switches away, so switching back is instant. None = app default (30).
    // Optional so configs written before this existed read as "default"
    // rather than as 0 (which would mean "unload immediately").
    #[serde(default)]
    pub project_unload_delay_seconds: Option<u32>,
    // Colour picker history (most recent first, capped by the frontend) and
    // the user's saved swatches. Hex strings, shared across projects.
    #[serde(default)]
    pub recent_colors: Vec<String>,
    #[serde(default)]
    pub saved_colors: Vec<String>,
    // Background of a new project's first slide (hex). None = white.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_project_background: Option<String>,
    // Starting slide of new projects per aspect ratio: "WxH" → template id.
    // Resolved at creation, so a deleted template just means a blank start.
    #[serde(default)]
    pub default_template_by_ratio: std::collections::HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SnapGuideVisibility {
    #[serde(default)]
    pub canvas: bool,
    #[serde(default)]
    pub margin: bool,
    #[serde(default)]
    pub grid: bool,
}

impl Preferences {
    pub fn default_preferences() -> Self {
        Preferences {
            theme: "dark".to_string(),
            sort_by: "accessedAt".to_string(),
            default_export_resolution: "instagram2x".to_string(),
            keyboard_shortcuts: std::collections::HashMap::new(),
            custom_aspect_ratios: Vec::new(),
            canvas_resolution: "1080".to_string(),
            snap_guide_visibility: SnapGuideVisibility::default(),
            project_unload_delay_seconds: None,
            recent_colors: Vec::new(),
            saved_colors: Vec::new(),
            new_project_background: None,
            default_template_by_ratio: std::collections::HashMap::new(),
        }
    }
}
