import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { Bounds } from '../../utils/coordinates';
import { useCropStore } from '../../stores/cropStore';
import { cropOriginForStationaryWindow } from '../../utils/photoFraming';
import { minImageScaleForRotation, clampWindowToRotatedImage } from '../../utils/contentRotation';
import { useLatest } from './useLatest';
import { useGestureSession } from '../../services/gestureSession';

type CropRect = Bounds;

interface UseCropZoomOptions {
  cropRect: CropRect;
  setCropRect: Dispatch<SetStateAction<CropRect>>;
  fullBounds: { width: number; height: number };
  // Session-space element position.
  element: { x: number; y: number };
  existingCropX: number;
  existingCropY: number;
  existingCropW: number;
  existingCropH: number;
  contentRotationLiveRef: MutableRefObject<number>;
  onElementScale: (crop: { cropX: number; cropY: number; cropWidth: number; cropHeight: number }) => void;
}

/** Latest-value refs shared by both zoom paths (option+scroll and the angle refit). */
export interface CropZoomLiveRefs {
  scaleCropRectRef: MutableRefObject<CropRect>;
  scaleCropWRef: MutableRefObject<number>;
  scaleCropHRef: MutableRefObject<number>;
  scaleFullBoundsRef: MutableRefObject<{ width: number; height: number }>;
  scaleElementRef: MutableRefObject<{ x: number; y: number }>;
  cropRectCanvasPosRef: MutableRefObject<{ x: number; y: number }>;
}

