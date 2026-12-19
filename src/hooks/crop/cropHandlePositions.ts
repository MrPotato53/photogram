import type { Bounds } from '../../utils/coordinates';

export type CropEdge = 'top' | 'bottom' | 'left' | 'right';
export type CropCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

/** Centre point of an edge handle on `rect` (crop-rect space). */
export function getHandlePosition(edge: CropEdge, rect: Bounds): { x: number; y: number } {
  switch (edge) {
    case 'left':
      return { x: rect.x, y: rect.y + rect.height / 2 };
    case 'right':
      return { x: rect.x + rect.width, y: rect.y + rect.height / 2 };
    case 'top':
      return { x: rect.x + rect.width / 2, y: rect.y };
    case 'bottom':
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height };
  }
}

/** Corner point of `rect` (crop-rect space). */
export function getCornerPosition(corner: CropCorner, rect: Bounds): { x: number; y: number } {
  switch (corner) {
    case 'top-left':
      return { x: rect.x, y: rect.y };
    case 'top-right':
      return { x: rect.x + rect.width, y: rect.y };
    case 'bottom-left':
      return { x: rect.x, y: rect.y + rect.height };
    case 'bottom-right':
      return { x: rect.x + rect.width, y: rect.y + rect.height };
  }
}
