import type { Element } from '../types';
import type { Bounds } from './coordinates';
import { type CropWindow, fitCropToRotation, adaptCropToFrame } from './contentRotation';

/**
 * How a photo sits inside its frame — the derived values every renderer,
 * drop handler and crop tool needs, in one place.
 *
 * Crop is stored NORMALIZED (0-1) against the source image, while everything
 * on the canvas is in design pixels. Converting between the two is three
 * lines of arithmetic, which is exactly why it kept getting re-typed at each
 * call site; when a new property arrived (`contentRotation`) the copies
 * silently diverged. Every derivation of the form "given an element, where
 * is its image?" belongs here.
 *
 * Pure functions only — no stores, no Konva — so the geometry harness can
 * exercise them directly.
 */

/** Normalized crop window with defaults applied. */
export function getCropWindow(
  element: Pick<Element, 'cropX' | 'cropY' | 'cropWidth' | 'cropHeight'>
): CropWindow {
  return {
    cropX: element.cropX ?? 0,
    cropY: element.cropY ?? 0,
    cropWidth: element.cropWidth ?? 1,
    cropHeight: element.cropHeight ?? 1,
  };
}

/**
 * ── Flip, the crop window and the straighten angle ───────────────────
 * What is STORED is always in SOURCE space: `cropX` is measured from the
 * source image's own left edge and `contentRotation` is the tilt applied to
 * the unmirrored source, whatever the flips. Flipping then mirrors what the
 * frame shows, in place: the same part of the photo stays visible, and a
 * straightened horizon stays level (a mirror reverses the tilt it shows).
 *
 * Anything that lays the image out as a picture — the straightened renderer
 * (which mirrors the WHOLE image about its centre) and the crop session
 * (which shows the whole mirrored image behind the box) — works in DISPLAY
 * space instead: the window measured on the mirrored image, the angle as the
 * user sees it turn. `toDisplayCrop` / `toDisplayRotation` convert either way
 * (each is its own inverse). Convert at those boundaries and nowhere else.
 *
 * Unflipped, the two spaces coincide; flat (unstraightened) flipped photos
 * render exactly as before this was made explicit.
 */
export function toDisplayCrop(
  crop: CropWindow,
  flipX: boolean | undefined,
  flipY: boolean | undefined
): CropWindow {
  return {
    cropX: flipX ? 1 - crop.cropX - crop.cropWidth : crop.cropX,
    cropY: flipY ? 1 - crop.cropY - crop.cropHeight : crop.cropY,
    cropWidth: crop.cropWidth,
    cropHeight: crop.cropHeight,
  };
}

/**
 * Stored straighten angle ↔ the angle the user sees. A single mirror
 * reverses the visible tilt; flipping both axes is a 180° turn, which
 * commutes with rotation and leaves it alone.
 */
export function toDisplayRotation(
  degrees: number,
  flipX: boolean | undefined,
  flipY: boolean | undefined
): number {
  if (!degrees) return 0;
  return !!flipX !== !!flipY ? -degrees : degrees;
}

/** The element's crop window as laid out on the (possibly mirrored) image. */
export function getDisplayCropWindow(
  element: Pick<Element, 'cropX' | 'cropY' | 'cropWidth' | 'cropHeight' | 'flipX' | 'flipY'>
): CropWindow {
  return toDisplayCrop(getCropWindow(element), element.flipX, element.flipY);
}

/** An untouched, full-frame crop window. */
export const FULL_CROP: CropWindow = { cropX: 0, cropY: 0, cropWidth: 1, cropHeight: 1 };

/** True when the element shows less than the whole source image. */
export function hasCrop(
  element: Pick<Element, 'cropX' | 'cropY' | 'cropWidth' | 'cropHeight'>
): boolean {
  const c = getCropWindow(element);
  return c.cropX > 0 || c.cropY > 0 || c.cropWidth < 1 || c.cropHeight < 1;
}

/**
 * Design-space rect the FULL (uncropped) image would occupy, given that its
 * crop window currently lands exactly on the element's frame.
 *
 * This is the anchor for crop mode (the draggable image behind the crop
 * rectangle), for reset-crop (which must grow the frame back to the whole
 * image without moving the visible content), and for the content-rotation
 * renderer (which draws the full image and clips it).
 */
export function getFullImageRect(
  element: Pick<Element, 'x' | 'y' | 'width' | 'height' | 'cropX' | 'cropY' | 'cropWidth' | 'cropHeight'>
): Bounds {
  const c = getCropWindow(element);
  const width = element.width / c.cropWidth;
  const height = element.height / c.cropHeight;
  return {
    width,
    height,
    x: element.x - c.cropX * width,
    y: element.y - c.cropY * height,
  };
}

