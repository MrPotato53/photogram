import { DESIGN_HEIGHT } from '../utils/designConstants';
import type { RasterSetting } from '../utils/photoRaster';

/**
 * Canvas (working) resolution presets — how sharp photos LOOK on the editing
 * canvas. They control only the Konva node cache density (see
 * utils/photoRaster), never the design coordinates or export quality.
 *
 *  - "Match display": as sharp as the screen can show at the current zoom.
 *  - Fixed heights: the view is that many pixels per slide height at 100%
 *    zoom, and photo rasters scale with zoom so zooming in never softens it.
 *  - "Full": no rasterization; photos are drawn straight from source.
 *
 * Every mode is capped by each photo's own pixels.
 */
export interface CanvasResolutionOption {
  key: string;
  label: string;
  setting: RasterSetting;
}

const fixed = (height: number): RasterSetting => ({ kind: 'fixed', baseRatio: height / DESIGN_HEIGHT });

export const CANVAS_RESOLUTIONS: CanvasResolutionOption[] = [
  { key: 'display', label: 'Match display (recommended)', setting: { kind: 'display' } },
  { key: '1080', label: '1080p', setting: fixed(1080) },
  { key: '1440', label: '1440p (2K)', setting: fixed(1440) },
  { key: '2160', label: '2160p (4K)', setting: fixed(2160) },
  { key: '2880', label: '2880p (5K)', setting: fixed(2880) },
  { key: '4320', label: '4320p (8K)', setting: fixed(4320) },
  { key: 'full', label: 'Full (no rasterization)', setting: { kind: 'full' } },
];

export const DEFAULT_CANVAS_RESOLUTION = 'display';

/** Resolve a stored preference key; unknown keys fall back to the default. */
export function resolveCanvasResolution(key: string): RasterSetting {
  const opt =
    CANVAS_RESOLUTIONS.find((o) => o.key === key) ??
    CANVAS_RESOLUTIONS.find((o) => o.key === DEFAULT_CANVAS_RESOLUTION)!;
  return opt.setting;
}
