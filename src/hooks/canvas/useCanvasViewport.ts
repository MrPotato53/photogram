import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type Konva from 'konva';
import {
  computeStageWindow,
  windowStillValid,
  type StageBounds,
  type StageWindow,
  type VisibleRegion,
} from '../../utils/canvasViewport';

interface UseCanvasViewportOptions {
  /** The clipped, visible editing area. */
  viewportRef: RefObject<HTMLDivElement>;
  scrollContainerRef: RefObject<HTMLDivElement>;
  /**
   * The scroll content: sized by layout alone and clipping everything
   * inside it, so it sets the scroll extent and the Stage can never add to
   * it. The Stage may cover any of it.
   */
  scrollContentRef: RefObject<HTMLDivElement>;
  /** Positioned box the Stage is placed in (a child of scrollContent). */
  stageContainerRef: RefObject<HTMLDivElement>;
  stageRef: RefObject<Konva.Stage>;
  /** Canvas top-left (the virtual origin) inside stageContainer. */
  originLeft: number;
  originTop: number;
}

/**
 * The scroll content in virtual-stage coordinates (origin at the canvas
 * top-left). Read from layout offsets, never from scrollWidth/scrollHeight:
 * the content clips its children, so its box is independent of the Stage
 * and there is no Stage → scroll extent → Stage feedback loop.
 */
function scrollContentBounds(
  content: HTMLDivElement,
  stageContainer: HTMLDivElement,
  originLeft: number,
  originTop: number
): StageBounds {
  return {
    x: -(stageContainer.offsetLeft + originLeft),
    y: -(stageContainer.offsetTop + originTop),
    width: content.clientWidth,
    height: content.clientHeight,
  };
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
  scrollContentRef,
  stageContainerRef,
  stageRef,
  originLeft,
  originTop,
}: UseCanvasViewportOptions) {
  const windowRef = useRef<StageWindow | null>(null);
  const appliedStageRef = useRef<Konva.Stage | null>(null);
  // Latest geometry for the scroll/resize listeners, which outlive renders.
  const originRef = useRef({ originLeft, originTop });
  originRef.current = { originLeft, originTop };

  const sync = useCallback(() => {
    const stage = stageRef.current;
    const viewport = viewportRef.current;
    const content = scrollContentRef.current;
    const stageContainer = stageContainerRef.current;
    const layer = stage?.getLayers()[0];
    if (!stage || !viewport || !content || !stageContainer || !layer) return;
    const { originLeft: ox, originTop: oy } = originRef.current;
    const bounds = scrollContentBounds(content, stageContainer, ox, oy);
    if (bounds.width <= 0 || bounds.height <= 0) return;
    // A remounted Stage starts at its props, not at the last window.
    if (appliedStageRef.current !== stage) {
      appliedStageRef.current = stage;
      windowRef.current = null;
    }

    const viewRect = viewport.getBoundingClientRect();
    const boxRect = stageContainer.getBoundingClientRect();
    const visible: VisibleRegion = {
      x: viewRect.left - (boxRect.left + ox),
      y: viewRect.top - (boxRect.top + oy),
      width: viewRect.width,
      height: viewRect.height,
    };
    if (windowStillValid(windowRef.current, visible, bounds)) return;

    const next = computeStageWindow(visible, bounds);
    const prev = windowRef.current;
    windowRef.current = next;

    const container = stage.container();
    container.style.left = `${ox + next.x}px`;
    container.style.top = `${oy + next.y}px`;
    layer.position({ x: -next.x, y: -next.y });
    if (!prev || prev.width !== next.width || prev.height !== next.height) {
      // Resizing redraws every layer synchronously (Konva _resizeDOM).
      stage.size({ width: next.width, height: next.height });
    } else {
      // Synchronous so the moved canvas and its new pixels hit the same paint.
      layer.draw();
    }
  }, [stageRef, viewportRef, scrollContentRef, stageContainerRef]);

  // After every render: zoom, slide count and window size all change the
  // layout. Cheap when nothing moved (a few layout reads, early return).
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
