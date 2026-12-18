/**
 * Turn a Konva node's post-Transformer state back into element geometry.
 *
 * Konva's Transformer rewrites a node's attributes by DECOMPOSING its matrix,
 * and decomposition always yields a positive scaleX. A horizontally flipped
 * photo (scaleX −1) therefore comes back from any rotate or resize as
 * scaleX +1, scaleY −1, rotation +180° — the same picture, described
 * differently. Reading `width * scaleY` from that gave a negative height,
 * which the 20px minimum turned into a squashed photo whose stored frame no
 * longer matched what was drawn (wrong drag limits, broken undo steps).
 *
 * Reading the frame's corners from the full matrix is independent of how
 * Konva chose to describe it.
 */

/** Konva `Transform.getMatrix()`: [a, b, c, d, e, f], local → parent. */
export type Matrix = readonly [number, number, number, number, number, number];

export interface FrameGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Degrees, 0–360. */
  rotation: number;
}

function apply(m: Matrix, x: number, y: number): { x: number; y: number } {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

/**
 * Element frame (top-left anchor, size, rotation) from the node's matrix.
 *
 * `localWidth/Height` are the node's own width/height. `flipX/Y` say whether
 * the node draws the element mirrored through its scale (flat photos do; the
 * proxy rect of a straightened photo and placeholder groups don't) — for a
 * mirrored node the frame's top-left is the local point on the far edge.
 */
export function frameFromNodeMatrix(
  m: Matrix,
  localWidth: number,
  localHeight: number,
  flipX: boolean,
  flipY: boolean,
  minSize: number
): FrameGeometry {
  const left = flipX ? localWidth : 0;
  const right = flipX ? 0 : localWidth;
  const top = flipY ? localHeight : 0;
  const bottom = flipY ? 0 : localHeight;
  const p0 = apply(m, left, top);
  const p1 = apply(m, right, top);
  const p3 = apply(m, left, bottom);
  const width = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  const height = Math.hypot(p3.x - p0.x, p3.y - p0.y);
  const degrees = (Math.atan2(p1.y - p0.y, p1.x - p0.x) * 180) / Math.PI;
  return {
    x: p0.x,
    y: p0.y,
    width: Math.max(minSize, width),
    height: Math.max(minSize, height),
    rotation: ((degrees % 360) + 360) % 360,
  };
}

/** Node attributes that draw `frame` the way the renderer would (see planPhotoDraw). */
export function canonicalNodeAttrs(frame: FrameGeometry, flipX: boolean, flipY: boolean) {
  return {
    ...frame,
    scaleX: flipX ? -1 : 1,
    scaleY: flipY ? -1 : 1,
    offsetX: flipX ? frame.width : 0,
    offsetY: flipY ? frame.height : 0,
    skewX: 0,
    skewY: 0,
  };
}
