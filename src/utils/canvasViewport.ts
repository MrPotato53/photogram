/**
 * Viewport-sized Konva Stage — the single source for how the editing canvas
 * maps the visible window onto the (much larger) virtual canvas.
 *
 * The carousel is laid out in the DOM at full zoomed size (scroll content,
 * white slide backdrop, indicators) exactly as before. Only the Konva Stage
 * is shrunk: instead of a canvas covering every slide at the current zoom
 * (pixel cost ∝ zoom²), it covers the visible window plus an overscan margin,
 * and the Layer is shifted so content lines up with the DOM underneath.
 *
 * "Virtual stage" coordinates are the coordinates the old full-size Stage
 * used: origin at the top-left of the canvas content minus STAGE_OVERFLOW.
 * A StageWindow is the part of the StageBounds the real Stage covers; it may
 * lie left of / above that origin (off-canvas borders and handles).
 *
 * Konva still draws everything at the real zoom (Layer scale), so all the
 * zoom-invariant UI (fixed-size Transformer anchors, constant-width outlines,
 * the crop dial's 1/layerScale counter-scale) behaves exactly as before.
 */
import type Konva from 'konva';

export interface StageWindow {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VisibleRegion {
  /** Visible area in virtual-stage coordinates. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Overscan as a fraction of the visible size on each side. Scrolling inside
 * the overscan needs no redraw; leaving it repositions the Stage once. */
export const VIEWPORT_OVERSCAN_RATIO = 0.25;
/** Overscan floor so small windows still absorb a fast trackpad flick. */
export const VIEWPORT_OVERSCAN_MIN = 160;

/**
 * The region the Stage may cover, in virtual-stage coordinates. It can start
 * left of / above the virtual origin: it is the old handle box (canvas plus
 * STAGE_OVERFLOW) united with the scroll container's scrollable area, so
 * off-canvas borders and handles draw anywhere the user can see, while the
 * Stage never sticks out past content that already sets the scroll extent.
 */
export interface StageBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

interface PixelBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * Bounds shrunk to whole pixels. The window is positioned in whole pixels
 * (to stay aligned with the DOM backdrop), and rounding inward means a
 * fractional bound can never let it poke one pixel past content that sets
 * the scroll extent.
 */
function toPixelBounds(bounds: StageBounds): PixelBounds {
  return {
    minX: Math.ceil(bounds.x),
    minY: Math.ceil(bounds.y),
    maxX: Math.floor(bounds.x + bounds.width),
    maxY: Math.floor(bounds.y + bounds.height),
  };
}

/** Smallest rect containing both. */
export function unionBounds(a: StageBounds, b: StageBounds): StageBounds {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

/**
 * The Stage window for a visible region: the region grown by overscan,
 * clamped to the bounds. Its size is capped by the visible size plus
 * overscan, so drawing further off-canvas never makes the Stage bigger
 * than the window the user is looking at.
 */
export function computeStageWindow(visible: VisibleRegion, bounds: StageBounds): StageWindow {
  const padX = Math.max(VIEWPORT_OVERSCAN_MIN, visible.width * VIEWPORT_OVERSCAN_RATIO);
  const padY = Math.max(VIEWPORT_OVERSCAN_MIN, visible.height * VIEWPORT_OVERSCAN_RATIO);
  const b = toPixelBounds(bounds);
  // Ceil of the visible size, but never past the (whole-pixel) bounds.
  const width = Math.min(b.maxX - b.minX, Math.ceil(visible.width + 2 * padX));
  const height = Math.min(b.maxY - b.minY, Math.ceil(visible.height + 2 * padY));
  // Centre the window on the visible region, then keep it inside the
  // bounds. Whole pixels keep the canvas aligned to the DOM backdrop.
  const x = clamp(Math.round(visible.x - (width - visible.width) / 2), b.minX, b.maxX - width);
  const y = clamp(Math.round(visible.y - (height - visible.height) / 2), b.minY, b.maxY - height);
  return { x, y, width, height };
}

/**
 * Whether the current window can keep serving this visible region without
 * a reposition: it still covers the visible part of the bounds and has the
 * size and position limits a fresh window would have (those change on
 * zoom / resize / slide count).
 */
export function windowStillValid(
  current: StageWindow | null,
  visible: VisibleRegion,
  bounds: StageBounds
): boolean {
  if (!current) return false;
  const desired = computeStageWindow(visible, bounds);
  if (desired.width !== current.width || desired.height !== current.height) return false;
  const b = toPixelBounds(bounds);
  // A window that now pokes outside the bounds would inflate the scroll
  // extent (or sit past where the user can scroll); reposition it.
  if (
    current.x < b.minX ||
    current.y < b.minY ||
    current.x + current.width > b.maxX ||
    current.y + current.height > b.maxY
  ) {
    return false;
  }
  // Only the part of the visible region inside the bounds matters.
  const left = clamp(visible.x, b.minX, b.maxX);
  const top = clamp(visible.y, b.minY, b.maxY);
  const right = clamp(visible.x + visible.width, b.minX, b.maxX);
  const bottom = clamp(visible.y + visible.height, b.minY, b.maxY);
  return (
    left >= current.x &&
    top >= current.y &&
    right <= current.x + current.width &&
    bottom <= current.y + current.height
  );
}

/**
 * Pointer position in design coordinates. The Layer carries the whole
 * design→screen transform (zoom scale + viewport offset), so inverting it
 * is correct at any zoom and scroll position — never re-derive this from
 * stage-pixel constants.
 */
export function getDesignPointer(stage: Konva.Stage | null | undefined): { x: number; y: number } | null {
  if (!stage) return null;
  const layer = stage.getLayers()[0];
  if (!layer || !stage.getPointerPosition()) return null;
  return layer.getRelativePointerPosition();
}