/**
 * The `cropX`/`cropY` that seat a re-scaled image so the crop window stays
 * exactly where it is on the canvas.
 *
 * In crop mode the image's top-left is `element.x − cropX · fullWidth`
 * (see getFullImageRect), and the crop rectangle sits `windowLocal` into the
 * image. Writing `cropX = windowLocal.x / fullWidth` — what the zoom paths
 * used to do — pins the image origin so the window lands on `element.x`,
 * which is only true while the box hasn't been moved off the frame's own
 * origin. Once the user drags the box (e.g. to the image's top-left corner),
 * every zoom step snapped it back. Solving for the origin from the box's
 * canvas position instead keeps the box fixed and moves only the image.
 *
 * `windowCanvas` — the crop rect's canvas position BEFORE the change.
 * `windowLocal`  — its position inside the NEW image (already clamped).
 */
export function cropOriginForStationaryWindow(
  element: Pick<Element, 'x' | 'y'>,
  windowCanvas: { x: number; y: number },
  windowLocal: { x: number; y: number },
  newFull: { width: number; height: number }
): { cropX: number; cropY: number } {
  const imageOriginX = windowCanvas.x - windowLocal.x;
  const imageOriginY = windowCanvas.y - windowLocal.y;
  return {
    cropX: (element.x - imageOriginX) / newFull.width,
    cropY: (element.y - imageOriginY) / newFull.height,
  };
}

/**
 * Centred cover crop: the largest window of the frame's shape that fits
 * inside a `mediaWidth × mediaHeight` source. Nothing is stretched and
 * nothing is letterboxed — the overflowing axis is trimmed evenly on both
 * sides.
 *
 * Degenerate inputs fall back to the full image rather than producing NaN
 * crop values, which Konva would render as an invisible node.
 */
export function coverCrop(
  mediaWidth: number,
  mediaHeight: number,
  frameWidth: number,
  frameHeight: number
): CropWindow {
  if (mediaWidth <= 0 || mediaHeight <= 0 || frameWidth <= 0 || frameHeight <= 0) return FULL_CROP;

  const mediaRatio = mediaWidth / mediaHeight;
  const frameRatio = frameWidth / frameHeight;
  if (!Number.isFinite(mediaRatio) || !Number.isFinite(frameRatio)) return FULL_CROP;

  if (mediaRatio > frameRatio) {
    const cropWidth = frameRatio / mediaRatio;
    return { cropX: (1 - cropWidth) / 2, cropY: 0, cropWidth, cropHeight: 1 };
  }
  if (mediaRatio < frameRatio) {
    const cropHeight = mediaRatio / frameRatio;
    return { cropX: 0, cropY: (1 - cropHeight) / 2, cropWidth: 1, cropHeight };
  }
  return FULL_CROP;
}

export interface FrameCropOptions {
  mediaWidth: number;
  mediaHeight: number;
  frameWidth: number;
  frameHeight: number;
  /**
   * Straighten angle travelling with the photo (stored, source-space — see
   * toDisplayRotation). Defaults to upright. Flips need no input here: in
   * source space the fit condition is the same whatever the flips.
   */
  contentRotation?: number;
  /**
   * Existing crop to carry across. Omit for a fresh cover crop (replace,
   * fill, media-pool drop); pass the source's window to preserve the user's
   * framing and zoom (swap).
   */
  carry?: CropWindow;
}

/**
 * The crop window a photo needs to sit correctly in a frame — the single
 * decision every "put this image in that frame" path goes through.
 *
 * Two steps, in this order:
 *  1. shape the window for the destination frame (fresh cover crop, or the
 *     carried window re-shaped so it doesn't stretch);
 *  2. re-fit for the straighten angle, since step 1 reasons as if the photo
 *     were upright and a tilted window has to shrink to stay inside the image.
 *
 * Getting the order wrong (or skipping step 2) is what produced blank corners
 * on rotated photos after a drop.
 */
export function cropForFrame({
  mediaWidth,
  mediaHeight,
  frameWidth,
  frameHeight,
  contentRotation = 0,
  carry,
}: FrameCropOptions): CropWindow {
  const shaped = carry
    ? adaptCropToFrame(mediaWidth, mediaHeight, carry, frameWidth / frameHeight)
    : coverCrop(mediaWidth, mediaHeight, frameWidth, frameHeight);

  return fitCropToRotation(frameWidth, frameHeight, shaped, contentRotation);
}

