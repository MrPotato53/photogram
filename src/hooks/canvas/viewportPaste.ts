import { CANVAS_SIDE_MARGIN } from '../../constants/canvasLayout';

interface ViewportPasteCenterArgs {
  container: HTMLDivElement;
  stageContainer: HTMLDivElement;
  scale: number;
  zoomLevel: number;
  designSize: { width: number; height: number };
  slideCount: number;
}

/**
 * Keyboard-paste target: the viewport centre in design coordinates, clamped
 * to the stage and then to the slide it falls on.
 */
export function getViewportPasteCenter({
  container,
  stageContainer,
  scale,
  zoomLevel,
  designSize,
  slideCount,
}: ViewportPasteCenterArgs): { centerX: number; centerY: number } {
  // Get viewport dimensions
  const viewportWidth = container.clientWidth;
  const viewportHeight = container.clientHeight;

  // Get stage container position and dimensions
  const stageRect = stageContainer.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();

  // Calculate center of viewport in container coordinates
  const viewportCenterX = viewportWidth / 2;
  const viewportCenterY = viewportHeight / 2;

  // Calculate where viewport center intersects with stage
  // Stage position relative to container viewport
  const stageLeftInViewport = stageRect.left - containerRect.left;
  const stageTopInViewport = stageRect.top - containerRect.top;
  const stageRightInViewport = stageLeftInViewport + stageRect.width;
  const stageBottomInViewport = stageTopInViewport + stageRect.height;

  // Clamp viewport center to stage bounds (in viewport coordinates)
  const clampedViewportX = Math.max(stageLeftInViewport, Math.min(stageRightInViewport, viewportCenterX));
  const clampedViewportY = Math.max(stageTopInViewport, Math.min(stageBottomInViewport, viewportCenterY));

  // Convert to stage coordinates (relative to stage container)
  const stageLocalX = clampedViewportX - stageLeftInViewport;
  const stageLocalY = clampedViewportY - stageTopInViewport;

  // Convert to design coordinates
  const designX = (stageLocalX - CANVAS_SIDE_MARGIN) / (scale * zoomLevel);
  const designY = stageLocalY / (scale * zoomLevel);

  // Determine which slide this position is in
  const slideWidth = designSize.width;
  const targetSlideIndex = Math.floor(designX / slideWidth);
  const clampedSlideIndex = Math.max(0, Math.min(slideCount - 1, targetSlideIndex));

  // Clamp to the detected slide bounds
  const slideLeft = clampedSlideIndex * slideWidth;
  const slideRight = (clampedSlideIndex + 1) * slideWidth;
  const clampedX = Math.max(slideLeft, Math.min(slideRight, designX));
  const clampedY = Math.max(0, Math.min(designSize.height, designY));

  return { centerX: clampedX, centerY: clampedY };
}
