import type Konva from 'konva';
import type { Element, ElementBorder } from '../types';

/**
 * Photo borders: a solid rectangle drawn BEHIND the photo and extending
 * `width` design pixels past every edge. The photo keeps its own size and
 * position, so crop, snapping and the transform handles are unaffected.
 *
 * Every renderer (canvas, slide strip, export/thumbnail) draws the border
 * from `getBorderRect`, so they cannot disagree about where it is.
 */

export const DEFAULT_BORDER: ElementBorder = { width: 20, color: '#ffffff' };
export const MIN_BORDER_WIDTH = 1;
export const MAX_BORDER_WIDTH = 300;

export function clampBorderWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_BORDER.width;
  return Math.min(MAX_BORDER_WIDTH, Math.max(MIN_BORDER_WIDTH, Math.round(width)));
}

/** Geometry a border is drawn around: an element or a template element. */
export type BorderedShape = Pick<Element, 'x' | 'y' | 'width' | 'height' | 'rotation' | 'border'>;

/** The element's border, or null when it has none worth drawing. */
export function getBorder(element: BorderedShape): ElementBorder | null {
  const border = element.border;
  return border && border.width > 0 ? border : null;
}

export interface BorderRect {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
  fill: string;
}

/**
 * Konva Rect props for the border. Elements rotate about their top-left
 * corner (x, y), so the rect shares that origin and is pulled out by the
 * border width through its offset.
 *
 * `flipScaleX/Y` mirror the node the rect follows on the canvas: a flipped
 * photo's node has scale −1, and the follower copies that scale, so the
 * offset must be measured from the opposite edge to land in the same place.
 */
export function getBorderRect(
  element: BorderedShape,
  border: ElementBorder,
  flipScaleX: 1 | -1 = 1,
  flipScaleY: 1 | -1 = 1
): BorderRect {
  const b = border.width;
  return {
    x: element.x,
    y: element.y,
    width: element.width + 2 * b,
    height: element.height + 2 * b,
    rotation: element.rotation,
    scaleX: flipScaleX,
    scaleY: flipScaleY,
    offsetX: flipScaleX === -1 ? element.width + b : b,
    offsetY: flipScaleY === -1 ? element.height + b : b,
    fill: border.color,
  };
}

/** `getBorderRect` for a preview drawn at `scale` × design size (template cards). */
export function getScaledBorderRect(element: BorderedShape, scale: number): BorderRect | null {
  const border = getBorder(element);
  if (!border) return null;
  return getBorderRect(
    {
      x: element.x * scale,
      y: element.y * scale,
      width: element.width * scale,
      height: element.height * scale,
      rotation: element.rotation,
    },
    { width: border.width * scale, color: border.color }
  );
}

/**
 * Hit area covering photo + border, in the shape's local space, so clicking
 * or dragging the border acts on the photo. The shape's client rect (used by
 * the transform handles) is unchanged.
 */
export function makeBorderedHitFunc(borderWidth: number) {
  return (context: Konva.Context, shape: Konva.Shape) => {
    context.beginPath();
    context.rect(-borderWidth, -borderWidth, shape.width() + 2 * borderWidth, shape.height() + 2 * borderWidth);
    context.closePath();
    context.fillStrokeShape(shape);
  };
}
