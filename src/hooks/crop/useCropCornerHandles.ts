import type { MutableRefObject } from 'react';
import type Konva from 'konva';
import type { Guide } from '../../types';
import type { Bounds } from '../../utils/coordinates';
import { findTransformSnap, type SnapLines } from '../../utils/snapping';
import { limitRectToRotatedImage, rotatedImageBounds } from '../../utils/contentRotation';
import { getCornerPosition, type CropCorner } from './cropHandlePositions';

type CropRect = Bounds;

interface UseCropCornerHandlesOptions {
  cropRect: CropRect;
  setCropRect: (rect: CropRect) => void;
  aspectRatio: number | null;
  fullBounds: { width: number; height: number };
  fullBoundsX: number;
  fullBoundsY: number;
  handleSize: number;
  // Live Shift state (window key listener) — Shift locks the ratio.
  isShiftPressed: MutableRefObject<boolean>;
  contentRotation: number;
  snapEnabled: boolean;
  cropToCanvas: (rect: CropRect) => CropRect;
  getSnapLines: () => SnapLines;
  setActiveGuides: (guides: Guide[]) => void;
  clampCropRect: (rect: CropRect) => CropRect;
}

/**
 * Corner-handle drag for the crop overlay. Returns a plain per-render
 * handler (not memoised), exactly as when it lived inline in CropOverlay.
 */
export function useCropCornerHandles({
  cropRect,
  setCropRect,
  aspectRatio,
  fullBounds,
  fullBoundsX,
  fullBoundsY,
  handleSize,
  isShiftPressed,
  contentRotation,
  snapEnabled,
  cropToCanvas,
  getSnapLines,
  setActiveGuides,
  clampCropRect,
}: UseCropCornerHandlesOptions) {
  // Handle corner handle drag (adjusts both incident edges)
  // Free mode (no preset, no shift): corners freely change aspect ratio
  // Locked mode (preset selected OR shift held): corners maintain aspect ratio
  const handleCornerDrag = (corner: CropCorner, e: Konva.KonvaEventObject<DragEvent>) => {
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

  return { handleCornerDrag };
}
