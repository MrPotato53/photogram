import { useState, useEffect, useRef, useCallback } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import { flushSync } from 'react-dom';
import { CANVAS_ZOOM_LIMITS } from '../../constants/zoomLimits';

const MIN_ZOOM = CANVAS_ZOOM_LIMITS.min;
// The Konva Stage is viewport-sized (useCanvasViewport), so redraw cost no
// longer grows with zoom and the old 150% performance cap is gone.
const MAX_ZOOM = CANVAS_ZOOM_LIMITS.max;
const ZOOM_STEP = 0.1;
// Button / keyboard steps widen above this so 100%→400% isn't 30 presses.
const COARSE_ZOOM_THRESHOLD = 1.5;
const COARSE_ZOOM_STEP = 0.25;
// Wheel zoom is multiplicative (same feel at 50% and 400%); at 100% one
// unit of deltaY is ~0.2%, matching the previous additive 0.002.
const WHEEL_ZOOM_SENSITIVITY = 0.002;
// stageContainer paddingLeft — canvas content starts this far in.
const CONTENT_INSET_LEFT = 24;

interface UseCanvasZoomOptions {
  scrollContainerRef: RefObject<HTMLDivElement>;
  stageContainerRef: RefObject<HTMLDivElement>;
  /** Re-fits the viewport-sized Stage after a programmatic scroll. */
  viewportSyncRef: MutableRefObject<(() => void) | null>;
  /** Zoom to open at (the project's remembered view); 100% if absent. */
  initialZoom?: number;
}

function clampZoom(z: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
}

/**
 * Canvas zoom: buttons, keyboard and Cmd/Ctrl+wheel, always anchored on a
 * screen point (the cursor, or the viewport centre) so that point stays put.
 *
 * Each zoom is rendered with flushSync and the anchoring scroll applied
 * immediately after, in the same frame — the old "render, then fix scroll
 * next frame" painted one frame at the wrong position (visible jitter).
 * Wheel events are coalesced to at most one render per animation frame.
 */
export function useCanvasZoom({
  scrollContainerRef,
  stageContainerRef,
  viewportSyncRef,
  initialZoom = 1,
}: UseCanvasZoomOptions) {
  const [zoomLevel, setZoomLevel] = useState(() => clampZoom(initialZoom));
  // Zoom the DOM is currently rendered at (anchor maths must use this).
  const renderedZoomRef = useRef(zoomLevel);
  renderedZoomRef.current = zoomLevel;
  // Wheel accumulation: target zoom and anchor, applied once per frame.
  const pendingRef = useRef<{ target: number; clientX: number; clientY: number } | null>(null);
  const frameRef = useRef<number | null>(null);

  /** Render `next` and scroll so the canvas point under (clientX, clientY) stays there. */
  const applyZoomAt = useCallback((next: number, clientX: number, clientY: number) => {
    const from = renderedZoomRef.current;
    const target = clampZoom(next);
    if (target === from) return;
    const stage = stageContainerRef.current;
    if (!stage) {
      setZoomLevel(target);
      return;
    }
    const before = stage.getBoundingClientRect();
    const canvasX = (clientX - before.left - CONTENT_INSET_LEFT) / from;
    const canvasY = (clientY - before.top) / from;

    flushSync(() => setZoomLevel(target));

    const scroll = scrollContainerRef.current;
    const after = stageContainerRef.current?.getBoundingClientRect();
    if (scroll && after) {
      const desiredLeft = clientX - CONTENT_INSET_LEFT - canvasX * target;
      const desiredTop = clientY - canvasY * target;
      scroll.scrollLeft += after.left - desiredLeft;
      scroll.scrollTop += after.top - desiredTop;
    }
    // The scroll event would only arrive next frame; re-fit the Stage now.
    viewportSyncRef.current?.();
  }, [scrollContainerRef, stageContainerRef, viewportSyncRef]);

  // Cmd/Ctrl + wheel, anchored on the cursor.
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    const flush = () => {
      frameRef.current = null;
      const pending = pendingRef.current;
      pendingRef.current = null;
      if (pending) applyZoomAt(pending.target, pending.clientX, pending.clientY);
    };

    const handleWheel = (e: WheelEvent) => {
      if (!e.metaKey && !e.ctrlKey) return;
      e.preventDefault();
      // Accumulate on the pending target so fast trackpad bursts between
      // frames all count, not just the last event.
      const base = pendingRef.current?.target ?? renderedZoomRef.current;
      const target = clampZoom(base * Math.exp(-e.deltaY * WHEEL_ZOOM_SENSITIVITY));
      pendingRef.current = { target, clientX: e.clientX, clientY: e.clientY };
      if (frameRef.current === null) frameRef.current = requestAnimationFrame(flush);
    };

    container.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      container.removeEventListener('wheel', handleWheel);
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
      pendingRef.current = null;
    };
  }, [scrollContainerRef, applyZoomAt]);

  // Buttons / keyboard, anchored on the viewport centre so the view doesn't
  // drift toward the canvas origin ("keeps snapping to slide 1").
  const zoomAroundCenter = useCallback((next: number) => {
    const scroll = scrollContainerRef.current;
    if (!scroll) {
      setZoomLevel(clampZoom(next));
      return;
    }
    const rect = scroll.getBoundingClientRect();
    applyZoomAt(next, rect.left + scroll.clientWidth / 2, rect.top + scroll.clientHeight / 2);
  }, [scrollContainerRef, applyZoomAt]);

  const zoomIn = () => {
    const z = renderedZoomRef.current;
    zoomAroundCenter(z + (z >= COARSE_ZOOM_THRESHOLD ? COARSE_ZOOM_STEP : ZOOM_STEP));
  };
  const zoomOut = () => {
    const z = renderedZoomRef.current;
    zoomAroundCenter(z - (z > COARSE_ZOOM_THRESHOLD ? COARSE_ZOOM_STEP : ZOOM_STEP));
  };
  const resetZoom = () => zoomAroundCenter(1);

  return {
    zoomLevel,
    setZoomLevel,
    zoomIn,
    zoomOut,
    resetZoom,
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    zoomStep: ZOOM_STEP,
  };
}
