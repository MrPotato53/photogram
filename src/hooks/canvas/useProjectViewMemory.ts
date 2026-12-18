import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import { useSlideStore } from '../../stores/slideStore';
import { loadProjectView, saveProjectView } from '../../services/viewStorage';
import type { ProjectView } from '../../utils/viewMemory';

// A scroll or zoom burst is saved once it settles.
const VIEW_SAVE_DELAY_MS = 250;

/** The view `projectId` was left at, read once per editor mount. */
export function useRememberedView(projectId: string): ProjectView | null {
  const [view] = useState(() => loadProjectView(projectId));
  return view;
}

interface UseProjectViewMemoryOptions {
  projectId: string;
  remembered: ProjectView | null;
  scrollContainerRef: RefObject<HTMLDivElement>;
  /** Re-fits the viewport-sized Stage after a programmatic scroll. */
  viewportSyncRef: MutableRefObject<(() => void) | null>;
  zoomLevel: number;
  /** Rendered canvas height at 100% zoom; 0 until measured. */
  canvasHeight: number;
}

/**
 * Per-project "where I was": puts the scroll back once the canvas has its
 * size (zoom and slide are already restored by then), and saves zoom, scroll
 * and slide as they change. Scroll is kept in canvas-height units so a
 * different window size still lands on the same content.
 */
export function useProjectViewMemory({
  projectId,
  remembered,
  scrollContainerRef,
  viewportSyncRef,
  zoomLevel,
  canvasHeight,
}: UseProjectViewMemoryOptions): void {
  const isRestoredRef = useRef(false);
  const unitRef = useRef(0);
  unitRef.current = canvasHeight * zoomLevel;
  const zoomRef = useRef(zoomLevel);
  zoomRef.current = zoomLevel;
  // Latest view and a pending write. Kept in refs, not read from the DOM at
  // unmount: the scroll container may already be detached by then.
  const latestRef = useRef<ProjectView | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recordRef = useRef<() => void>(() => {});

  // Restore before paint so the canvas never shows at the wrong spot.
  useLayoutEffect(() => {
    if (isRestoredRef.current || canvasHeight <= 0) return;
    isRestoredRef.current = true;
    const container = scrollContainerRef.current;
    if (!remembered || !container) return;
    const unit = canvasHeight * zoomLevel;
    container.scrollLeft = remembered.scrollX * unit;
    container.scrollTop = remembered.scrollY * unit;
    viewportSyncRef.current?.();
  }, [canvasHeight, zoomLevel, remembered, scrollContainerRef, viewportSyncRef]);

  useEffect(() => {
    const flush = () => {
      if (timerRef.current === null) return;
      clearTimeout(timerRef.current);
      timerRef.current = null;
      if (latestRef.current) saveProjectView(projectId, latestRef.current);
    };

    const record = () => {
      const container = scrollContainerRef.current;
      const unit = unitRef.current;
      // A detached container means this canvas is on its way out (the next
      // project may already be setting its own slide): record nothing.
      if (!isRestoredRef.current || !container?.isConnected || unit <= 0) return;
      latestRef.current = {
        zoom: zoomRef.current,
        scrollX: container.scrollLeft / unit,
        scrollY: container.scrollTop / unit,
        slideIndex: useSlideStore.getState().currentSlideIndex,
      };
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(flush, VIEW_SAVE_DELAY_MS);
    };
    recordRef.current = record;

    const container = scrollContainerRef.current;
    container?.addEventListener('scroll', record, { passive: true });
    const unsubscribeSlides = useSlideStore.subscribe((state, prev) => {
      if (state.currentSlideIndex !== prev.currentSlideIndex) record();
    });
    window.addEventListener('pagehide', flush);
    return () => {
      container?.removeEventListener('scroll', record);
      unsubscribeSlides();
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [projectId, scrollContainerRef]);

  // Zoom anchoring usually scrolls too, but zooming with nothing to scroll
  // (canvas smaller than the window) fires no scroll event.
  useEffect(() => {
    recordRef.current();
  }, [zoomLevel]);
}
