/**
 * Detects a slide render that drew nothing.
 *
 * Every slide paints an opaque background, so a fully transparent canvas
 * means the draw failed (e.g. WebKit couldn't allocate its backing memory),
 * not that the slide is empty.
 */

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Points sampled, as fractions of the canvas. */
const BLANK_PROBES: ReadonlyArray<readonly [number, number]> = [
  [0.02, 0.02],
  [0.98, 0.02],
  [0.5, 0.5],
  [0.02, 0.98],
  [0.98, 0.98],
];

export const BLANK_RENDER_MESSAGE =
  'rendered blank — the app ran out of graphics memory. ' +
  'Try a smaller export size, or close other projects and export again.';

export function isBlankContext(ctx: Context2D | null, width: number, height: number): boolean {
  if (!ctx || width === 0 || height === 0) return true;
  return BLANK_PROBES.every(([fx, fy]) => {
    const x = Math.min(width - 1, Math.floor(width * fx));
    const y = Math.min(height - 1, Math.floor(height * fy));
    return ctx.getImageData(x, y, 1, 1).data[3] === 0;
  });
}

export function isBlankCanvas(canvas: HTMLCanvasElement): boolean {
  return isBlankContext(canvas.getContext('2d'), canvas.width, canvas.height);
}

/** Thrown when a rendered slide turns out blank. */
export class BlankRenderError extends Error {
  constructor() {
    super(BLANK_RENDER_MESSAGE);
  }
}
