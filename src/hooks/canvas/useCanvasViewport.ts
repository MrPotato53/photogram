import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type Konva from 'konva';
import {
  computeStageWindow,
  windowStillValid,
  type StageWindow,
  type VisibleRegion,
} from '../../utils/canvasViewport';

interface UseCanvasViewportOptions {
  /** The clipped, visible editing area. */
  viewportRef: RefObject<HTMLDivElement>;
  scrollContainerRef: RefObject<HTMLDivElement>;
  /** Full-size DOM layout box the virtual stage is positioned inside. */
  stageContainerRef: RefObject<HTMLDivElement>;
  stageRef: RefObject<Konva.Stage>;
  /** Virtual stage origin relative to stageContainer's border box. */
  originLeft: number;
  originTop: number;
  /** Full (old) Stage size at the current zoom. */
  virtualWidth: number;
  virtualHeight: number;
  /** Layer offset inside the virtual stage (the handle buffer). */
  stageOverflow: number;
}

/**
 * Keeps the Konva Stage sized to the visible window (plus overscan) and the
 * Layer shifted so content stays aligned with the full-size DOM layout.
 * Everything is applied imperatively — scrolling never re-renders React.
 *
 * Returns the current window (read during render so react-konva's
 * width/height/x/y props always agree with what was set imperatively) and
 * `sync`, which callers run after changing zoom or scroll by hand.
 */
export function useCanvasViewport({
  viewportRef,
  scrollContainerRef,
  stageContainerRef,
  stageRef,
  originLeft,
  originTop,
  virtualWidth,
  virtualHeight,
  stageOverflow,
}: UseCanvasViewportOptions) {
  const windowRef = useRef<StageWindow | null>(null);
  const appliedStageRef = useRef<Konva.Stage | null>(null);
  // Latest geometry for the scroll/resize listeners, which outlive renders.
  const geometryRef = useRef({ originLeft, originTop, virtualWidth, virtualHeight, stageOverflow });
  geometryRef.current = { originLeft, originTop, virtualWidth, virtualHeight, stageOverflow };

  const sync = useCallback(() => {
    const stage = stageRef.current;
    const viewport = viewportRef.current;
    const stageContainer = stageContainerRef.current;
    const layer = stage?.getLayers()[0];
    if (!stage || !viewport || !stageContainer || !layer) return;
    const g = geometryRef.current;
    if (g.virtualWidth <= 0 || g.virtualHeight <= 0) return;
    // A remounted Stage starts at its props, not at the last window.
    if (appliedStageRef.current !== stage) {
      appliedStageRef.current = stage;
      windowRef.current = null;
    }

    const viewRect = viewport.getBoundingClientRect();
    const boxRect = stageContainer.getBoundingClientRect();
    const visible: VisibleRegion = {
      x: viewRect.left - (boxRect.left + g.originLeft),
      y: viewRect.top - (boxRect.top + g.originTop),
      width: viewRect.width,
      height: viewRect.height,
    };
    if (windowStillValid(windowRef.current, visible, g.virtualWidth, g.virtualHeight)) return;

    const next = computeStageWindow(visible, g.virtualWidth, g.virtualHeight);
    const prev = windowRef.current;
    windowRef.current = next;

    const container = stage.container();
    container.style.left = `${g.originLeft + next.x}px`;
    container.style.top = `${g.originTop + next.y}px`;
    layer.position({ x: g.stageOverflow - next.x, y: g.stageOverflow - next.y });
    if (!prev || prev.width !== next.width || prev.height !== next.height) {
      // Resizing redraws every layer synchronously (Konva _resizeDOM).
      stage.size({ width: next.width, height: next.height });
    } else {
      // Synchronous so the moved canvas and its new pixels hit the same paint.
      layer.draw();
    }
  }, [stageRef, viewportRef, stageContainerRef]);

  // After every render: zoom, slide count and window size all change the
  // virtual stage. Cheap when nothing moved (two rect reads, early return).
  useLayoutEffect(() => {
    sync();
  });

  useEffect(() => {
    const scroller = scrollContainerRef.current;
    const viewport = viewportRef.current;
    if (!scroller || !viewport) return;
    scroller.addEventListener('scroll', sync, { passive: true });
    const observer = new ResizeObserver(sync);
    observer.observe(viewport);
    return () => {
      scroller.removeEventListener('scroll', sync);
      observer.disconnect();
    };
  }, [scrollContainerRef, viewportRef, sync]);

  return { windowRef, sync };
}
