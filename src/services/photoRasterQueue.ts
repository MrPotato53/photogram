/**
 * Registry of on-canvas photos plus a frame-budgeted queue that rebuilds
 * their caches at a new density.
 *
 * Konva's cache() is synchronous; rebuilding every photo in one go after a
 * zoom would freeze the canvas for a visible beat. Jobs run a few per frame
 * within a time budget, photos in view first, and nothing runs while a
 * gesture (drag, transform, crop drag, rotation) is in flight. Until a job
 * runs the photo keeps its current cache, so nothing ever blanks.
 */
import Konva from 'konva';
import { useGestureStore } from '../stores/gestureStore';
import type { PhotoRasterInfo } from '../utils/photoRaster';

export interface RasterTarget {
  /** Current cache density (null = uncached by choice, undefined = never built). */
  currentRatio(): number | null | undefined;
  /** Node whose on-screen bounds decide "in view"; null if not mounted. */
  node(): Konva.Node | null;
  /** Detail ceiling for the current image + crop; null if nothing to raster. */
  info(): PhotoRasterInfo | null;
  /** Rebuild at `ratio`; must re-check the node is still cacheable. */
  rebuild(ratio: number | null): void;
}

interface Job {
  ratio: number | null;
  inView: boolean;
}

/** Per-frame time budget for cache rebuilds (ms) — under half a 60Hz frame. */
const FRAME_BUDGET_MS = 6;

const registry = new Map<string, RasterTarget>();
const pending = new Map<string, Job>();
let frame: number | null = null;

export function registerRasterTarget(elementId: string, target: RasterTarget): () => void {
  registry.set(elementId, target);
  return () => {
    if (registry.get(elementId) === target) registry.delete(elementId);
    pending.delete(elementId);
  };
}

export function getRasterTargets(): ReadonlyMap<string, RasterTarget> {
  return registry;
}

/** Queue (or replace) a rebuild. A later request for the same photo wins. */
export function requestRaster(elementId: string, ratio: number | null, inView: boolean): void {
  pending.set(elementId, { ratio, inView });
  schedule();
}

/** Drop a queued rebuild (the photo is already where it should be). */
export function cancelRaster(elementId: string): void {
  pending.delete(elementId);
}

/** True while a drag, transform, crop drag or rotation is in flight. */
export function isCanvasInteracting(): boolean {
  return useGestureStore.getState().activeGesture !== null || Konva.DD.isDragging;
}

function intersectsStage(rect: { x: number; y: number; width: number; height: number }, stage: Konva.Stage): boolean {
  return rect.x < stage.width() && rect.y < stage.height() && rect.x + rect.width > 0 && rect.y + rect.height > 0;
}

/** Whether a registered photo currently overlaps the Stage window. */
export function isRasterTargetInView(elementId: string): boolean {
  const node = registry.get(elementId)?.node();
  const stage = node?.getStage();
  if (!node || !stage) return false;
  return intersectsStage(node.getClientRect(), stage);
}

function schedule(): void {
  if (frame === null && pending.size > 0) frame = requestAnimationFrame(run);
}

function run(): void {
  frame = null;
  if (isCanvasInteracting()) {
    schedule();
    return;
  }
  const start = performance.now();
  // In-view photos first; Map order keeps request order within each group.
  const order = [...pending.entries()].sort((a, b) => Number(b[1].inView) - Number(a[1].inView));
  for (const [id, job] of order) {
    if (performance.now() - start > FRAME_BUDGET_MS) break;
    pending.delete(id);
    registry.get(id)?.rebuild(job.ratio);
  }
  schedule();
}
