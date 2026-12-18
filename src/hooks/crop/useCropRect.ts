import { useState, useEffect, useRef } from 'react';
import { useCropStore } from '../../stores/cropStore';
import {
  minImageScaleForRotation,
  clampWindowToRotatedImage,
} from '../../utils/contentRotation';
import { applyCropAspect, type AspectSession } from '../../utils/cropAspect';

interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface UseCropRectOptions {
  fullBounds: { width: number; height: number };
  existingCropX: number;
  existingCropY: number;
  existingCropW: number;
  existingCropH: number;
  aspectRatio: number | null;
  resetKey?: number;
  // Current element position — pushed into crop history entries so undo
  // can restore both the rect and the underlying element position.
  elementX: number;
  elementY: number;
  // Current element crop values — needed for undo/redo of in-crop scaling
  elementCropX: number;
  elementCropY: number;
  elementCropWidth: number;
  elementCropHeight: number;
  // Live Straighten value — captured into history entries so undo/redo
  // restores rotation alongside the rect.
  contentRotation: number;
}

/**
 * Hook for managing crop rectangle state, aspect ratio, and clamping
 */
export function useCropRect({
  fullBounds,
  existingCropX,
  existingCropY,
  existingCropW,
  existingCropH,
  aspectRatio,
  resetKey,
  elementX,
  elementY,
  elementCropX,
  elementCropY,
  elementCropWidth,
  elementCropHeight,
  contentRotation,
}: UseCropRectOptions) {
  // Track previous aspect ratio to detect swaps
  const prevAspectRatio = useRef<number | null>(null);
  // The box ratios are fitted inside. Survives ratio changes (including a
  // stop at Free) and is replaced once the user edits the framing by hand.
  const aspectSessionRef = useRef<AspectSession | null>(null);
  // Tracks whether the aspect-ratio effect has already run once; used to
  // distinguish the initial mount sync from genuine user ratio changes so
  // history only captures the latter.
  const aspectRatioMountedRef = useRef(false);

  // The crop rectangle in PIXELS relative to the FULL bounds
  const [cropRect, setCropRect] = useState<CropRect>(() => ({
    x: existingCropX * fullBounds.width,
    y: existingCropY * fullBounds.height,
    width: existingCropW * fullBounds.width,
    height: existingCropH * fullBounds.height,
  }));

  // Live refs to current element state so effect-driven pushes
  // (reset/aspect-ratio) include it without adding extra deps.
  const elementPosRef = useRef({ x: elementX, y: elementY });
  elementPosRef.current = { x: elementX, y: elementY };
  const elementCropRef = useRef({ cropX: elementCropX, cropY: elementCropY, cropWidth: elementCropWidth, cropHeight: elementCropHeight });
  elementCropRef.current = { cropX: elementCropX, cropY: elementCropY, cropWidth: elementCropWidth, cropHeight: elementCropHeight };
  const contentRotationRef = useRef(contentRotation);
  contentRotationRef.current = contentRotation;

  // Reset crop rect to full bounds when resetKey changes
  const prevResetKeyRef = useRef(resetKey);
  useEffect(() => {
    if (resetKey !== undefined && resetKey !== prevResetKeyRef.current) {
      const resetRect = {
        x: 0,
        y: 0,
        width: fullBounds.width,
        height: fullBounds.height,
      };
      setCropRect(resetRect);
      useCropStore.getState().pushCropHistory({
        cropRect: resetRect,
        elementX: elementPosRef.current.x,
        elementY: elementPosRef.current.y,
        elementCropX: elementCropRef.current.cropX,
        elementCropY: elementCropRef.current.cropY,
        elementCropWidth: elementCropRef.current.cropWidth,
        elementCropHeight: elementCropRef.current.cropHeight,
        contentRotation: contentRotationRef.current,
      });
    }
    prevResetKeyRef.current = resetKey;
  }, [resetKey, fullBounds.width, fullBounds.height]);

  // Access current cropRect without it being a dependency (avoids infinite loop
  // where handle drags trigger this effect which overrides the drag position)
  const cropRectRef = useRef(cropRect);
  cropRectRef.current = cropRect;

  // Apply aspect ratio ONLY when the ratio value itself changes
  useEffect(() => {
    const isInitialMount = !aspectRatioMountedRef.current;
    aspectRatioMountedRef.current = true;

    if (aspectRatio === null) {
      prevAspectRatio.current = null;
      return;
    }

    // Skip if aspect ratio hasn't actually changed
    if (prevAspectRatio.current !== null && Math.abs(aspectRatio - prevAspectRatio.current) < 0.0001) {
      return;
    }

    const session = applyCropAspect(
      aspectSessionRef.current,
      {
        rect: cropRectRef.current,
        bounds: { width: fullBounds.width, height: fullBounds.height },
        rotation: contentRotationRef.current,
      },
      aspectRatio,
      prevAspectRatio.current
    );
    aspectSessionRef.current = session;
    const adjustedRect = session.applied.rect;
    setCropRect(adjustedRect);
    // Only push aspect-ratio-triggered changes to history when it's an actual
    // user-initiated ratio change, not the initial mount sync.
    if (!isInitialMount) {
      useCropStore.getState().pushCropHistory({
        cropRect: adjustedRect,
        elementX: elementPosRef.current.x,
        elementY: elementPosRef.current.y,
        elementCropX: elementCropRef.current.cropX,
        elementCropY: elementCropRef.current.cropY,
        elementCropWidth: elementCropRef.current.cropWidth,
        elementCropHeight: elementCropRef.current.cropHeight,
        contentRotation: contentRotationRef.current,
      });
    }
    prevAspectRatio.current = aspectRatio;
  }, [aspectRatio, fullBounds.width, fullBounds.height]);

  // Initialize history with the settled initial rect (deferred so any mount-time
  // aspect-ratio adjustment has already applied).
  useEffect(() => {
    const t = setTimeout(() => {
      useCropStore.getState().initCropHistory({
        cropRect: cropRectRef.current,
        elementX: elementPosRef.current.x,
        elementY: elementPosRef.current.y,
        elementCropX: elementCropRef.current.cropX,
        elementCropY: elementCropRef.current.cropY,
        elementCropWidth: elementCropRef.current.cropWidth,
        elementCropHeight: elementCropRef.current.cropHeight,
        contentRotation: contentRotationRef.current,
      });
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Subscribe to restore signal from the store (undo/redo). Only the rect
  // portion is handled here — element-position restore is handled by the
  // CropOverlay which has access to the element-drag callback.
  const restoreVersion = useCropStore((s) => s.restoreVersion);
  const didMountRef = useRef(false);
  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    const target = useCropStore.getState().restoreTarget;
    if (!target) return;
    setCropRect({ ...target.cropRect });
  }, [restoreVersion]);

  // Keep the crop rect inside the image. Unrotated that is a plain
  // axis-aligned clamp; rotated, the image is a tilted quad, so the rect
  // has to be clamped against THAT — otherwise the box could be dragged
  // out over the blank corners the rotation opened up.
  const clampCropRect = (rect: CropRect): CropRect => {
    const minSize = 20;

    if (contentRotation) {
      // Deliberately NOT clamped against fullBounds.width/height: those are
      // the image's UNROTATED extents, and once rotated the image is
      // legitimately smaller than the rect along an axis (at 90° it only
      // needs to be as wide as the rect is tall). Clamping each axis against
      // them independently squashed the rect and changed its aspect ratio.
      // The only real size limit when rotated is the rotated fit, and it is
      // applied as ONE uniform factor so the aspect is preserved exactly.
      let width = rect.width;
      let height = rect.height;

      const needed = minImageScaleForRotation(
        fullBounds.width,
        fullBounds.height,
        width,
        height,
        contentRotation
      );
      let factor = needed > 1 ? 1 / needed : 1;
      // Honour the minimum size the same way — uniformly, never per-axis.
      factor = Math.max(factor, minSize / width, minSize / height);
      width *= factor;
      height *= factor;

      return clampWindowToRotatedImage(fullBounds.width, fullBounds.height, contentRotation, {
        x: rect.x,
        y: rect.y,
        width,
        height,
      });
    }

    const width = Math.max(minSize, Math.min(rect.width, fullBounds.width));
    const height = Math.max(minSize, Math.min(rect.height, fullBounds.height));
    const x = Math.max(0, Math.min(rect.x, fullBounds.width - width));
    const y = Math.max(0, Math.min(rect.y, fullBounds.height - height));
    return { x, y, width, height };
  };

  // Confirm crop: convert selection to source-normalized coordinates
  const confirmCrop = (onConfirm: (crop: {
    cropX: number;
    cropY: number;
    cropWidth: number;
    cropHeight: number;
    newWidth: number;
    newHeight: number;
  }) => void) => {
    const newCropX = cropRect.x / fullBounds.width;
    const newCropY = cropRect.y / fullBounds.height;
    const newCropW = cropRect.width / fullBounds.width;
    const newCropH = cropRect.height / fullBounds.height;

    onConfirm({
      cropX: newCropX,
      cropY: newCropY,
      cropWidth: newCropW,
      cropHeight: newCropH,
      newWidth: cropRect.width,
      newHeight: cropRect.height,
    });
  };

  return {
    cropRect,
    setCropRect,
    clampCropRect,
    confirmCrop,
  };
}

