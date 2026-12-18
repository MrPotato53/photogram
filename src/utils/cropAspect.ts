/**
 * Fitting the crop box to an aspect ratio.
 *
 * Each ratio used to be fitted inside the box the PREVIOUS ratio produced, so
 * clicking through a few of them shrank the box a little more every time. Here
 * every ratio is fitted inside one remembered base box instead, making the
 * result independent of how many ratios were tried on the way. The base is
 * replaced only once the user has changed the framing themselves.
 */

import { clampWindowToRotatedImage, minImageScaleForRotation } from './contentRotation';

export interface CropBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The box plus the image state it was measured against. */
export interface CropFraming {
  rect: CropBox;
  bounds: { width: number; height: number };
  rotation: number;
}

export interface AspectSession {
  /** Box the user last framed by hand; every ratio is fitted inside it. */
  base: CropBox;
  /** Orientation was flipped (r → 1/r) relative to the fit inside `base`. */
  isFlipped: boolean;
  /** What the last ratio change produced, to detect manual edits since. */
  applied: CropFraming;
}

const FRAMING_EPSILON = 0.01;
const SWAP_EPSILON = 0.001;

const isClose = (a: number, b: number): boolean => Math.abs(a - b) < FRAMING_EPSILON;

function isSameFraming(a: CropFraming, b: CropFraming): boolean {
  return (
    isClose(a.rect.x, b.rect.x) &&
    isClose(a.rect.y, b.rect.y) &&
    isClose(a.rect.width, b.rect.width) &&
    isClose(a.rect.height, b.rect.height) &&
    isClose(a.bounds.width, b.bounds.width) &&
    isClose(a.bounds.height, b.bounds.height) &&
    isClose(a.rotation, b.rotation)
  );
}

/** Largest size of the given ratio (w/h) that fits inside `box`. */
function fitRatio(box: { width: number; height: number }, ratio: number) {
  return box.width / box.height > ratio
    ? { width: box.height * ratio, height: box.height }
    : { width: box.width, height: box.width / ratio };
}

/**
 * Apply `ratio` to the current framing. Pass the returned session back in on
 * the next ratio change; `previousRatio` is null when coming from Free.
 */
export function applyCropAspect(
  session: AspectSession | null,
  current: CropFraming,
  ratio: number,
  previousRatio: number | null
): AspectSession {
  const isUntouched = session !== null && isSameFraming(session.applied, current);
  const base = isUntouched ? session.base : current.rect;
  const wasFlipped = isUntouched && session.isFlipped;

  // Going from r to 1/r turns the box on its side, keeping its area, rather
  // than fitting a smaller one inside it. Going back undoes the turn.
  const isSwap = previousRatio !== null && Math.abs(ratio - 1 / previousRatio) < SWAP_EPSILON;
  const isFlipped = isSwap && !wasFlipped;

  const fitted = fitRatio(base, isFlipped ? 1 / ratio : ratio);
  const wanted = isFlipped ? { width: fitted.height, height: fitted.width } : fitted;

  // A box on its side may no longer fit the (possibly rotated) image: shrink
  // it evenly, so the ratio holds, then seat it inside.
  const { bounds, rotation } = current;
  const overflow = Math.max(
    1,
    minImageScaleForRotation(bounds.width, bounds.height, wanted.width, wanted.height, rotation)
  );
  const width = wanted.width / overflow;
  const height = wanted.height / overflow;
  const origin = clampWindowToRotatedImage(bounds.width, bounds.height, rotation, {
    x: base.x + base.width / 2 - width / 2,
    y: base.y + base.height / 2 - height / 2,
    width,
    height,
  });
  const rect: CropBox = { x: origin.x, y: origin.y, width, height };

  return { base, isFlipped, applied: { ...current, rect } };
}