// ── Crop session space ──────────────────────────────────────────────────
//
// Crop mode edits the photo in the frame's OWN axes: canvas coordinates
// rotated by −element.rotation about the canvas origin, with the window in
// display space (see toDisplayCrop). There the frame is upright, so every
// box/handle/clamp rule written for an unrotated frame is simply right, and
// the overlay is drawn inside a Group rotated by element.rotation to put it
// back on the canvas. At rotation 0 with no flips the session element IS the
// element, so the common case is untouched.

const DEG = Math.PI / 180;

/** Rotate a point/vector about the origin by `degrees`. */
export function rotateVector(x: number, y: number, degrees: number): { x: number; y: number } {
  if (!degrees) return { x, y };
  const cos = Math.cos(degrees * DEG);
  const sin = Math.sin(degrees * DEG);
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

/** Canvas point → crop-session point for a frame at `rotation`. */
export function canvasToCropSession(p: { x: number; y: number }, rotation: number) {
  return rotateVector(p.x, p.y, -rotation);
}

/** Crop-session point → canvas point for a frame at `rotation`. */
export function cropSessionToCanvas(p: { x: number; y: number }, rotation: number) {
  return rotateVector(p.x, p.y, rotation);
}

/** The element as the crop session sees it: upright, window in display space. */
export function toCropSessionElement<T extends Element>(element: T): T {
  const rotation = element.rotation ?? 0;
  const p = canvasToCropSession(element, rotation);
  return {
    ...element,
    x: p.x,
    y: p.y,
    rotation: 0,
    contentRotation: toDisplayRotation(element.contentRotation ?? 0, element.flipX, element.flipY),
    ...getDisplayCropWindow(element),
  };
}

/** Frame geometry + stored crop/angle that a finished crop session commits. */
export type CropSessionCommit = Pick<
  Element,
  'x' | 'y' | 'width' | 'height' | 'cropX' | 'cropY' | 'cropWidth' | 'cropHeight'
> & { contentRotation: number };

/**
 * Turn the session's result (window normalized against the full display
 * image, the box size and the display angle) into element fields: the frame lands exactly
 * where the box was drawn, in the element's rotated axes, and the window is
 * converted back to stored (source) space.
 */
export function commitCropSession(
  element: Element,
  result: CropWindow & { newWidth: number; newHeight: number; contentRotation: number }
): CropSessionCommit {
  const full = getFullImageRect(toCropSessionElement(element));
  const origin = cropSessionToCanvas(
    { x: full.x + result.cropX * full.width, y: full.y + result.cropY * full.height },
    element.rotation ?? 0
  );
  const raw: CropSessionCommit = {
    x: origin.x,
    y: origin.y,
    width: result.newWidth,
    height: result.newHeight,
    ...toDisplayCrop(result, element.flipX, element.flipY),
    contentRotation: toDisplayRotation(result.contentRotation, element.flipX, element.flipY),
  };
  // The round trip through the frame's rotation leaves ~1e-13 of noise, so an
  // untouched Apply on a rotated frame would still look like an edit (history
  // entry, disk write). Anything within float noise of the current value IS
  // the current value.
  const current: CropSessionCommit = {
    x: element.x,
    y: element.y,
    width: element.width,
    height: element.height,
    ...getCropWindow(element),
    contentRotation: element.contentRotation ?? 0,
  };
  const keys = Object.keys(raw) as Array<keyof CropSessionCommit>;
  return Object.fromEntries(
    keys.map((k) => {
      const next = raw[k] as number;
      const now = current[k] as number;
      return [k, Math.abs(next - now) <= COMMIT_EPSILON ? now : next];
    })
  ) as CropSessionCommit;
}

/** Below this, a committed crop value is float noise, not an edit. */
const COMMIT_EPSILON = 1e-7;

/** True when committing `commit` would leave `element` exactly as it is. */
export function isCropCommitNoop(element: Element, commit: CropSessionCommit): boolean {
  const crop = getCropWindow(element);
  return (
    commit.x === element.x &&
    commit.y === element.y &&
    commit.width === element.width &&
    commit.height === element.height &&
    commit.cropX === crop.cropX &&
    commit.cropY === crop.cropY &&
    commit.cropWidth === crop.cropWidth &&
    commit.cropHeight === crop.cropHeight &&
    commit.contentRotation === (element.contentRotation ?? 0)
  );
}
