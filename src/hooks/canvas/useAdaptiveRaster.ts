import { useCallback, useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type Konva from 'konva';
import {
  shouldRerasterize,
  targetRasterRatio,
  type RasterPolicy,
} from '../../utils/photoRaster';
import { cancelRaster, getRasterTargets, requestRaster } from '../../services/photoRasterQueue';

/** Quiet time after zoom/scroll before photo densities are re-evaluated. */
const SETTLE_MS = 200;

interface UseAdaptiveRasterOptions {
  stageRef: RefObject<Konva.Stage>;
  scrollContainerRef: RefObject<HTMLDivElement>;
  /** Live policy (setting, zoom, scale, DPR), refreshed every render. */
  policyRef: RefObject<RasterPolicy>;
  zoomLevel: number;
  scale: number;
  settingKey: string;
}

function intersects(a: { x: number; y: number; width: number; height: number }, w: number, h: number): boolean {
  return a.x < w && a.y < h && a.x + a.width > 0 && a.y + a.height > 0;
}

/**
 * Keeps each photo's cache density matched to the current zoom, without
 * touching React: once zoom/scroll has been quiet for SETTLE_MS, every
 * registered photo is compared with its target and off-target ones are
 * queued (in view first). Photos outside the Stage window are held at the
 * ≤100%-zoom density so high-res memory scales with the screen, not with
 * the number of photos in the project.
 */
export function useAdaptiveRaster({
  stageRef,
  scrollContainerRef,
  policyRef,
  zoomLevel,
  scale,
  settingKey,
}: UseAdaptiveRasterOptions): void {
  const timerRef = useRef<number | null>(null);

  const refresh = useCallback(() => {
    const stage = stageRef.current;
    const policy = policyRef.current;
    if (!stage || !policy) return;
    const w = stage.width();
    const h = stage.height();
    for (const [id, target] of getRasterTargets()) {
      const node = target.node();
      const info = target.info();
      if (!node || !info) continue;
      const inView = intersects(node.getClientRect(), w, h);
      const zoom = inView ? policy.zoom : Math.min(policy.zoom, 1);
      const ratio = targetRasterRatio(policy, info, zoom);
      if (shouldRerasterize(target.currentRatio(), ratio)) {
        requestRaster(id, ratio, inView);
      } else {
        cancelRaster(id);
      }
    }
  }, [stageRef, policyRef]);

  const refreshSoon = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      refresh();
    }, SETTLE_MS);
  }, [refresh]);

  // Zoom and window size: wait for the gesture to settle.
  useEffect(() => {
    refreshSoon();
  }, [zoomLevel, scale, refreshSoon]);

  // A setting change is a deliberate one-off: apply right away.
  useEffect(() => {
    refresh();
  }, [settingKey, refresh]);

  // Scrolling brings new photos into view.
  useEffect(() => {
    const scroller = scrollContainerRef.current;
    if (!scroller) return;
    scroller.addEventListener('scroll', refreshSoon, { passive: true });
    return () => scroller.removeEventListener('scroll', refreshSoon);
  }, [scrollContainerRef, refreshSoon]);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);
}