/** Option/Alt + scroll: zoom the image under a stationary crop box. */
export function useCropZoom({
  cropRect,
  setCropRect,
  fullBounds,
  element,
  existingCropX,
  existingCropY,
  existingCropW,
  existingCropH,
  contentRotationLiveRef,
  onElementScale,
}: UseCropZoomOptions): CropZoomLiveRefs {
  // Option/Alt + scroll wheel: scale the underlying image while keeping crop rect stationary
  // Use refs for values that change rapidly during scroll to avoid stale closures
  const scaleCropRectRef = useLatest(cropRect);
  const scaleCropWRef = useLatest(existingCropW);
  const scaleCropHRef = useLatest(existingCropH);
  const scaleFullBoundsRef = useLatest(fullBounds);
  const scaleElementRef = useLatest({ x: element.x, y: element.y });
  // Where the crop rect sits on the CANVAS right now. Both zoom paths
  // (option+scroll, angle refit) must leave this point exactly where it is:
  // the box is only ever moved by dragging it.
  const cropRectCanvasPosRef = useLatest({
    x: element.x - existingCropX * fullBounds.width + cropRect.x,
    y: element.y - existingCropY * fullBounds.height + cropRect.y,
  });

  const scaleHistoryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A burst of wheel steps is one gesture (one undo step); ⌘Z before it
  // settles abandons the whole burst.
  const zoomGesture = useGestureSession();
  const existingCropXRef = useLatest(existingCropX);
  const existingCropYRef = useLatest(existingCropY);
  useEffect(() => {
    const handleWheel = (e: WheelEvent) => {
      if (!e.altKey) return;
      if (e.metaKey || e.ctrlKey) return;

      e.preventDefault();
      e.stopPropagation();

      const currentCropRect = scaleCropRectRef.current;
      const currentFullBounds = scaleFullBoundsRef.current;
      const currentCropW = scaleCropWRef.current;
      const currentCropH = scaleCropHRef.current;

      // Scale factor from wheel delta (positive = zoom in = image gets bigger)
      const delta = -e.deltaY * 0.002;
      const scaleFactor = Math.max(0.5, Math.min(2, 1 + delta));

      const cropCenterX = currentCropRect.x + currentCropRect.width / 2;
      const cropCenterY = currentCropRect.y + currentCropRect.height / 2;

      // Min scale: fullBounds must be >= cropRect in both dimensions
      const minSX = currentCropRect.width / currentFullBounds.width;
      const minSY = currentCropRect.height / currentFullBounds.height;
      // Ensure crop rect stays within new fullBounds after scaling around center
      const minSXPos = currentCropRect.x > 0
        ? currentCropRect.width / (2 * currentCropRect.x + currentCropRect.width)
        : minSX;
      const rightSpace = currentFullBounds.width - currentCropRect.x - currentCropRect.width;
      const minSXRight = rightSpace > 0
        ? currentCropRect.width / (2 * rightSpace + currentCropRect.width)
        : minSX;
      const minSYPos = currentCropRect.y > 0
        ? currentCropRect.height / (2 * currentCropRect.y + currentCropRect.height)
        : minSY;
      const bottomSpace = currentFullBounds.height - currentCropRect.y - currentCropRect.height;
      const minSYBottom = bottomSpace > 0
        ? currentCropRect.height / (2 * bottomSpace + currentCropRect.height)
        : minSY;

      // With rotation there is no automatic cover inflation any more, so
      // THIS is the limit that stops the image shrinking away from the crop
      // rect: the window must still fit inside the rotated image. It is the
      // exact "shrink until the edges meet the box" boundary, and at 0° it
      // equals the plain width/height limits above. The positional terms
      // (minSXPos/…) only apply unrotated — when rotated, position is
      // handled by clamping the window instead, so including them would
      // stop the zoom-out early for no reason.
      const rotMin = contentRotationLiveRef.current
        ? minImageScaleForRotation(
            currentFullBounds.width,
            currentFullBounds.height,
            currentCropRect.width,
            currentCropRect.height,
            contentRotationLiveRef.current
          )
        : 0;
      // Rotated: rotMin is the WHOLE limit. minSX/minSY are the unrotated
      // fit terms — at 90° the window's extent along the image's horizontal
      // axis is its HEIGHT, not its width, so minSY over-constrains and
      // stops the zoom-out early (the "this is as small as it goes" bug).
      // rotMin already reduces to max(minSX, minSY) at 0°, so it subsumes
      // them at every angle.
      const minScale = contentRotationLiveRef.current
        ? rotMin
        : Math.max(minSX, minSY, minSXPos, minSXRight, minSYPos, minSYBottom);
      const clampedScale = Math.max(minScale, scaleFactor);

      if (Math.abs(clampedScale - 1) < 0.001) return;

      // New fullBounds
      const newFullBoundsW = currentFullBounds.width * clampedScale;
      const newFullBoundsH = currentFullBounds.height * clampedScale;

      // New cropRect position (size stays same, scales around crop center)
      const newCropRectX = clampedScale * cropCenterX - currentCropRect.width / 2;
      const newCropRectY = clampedScale * cropCenterY - currentCropRect.height / 2;

      // Clamp to new fullBounds (safety net). Rotated, the valid region is
      // the tilted quad — the axis-aligned form below would be nonsense
      // here, because once rotated the image is legitimately NARROWER than
      // the rect is wide (at 90° it only needs to be as wide as the rect is
      // tall), making `newFullBoundsW - width` negative and slamming the
      // rect to x=0 on every scroll step.
      const rotNow = contentRotationLiveRef.current;
      const newCropRect = rotNow
        ? clampWindowToRotatedImage(newFullBoundsW, newFullBoundsH, rotNow, {
            x: newCropRectX,
            y: newCropRectY,
            width: currentCropRect.width,
            height: currentCropRect.height,
          })
        : {
            x: Math.max(0, Math.min(newCropRectX, newFullBoundsW - currentCropRect.width)),
            y: Math.max(0, Math.min(newCropRectY, newFullBoundsH - currentCropRect.height)),
            width: currentCropRect.width,
            height: currentCropRect.height,
          };
      const clampedCropX = newCropRect.x;
      const clampedCropY = newCropRect.y;

      // New normalized element crop values. The origin is solved from the
      // box's canvas position so the box stays put and only the image moves
      // (including any shift the bounds clamp above needed).
      const newCropWidth = currentCropW / clampedScale;
      const newCropHeight = currentCropH / clampedScale;
      const { cropX: newCropXNorm, cropY: newCropYNorm } = cropOriginForStationaryWindow(
        scaleElementRef.current,
        cropRectCanvasPosRef.current,
        { x: clampedCropX, y: clampedCropY },
        { width: newFullBoundsW, height: newFullBoundsH }
      );

      if (!zoomGesture.isActive()) {
        const startEntry = {
          cropRect: currentCropRect,
          elementX: scaleElementRef.current.x,
          elementY: scaleElementRef.current.y,
          elementCropX: existingCropXRef.current,
          elementCropY: existingCropYRef.current,
          elementCropWidth: currentCropW,
          elementCropHeight: currentCropH,
          contentRotation: contentRotationLiveRef.current,
        };
        zoomGesture.begin('crop-zoom', () => {
          if (scaleHistoryTimerRef.current) clearTimeout(scaleHistoryTimerRef.current);
          scaleHistoryTimerRef.current = null;
          useCropStore.getState().restoreCropEntry(startEntry);
        });
      }

      // Update element crop values (element.x/y and width/height stay same)
      onElementScale({
        cropX: newCropXNorm,
        cropY: newCropYNorm,
        cropWidth: newCropWidth,
        cropHeight: newCropHeight,
      });

      // Update local crop rect
      setCropRect(newCropRect);

      // Debounced history push
      if (scaleHistoryTimerRef.current) clearTimeout(scaleHistoryTimerRef.current);
      const elPos = scaleElementRef.current;
      scaleHistoryTimerRef.current = setTimeout(() => {
        scaleHistoryTimerRef.current = null;
        if (!zoomGesture.end()) return;
        useCropStore.getState().pushCropHistory({
          cropRect: newCropRect,
          elementX: elPos.x,
          elementY: elPos.y,
          elementCropX: newCropXNorm,
          elementCropY: newCropYNorm,
          elementCropWidth: newCropWidth,
          elementCropHeight: newCropHeight,
          contentRotation: contentRotationLiveRef.current,
        });
      }, 150);
    };

    window.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      window.removeEventListener('wheel', handleWheel);
      if (scaleHistoryTimerRef.current) clearTimeout(scaleHistoryTimerRef.current);
      scaleHistoryTimerRef.current = null;
      // Crop mode closing mid-burst: the zoom is already applied, so just
      // release the gesture.
      zoomGesture.end();
    };
  }, [onElementScale, setCropRect, zoomGesture]);

  return {
    scaleCropRectRef,
    scaleCropWRef,
    scaleCropHRef,
    scaleFullBoundsRef,
    scaleElementRef,
    cropRectCanvasPosRef,
  };
}
