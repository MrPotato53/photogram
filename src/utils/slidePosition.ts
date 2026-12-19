import type { Element } from '../types';
import { getRotatedBounds } from './coordinates';
import { getSlideIndexFromCenter } from './slideUtils';

/**
 * Slide-relative positions.
 *
 * Elements live on one global strip (x = 1200 on 1080-wide slides is 120px
 * into slide 2), but people think in "distance from this slide's left
 * edge". These helpers translate between the two; y needs no translation
 * because the slides sit in a single row.
 */

type Placement = Pick<Element, 'x' | 'y' | 'width' | 'height' | 'rotation'>;

/**
 * The slide an element belongs to: the one under its VISIBLE centre
 * (elements rotate about their top-left anchor, so x + width/2 is not where
 * a rotated element appears), clamped to the existing slides so elements
 * hanging off either end of the strip still have a home.
 */
export function getHomeSlideIndex(element: Placement, slideWidth: number, numSlides: number): number {
  const b = getRotatedBounds(element.x, element.y, element.width, element.height, element.rotation);
  const idx = getSlideIndexFromCenter(b.x, b.width, slideWidth);
  return Math.max(0, Math.min(Math.max(numSlides, 1) - 1, idx));
}

/** Global x → x relative to slide `slideIndex`'s left edge. */
export function toSlideLocalX(globalX: number, slideIndex: number, slideWidth: number): number {
  return globalX - slideIndex * slideWidth;
}

/** x relative to slide `slideIndex`'s left edge → global x. */
export function toGlobalX(localX: number, slideIndex: number, slideWidth: number): number {
  return localX + slideIndex * slideWidth;
}
