import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import { Group, Rect } from 'react-konva';
import type Konva from 'konva';
import type { Element } from '../../types';
import type { SnapSettings } from '../../stores/snapStore';
import { useCropStore } from '../../stores/cropStore';
import { useCropRect } from '../../hooks/crop/useCropRect';
import { useCropSnapping } from '../../hooks/crop/useCropSnapping';
import { useCropEdgeHandles } from '../../hooks/crop/useCropEdgeHandles';
import { findTransformSnap } from '../../utils/snapping';
import type { Bounds } from '../../utils/coordinates';
import {
  commitCropSession,
  cropOriginForStationaryWindow,
  cropSessionToCanvas,
  getCropWindow,
  toCropSessionElement,
  toDisplayCrop,
  type CropSessionCommit,
} from '../../utils/photoFraming';
import { planCropModeImage } from '../../utils/konvaPhotoProps';
import {
  contentRenderScale,
  contentPivotDisplay,
  minImageScaleForRotation,
  clampWindowToRotatedImage,
  limitRectToRotatedImage,
  rotatedImageBounds,
} from '../../utils/contentRotation';
import { CropOverlayDarkOverlay } from './CropOverlayDarkOverlay';
import { CropRotationDial } from './CropRotationDial';
import { CropOverlayHandles } from './CropOverlayHandles';
import { CropOverlayGrid } from './CropOverlayGrid';
import { CropOverlayGuides } from './CropOverlayGuides';

interface CropOverlayProps {
  element: Element;
  // Full bounds = what the element would be if showing the entire source image at current scale
  fullBounds: { width: number; height: number };
  // Aspect ratio to apply (w/h). When changed, crop rect is resized to fit this ratio.
  aspectRatio: number | null;
  // Receives the finished frame (canvas position + size) and the stored,
  // source-space crop window — ready to write onto the element.
  onCropConfirm: (commit: CropSessionCommit) => void;
  onCancel: () => void;
  // Option/Alt held: arms panning the image under the crop box (and disables
  // dragging the box itself, since the gesture now moves the picture). Shares
  // its modifier with option+scroll scaling — both move/resize the image
  // rather than the frame. Shift is deliberately NOT used: the rotation dial
  // reserves it for fine-tune, and an armed pan layer covers the dial.
  panModifierPressed: boolean;
  // Callback for option+pan element dragging
  onElementDrag: (x: number, y: number) => void;
  // Callback for in-crop scaling (Option+scroll) — updates element crop values locally
  onElementScale: (props: { cropX: number; cropY: number; cropWidth: number; cropHeight: number }) => void;
  // Snapping context
  snapEnabled: boolean;
  snapSettings: SnapSettings;
  elements: Element[];
  totalDesignWidth: number;
  canvasHeight: number;
  slideWidth: number;
  numSlides: number;
  // Layer scale (design units → screen px), for constant-screen-size UI
  // chrome like the rotation dial.
  layerScale: number;
  // Reset key - when changed, resets crop rect to full bounds
  resetKey?: number;
  // Live content rotation (degrees) from the crop toolbar's Straighten
  // slider, in DISPLAY space (toDisplayRotation of the stored angle).
  // Preview-only during crop mode; committed on Apply.
  contentRotation: number;
  // Setter for the Straighten value — invoked by crop-local undo/redo to
  // restore rotation from history entries.
  onContentRotationChange: (deg: number) => void;
  // Imperative apply handle: the overlay assigns its confirm function here
  // so the crop toolbar's Apply button can trigger the same code path as
  // the Enter key without dispatching synthetic keyboard events.
  applyRef?: React.MutableRefObject<(() => void) | null>;
}

