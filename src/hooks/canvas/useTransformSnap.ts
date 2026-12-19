import { useCallback, useEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import type Konva from 'konva';
import type { Element, Guide } from '../../types';
import { useProjectStore } from '../../stores/projectStore';
import type { SnapSettings } from '../../stores/snapStore';
import { calculateSnapLines, findTransformSnap, type SnapLines } from '../../utils/snapping';
import { canonicalNodeAttrs, frameFromNodeMatrix, type Matrix } from '../../utils/transformCommit';
import { useGestureSession } from '../../services/gestureSession';
import { MIN_TRANSFORM_SIZE } from '../../constants/canvasLayout';


interface TransformSnapOptions {
  stageRef: RefObject<Konva.Stage>;
  transformerRef: RefObject<Konva.Transformer>;
  /** Shift held (centered scaling), tracked by useCanvasModifierKeys. */
  isShiftPressedRef: MutableRefObject<boolean>;
  elements: Element[];
  /** Latest elements, read mid-gesture without adding `elements` to deps. */
  elementsRef: MutableRefObject<Element[]>;
  loadedImages: Map<string, HTMLImageElement>;
  selectedElementId: string | null;
  cropModeElementId: string | null;
  designSize: { width: number; height: number };
  totalDesignWidth: number;
  numSlides: number;
  snapEnabled: boolean;
  snapSettings: SnapSettings;
  setActiveGuides: (guides: Guide[]) => void;
  updateElement: (elementId: string, updates: Partial<Element>) => Promise<void>;
}

/**
 * Transformer attachment (which node gets resize/rotate handles) and the
 * resize gesture: centered scaling, edge/corner snapping, and the commit.
 */
export function useTransformSnap({
  stageRef,
  transformerRef,
  isShiftPressedRef,
  elements,
  elementsRef,
  loadedImages,
  selectedElementId,
  cropModeElementId,
  designSize,
  totalDesignWidth,
  numSlides,
  snapEnabled,
  snapSettings,
  setActiveGuides,
  updateElement,
}: TransformSnapOptions) {
  // Track active anchor for transform snapping
  const activeAnchorRef = useRef<string | null>(null);

  // Snap lines for the active transform. Computed once on transform start
  // (they depend only on other elements + slide geometry, which are frozen
  // during the gesture) and reused by every transform event.
  const transformSnapLinesRef = useRef<SnapLines | null>(null);

  // Resize/rotate is undo-safe: ⌘Z mid-gesture puts the node back.
  const transformGesture = useGestureSession();

  // Update transformer when selection changes
  useEffect(() => {
    if (!transformerRef.current || !stageRef.current) return;

    const stage = stageRef.current;
    const transformer = transformerRef.current;

    // Locked elements keep their (non-interactive) selection outline from
    // the renderer but get no resize/rotate handles.
    const isSelectedLocked = !!elements.find((el) => el.id === selectedElementId)?.locked;
    if (selectedElementId && !cropModeElementId && !isSelectedLocked) {
      const selectedNode = stage.findOne(`#${selectedElementId}`);
      if (selectedNode) {
        transformer.nodes([selectedNode]);
      } else {
        // Selected element no longer has a node (deleted, or consumed by
        // a fill/replace transfer). Without this, the transformer keeps
        // drawing its box around the destroyed node until the user
        // clicks elsewhere.
        transformer.nodes([]);
      }
      transformer.getLayer()?.batchDraw();
    } else {
      transformer.nodes([]);
      transformer.getLayer()?.batchDraw();
    }
    // The selected element reference is a dep because toggling contentRotation
    // 0 ↔ non-zero changes the renderer's node tree shape (plain image ↔
    // clipped group + proxy), remounting the node the transformer points at.
  }, [selectedElementId, cropModeElementId, loadedImages.get(selectedElementId ?? ''), elements.find((el) => el.id === selectedElementId)]);

  // Handle transform end
  const handleTransformEnd = useCallback(
    (elementId: string, e: Konva.KonvaEventObject<Event>) => {
      if (!transformGesture.end()) {
        // Cancelled by undo: the cancel already restored the node.
        setActiveGuides([]);
        activeAnchorRef.current = null;
        transformSnapLinesRef.current = null;
        return;
      }
      const node = e.target;
      const element = useProjectStore.getState().project?.elements.find((el) => el.id === elementId);
      // Flat photos draw their flip through the node's scale; other nodes
      // (straightened-photo proxy, placeholder group) are never mirrored.
      const isMirroredNode = node.getClassName() === 'Image';
      const flipX = isMirroredNode && !!element?.flipX;
      const flipY = isMirroredNode && !!element?.flipY;
      // From the full matrix, not scaleX/scaleY: the Transformer re-describes
      // a flipped node (see utils/transformCommit).
      const frame = frameFromNodeMatrix(
        node.getTransform().getMatrix() as unknown as Matrix,
        node.width(),
        node.height(),
        flipX,
        flipY,
        MIN_TRANSFORM_SIZE
      );

      // Imperatively sync the Konva node to the new committed state BEFORE
      // React dispatches the state update. Otherwise the node keeps the
      // Transformer's scale until React's commit — and React skips props
      // whose values didn't change (e.g. scaleX −1 → −1), so a decomposed
      // node would never be put back. Any paint in that window (combined with
      // cleared cache) would also show the pre-resize size for one frame.
      node.setAttrs(canonicalNodeAttrs(frame, flipX, flipY));

      // Clear guides, anchor ref, and this transform's snap lines
      setActiveGuides([]);
      activeAnchorRef.current = null;
      transformSnapLinesRef.current = null;

      updateElement(elementId, frame);
    },
    [updateElement, setActiveGuides, transformGesture]
  );

  const handleTransformStart = useCallback((e: Konva.KonvaEventObject<Event>) => {
    const transformer = transformerRef.current;
    if (transformer) {
      transformer.centeredScaling(isShiftPressedRef.current);
      // Store the active anchor name
      activeAnchorRef.current = transformer.getActiveAnchor() || null;
    }
    const node = transformer?.nodes()[0] ?? e.target;
    const start = {
      x: node.x(),
      y: node.y(),
      scaleX: node.scaleX(),
      scaleY: node.scaleY(),
      rotation: node.rotation(),
      skewX: node.skewX(),
      skewY: node.skewY(),
    };
    transformGesture.begin('transform', () => {
      // stopTransform fires transformend; the handler sees the cancel and
      // skips its commit. Then put the node back as it was picked up.
      transformer?.stopTransform();
      node.setAttrs(start);
      transformer?.forceUpdate();
      node.getLayer()?.batchDraw();
      setActiveGuides([]);
    });
    // Compute this transform's snap lines once (other elements + slide
    // geometry are frozen during the gesture) — same optimization as drag.
    transformSnapLinesRef.current = snapEnabled && selectedElementId
      ? calculateSnapLines(
          elements,
          selectedElementId,
          totalDesignWidth,
          designSize.height,
          snapSettings,
          designSize.width,
          numSlides
        )
      : null;
  }, [snapEnabled, selectedElementId, elements, totalDesignWidth, designSize.height, designSize.width, numSlides, snapSettings, transformGesture, setActiveGuides]);

  const handleTransform = useCallback((e: Konva.KonvaEventObject<Event>) => {
    const transformer = transformerRef.current;
    const isCenteredScaling = isShiftPressedRef.current;
    if (transformer) {
      transformer.centeredScaling(isCenteredScaling);
    }

    // Apply transform snapping
    if (!snapEnabled || !selectedElementId) return;

    const node = e.target;
    const anchorName = activeAnchorRef.current;

    // Skip snapping for rotation (rotater anchor) or if no anchor
    if (!anchorName || anchorName === 'rotater') return;

    // Resize snapping reasons in the element's unrotated box; for a tilted
    // frame that box is invisible and writing x/y back in parent axes moves
    // the frame. Until a rotation-aware version exists, don't snap tilted
    // frames. Read the STORE rotation: mid-resize Konva decomposes a flipX
    // node into rotation 180 / scaleY -1, which would wrongly skip flips.
    const selected = elementsRef.current.find((el) => el.id === selectedElementId);
    if (selected && ((selected.rotation % 360) + 360) % 360 !== 0) {
      setActiveGuides([]);
      return;
    }

    const scaleX = node.scaleX();
    const scaleY = node.scaleY();
    const originalWidth = node.width();
    const originalHeight = node.height();

    // Get current bounds in design coordinates
    // Note: node.x() and node.y() always return the top-left corner, even during centered scaling
    // Konva's centeredScaling mode automatically adjusts the top-left to keep center fixed
    const currentWidth = originalWidth * Math.abs(scaleX);
    const currentHeight = originalHeight * Math.abs(scaleY);

    // For centered scaling, calculate the center position (which should stay fixed)
    // The node's current position is the top-left after Konva's centered scaling adjustment
    const currentX = node.x();
    const currentY = node.y();
    const centerX = currentX + currentWidth / 2;
    const centerY = currentY + currentHeight / 2;

    // Bounds are always the top-left corner
    const boundsX = currentX;
    const boundsY = currentY;

    // Snap lines were computed once in handleTransformStart
    const snapLines = transformSnapLinesRef.current;
    if (!snapLines) return;

    // For centered scaling, check all edges (not just the ones being dragged)
    const effectiveAnchor = isCenteredScaling ? 'top-left-bottom-right' : anchorName;

    const snapResult = findTransformSnap(
      { x: boundsX, y: boundsY, width: currentWidth, height: currentHeight },
      effectiveAnchor,
      snapLines,
      10
    );

    // Apply snapped dimensions
    if (snapResult.guides.length > 0) {
      // Check if this is a corner anchor (aspect-ratio-locked resize)
      const isCornerAnchor = anchorName.includes('-') &&
        (anchorName.includes('top') || anchorName.includes('bottom')) &&
        (anchorName.includes('left') || anchorName.includes('right'));

      let finalWidth = snapResult.width;
      let finalHeight = snapResult.height;
      let finalX = snapResult.x;
      let finalY = snapResult.y;

      // For centered scaling or corner anchors, maintain aspect ratio
      if (isCenteredScaling || isCornerAnchor) {
        const aspectRatio = originalWidth / originalHeight;
        const widthChanged = Math.abs(snapResult.width - currentWidth) > 0.1;
        const heightChanged = Math.abs(snapResult.height - currentHeight) > 0.1;

        if (widthChanged && !heightChanged) {
          // Width was snapped - calculate height proportionally
          finalHeight = finalWidth / aspectRatio;
        } else if (heightChanged && !widthChanged) {
          // Height was snapped - calculate width proportionally
          finalWidth = finalHeight * aspectRatio;
        } else if (widthChanged && heightChanged) {
          // Both snapped - use the smaller scale factor to maintain aspect ratio
          const widthScale = snapResult.width / currentWidth;
          const heightScale = snapResult.height / currentHeight;

          if (widthScale < heightScale) {
            finalHeight = finalWidth / aspectRatio;
          } else {
            finalWidth = finalHeight * aspectRatio;
          }
        }

        if (isCenteredScaling) {
          // For centered scaling, recalculate position to keep center fixed
          // centerX/centerY is where the center should stay, so new top-left is center minus half the new size
          finalX = centerX - finalWidth / 2;
          finalY = centerY - finalHeight / 2;
        } else {
          // For non-centered corner anchors, adjust position based on anchor
          if (anchorName.includes('top')) {
            finalY = boundsY + currentHeight - finalHeight;
          }
          if (anchorName.includes('left')) {
            finalX = boundsX + currentWidth - finalWidth;
          }
        }
      }

      // Calculate and apply new scale factors
      const newScaleX = (finalWidth / originalWidth) * Math.sign(scaleX);
      const newScaleY = (finalHeight / originalHeight) * Math.sign(scaleY);

      node.scaleX(newScaleX);
      node.scaleY(newScaleY);

      // For centered scaling, we need to set the position to keep the center fixed
      // For non-centered scaling, we set position based on which anchor was dragged
      node.x(finalX);
      node.y(finalY);

      setActiveGuides(snapResult.guides);
    } else {
      setActiveGuides([]);
    }
  }, [snapEnabled, selectedElementId, setActiveGuides]);

  return { handleTransformStart, handleTransform, handleTransformEnd };
}
