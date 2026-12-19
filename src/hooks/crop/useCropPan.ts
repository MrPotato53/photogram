import {
  useState,
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import type Konva from 'konva';
import type { Element } from '../../types';
import type { Bounds } from '../../utils/coordinates';
import { useGestureSession } from '../../services/gestureSession';
import { useCropStore, type CropHistoryEntry } from '../../stores/cropStore';
import { clampWindowToRotatedImage } from '../../utils/contentRotation';

type CropRect = Bounds;

// option+pan drag state - track starting positions to avoid feedback loops
export interface PanStart {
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
}

interface UseCropPanOptions {
  // Session-space element (see toCropSessionElement).
  element: Element;
  fullBounds: { width: number; height: number };
  fullBoundsX: number;
  fullBoundsY: number;
  cropRect: CropRect;
  setCropRect: Dispatch<SetStateAction<CropRect>>;
  contentRotationLiveRef: MutableRefObject<number>;
  onElementDrag: (x: number, y: number) => void;
  makeCropHistoryEntry: (rect?: CropRect) => CropHistoryEntry;
}

/**
 * Option+drag panning of the image under a stationary crop box, plus the
 * watcher that keeps the box visually still when the element moves.
 */
export function useCropPan({
  element,
  fullBounds,
  fullBoundsX,
  fullBoundsY,
  cropRect,
  setCropRect,
  contentRotationLiveRef,
  onElementDrag,
  makeCropHistoryEntry,
}: UseCropPanOptions) {
  const [panStart, setPanStart] = useState<PanStart | null>(null);

  // Track element position for option+pan mode
  // When element is dragged (either by our option+pan handler or externally), adjust cropRect to compensate
  const elementPositionRef = useRef({ x: element.x, y: element.y });

  // Ref to store option+pan start data synchronously (state updates are async and cause dragBoundFunc issues)
  const panStartRef = useRef<PanStart | null>(null);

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

  const panGesture = useGestureSession();

  const onPanDragStart = (e: Konva.KonvaEventObject<DragEvent>) => {
    const node = e.target;
    // Undo-safe: ⌘Z mid-pan stops the drag and restores where it began.
    const startEntry = makeCropHistoryEntry();
    panGesture.begin('crop-pan', () => {
      node.stopDrag();
      useCropStore.getState().restoreCropEntry(startEntry);
    });
    const parentTransform = (node.getParent() ?? node.getLayer())
      ?.getAbsoluteTransform()
      .copy();
    if (!parentTransform) return;
    const actualRectX = node.x();
    const actualRectY = node.y();

    const startData: PanStart = {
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
  };

  const panDragBoundFunc = (pos: Konva.Vector2d): Konva.Vector2d => {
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
  };

  const onPanDragMove = (e: Konva.KonvaEventObject<DragEvent>) => {
    const start = panStartRef.current;
    if (!start) return;

    const node = e.target;
    const deltaX = node.x() - start.rectX;
    const deltaY = node.y() - start.rectY;

    // Update element position: when full bounds moves by delta, element moves by same delta
    onElementDrag(start.elementX + deltaX, start.elementY + deltaY);
  };

  const onPanDragEnd = (e: Konva.KonvaEventObject<DragEvent>) => {
    const start = panStartRef.current;
    if (start && panGesture.end()) {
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
  };

  return {
    panStart,
    elementPositionRef,
    overlayCropRect,
    onPanDragStart,
    panDragBoundFunc,
    onPanDragMove,
    onPanDragEnd,
  };
}
