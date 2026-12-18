/**
 * Photo rasterization policy — the single source for the pixel density a
 * photo's Konva cache is built at (cache pixels per design pixel), and the
 * one routine that builds that cache. Used by CanvasElementRenderer, the
 * adaptive-raster queue and export; never re-derive either inline.
 *
 * The canvas-resolution preference fixes how sharp the canvas LOOKS, at any
 * zoom:
 *   - display: as sharp as the screen can show (screen density at this zoom)
 *   - fixed N: the view is N px per slide height at 100%, and the photo
 *              raster scales with zoom so zooming never softens it
 *   - full:    no cache, photos drawn straight from source
 * Either way the density is capped by the photo's own pixels (more would add
 * memory, not detail) and by a hard per-photo canvas size.
 */
import type Konva from 'konva';

export type RasterSetting =
  | { kind: 'display' }
  | { kind: 'fixed'; baseRatio: number }
  | { kind: 'full' };

export interface RasterPolicy {
  setting: RasterSetting;
  zoom: number;
  /** Design → CSS px at 100% zoom (canvas height / DESIGN_HEIGHT). */
  scale: number;
  devicePixelRatio: number;
}

export interface PhotoRasterInfo {
  /** Source pixels per design pixel for the visible crop (detail ceiling). */
  nativeRatio: number;
  /** Larger frame side in design pixels (bounds the cache canvas size). */
  maxSideDesign: number;
}

/** Densities move in steps of this factor, so small zoom changes do no work. */
export const RASTER_STEP = 1.5;
/** Drop density only after falling this many steps below it (no thrash). */
export const RASTER_DOWNGRADE_STEPS = 2;
/** Largest cache canvas side; WebKit fails or stalls on bigger canvases. */
export const MAX_CACHE_SIDE = 8192;
const MIN_RATIO = 0.05;
const EPSILON = 1e-6;

function quantizeUp(value: number, anchor: number): number {
  const steps = Math.ceil(Math.log(value / anchor) / Math.log(RASTER_STEP) - EPSILON);
  return anchor * RASTER_STEP ** steps;
}

/** Native detail ceiling for a photo element drawn from `image`. */
export function photoRasterInfo(
  element: { width: number; height: number; cropWidth?: number; cropHeight?: number },
  image: { naturalWidth: number; naturalHeight: number }
): PhotoRasterInfo {
  const srcW = image.naturalWidth * (element.cropWidth ?? 1);
  const srcH = image.naturalHeight * (element.cropHeight ?? 1);
  const nativeRatio = Math.max(srcW / Math.max(element.width, 1), srcH / Math.max(element.height, 1));
  return { nativeRatio, maxSideDesign: Math.max(element.width, element.height, 1) };
}

/**
 * Target cache density, or null for "draw from source, no cache".
 * `zoom` is passed separately so callers can ask for a reduced density for
 * photos outside the view.
 */
export function targetRasterRatio(
  policy: RasterPolicy,
  info: PhotoRasterInfo,
  zoom: number = policy.zoom
): number | null {
  const { setting } = policy;
  if (setting.kind === 'full') return null;
  const screenAt100 = policy.scale * policy.devicePixelRatio;
  const screen = screenAt100 * zoom;
  // Steps are anchored on the 100%-zoom density, so 100% is exact (no
  // round-up overshoot) and steps land at 150%, 225%, 337%… of it.
  const anchor = setting.kind === 'fixed' ? setting.baseRatio : screenAt100;
  const want = setting.kind === 'fixed' ? Math.min(screen, setting.baseRatio * zoom) : screen;
  const stepped = quantizeUp(Math.max(want, MIN_RATIO), anchor);
  const ceiling = Math.min(info.nativeRatio, MAX_CACHE_SIDE / info.maxSideDesign);
  return Math.max(MIN_RATIO, Math.min(stepped, ceiling));
}

/** Whether a photo cached at `current` should be rebuilt at `target`. */
export function shouldRerasterize(current: number | null | undefined, target: number | null): boolean {
  if (current === undefined) return true;
  if (current === null || target === null) return current !== target;
  if (target > current * (1 + EPSILON)) return true;
  return target < current / RASTER_STEP ** RASTER_DOWNGRADE_STEPS - EPSILON;
}

/**
 * Build (or drop, for null) a photo node's cache at `ratio`, recording the
 * ratio on the node for export. Clip Groups (content-rotated photos) cache
 * their frame bounds explicitly — their default bounds come from the
 * oversized rotated content. The renderer sizes those Groups to the frame.
 */
export function applyPhotoCache(node: Konva.Node, ratio: number | null): void {
  if (ratio === null) {
    node.clearCache();
    node.setAttr('cachePixelRatio', undefined);
    return;
  }
  node.setAttr('cachePixelRatio', ratio);
  try {
    if (node.getClassName() === 'Group') {
      node.cache({ x: 0, y: 0, width: node.width(), height: node.height(), pixelRatio: ratio });
    } else {
      node.cache({ pixelRatio: ratio });
    }
  } catch {
    // cache() throws on zero-size nodes; nothing to rasterize.
  }
}
