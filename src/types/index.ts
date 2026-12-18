export interface AspectRatio {
  width: number;
  height: number;
  name: string;
}

export interface MediaItem {
  id: string;
  fileName: string;
  filePath: string;
  thumbnailPath: string | null;
  width: number;
  height: number;
  // Exact byte size of the source file. Used as a strong signal during
  // relink matching (filename + size + dimensions = high confidence).
  // Zero for legacy entries imported before this field existed.
  fileSize: number;
}

export interface Element {
  id: string;
  type: 'photo' | 'placeholder';
  mediaId?: string;
  // Embedded asset path (copy of image stored in project for portability)
  assetPath?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  scale: number;
  locked: boolean;
  zIndex: number;
  spanFrames?: string[];
  // Crop (normalized 0-1, relative to original image)
  cropX?: number;
  cropY?: number;
  cropWidth?: number;
  cropHeight?: number;
  // Flip/mirror
  flipX?: boolean;
  flipY?: boolean;
  // Last used crop aspect ratio (to remember for next crop)
  lastCropRatio?: number | null;
  // Rotation of the image content INSIDE its frame, in degrees (±45).
  // The frame itself stays upright (frame orientation = `rotation`).
  // Content is auto-scaled up so the rotated image always covers the
  // frame — no blank corners. 0/undefined = no content rotation, which
  // renders through the exact same fast path as before this field existed.
  contentRotation?: number;
  // Solid border drawn OUTSIDE the photo's edges (the photo itself keeps its
  // size). Absent = no border.
  border?: ElementBorder;
}

export interface ElementBorder {
  /** Thickness in design pixels, extending outward from the photo edge. */
  width: number;
  /** Hex colour, e.g. "#ffffff". */
  color: string;
}

// Alignment guide for snapping
export interface Guide {
  orientation: 'vertical' | 'horizontal';
  position: number;
}

export interface Slide {
  id: string;
  order: number;
  /** Hex colour. Absent = DEFAULT_SLIDE_BACKGROUND (white). */
  backgroundColor?: string;
}

// Template for creating slides with pre-defined frame layouts
export interface Template {
  id: string;
  name: string;
  aspectRatio: AspectRatio;
  // Elements with positions relative to a single slide (0 to designWidth)
  elements: Omit<Element, 'mediaId' | 'assetPath'>[];
  /** Background of the slide it was saved from. Absent on older templates. */
  backgroundColor?: string;
  createdAt: string;
}

export interface SnapSettingsData {
  snapEnabled: boolean;
  canvas: { enabled: boolean; show: boolean };
  elements: boolean;
  margin: { enabled: boolean; show: boolean; value: number };
  grid: { enabled: boolean; show: boolean; horizontal: number; vertical: number; margin: number };
}

export interface Project {
  id: string;
  name: string;
  aspectRatio: AspectRatio;
  slides: Slide[];
  // Global elements - x coordinates span across all slides
  // (e.g., x=1200 on 1080-wide slides means element is on slide 2)
  elements: Element[];
  mediaPool: MediaItem[];
  templates: Template[];
  createdAt: string;
  updatedAt: string;
  accessedAt: string;
  thumbnail: string | null;
  snapSettings?: SnapSettingsData | null;
}

export interface ProjectSummary {
  id: string;
  name: string;
  aspectRatio: AspectRatio;
  slideCount: number;
  createdAt: string;
  updatedAt: string;
  accessedAt: string;
  thumbnail: string | null;
  // Thumbnail file's modification time (ms). The path never changes between
  // saves, so this is appended to the URL to bust the webview's image cache.
  thumbnailVersion?: number | null;
}

export interface Preferences {
  theme: 'light' | 'dark';
  sortBy: 'accessedAt' | 'createdAt' | 'name';
  // Stable preset key for the export resolution. Empty string falls back to
  // the app default ("instagram2x"). Not typed as a union so new presets
  // can be added without breaking older user configs on disk.
  defaultExportResolution: string;
  // User-customized keyboard shortcut overrides. action-id → normalized
  // binding (e.g. "mod+shift+t"). Empty string = explicitly cleared.
  // Missing keys fall back to the registry default at lookup time.
  keyboardShortcuts: Record<string, string>;
  // User-saved aspect-ratio presets. Appear in the New Project dropdown
  // after the built-ins.
  customAspectRatios: AspectRatio[];
  // Stable preset key for the on-canvas working resolution (key from
  // CANVAS_RESOLUTIONS, e.g. "1080" / "2160" / "full"). Controls only the
  // resolution photos are rasterized at on the editing canvas — NOT the design
  // coordinate system or export. Empty/unknown falls back to "1080".
  canvasResolution: string;
  // Global memory of each snap guide's last visibility while its snap was
  // enabled. Re-enabling a snap (or the master snap toggle) restores its guide
  // to the remembered state. Persists across projects and sessions.
  snapGuideVisibility: Record<'canvas' | 'margin' | 'grid', boolean>;
  // Seconds an inactive project stays in memory after switching away (so
  // switching back is instant). 0 = unload as soon as you leave. Null/absent
  // on older configs = DEFAULT_PROJECT_UNLOAD_DELAY_SECONDS.
  projectUnloadDelaySeconds: number | null;
  // Colour picker swatches, shared across projects. Hex strings; recent is
  // most-recent-first and capped at MAX_RECENT_COLORS.
  recentColors: string[];
  savedColors: string[];
  // Background of a new project's first slide (hex). Absent = white.
  // Applies when the starting slide is blank or a template without its own
  // colour.
  newProjectBackground?: string;
  // Starting slide of new projects, per aspect ratio: ratioKey ("WxH") →
  // template id. Resolved when a project is created, so a deleted template
  // means a blank start, and undoing the delete brings the default back.
  defaultTemplateByRatio: Record<string, string>;
}

export type SortOption = {
  value: Preferences['sortBy'];
  label: string;
};

export interface Tab {
  id: string;
  type: 'home' | 'project';
  projectId?: string;
  projectName?: string;
}
