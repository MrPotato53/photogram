import { useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { AspectRatio, Element } from '../../types';
import { CANVAS_SIDE_MARGIN } from '../../constants/canvasLayout';
import { getSlideIndexFromCenter } from '../../utils/slideUtils';
import { getRotatedBounds } from '../../utils/coordinates';

export interface CanvasSize {
  width: number;
  height: number;
}

// Margin above the canvas. Reserved for the slide number tags
// ({CanvasSlideIndicators} renders at -20 from stageContainer top, so
// anything less than ~24 here would clip them at default zoom).
export const SLIDE_INDICATOR_GUTTER = 30;

interface CanvasSizeObserverOptions {
  containerRef: RefObject<HTMLDivElement>;
  aspectRatio: AspectRatio;
  setCanvasSize: Dispatch<SetStateAction<CanvasSize>>;
}

/**
 * Calculate canvas size based on container - maximize vertical space.
 * The state itself lives in CanvasArea (it is read by hooks declared before
 * this one); this hook only owns the measuring effect, so the effect keeps
 * its original place in CanvasArea's effect order.
 */
export function useCanvasSizeObserver({ containerRef, aspectRatio, setCanvasSize }: CanvasSizeObserverOptions): void {
  useEffect(() => {
    const updateCanvasSize = () => {
      if (!containerRef.current) return;

      // Floor of the real height: clientHeight rounds, so a fractional
      // viewport could leave the canvas a sub-pixel too tall to fit.
      const containerHeight = Math.floor(containerRef.current.getBoundingClientRect().height);

      const targetRatio = aspectRatio.width / aspectRatio.height;

      // Canvas fills the viewport vertically at default zoom, minus the
      // SLIDE_INDICATOR_GUTTER reserved at the top for the slide number
      // tags.
      const height = Math.max(200, containerHeight - SLIDE_INDICATOR_GUTTER);
      const width = height * targetRatio;

      // Only update if values actually changed — avoids expensive re-render
      // cascade when only container width changes (e.g. docked panel resize)
      setCanvasSize(prev =>
        prev.width === width && prev.height === height ? prev : { width, height }
      );
    };

    updateCanvasSize();

    const resizeObserver = new ResizeObserver(updateCanvasSize);
    if (containerRef.current) {
      resizeObserver.observe(containerRef.current);
    }

    return () => resizeObserver.disconnect();
  }, [aspectRatio]);
}

interface CanvasSlideScrollOptions {
  scrollContainerRef: RefObject<HTMLDivElement>;
  stageContainerRef: RefObject<HTMLDivElement>;
  canvasSize: CanvasSize;
  zoomLevel: number;
  scale: number;
  numSlides: number;
  currentSlideIndex: number;
  setCurrentSlide: (index: number) => void;
  slideWidth: number;
  focusRequestId: number;
  selectedElementId: string | null;
  elementMap: Map<string, Element>;
}

/**
 * Viewport scrolling driven by selection: bring the current slide into view
 * when it changes, and centre an element on an external focus request.
 * Both effects run in this order, as they did inline in CanvasArea.
 */
export function useCanvasSlideScroll({
  scrollContainerRef,
  stageContainerRef,
  canvasSize,
  zoomLevel,
  scale,
  numSlides,
  currentSlideIndex,
  setCurrentSlide,
  slideWidth,
  focusRequestId,
  selectedElementId,
  elementMap,
}: CanvasSlideScrollOptions): void {
  // Scroll to bring the current slide into view ONLY when the slide
  // selection changes. Previously this effect also depended on zoomLevel /
  // canvasSize.width, so every zoom click would "re-anchor" the viewport
  // on the current slide (snapping to slide 1 by default and stealing the
  // user's pan position). Zoom focal-point preservation lives in the zoom
  // hook itself.
  useEffect(() => {
    if (!scrollContainerRef.current || canvasSize.width <= 0) return;

    const container = scrollContainerRef.current;
    const slideScreenWidth = canvasSize.width * zoomLevel;
    const totalContentWidth = numSlides * slideScreenWidth + 2 * CANVAS_SIDE_MARGIN;
    const viewPadding = CANVAS_SIDE_MARGIN;

    if (totalContentWidth <= container.clientWidth) return;

    const slideLeftInContent = CANVAS_SIDE_MARGIN + currentSlideIndex * slideScreenWidth;
    const slideRightInContent = slideLeftInContent + slideScreenWidth;
    const visibleLeft = container.scrollLeft;
    const visibleRight = container.scrollLeft + container.clientWidth;
    const isOffLeft = slideLeftInContent < visibleLeft + viewPadding;
    const isOffRight = slideRightInContent > visibleRight - viewPadding;

    if (isOffLeft && !isOffRight) {
      container.scrollTo({ left: Math.max(0, slideLeftInContent - viewPadding), behavior: 'smooth' });
    } else if (isOffRight && !isOffLeft) {
      container.scrollTo({
        left: Math.max(0, slideRightInContent - container.clientWidth + viewPadding),
        behavior: 'smooth',
      });
    } else if (isOffLeft && isOffRight) {
      const slideCenterInContent = slideLeftInContent + slideScreenWidth / 2;
      container.scrollTo({
        left: Math.max(0, slideCenterInContent - container.clientWidth / 2),
        behavior: 'smooth',
      });
    }
    // Intentionally NOT depending on zoomLevel or canvasSize.width — see comment above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSlideIndex, numSlides]);

  // External focus request (e.g. layers panel double-click / drag start).
  // Switches to the element's slide and centers it in the viewport.
  useEffect(() => {
    if (focusRequestId === 0 || !selectedElementId) return;
    const element = elementMap.get(selectedElementId);
    if (!element) return;

    // The VISIBLE footprint: elements rotate about their top-left corner,
    // so x + width/2 is not where a rotated element appears (at 90° it sits
    // entirely left of x) and would pick the wrong slide and scroll target.
    const footprint = getRotatedBounds(element.x, element.y, element.width, element.height, element.rotation);
    const slideIndex = getSlideIndexFromCenter(footprint.x, footprint.width, slideWidth);
    if (slideIndex >= 0 && slideIndex < numSlides) {
      setCurrentSlide(slideIndex);
    }

    // Defer to rAF so the slide-switch effect's scroll (triggered by the
    // setCurrentSlide above) runs first. Our scroll then supersedes it and
    // centers the element specifically. Use the live stage rect to compute
    // the element's position in scroll-content coords (handles paddingTop
    // and flex centering offsets without hardcoded constants).
    requestAnimationFrame(() => {
      const container = scrollContainerRef.current;
      const stage = stageContainerRef.current;
      if (!container || !stage) return;
      const stageRect = stage.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      const stageLeftInScrollContent = (stageRect.left - containerRect.left) + container.scrollLeft;
      const stageTopInScrollContent = (stageRect.top - containerRect.top) + container.scrollTop;
      const elementCenterX = stageLeftInScrollContent + (footprint.x + footprint.width / 2) * scale * zoomLevel + CANVAS_SIDE_MARGIN;
      const elementCenterY = stageTopInScrollContent + (footprint.y + footprint.height / 2) * scale * zoomLevel;
      container.scrollTo({
        left: Math.max(0, elementCenterX - container.clientWidth / 2),
        top: Math.max(0, elementCenterY - container.clientHeight / 2),
        behavior: 'smooth',
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequestId]);
}
