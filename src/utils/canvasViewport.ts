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
 * A StageWindow is the part of that virtual stage the real Stage covers.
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

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * The Stage window for a visible region: the region grown by overscan,
 * clamped to the virtual stage. Never larger than the old full-size Stage,
 * so the Stage never covers DOM the old Stage didn't.
 */
export function computeStageWindow(
  visible: VisibleRegion,
  virtualWidth: number,
  virtualHeight: number
): StageWindow {
  const padX = Math.max(VIEWPORT_OVERSCAN_MIN, visible.width * VIEWPORT_OVERSCAN_RATIO);
  const padY = Math.max(VIEWPORT_OVERSCAN_MIN, visible.height * VIEWPORT_OVERSCAN_RATIO);
  const width = Math.ceil(Math.min(virtualWidth, visible.width + 2 * padX));
  const height = Math.ceil(Math.min(virtualHeight, visible.height + 2 * padY));
  // Centre the window on the visible region, then keep it inside the
  // virtual stage. Whole pixels keep the canvas aligned to the DOM backdrop.
  const x = Math.round(clamp(visible.x - (width - visible.width) / 2, 0, virtualWidth - width));
  const y = Math.round(clamp(visible.y - (height - visible.height) / 2, 0, virtualHeight - height));
  return { x, y, width, height };
}

/**
 * Whether the current window can keep serving this visible region without
 * a reposition: it still covers the visible part of the virtual stage and
 * has the size a fresh window would have (size changes on zoom / resize).
 */
export function windowStillValid(
  current: StageWindow | null,
  visible: VisibleRegion,
  virtualWidth: number,
  virtualHeight: number
): boolean {
  if (!current) return false;
  const desired = computeStageWindow(visible, virtualWidth, virtualHeight);
  if (desired.width !== current.width || desired.height !== current.height) return false;
  // Only the part of the visible region that overlaps content matters.
  const left = clamp(visible.x, 0, virtualWidth);
  const top = clamp(visible.y, 0, virtualHeight);
  const right = clamp(visible.x + visible.width, 0, virtualWidth);
  const bottom = clamp(visible.y + visible.height, 0, virtualHeight);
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