export function CropOverlay({
  element: canvasElement,
  fullBounds,
  aspectRatio,
  onCropConfirm: onCanvasCropConfirm,
  onCancel,
  panModifierPressed,
  onElementDrag: onCanvasElementDrag,
  onElementScale: onStoredElementScale,
  snapEnabled: snapPreferenceEnabled,
  snapSettings,
  elements,
  totalDesignWidth,
  canvasHeight,
  slideWidth,
  numSlides,
  layerScale,
  resetKey,
  contentRotation,
  onContentRotationChange,
  applyRef,
}: CropOverlayProps) {
  // ── Session space ────────────────────────────────────────────────────
  // Everything below works on the element as the crop session sees it:
  // upright in its own axes (canvas rotated by −element.rotation) with the
  // window measured on the mirrored image when flipped (see
  // toCropSessionElement). The overlay is drawn inside a Group rotated back
  // by element.rotation, and the three callbacks convert at the boundary, so
  // none of the box/handle/clamp maths needs to know about canvas rotation
  // or flips. Upright and unflipped, session space IS canvas space.
  const canvasRotation = canvasElement.rotation ?? 0;
  const element = useMemo(() => toCropSessionElement(canvasElement), [canvasElement]);
  // Snap lines are canvas-axis lines; they mean nothing to a tilted frame.
  const snapEnabled = snapPreferenceEnabled && !canvasRotation;
  const flipX = !!canvasElement.flipX;
  const flipY = !!canvasElement.flipY;
  const onElementDrag = useCallback(
    (x: number, y: number) => {
      const p = cropSessionToCanvas({ x, y }, canvasRotation);
      onCanvasElementDrag(p.x, p.y);
    },
    [onCanvasElementDrag, canvasRotation]
  );
  const onElementScale = useCallback(
    (crop: { cropX: number; cropY: number; cropWidth: number; cropHeight: number }) => {
      onStoredElementScale(toDisplayCrop(crop, flipX, flipY));
    },
    [onStoredElementScale, flipX, flipY]
  );
  const canvasElementRef = useRef(canvasElement);
  canvasElementRef.current = canvasElement;
  // `contentRotation` (the Straighten value) is the DISPLAY angle — the tilt
  // the user sees — and is converted back to the stored angle on commit.
  const displayRotationRef = useRef(contentRotation);
  displayRotationRef.current = contentRotation;
  const onCropConfirm = useCallback(
    (result: {
      cropX: number;
      cropY: number;
      cropWidth: number;
      cropHeight: number;
      newWidth: number;
      newHeight: number;
    }) =>
      onCanvasCropConfirm(
        commitCropSession(canvasElementRef.current, {
          ...result,
          contentRotation: displayRotationRef.current,
        })
      ),
    [onCanvasCropConfirm]
  );

  // Store the existing crop values (session/display space)
  const {
    cropX: existingCropX,
    cropY: existingCropY,
    cropWidth: existingCropW,
    cropHeight: existingCropH,
  } = getCropWindow(element);

  // Track shift key for proportional resizing
  const isShiftPressed = useRef(false);

  // option+pan drag state - track starting positions to avoid feedback loops
  const [panStart, setPanStart] = useState<{
    rectX: number;
    rectY: number;
    elementX: number;
    elementY: number;
    cropRect: Bounds;
    // Full bounds position at drag start (in design coordinates)
    fullBoundsX: number;
    fullBoundsY: number;
    // Canvas coordinates of crop rect for stationary overlay (in design coordinates)
    cropCanvasX: number;
    cropCanvasY: number;
    // Absolute transform of the drag layer's parent at drag start:
    // dragBoundFunc works in absolute (screen) coordinates, and the parent
    // carries the layer's zoom/offset AND the frame's canvas rotation.
    parentTransform: Konva.Transform;
  } | null>(null);

  // Calculate full bounds position in design coordinates
  const fullBoundsX = element.x - existingCropX * fullBounds.width;
  const fullBoundsY = element.y - existingCropY * fullBounds.height;

  // Crop rect hook
  const { cropRect, setCropRect, clampCropRect, confirmCrop } = useCropRect({
    fullBounds,
    existingCropX,
    existingCropY,
    existingCropW,
    existingCropH,
    aspectRatio,
    resetKey,
    elementX: element.x,
    elementY: element.y,
    elementCropX: existingCropX,
    elementCropY: existingCropY,
    elementCropWidth: existingCropW,
    elementCropHeight: existingCropH,
    contentRotation,
  });

  // Snapping hook
  const {
    activeGuides,
    setActiveGuides,
    snapCropRect,
    snapCropRectTransform,
    cropToCanvas,
    getSnapLines,
  } = useCropSnapping({
    snapEnabled,
    snapSettings,
    elements,
    elementId: element.id,
    totalDesignWidth,
    canvasHeight,
    slideWidth,
    numSlides,
    fullBoundsX,
    fullBoundsY,
  });

  // Track shift key state
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') isShiftPressed.current = true;
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') isShiftPressed.current = false;
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, []);

  // Handle size
  const handleSize = 12;
  const handleColor = '#ffffff';
  const handleStroke = '#3b82f6';

  // Helper functions for handle positions
  const getHandlePosition = (edge: 'top' | 'bottom' | 'left' | 'right', rect: typeof cropRect) => {
    switch (edge) {
      case 'left':
        return { x: rect.x, y: rect.y + rect.height / 2 };
      case 'right':
        return { x: rect.x + rect.width, y: rect.y + rect.height / 2 };
      case 'top':
        return { x: rect.x + rect.width / 2, y: rect.y };
      case 'bottom':
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height };
    }
  };

  const getCornerPosition = (corner: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right', rect: typeof cropRect) => {
    switch (corner) {
      case 'top-left':
        return { x: rect.x, y: rect.y };
      case 'top-right':
        return { x: rect.x + rect.width, y: rect.y };
      case 'bottom-left':
        return { x: rect.x, y: rect.y + rect.height };
      case 'bottom-right':
        return { x: rect.x + rect.width, y: rect.y + rect.height };
    }
  };

  // Edge handles hook
  const { handleDragStart, handleEdgeDrag, handleEdgeDragEnd } = useCropEdgeHandles({
    cropRect,
    setCropRect,
    aspectRatio,
    fullBounds,
    handleSize,
    clampCropRect,
    snapCropRectTransform,
    setActiveGuides,
    getHandlePosition,
    contentRotation,
  });

  // Edge handle drag logic is handled by useCropEdgeHandles hook

  // Handle corner handle drag (adjusts both incident edges)
  // Free mode (no preset, no shift): corners freely change aspect ratio
  // Locked mode (preset selected OR shift held): corners maintain aspect ratio
  const handleCornerDrag = (corner: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right', e: Konva.KonvaEventObject<DragEvent>) => {
    const node = e.target;
    const nodeX = node.x() + handleSize / 2; // Center of handle
    const nodeY = node.y() + handleSize / 2;

    // Determine if aspect ratio is locked
    // Locked when: preset is selected OR shift is held
    const isLocked = aspectRatio !== null || isShiftPressed.current;
    const lockedRatio = aspectRatio ?? (cropRect.width / cropRect.height);

    const rightEdge = cropRect.x + cropRect.width;
    const bottomEdge = cropRect.y + cropRect.height;
    // Image extent the corner may reach: the image rect upright, the rotated
    // image's bounding box when straightened (the exact tilted-edge stop is
    // applied after snapping, below).
    const b = rotatedImageBounds(fullBounds.width, fullBounds.height, contentRotation);

    let newRect = { ...cropRect };

    if (!isLocked) {
      // FREE MODE: corners freely change aspect ratio
      // Each corner only affects its two incident edges
      switch (corner) {
        case 'top-left': {
          const newX = Math.max(b.minX, Math.min(nodeX, rightEdge - 20));
          const newY = Math.max(b.minY, Math.min(nodeY, bottomEdge - 20));
          newRect = {
            x: newX,
            y: newY,
            width: rightEdge - newX,
            height: bottomEdge - newY,
          };
          break;
        }
        case 'top-right': {
          const newY = Math.max(b.minY, Math.min(nodeY, bottomEdge - 20));
          const newWidth = Math.max(20, Math.min(nodeX - cropRect.x, b.maxX - cropRect.x));
          newRect = {
            x: cropRect.x,
            y: newY,
            width: newWidth,
            height: bottomEdge - newY,
          };
          break;
        }
        case 'bottom-left': {
          const newX = Math.max(b.minX, Math.min(nodeX, rightEdge - 20));
          const newHeight = Math.max(20, Math.min(nodeY - cropRect.y, b.maxY - cropRect.y));
          newRect = {
            x: newX,
            y: cropRect.y,
            width: rightEdge - newX,
            height: newHeight,
          };
          break;
        }
        case 'bottom-right': {
          const newWidth = Math.max(20, Math.min(nodeX - cropRect.x, b.maxX - cropRect.x));
          const newHeight = Math.max(20, Math.min(nodeY - cropRect.y, b.maxY - cropRect.y));
          newRect = {
            x: cropRect.x,
            y: cropRect.y,
            width: newWidth,
            height: newHeight,
          };
          break;
        }
      }
    } else {
      // LOCKED MODE: maintain aspect ratio from the opposite corner
      // When one edge hits bounds, the other must also stop proportionally
      switch (corner) {
        case 'top-left': {
          // Calculate raw desired position
          const rawX = Math.max(b.minX, Math.min(nodeX, rightEdge - 20));
          const rawY = Math.max(b.minY, Math.min(nodeY, bottomEdge - 20));
          const rawWidth = rightEdge - rawX;
          const rawHeight = bottomEdge - rawY;

          // Calculate max dimensions allowed by bounds
          const maxWidth = rightEdge - b.minX; // Can't go past the left bound
          const maxHeight = bottomEdge - b.minY; // Can't go past the top bound

          // Determine which dimension is the constraint
          const widthFromHeight = rawHeight * lockedRatio;

          let finalWidth: number, finalHeight: number;
          if (widthFromHeight <= rawWidth) {
            // Height is the constraint
            finalHeight = Math.min(rawHeight, maxHeight);
            finalWidth = Math.min(finalHeight * lockedRatio, maxWidth);
            // Recalculate height if width was clamped
            if (finalWidth < finalHeight * lockedRatio) {
              finalHeight = finalWidth / lockedRatio;
            }
          } else {
            // Width is the constraint
            finalWidth = Math.min(rawWidth, maxWidth);
            finalHeight = Math.min(finalWidth / lockedRatio, maxHeight);
            // Recalculate width if height was clamped
            if (finalHeight < finalWidth / lockedRatio) {
              finalWidth = finalHeight * lockedRatio;
            }
          }

          newRect = {
            x: rightEdge - finalWidth,
            y: bottomEdge - finalHeight,
            width: finalWidth,
            height: finalHeight,
          };
          break;
        }
        case 'top-right': {
          const rawWidth = Math.max(20, nodeX - cropRect.x);
          const rawY = Math.max(b.minY, Math.min(nodeY, bottomEdge - 20));
          const rawHeight = bottomEdge - rawY;

          const maxWidth = b.maxX - cropRect.x;
          const maxHeight = bottomEdge - b.minY;

          const widthFromHeight = rawHeight * lockedRatio;

          let finalWidth: number, finalHeight: number;
          if (widthFromHeight <= rawWidth) {
            finalHeight = Math.min(rawHeight, maxHeight);
            finalWidth = Math.min(finalHeight * lockedRatio, maxWidth);
            if (finalWidth < finalHeight * lockedRatio) {
              finalHeight = finalWidth / lockedRatio;
            }
          } else {
            finalWidth = Math.min(rawWidth, maxWidth);
            finalHeight = Math.min(finalWidth / lockedRatio, maxHeight);
            if (finalHeight < finalWidth / lockedRatio) {
              finalWidth = finalHeight * lockedRatio;
            }
          }

          newRect = {
            x: cropRect.x,
            y: bottomEdge - finalHeight,
            width: finalWidth,
            height: finalHeight,
          };
          break;
        }
        case 'bottom-left': {
          const rawX = Math.max(b.minX, Math.min(nodeX, rightEdge - 20));
          const rawWidth = rightEdge - rawX;
          const rawHeight = Math.max(20, nodeY - cropRect.y);

          const maxWidth = rightEdge - b.minX;
          const maxHeight = b.maxY - cropRect.y;

          const widthFromHeight = rawHeight * lockedRatio;

          let finalWidth: number, finalHeight: number;
          if (widthFromHeight <= rawWidth) {
            finalHeight = Math.min(rawHeight, maxHeight);
            finalWidth = Math.min(finalHeight * lockedRatio, maxWidth);
            if (finalWidth < finalHeight * lockedRatio) {
              finalHeight = finalWidth / lockedRatio;
            }
          } else {
            finalWidth = Math.min(rawWidth, maxWidth);
            finalHeight = Math.min(finalWidth / lockedRatio, maxHeight);
            if (finalHeight < finalWidth / lockedRatio) {
              finalWidth = finalHeight * lockedRatio;
            }
          }

          newRect = {
            x: rightEdge - finalWidth,
            y: cropRect.y,
            width: finalWidth,
            height: finalHeight,
          };
          break;
        }
        case 'bottom-right': {
          const rawWidth = Math.max(20, nodeX - cropRect.x);
          const rawHeight = Math.max(20, nodeY - cropRect.y);

          const maxWidth = b.maxX - cropRect.x;
          const maxHeight = b.maxY - cropRect.y;

          const widthFromHeight = rawHeight * lockedRatio;

          let finalWidth: number, finalHeight: number;
          if (widthFromHeight <= rawWidth) {
            finalHeight = Math.min(rawHeight, maxHeight);
            finalWidth = Math.min(finalHeight * lockedRatio, maxWidth);
            if (finalWidth < finalHeight * lockedRatio) {
              finalHeight = finalWidth / lockedRatio;
            }
          } else {
            finalWidth = Math.min(rawWidth, maxWidth);
            finalHeight = Math.min(finalWidth / lockedRatio, maxHeight);
            if (finalHeight < finalWidth / lockedRatio) {
              finalWidth = finalHeight * lockedRatio;
            }
          }

          newRect = {
            x: cropRect.x,
            y: cropRect.y,
            width: finalWidth,
            height: finalHeight,
          };
          break;
        }
      }
    }

    // Apply snapping if enabled
    if (snapEnabled) {
      const canvasRect = cropToCanvas(newRect);
      const snapLines = getSnapLines();
      const snapResult = findTransformSnap(canvasRect, corner, snapLines, 10);

      let finalWidth = snapResult.width;
      let finalHeight = snapResult.height;
      let finalX = snapResult.x;
      let finalY = snapResult.y;

      if (isLocked) {
        // For locked mode, maintain aspect ratio after snapping
        // Take the snapped dimensions but recalculate to maintain ratio
        const currentRatioAfterSnap = aspectRatio ?? (cropRect.width / cropRect.height);

        // Check which dimension changed more and adjust the other
        const widthDiff = Math.abs(snapResult.width - canvasRect.width);
        const heightDiff = Math.abs(snapResult.height - canvasRect.height);

        if (widthDiff > heightDiff) {
          finalHeight = finalWidth / currentRatioAfterSnap;
        } else if (heightDiff > widthDiff) {
          finalWidth = finalHeight * currentRatioAfterSnap;
        }

        // Adjust position based on corner to maintain opposite corner position
        if (corner.includes('left')) {
          finalX = canvasRect.x + canvasRect.width - finalWidth;
        }
        if (corner.includes('top')) {
          finalY = canvasRect.y + canvasRect.height - finalHeight;
        }
      } else {
        // Free mode: use snapped dimensions directly without aspect ratio adjustment
        // Adjust position based on corner to maintain opposite corner position
        if (corner.includes('left')) {
          finalX = canvasRect.x + canvasRect.width - finalWidth;
        }
        if (corner.includes('top')) {
          finalY = canvasRect.y + canvasRect.height - finalHeight;
        }
      }

      // Convert back to crop coordinates
      newRect = {
        x: finalX - fullBoundsX,
        y: finalY - fullBoundsY,
        width: finalWidth,
        height: finalHeight,
      };
      setActiveGuides(snapResult.guides);
    } else {
      setActiveGuides([]);
    }

    // Straightened: stop the dragged edges at the tilted image edge, the
    // opposite corner staying put. Upright: the plain axis clamp.
    const clamped = contentRotation
      ? limitRectToRotatedImage(
          fullBounds.width,
          fullBounds.height,
          contentRotation,
          cropRect,
          newRect,
          isLocked
        )
      : clampCropRect(newRect);
    setCropRect(clamped);

    // Reset handle position to match clamped values
    const handlePos = getCornerPosition(corner, clamped);
    node.x(handlePos.x - handleSize / 2);
    node.y(handlePos.y - handleSize / 2);
  };

  // Helper to build a crop history entry with current state
  const makeCropHistoryEntry = useCallback((rect: typeof cropRect = cropRect) => ({
    cropRect: rect,
    elementX: element.x,
    elementY: element.y,
    elementCropX: existingCropX,
    elementCropY: existingCropY,
    elementCropWidth: existingCropW,
    elementCropHeight: existingCropH,
    contentRotation,
  }), [cropRect, element.x, element.y, existingCropX, existingCropY, existingCropW, existingCropH, contentRotation]);

  // Handle corner drag end - clear guides and commit history snapshot
  const handleCornerDragEnd = () => {
    setActiveGuides([]);
    useCropStore.getState().pushCropHistory(makeCropHistoryEntry());
  };

  // Wrap edge drag end to also commit a history snapshot
  const handleEdgeDragEndWithHistory = () => {
    handleEdgeDragEnd();
    useCropStore.getState().pushCropHistory(makeCropHistoryEntry());
  };

  // Track element position for option+pan mode
  // When element is dragged (either by our option+pan handler or externally), adjust cropRect to compensate
  const elementPositionRef = useRef({ x: element.x, y: element.y });

  // Ref to store option+pan start data synchronously (state updates are async and cause dragBoundFunc issues)
  const panStartRef = useRef<typeof panStart>(null);

  // Live content rotation for callbacks (move compensation below, the
  // undo/redo restore and rotation watcher, and the option+scroll zoom).
  const contentRotationLiveRef = useRef(contentRotation);
  contentRotationLiveRef.current = contentRotation;

  // Watch for element position changes and adjust cropRect to keep it visually stationary
  // Skip during active option+pan drag - we handle that in onDragEnd
  useEffect(() => {
    // Skip adjustment during option+pan drag - we'll finalize in onDragEnd
    if (panStart) {
      // Update ref to current position so we don't accumulate deltas after option+pan ends
      elementPositionRef.current = { x: element.x, y: element.y };
      return;
    }

    const deltaX = element.x - elementPositionRef.current.x;
    const deltaY = element.y - elementPositionRef.current.y;

    if (deltaX !== 0 || deltaY !== 0) {
      // Element moved, adjust cropRect in opposite direction to keep visual position
      // Note: deltaX/deltaY are in design coordinates, cropRect is in pixels relative to fullBounds
      // Since fullBounds.width is in design coordinates, the adjustment is correct
      setCropRect(prev => {
        const newX = prev.x - deltaX;
        const newY = prev.y - deltaY;
        // Same containment rule as every other crop path (rotated: tilted
        // quad; 0°: the plain axis clamp).
        return clampWindowToRotatedImage(
          fullBounds.width,
          fullBounds.height,
          contentRotationLiveRef.current,
          { ...prev, x: newX, y: newY }
        );
      });
    }
    // Always update the ref to track current position
    elementPositionRef.current = { x: element.x, y: element.y };
  }, [element.x, element.y, fullBounds.width, fullBounds.height, panStart]);


  // Handle crop rect drag (move the whole selection)
  const handleCropRectDrag = (e: Konva.KonvaEventObject<DragEvent>) => {
    if (panModifierPressed) {
      const node = e.target;
      node.x(cropRect.x);
      node.y(cropRect.y);
      return;
    }

    const node = e.target;
    let newX = node.x();
    let newY = node.y();

    const snapResult = snapCropRect({
      x: newX,
      y: newY,
      width: cropRect.width,
      height: cropRect.height,
    });
    
    const newRect = clampCropRect(snapResult.rect);
    setCropRect(newRect);
    setActiveGuides(snapResult.guides);
    node.x(newRect.x);
    node.y(newRect.y);
  };

  const handleCropRectDragEnd = () => {
    setActiveGuides([]);
    useCropStore.getState().pushCropHistory(makeCropHistoryEntry());
  };

  // Restore element position on undo/redo signal. useCropRect already
  // handles the rect side of the restore; this effect applies the element
  // position portion so undo reverts option+pan moves too.
  // (Declared here, used by both the restore effect and the rotation
  // watcher below it.)
  const rotationRestoreInProgressRef = useRef(false);
  const restoreVersion = useCropStore((s) => s.restoreVersion);
  const restoreDidMountRef = useRef(false);
  useEffect(() => {
    if (!restoreDidMountRef.current) {
      restoreDidMountRef.current = true;
      return;
    }
    const target = useCropStore.getState().restoreTarget;
    if (!target) return;
    // Pre-seed the compensation ref so the element.x/y watcher sees zero
    // delta when the element prop updates and does not double-apply an
    // adjustment to cropRect.
    elementPositionRef.current = { x: target.elementX, y: target.elementY };
    onElementDrag(target.elementX, target.elementY);
    // Restore element crop values (needed for undo/redo of in-crop scaling)
    onElementScale({
      cropX: target.elementCropX,
      cropY: target.elementCropY,
      cropWidth: target.elementCropWidth,
      cropHeight: target.elementCropHeight,
    });
    // Restore Straighten. Mark as history-driven so the rotation-change
    // watcher below doesn't push this restore as a NEW history entry
    // (which would truncate the redo stack).
    if ((target.contentRotation ?? 0) !== contentRotationLiveRef.current) {
      rotationRestoreInProgressRef.current = true;
      onContentRotationChange(target.contentRotation ?? 0);
    }
  }, [restoreVersion, onElementDrag, onElementScale, onContentRotationChange]);

  // Push a (debounced) history entry when the Straighten slider changes.
  // Debounce groups a continuous slider drag into one undo step, matching
  // how the option+scroll scale path batches its entries.
  const rotationHistoryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const makeEntryRef = useRef(makeCropHistoryEntry);
  makeEntryRef.current = makeCropHistoryEntry;
  const rotationMountedRef = useRef(false);
  // True from dial pointerdown until pointerup. A drag is ONE user action, so
  // the debounce must not carve it up: rotating slowly, or pausing mid-turn,
  // used to let the 400ms timer fire repeatedly and bank an entry each time,
  // which is why undoing a single fast spin took several presses. The gesture
  // pushes exactly one entry, from onRotateEnd.
  const rotationDragActiveRef = useRef(false);
  useEffect(() => {
    if (!rotationMountedRef.current) {
      // Initial mount: the seed value comes from the element, already
      // captured by initCropHistory — don't double-push.
      rotationMountedRef.current = true;
      return;
    }
    if (rotationRestoreInProgressRef.current) {
      // Undo/redo applied this change; not a user edit.
      rotationRestoreInProgressRef.current = false;
      return;
    }
    if (rotationDragActiveRef.current) return;
    if (rotationHistoryTimerRef.current) clearTimeout(rotationHistoryTimerRef.current);
    rotationHistoryTimerRef.current = setTimeout(() => {
      rotationHistoryTimerRef.current = null;
      useCropStore.getState().pushCropHistory(makeEntryRef.current());
    }, 400);
    return () => {
      if (rotationHistoryTimerRef.current) {
        clearTimeout(rotationHistoryTimerRef.current);
        rotationHistoryTimerRef.current = null;
      }
    };
  }, [contentRotation]);

  // Listen for Enter/Escape keys
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // A modal or popover above the crop already handled this key.
      if (e.defaultPrevented) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        confirmCrop(onCropConfirm);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [cropRect, onCancel, onCropConfirm, confirmCrop]);

  // Expose the confirm path imperatively so the toolbar Apply button can
  // invoke it directly (same code path as the Enter key above).
  useEffect(() => {
    if (!applyRef) return;
    applyRef.current = () => confirmCrop(onCropConfirm);
    return () => {
      applyRef.current = null;
    };
  }, [applyRef, confirmCrop, onCropConfirm]);

  // Option/Alt + scroll wheel: scale the underlying image while keeping crop rect stationary
  // Use refs for values that change rapidly during scroll to avoid stale closures
  const scaleCropRectRef = useRef(cropRect);
  scaleCropRectRef.current = cropRect;
  const scaleCropWRef = useRef(existingCropW);
  scaleCropWRef.current = existingCropW;
  const scaleCropHRef = useRef(existingCropH);
  scaleCropHRef.current = existingCropH;
  const scaleFullBoundsRef = useRef(fullBounds);
  scaleFullBoundsRef.current = fullBounds;
  const scaleElementRef = useRef({ x: element.x, y: element.y });
  scaleElementRef.current = { x: element.x, y: element.y };
  // Where the crop rect sits on the CANVAS right now. Both zoom paths
  // (option+scroll, angle refit) must leave this point exactly where it is:
  // the box is only ever moved by dragging it.
  const cropRectCanvasPosRef = useRef({ x: 0, y: 0 });
  cropRectCanvasPosRef.current = {
    x: element.x - existingCropX * fullBounds.width + cropRect.x,
    y: element.y - existingCropY * fullBounds.height + cropRect.y,
  };

  const scaleHistoryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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
    };
  }, [onElementScale, setCropRect]);

  // ── Refit on angle change ────────────────────────────────────────────
  // Turning the image can leave the crop window hanging over a corner the
  // rotation just emptied. When that happens, zoom the image in by exactly
  // the shortfall and re-seat the window — Lightroom's behaviour.
  //
  // This is the ONLY place the image is allowed to change scale, and it
  // fires only when the ANGLE changes. Dragging or resizing the box never
  // reaches here, which is precisely why the image now stays put while the
  // box moves. The zoom is folded into the crop values, so the renderer
  // keeps drawing at natural size.
  // ── Zoom reference ───────────────────────────────────────────────────
  // The un-zoomed ("natural") image size this session measures against.
  //
  // The refit used to re-fit the CURRENT window against the CURRENT bounds,
  // which compounds: each angle change measured against an image the previous
  // angle change had already enlarged, so the zoom only ever ratcheted up.
  // Rotating out and back left the photo permanently larger, and a full 180°
  // — which geometrically needs exactly the same room as 0° — grew it twice.
  //
  // Anchoring to a fixed reference makes the applied scale a pure function of
  // the angle: the same angle always yields the same size, the zoom shrinks
  // back on the way out exactly as it grew on the way in, and ±180° lands on
  // the size it started at.
  // Holds the window's ORIGIN as well as the image size, both in natural
  // units. Position has to be anchored for the same reason size does: the
  // per-angle clamp that keeps the box inside the tilted image is lossy, so
  // deriving each frame from the previous frame's already-clamped position
  // lets the offset creep and never walk back. A crop framed hard against the
  // top edge would drift down and stay there once the angle returned to 0.
  const naturalBoundsRef = useRef({
    width: fullBounds.width,
    height: fullBounds.height,
    rectX: cropRect.x,
    rectY: cropRect.y,
  });
  const naturalSeededRef = useRef(false);
  if (!naturalSeededRef.current && fullBounds.width > 0 && fullBounds.height > 0) {
    naturalSeededRef.current = true;
    naturalBoundsRef.current = {
      width: fullBounds.width,
      height: fullBounds.height,
      rectX: cropRect.x,
      rectY: cropRect.y,
    };
  }

  /** Scale the reference image needs so `rect` fits at `deg`. Never below 1. */
  const appliedScaleFor = useCallback((rectW: number, rectH: number, deg: number) => {
    const nat = naturalBoundsRef.current;
    if (!nat.width || !nat.height) return 1;
    return Math.max(1, minImageScaleForRotation(nat.width, nat.height, rectW, rectH, deg));
  }, []);

  /**
   * Re-anchor the reference after a non-rotation change to the window
   * (resize, pan, option+scroll zoom, aspect-ratio change, undo restore).
   * Those legitimately redefine what "natural" means, so divide out whatever
   * zoom the current angle is responsible for and keep the remainder.
   */
  const reanchorNaturalBounds = useCallback(() => {
    const fb = scaleFullBoundsRef.current;
    const rect = scaleCropRectRef.current;
    if (!fb.width || !fb.height) return;
    const applied = appliedScaleFor(rect.width, rect.height, contentRotationLiveRef.current);
    naturalBoundsRef.current = {
      width: fb.width / applied,
      height: fb.height / applied,
      // Same divisor for the origin — the anchor is the window's position on
      // the un-zoomed image, so it survives any amount of angle-driven zoom.
      rectX: rect.x / applied,
      rectY: rect.y / applied,
    };
  }, [appliedScaleFor]);
  const reanchorRef = useRef(reanchorNaturalBounds);
  reanchorRef.current = reanchorNaturalBounds;

  // Set by the refit so the invalidation watcher below can tell the refit's
  // own write apart from a genuine user change to the window.
  const refitJustAppliedRef = useRef(false);

  // Anything that resizes the crop box or re-zooms the image (handle drag,
  // option+scroll, aspect-ratio change, undo restore) redefines the baseline.
  // Watching the window's SIZE catches all of them — the required scale for
  // an angle depends only on the reference bounds and the box's dimensions,
  // never on where the box sits — and covers the Straighten slider path too,
  // which has no gesture start/end to hook.
  useEffect(() => {
    if (refitJustAppliedRef.current) {
      refitJustAppliedRef.current = false;
      return;
    }
    reanchorRef.current();
  }, [cropRect.width, cropRect.height, existingCropW, existingCropH]);

  const refitAngleRef = useRef(contentRotation);
  useLayoutEffect(() => {
    if (refitAngleRef.current === contentRotation) return;
    refitAngleRef.current = contentRotation;

    // Undo/redo restored the angle together with the rect and crop values of
    // a consistent history entry. Refitting from the zoom reference here
    // would overwrite that entry with a re-derived framing (the reference was
    // re-anchored by any resize in between), so redo stopped being an exact
    // inverse. Keep the restored state; just re-anchor the reference to it.
    // (Layout effects run before the restore watcher clears the flag.)
    if (rotationRestoreInProgressRef.current) {
      reanchorRef.current();
      return;
    }

    const rect = scaleCropRectRef.current;
    const fb = scaleFullBoundsRef.current;
    if (!fb.width || !fb.height) return;

    // Size AND position for THIS angle, both measured against the fixed
    // reference — never against the current (already zoomed, already clamped)
    // state. Deriving from the anchor each time is what makes the whole
    // gesture reversible: the framing you started with is reproduced exactly
    // whenever the angle comes back, however far it wandered in between.
    const nat = naturalBoundsRef.current;
    const scale = appliedScaleFor(rect.width, rect.height, contentRotation);
    const newFullW = nat.width * scale;
    const newFullH = nat.height * scale;
    const zoom = newFullW / fb.width;
    if (!Number.isFinite(zoom) || zoom <= 0) return;

    // The window keeps its offset on the image: a crop framed against the top
    // edge stays against the top edge. It moves only where the tilt leaves it
    // no choice, and the clamp is the minimum correction for that.
    const seated = clampWindowToRotatedImage(newFullW, newFullH, contentRotation, {
      x: nat.rectX * scale,
      y: nat.rectY * scale,
      width: rect.width,
      height: rect.height,
    });
    const newRect = { x: seated.x, y: seated.y, width: rect.width, height: rect.height };

    if (zoom !== 1) {
      refitJustAppliedRef.current = true;
      // Same rule as option+scroll: the box holds its canvas position.
      const origin = cropOriginForStationaryWindow(
        scaleElementRef.current,
        cropRectCanvasPosRef.current,
        newRect,
        { width: newFullW, height: newFullH }
      );
      onElementScale({
        cropX: origin.cropX,
        cropY: origin.cropY,
        cropWidth: scaleCropWRef.current / zoom,
        cropHeight: scaleCropHRef.current / zoom,
      });
      setCropRect(newRect);
      return;
    }

    if (newRect.x !== rect.x || newRect.y !== rect.y) setCropRect(newRect);
  }, [contentRotation, onElementScale, setCropRect, appliedScaleFor]);

  // During option+pan, calculate crop rect position relative to current full bounds
  // The crop rect stays stationary in canvas coordinates, but full bounds moves
  const getCropRectForOverlay = () => {
    if (panStart) {
      // Stationary crop rect position in canvas coordinates
      const stationaryCropX = panStart.cropCanvasX;
      const stationaryCropY = panStart.cropCanvasY;
      
      // Current full bounds position in canvas coordinates
      const currentFullBoundsX = fullBoundsX;
      const currentFullBoundsY = fullBoundsY;
      
      // Crop rect position relative to current full bounds
      const relativeCropX = stationaryCropX - currentFullBoundsX;
      const relativeCropY = stationaryCropY - currentFullBoundsY;
      
      return {
        x: relativeCropX,
        y: relativeCropY,
        width: panStart.cropRect.width,
        height: panStart.cropRect.height,
      };
    }
    return cropRect;
  };

  // Render dark overlay - always positioned at current full bounds
  const overlayCropRect = getCropRectForOverlay();

  // When content rotation is active, the rotation-preview effect below moves
  // the image node off the axis-aligned fullBounds rect: rotated around the
  // FULL IMAGE'S OWN (fixed) center and cover-scaled to keep the live crop
  // rect covered. Compute that transform's image footprint so the dark
  // shadow tracks the rotated image instead of the stale upright rect. Must
  // mirror the preview transform exactly; flip can be ignored because
  // mirroring maps the corner set onto itself.
  let rotatedShadow: {
    footprint: { x: number; y: number }[];
    hole: Bounds;
  } | null = null;
  if (contentRotation) {
    const rect = overlayCropRect;
    // Size-and-angle only — deliberately NOT a function of where the
    // window currently is. A position-dependent scale here is what used to
    // make the image rescale as the box was dragged sideways.
    const s = contentRenderScale(
      fullBounds.width,
      fullBounds.height,
      rect.width,
      rect.height,
      contentRotation
    );
    // Pivot uses the crop SESSION's base window (existingCropX/Y — constant
    // across a plain box-drag, only moving via Option+scroll/reset/aspect
    // changes), NOT the live-dragged rect — this is what keeps the
    // underlying image visually stationary while the box is repositioned.
    const pivot = contentPivotDisplay(
      element.x,
      element.y,
      element.rotation,
      fullBounds.width,
      fullBounds.height,
      existingCropX * fullBounds.width,
      existingCropY * fullBounds.height
    );
    const rad = ((element.rotation + contentRotation) * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    // Image corners relative to the image's OWN (fixed) center.
    const halfW = fullBounds.width / 2;
    const halfH = fullBounds.height / 2;
    const corners = [
      { x: -halfW, y: -halfH },
      { x: halfW, y: -halfH },
      { x: halfW, y: halfH },
      { x: -halfW, y: halfH },
    ];
    rotatedShadow = {
      footprint: corners.map((p) => {
        const dx = p.x * s;
        const dy = p.y * s;
        return { x: pivot.x + dx * cos - dy * sin, y: pivot.y + dx * sin + dy * cos };
      }),
      hole: {
        x: fullBoundsX + rect.x,
        y: fullBoundsY + rect.y,
        width: rect.width,
        height: rect.height,
      },
    };
  }

  // ── Content-rotation live preview ────────────────────────────────────
  // Imperatively transforms the crop-mode full-image node (rendered by
  // CanvasElementRenderer) so it rotates around the FULL IMAGE'S OWN fixed
  // center — not the live crop-rect center — with the cover scale the final
  // render will use for the current window. Anchoring the pivot to the
  // image itself (rather than the window being dragged) is what keeps the
  // image visually still while the crop rect is repositioned; only the
  // scale grows as the window nears the rotated image's edge. What's inside
  // the crop rect during editing is therefore exactly the final composition.
  // Runs after every render (no deps array) so it always re-applies AFTER
  // react-konva has re-applied JSX props — otherwise a re-render would
  // stomp the imperative attrs. When rotation is 0 and was never applied,
  // this is a no-op, leaving every existing crop interaction untouched.
  const rotationPreviewRef = useRef<Konva.Group>(null);
  const previewAppliedRef = useRef(false);
  // useLayoutEffect (not useEffect) so the rotation is re-applied synchronously
  // before the browser paints. Otherwise, on entering crop mode for a
  // content-rotated photo, the freshly-mounted crop-mode image node paints once
  // at its base (unrotated) attrs before this effect reapplies the rotation —
  // a one-frame flash back to the original orientation.
  useLayoutEffect(() => {
    const stage = rotationPreviewRef.current?.getStage();
    if (!stage) return;
    const node = stage.findOne(`#${element.id}`) as Konva.Image | undefined;
    if (!node) return;
    const flipSX = canvasElement.flipX ? -1 : 1;
    const flipSY = canvasElement.flipY ? -1 : 1;

    if (!contentRotation) {
      if (previewAppliedRef.current) {
        // Restore the crop-mode base attrs — the same plan the
        // renderer's isBeingCropped branch draws from.
        node.setAttrs(planCropModeImage(canvasElement));
        node.getLayer()?.batchDraw();
        previewAppliedRef.current = false;
      }
      return;
    }

    const rect = overlayCropRect;
    // Normally exactly 1 — the image draws at natural size so its edges can
    // meet the crop rect. Depends on sizes and angle only, never on the
    // window's position, which is what keeps the image dead still while the
    // box is dragged.
    const s = contentRenderScale(
      fullBounds.width,
      fullBounds.height,
      rect.width,
      rect.height,
      contentRotation
    );
    // Pivot = the full image's own center — FIXED regardless of where the
    // live crop rect currently is, so dragging the rect never moves this
    // node. Content pivot (fullBounds.width/2, .height/2) is flip-invariant
    // (W/2 == W - W/2), unlike the old window-center pivot. The display
    // position composes element.rotation with the session's BASE window
    // (existingCropX/Y — constant across a plain box-drag; only Option
    // +scroll/reset/aspect changes move it), matching the shadow above and
    // the final renderer's nested-Group composition.
    const pivot = contentPivotDisplay(
      element.x,
      element.y,
      element.rotation,
      fullBounds.width,
      fullBounds.height,
      existingCropX * fullBounds.width,
      existingCropY * fullBounds.height
    );
    // The pivot is in session space; the image node lives on the canvas,
    // outside the overlay's rotated Group, so carry it across here.
    const pivotCanvas = cropSessionToCanvas(pivot, canvasRotation);
    node.offsetX(fullBounds.width / 2);
    node.offsetY(fullBounds.height / 2);
    node.x(pivotCanvas.x);
    node.y(pivotCanvas.y);
    node.rotation(canvasRotation + contentRotation);
    node.scaleX(s * flipSX);
    node.scaleY(s * flipSY);
    node.getLayer()?.batchDraw();
    previewAppliedRef.current = true;
  });

  return (
    // Session space → canvas: the frame's own rotation about the canvas
    // origin (see toCropSessionElement). Identity for an upright frame.
    <Group rotation={canvasRotation}>
      {/* Stage-handle anchor for the rotation preview effect (always mounted) */}
      <Group ref={rotationPreviewRef} listening={false} />

      {/* Dark overlay */}
      <CropOverlayDarkOverlay
        fullBoundsX={fullBoundsX}
        fullBoundsY={fullBoundsY}
        fullBounds={fullBounds}
        overlayCropRect={overlayCropRect}
        rotatedShadow={rotatedShadow}
      />

    {/* Crop interface Group - only shown when NOT in option+pan */}
    {!panStart && (
      <Group x={fullBoundsX} y={fullBoundsY}>
        {/* Crop rectangle border and handles - hide during option+pan (stationary overlay shows instead) */}
        <Rect
          x={cropRect.x}
          y={cropRect.y}
          width={cropRect.width}
          height={cropRect.height}
          stroke="#ffffff"
          strokeWidth={2}
          dash={[5, 5]}
          draggable={!panModifierPressed}
          onDragMove={handleCropRectDrag}
          onDragEnd={handleCropRectDragEnd}
        />

        {/* Handles */}
        <CropOverlayHandles
          cropRect={cropRect}
          handleSize={handleSize}
          handleColor={handleColor}
          handleStroke={handleStroke}
          getHandlePosition={getHandlePosition}
          getCornerPosition={getCornerPosition}
          onEdgeDragStart={handleDragStart}
          onEdgeDrag={handleEdgeDrag}
          onEdgeDragEnd={handleEdgeDragEndWithHistory}
          onCornerDrag={handleCornerDrag}
          onCornerDragEnd={handleCornerDragEnd}
        />

        {/* Grid lines */}
        <CropOverlayGrid cropRect={cropRect} />

        {/* Snap guides */}
        <CropOverlayGuides
          activeGuides={activeGuides}
          fullBoundsX={fullBoundsX}
          fullBoundsY={fullBoundsY}
          fullBounds={fullBounds}
        />
      </Group>
    )}

    {/* Rotation dial — angle pill above the frame; drag orbits the cursor
        around the crop center to rotate the content, with a tick ring
        appearing during the drag. Hidden while option+pan is active. */}
    {!panStart && (
      <CropRotationDial
        cropRect={{
          x: fullBoundsX + cropRect.x,
          y: fullBoundsY + cropRect.y,
          width: cropRect.width,
          height: cropRect.height,
        }}
        layerScale={layerScale}
        rotation={contentRotation}
        onRotationChange={onContentRotationChange}
        onRotateStart={() => {
          rotationDragActiveRef.current = true;
          // Drop any debounce still armed from an earlier gesture so it can't
          // land mid-drag and split this one into two undo steps.
          if (rotationHistoryTimerRef.current) {
            clearTimeout(rotationHistoryTimerRef.current);
            rotationHistoryTimerRef.current = null;
          }
          // Pin the zoom reference to the state the gesture starts from, so
          // the whole drag scales against one fixed baseline and returning to
          // the starting angle returns to the starting size.
          reanchorRef.current();
        }}
        onRotateEnd={(deg) => {
          rotationDragActiveRef.current = false;
          // Push immediately so Cmd+Z right after the drag finds the entry —
          // the debounced watcher alone loses an undo pressed within its
          // 400ms window (and then pushes the entry afterwards, making undo
          // look dead). Cancel the pending debounce; if it were left to
          // fire it would be deduped by entriesEqual anyway. The final
          // value is passed explicitly so this doesn't depend on the last
          // pointermove's render having committed.
          if (rotationHistoryTimerRef.current) {
            clearTimeout(rotationHistoryTimerRef.current);
            rotationHistoryTimerRef.current = null;
          }
          useCropStore
            .getState()
            .pushCropHistory({ ...makeEntryRef.current(), contentRotation: deg });
        }}
      />
    )}

    {/* option+pan drag layer - OUTSIDE the Group to avoid position feedback loops */}
    {panModifierPressed && (
      <Rect
        x={panStart?.rectX ?? (element.x - existingCropX * fullBounds.width)}
        y={panStart?.rectY ?? (element.y - existingCropY * fullBounds.height)}
        width={fullBounds.width}
        height={fullBounds.height}
        fill="transparent"
        draggable
        onDragStart={(e) => {
          const node = e.target;
          const parentTransform = (node.getParent() ?? node.getLayer())
            ?.getAbsoluteTransform()
            .copy();
          if (!parentTransform) return;
          const actualRectX = node.x();
          const actualRectY = node.y();

          const startData = {
            rectX: actualRectX,
            rectY: actualRectY,
            elementX: element.x,
            elementY: element.y,
            cropRect: { ...cropRect },
            fullBoundsX: actualRectX,
            fullBoundsY: actualRectY,
            cropCanvasX: actualRectX + cropRect.x,
            cropCanvasY: actualRectY + cropRect.y,
            parentTransform,
          };

          // Set ref SYNCHRONOUSLY so dragBoundFunc has immediate access
          panStartRef.current = startData;
          // Also set state for React re-renders (async, but needed for UI)
          setPanStart(startData);
        }}
        dragBoundFunc={(pos) => {
          // dragBoundFunc receives and returns ABSOLUTE (screen) positions,
          // while every value here is in session design units. Carry the
          // candidate into the parent's space (zoom, viewport offset and the
          // frame's canvas rotation all live in that transform), clamp
          // there, and carry the result back.
          const start = panStartRef.current;
          if (!start) return pos;

          const toParent = start.parentTransform.copy().invert();
          const local = toParent.point(pos);
          const deltaX = local.x - start.rectX;
          const deltaY = local.y - start.rectY;
          const startCrop = start.cropRect;
          const toAbsolute = (dx: number, dy: number) =>
            start.parentTransform.point({ x: start.rectX + dx, y: start.rectY + dy });

          // Rotated: the region the crop rect may occupy is a tilted quad,
          // so the two axes are coupled and cannot be clamped independently
          // the way the axis-aligned path below does. Turn the candidate
          // delta into the crop rect it implies, clamp THAT with the shared
          // (validated) helper, then convert back to a delta.
          const rot = contentRotationLiveRef.current;
          if (rot) {
            const candidate = clampWindowToRotatedImage(
              fullBounds.width,
              fullBounds.height,
              rot,
              {
                x: startCrop.x - deltaX,
                y: startCrop.y - deltaY,
                width: startCrop.width,
                height: startCrop.height,
              }
            );
            return toAbsolute(startCrop.x - candidate.x, startCrop.y - candidate.y);
          }

          const minDeltaX = startCrop.x + startCrop.width - fullBounds.width;
          const maxDeltaX = startCrop.x;
          const minDeltaY = startCrop.y + startCrop.height - fullBounds.height;
          const maxDeltaY = startCrop.y;
          return toAbsolute(
            Math.max(minDeltaX, Math.min(deltaX, maxDeltaX)),
            Math.max(minDeltaY, Math.min(deltaY, maxDeltaY))
          );
        }}
        onDragMove={(e) => {
          const start = panStartRef.current;
          if (!start) return;

          const node = e.target;
          const deltaX = node.x() - start.rectX;
          const deltaY = node.y() - start.rectY;

          // Update element position: when full bounds moves by delta, element moves by same delta
          onElementDrag(start.elementX + deltaX, start.elementY + deltaY);
        }}
        onDragEnd={(e) => {
          const start = panStartRef.current;
          if (start) {
            const node = e.target;
            const deltaX = node.x() - start.rectX;
            const deltaY = node.y() - start.rectY;

            // Finalize cropRect: when full bounds moves by delta, crop rect moves opposite
            const startCrop = start.cropRect;
            // Same clamp the drag used, so the committed rect matches what
            // was on screen (rotated: against the tilted image quad).
            const finalCropRect = clampWindowToRotatedImage(
              fullBounds.width,
              fullBounds.height,
              contentRotationLiveRef.current,
              {
                ...startCrop,
                x: startCrop.x - deltaX,
                y: startCrop.y - deltaY,
              }
            );
            setCropRect(finalCropRect);

            elementPositionRef.current = { x: element.x, y: element.y };

            // Commit option+pan as a crop history entry so undo reverts both
            // the rect position and the element position together.
            useCropStore.getState().pushCropHistory(makeCropHistoryEntry(finalCropRect));
          }
          panStartRef.current = null;
          setPanStart(null);
        }}
      />
    )}

    {/* Stationary crop overlay during option+pan drag - rendered at fixed canvas position */}
    {panStart && (
      <Group x={panStart.cropCanvasX} y={panStart.cropCanvasY}>
        {/* Crop rect border - stationary during drag */}
        <Rect
          x={0}
          y={0}
          width={panStart.cropRect.width}
          height={panStart.cropRect.height}
          stroke="#ffffff"
          strokeWidth={2}
          dash={[5, 5]}
          listening={false}
        />
        {/* Rule of thirds grid */}
        <Rect x={panStart.cropRect.width / 3} y={0} width={1} height={panStart.cropRect.height} fill="rgba(255,255,255,0.4)" listening={false} />
        <Rect x={(panStart.cropRect.width * 2) / 3} y={0} width={1} height={panStart.cropRect.height} fill="rgba(255,255,255,0.4)" listening={false} />
        <Rect x={0} y={panStart.cropRect.height / 3} width={panStart.cropRect.width} height={1} fill="rgba(255,255,255,0.4)" listening={false} />
        <Rect x={0} y={(panStart.cropRect.height * 2) / 3} width={panStart.cropRect.width} height={1} fill="rgba(255,255,255,0.4)" listening={false} />
      </Group>
    )}
  </Group>
  );
}
