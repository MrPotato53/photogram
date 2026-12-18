import type { Element } from '../types';
import { getCropWindow } from './photoFraming';

/**
 * Where an element sits on the canvas, independent of how it is drawn.
 *
 * Konva rotates a node around its (x, y) origin, and a flipped photo is
 * mirrored IN PLACE (offset = size, scale = -1), so the frame always covers
 * local [0, w] × [0, h] rotated about (x, y) — flipping never moves it. Every
 * "keep it where it is" edit (scale, rotate, reset crop, centre) goes through
 * these helpers instead of re-deriving the transform at the call site.
 *
 * Pure functions only, so the geometry harness can exercise them.
 */

type Placement = Pick<Element, 'x' | 'y' | 'width' | 'height' | 'rotation'>;

const DEG = Math.PI / 180;

/** Rotate a local offset by `degrees` around the origin. */
function rotate(dx: number, dy: number, degrees: number): { x: number; y: number } {
  if (!degrees) return { x: dx, y: dy };
  const cos = Math.cos(degrees * DEG);
  const sin = Math.sin(degrees * DEG);
  return { x: dx * cos - dy * sin, y: dx * sin + dy * cos };
}

/** Design-space centre of the element's frame. */
export function getElementCenter(el: Placement): { x: number; y: number } {
  const offset = rotate(el.width / 2, el.height / 2, el.rotation ?? 0);
  return { x: el.x + offset.x, y: el.y + offset.y };
}

/** The (x, y) that puts a `width × height` frame at `rotation` on `center`. */
export function positionForCenter(
  center: { x: number; y: number },
  width: number,
  height: number,
  rotation: number
): { x: number; y: number } {
  const offset = rotate(width / 2, height / 2, rotation);
  return { x: center.x - offset.x, y: center.y - offset.y };
}

/** Resize and/or re-rotate an element about its own centre. */
export function transformAboutCenter(
  el: Placement,
  next: { width?: number; height?: number; rotation?: number }
): Pick<Element, 'x' | 'y' | 'width' | 'height' | 'rotation'> {
  const width = next.width ?? el.width;
  const height = next.height ?? el.height;
  const rotation = next.rotation ?? el.rotation ?? 0;
  return { ...positionForCenter(getElementCenter(el), width, height, rotation), width, height, rotation };
}

/**
 * Frame for showing the WHOLE image with the visible part left exactly where
 * it is: the frame grows outward and only the hidden parts come back.
 *
 * The image's left edge, in the frame's local axes, is where the source's
 * left edge lands. A flat (un-straightened) mirrored photo shows its crop
 * window reversed, so the hidden strip on the RIGHT of the source sits on the
 * left of the frame. A straightened photo mirrors the full image about its
 * own centre instead (see konvaPhotoProps), which keeps the unflipped offset.
 */
export function getUncroppedFrame(
  el: Placement & Pick<Element, 'cropX' | 'cropY' | 'cropWidth' | 'cropHeight' | 'flipX' | 'flipY' | 'contentRotation'>
): Pick<Element, 'x' | 'y' | 'width' | 'height'> {
  const crop = getCropWindow(el);
  const width = el.width / crop.cropWidth;
  const height = el.height / crop.cropHeight;
  const mirrorsWindow = !el.contentRotation;
  const hiddenLeft = el.flipX && mirrorsWindow ? 1 - crop.cropX - crop.cropWidth : crop.cropX;
  const hiddenTop = el.flipY && mirrorsWindow ? 1 - crop.cropY - crop.cropHeight : crop.cropY;
  const offset = rotate(-hiddenLeft * width, -hiddenTop * height, el.rotation ?? 0);
  return { x: el.x + offset.x, y: el.y + offset.y, width, height };
}
