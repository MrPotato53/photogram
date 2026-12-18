/**
 * What the editor remembers between sessions, and how saved copies are
 * checked before use (they come from storage, so never trusted as-is).
 *
 * Two kinds, following how image editors split it:
 * - Panel layout is app-wide: the user's working habits, shared by every
 *   project and every new one.
 * - Project view is per project: where the user was (zoom, scroll, slide).
 */
import type { PanelId } from '../stores/panelStore';

export const PANEL_IDS: readonly PanelId[] = ['mediaPool', 'layers', 'templates', 'slides', 'editBar'];

export interface PanelPosition {
  x: number;
  y: number;
}

export interface SavedPanel {
  isOpen: boolean;
  width: number;
  height: number;
  dockedWidth: number;
  /** Floating position; null until the panel has been floated. */
  position: PanelPosition | null;
}

export interface SavedPanelLayout {
  panels: Record<PanelId, SavedPanel>;
  mediaPoolDocked: boolean;
  layersDocked: boolean;
  mediaPoolZoom: number;
  mediaPoolNativeAspect: boolean;
}

/**
 * Scroll is stored in canvas-height units (scroll px / rendered canvas
 * height), so the same content comes back even if the window size changed.
 */
export interface ProjectView {
  zoom: number;
  scrollX: number;
  scrollY: number;
  slideIndex: number;
}

export type ProjectViews = Record<string, ProjectView>;

/** Limits a saved value must respect; owned by the code that uses them. */
export interface LayoutLimits {
  mediaPoolZoom: { min: number; max: number };
}

const MAX_PANEL_SIZE = 10000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteIn(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    ? value
    : undefined;
}

function sanitizePosition(raw: unknown): PanelPosition | null {
  if (!isRecord(raw)) return null;
  const x = finiteIn(raw.x, 0, MAX_PANEL_SIZE);
  const y = finiteIn(raw.y, 0, MAX_PANEL_SIZE);
  return x === undefined || y === undefined ? null : { x, y };
}

function sanitizePanel(raw: unknown, fallback: SavedPanel): SavedPanel {
  if (!isRecord(raw)) return fallback;
  return {
    isOpen: typeof raw.isOpen === 'boolean' ? raw.isOpen : fallback.isOpen,
    width: finiteIn(raw.width, 0, MAX_PANEL_SIZE) ?? fallback.width,
    height: finiteIn(raw.height, 0, MAX_PANEL_SIZE) ?? fallback.height,
    dockedWidth: finiteIn(raw.dockedWidth, 0, MAX_PANEL_SIZE) ?? fallback.dockedWidth,
    position: raw.position === undefined ? fallback.position : sanitizePosition(raw.position),
  };
}

/** Saved layout over the defaults: each bad or missing field keeps its default. */
export function sanitizePanelLayout(
  raw: unknown,
  defaults: SavedPanelLayout,
  limits: LayoutLimits
): SavedPanelLayout {
  if (!isRecord(raw)) return defaults;
  const rawPanels = isRecord(raw.panels) ? raw.panels : {};
  const panels = Object.fromEntries(
    PANEL_IDS.map((id) => [id, sanitizePanel(rawPanels[id], defaults.panels[id])])
  ) as Record<PanelId, SavedPanel>;
  const bool = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback);
  return {
    panels,
    mediaPoolDocked: bool(raw.mediaPoolDocked, defaults.mediaPoolDocked),
    layersDocked: bool(raw.layersDocked, defaults.layersDocked),
    mediaPoolZoom:
      finiteIn(raw.mediaPoolZoom, limits.mediaPoolZoom.min, limits.mediaPoolZoom.max) ??
      defaults.mediaPoolZoom,
    mediaPoolNativeAspect: bool(raw.mediaPoolNativeAspect, defaults.mediaPoolNativeAspect),
  };
}

/** A saved view, or null if anything about it is unusable. */
export function sanitizeProjectView(
  raw: unknown,
  zoomLimits: { min: number; max: number }
): ProjectView | null {
  if (!isRecord(raw)) return null;
  const zoom = finiteIn(raw.zoom, zoomLimits.min, zoomLimits.max);
  const scrollX = finiteIn(raw.scrollX, 0, Number.MAX_SAFE_INTEGER);
  const scrollY = finiteIn(raw.scrollY, 0, Number.MAX_SAFE_INTEGER);
  const slideIndex = finiteIn(raw.slideIndex, 0, Number.MAX_SAFE_INTEGER);
  if (zoom === undefined || scrollX === undefined || scrollY === undefined || slideIndex === undefined) {
    return null;
  }
  return { zoom, scrollX, scrollY, slideIndex: Math.floor(slideIndex) };
}

/** Views kept only for projects that still exist; same object if none dropped. */
export function pruneProjectViews(views: ProjectViews, existingIds: Iterable<string>): ProjectViews {
  const keep = new Set(existingIds);
  const ids = Object.keys(views);
  if (ids.every((id) => keep.has(id))) return views;
  return Object.fromEntries(ids.filter((id) => keep.has(id)).map((id) => [id, views[id]]));
}

/**
 * A floating panel restored into a window smaller than the one it was saved
 * in: keep enough of it on screen to grab its title bar.
 */
export function keepPanelReachable(
  position: PanelPosition,
  viewport: { width: number; height: number },
  grabMargin: number
): PanelPosition {
  return {
    x: Math.max(0, Math.min(position.x, viewport.width - grabMargin)),
    y: Math.max(0, Math.min(position.y, viewport.height - grabMargin)),
  };
}
