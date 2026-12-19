import { useRef, useCallback } from 'react';
import type Konva from 'konva';
import type { Bounds } from '../../utils/coordinates';
import type { Guide } from '../../types';
import { limitRectToRotatedImage, rotatedImageBounds } from '../../utils/contentRotation';

type CropRect = Bounds;

interface UseCropEdgeHandlesOptions {
  cropRect: CropRect;
  setCropRect: (rect: CropRect) => void;
  aspectRatio: number | null;
  fullBounds: { width: number; height: number };
  handleSize: number;
  clampCropRect: (rect: CropRect) => CropRect;
  snapCropRectTransform: (rect: CropRect, anchor: string) => { rect: CropRect; guides: Guide[] };
  setActiveGuides: (guides: Guide[]) => void;
  getHandlePosition: (edge: 'top' | 'bottom' | 'left' | 'right', rect: CropRect) => { x: number; y: number };
  // Straighten angle. When non-zero the image is a tilted quad: handles
  // pre-clamp to its bounding box and then stop the dragged edge exactly at
  // the tilted edge, instead of the unrotated [0, fullBounds] box (which
  // made it impossible to widen the window over the whole rotated image).
  contentRotation: number;
}

/**
 * Hook for managing edge handle dragging in crop overlay
 */
export function useCropEdgeHandles({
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
}: UseCropEdgeHandlesOptions) {
  // Track croprect at beginning of drag for absolute positioning
  const dragSnapshot = useRef<{
    rect: CropRect;
    centerX: number;
    centerY: number;
  } | null>(null);

  const handleDragStart = useCallback(() => {
    dragSnapshot.current = {
      rect: { ...cropRect },
      centerX: cropRect.x + cropRect.width / 2,
      centerY: cropRect.y + cropRect.height / 2,
    };
  }, [cropRect]);

  const handleEdgeDrag = useCallback((
    edge: 'top' | 'bottom' | 'left' | 'right',
    e: Konva.KonvaEventObject<MouseEvent>
  ) => {
    const node = e.target;
    const snapshot = dragSnapshot.current;
    if (!snapshot) return;

    const snapRect = snapshot.rect;
    let newRect = { ...snapRect };
    // Image extent the handles may reach: [0, fullBounds] upright, the
    // rotated image's bounding box when straightened.
    const b = rotatedImageBounds(fullBounds.width, fullBounds.height, contentRotation);
    const boundsH = b.maxY - b.minY;
    const boundsW = b.maxX - b.minX;

    if (aspectRatio !== null) {
      // Locked mode: edge drag maintains aspect ratio
      const isHorizontal = edge === 'left' || edge === 'right';

      if (isHorizontal) {
        const rightEdge = snapRect.x + snapRect.width;
        let newWidth: number;
        let newX = snapRect.x;

        if (edge === 'left') {
          const dragX = node.x() + handleSize / 4;
          newX = Math.max(b.minX, Math.min(dragX, rightEdge - 20));
          newWidth = rightEdge - newX;
        } else {
          const dragX = node.x() + handleSize / 4;
          newWidth = Math.max(20, Math.min(dragX - snapRect.x, b.maxX - snapRect.x));
        }

        let newHeight = newWidth / aspectRatio;
        const centerY = snapshot.centerY;
        let newY = centerY - newHeight / 2;

        if (newY < b.minY) {
          newY = b.minY;
          newHeight = Math.min(newHeight, boundsH);
          newWidth = newHeight * aspectRatio;
          if (edge === 'left') newX = rightEdge - newWidth;
        }
        if (newY + newHeight > b.maxY) {
          newY = b.maxY - newHeight;
          if (newY < b.minY) {
            newY = b.minY;
            newHeight = boundsH;
            newWidth = newHeight * aspectRatio;
          }
          if (edge === 'left') newX = rightEdge - newWidth;
        }

        newRect = { x: newX, y: newY, width: newWidth, height: newHeight };
      } else {
        const bottomEdge = snapRect.y + snapRect.height;
        let newHeight: number;
        let newY = snapRect.y;

        if (edge === 'top') {
          const dragY = node.y() + handleSize / 4;
          newY = Math.max(b.minY, Math.min(dragY, bottomEdge - 20));
          newHeight = bottomEdge - newY;
        } else {
          const dragY = node.y() + handleSize / 4;
          newHeight = Math.max(20, Math.min(dragY - snapRect.y, b.maxY - snapRect.y));
        }

        let newWidth = newHeight * aspectRatio;
        const centerX = snapshot.centerX;
        let newX = centerX - newWidth / 2;

        if (newX < b.minX) {
          newX = b.minX;
          newWidth = Math.min(newWidth, boundsW);
          newHeight = newWidth / aspectRatio;
          if (edge === 'top') newY = bottomEdge - newHeight;
        }
        if (newX + newWidth > b.maxX) {
          newX = b.maxX - newWidth;
          if (newX < b.minX) {
            newX = b.minX;
            newWidth = boundsW;
            newHeight = newWidth / aspectRatio;
          }
          if (edge === 'top') newY = bottomEdge - newHeight;
        }

        newRect = { x: newX, y: newY, width: newWidth, height: newHeight };
      }
    } else {
      // Free mode: edges only adjust single dimension
      switch (edge) {
        case 'left': {
          const dragX = node.x() + handleSize / 4;
          const rightEdge = snapRect.x + snapRect.width;
          const newX = Math.max(b.minX, Math.min(dragX, rightEdge - 20));
          newRect = { ...snapRect, x: newX, width: rightEdge - newX };
          break;
        }
        case 'right': {
          const dragX = node.x() + handleSize / 4;
          const newWidth = Math.max(20, Math.min(dragX - snapRect.x, b.maxX - snapRect.x));
          newRect = { ...snapRect, width: newWidth };
          break;
        }
        case 'top': {
          const dragY = node.y() + handleSize / 4;
          const bottomEdge = snapRect.y + snapRect.height;
          const newY = Math.max(b.minY, Math.min(dragY, bottomEdge - 20));
          newRect = { ...snapRect, y: newY, height: bottomEdge - newY };
          break;
        }
        case 'bottom': {
          const dragY = node.y() + handleSize / 4;
          const newHeight = Math.max(20, Math.min(dragY - snapRect.y, b.maxY - snapRect.y));
          newRect = { ...snapRect, height: newHeight };
          break;
        }
      }
    }

    // Apply snapping
    const snapResult = snapCropRectTransform(newRect, edge);
    newRect = snapResult.rect;
    setActiveGuides(snapResult.guides);

    // Straightened: stop the dragged edge(s) at the tilted image edge while
    // the others stay put. Upright: the plain axis clamp.
    const clamped = contentRotation
      ? limitRectToRotatedImage(
          fullBounds.width,
          fullBounds.height,
          contentRotation,
          snapRect,
          newRect,
          aspectRatio !== null
        )
      : clampCropRect(newRect);
    setCropRect(clamped);

    // Update snapshot
    dragSnapshot.current = {
      rect: { ...clamped },
      centerX: clamped.x + clamped.width / 2,
      centerY: clamped.y + clamped.height / 2,
    };

    // Reset handle position
    const handlePos = getHandlePosition(edge, clamped);
    const isHorizontal = edge === 'left' || edge === 'right';
    node.x(handlePos.x - (isHorizontal ? handleSize / 4 : handleSize));
    node.y(handlePos.y - (isHorizontal ? handleSize : handleSize / 4));
  }, [
    aspectRatio,
    fullBounds,
    handleSize,
    clampCropRect,
    snapCropRectTransform,
    setActiveGuides,
    setCropRect,
    getHandlePosition,
    contentRotation,
  ]);

  const handleEdgeDragEnd = useCallback(() => {
    dragSnapshot.current = null;
  }, []);

  return {
    handleDragStart,
    handleEdgeDrag,
    handleEdgeDragEnd,
  };
}

