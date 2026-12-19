import { useCallback, useMemo } from 'react';
import { Group, Rect } from 'react-konva';
import type Konva from 'konva';
import type { Element } from '../../types';
import type { SnapSettings } from '../../stores/snapStore';
import { useCropStore } from '../../stores/cropStore';
import { useGestureSession } from '../../services/gestureSession';
import { useCropRect } from '../../hooks/crop/useCropRect';
import { useCropSnapping } from '../../hooks/crop/useCropSnapping';
import { useCropEdgeHandles } from '../../hooks/crop/useCropEdgeHandles';
import { useCropCornerHandles } from '../../hooks/crop/useCropCornerHandles';
import { useCropPan } from '../../hooks/crop/useCropPan';
import { useCropHistorySync } from '../../hooks/crop/useCropHistorySync';
import { useCropConfirmKeys, useShiftPressedRef } from '../../hooks/crop/useCropKeyboard';
import { useCropZoom } from '../../hooks/crop/useCropZoom';
import { useCropRotationRefit } from '../../hooks/crop/useCropRotationRefit';
import { useCropRotationPreview } from '../../hooks/crop/useCropRotationPreview';
import { useLatest } from '../../hooks/crop/useLatest';
import { getCornerPosition, getHandlePosition } from '../../hooks/crop/cropHandlePositions';
import {
  commitCropSession,
  cropSessionToCanvas,
  getCropWindow,
  toCropSessionElement,
  toDisplayCrop,
  type CropSessionCommit,
} from '../../utils/photoFraming';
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
  const canvasElementRef = useLatest(canvasElement);
  // `contentRotation` (the Straighten value) is the DISPLAY angle — the tilt
  // the user sees — and is converted back to the stored angle on commit.
  const displayRotationRef = useLatest(contentRotation);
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

  // Live content rotation for callbacks (move compensation, the undo/redo
  // restore and rotation watcher, and the option+scroll zoom).
  const contentRotationLiveRef = useLatest(contentRotation);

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

  // Track shift key for proportional resizing
  const isShiftPressed = useShiftPressedRef();

  // Handle size
  const handleSize = 12;
  const handleColor = '#ffffff';
  const handleStroke = '#3b82f6';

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

  // Corner handle drag (adjusts both incident edges)
  const { handleCornerDrag } = useCropCornerHandles({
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
  });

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

  // Corner, edge and box drags are undo-safe: ⌘Z mid-drag stops the drag
  // and puts the crop back where the drag started, without touching history.
  const cropGesture = useGestureSession();
  const beginCropGesture = (kind: string, e: Konva.KonvaEventObject<DragEvent>) => {
    const node = e.target;
    const start = makeCropHistoryEntry();
    cropGesture.begin(`crop-${kind}`, () => {
      // Fires the drag's end handler, which sees the cancel and skips its
      // history entry.
      node.stopDrag();
      setActiveGuides([]);
      useCropStore.getState().restoreCropEntry(start);
    });
  };

  const handleCornerDragStart = (e: Konva.KonvaEventObject<DragEvent>) => beginCropGesture('corner', e);

  // Handle corner drag end - clear guides and commit history snapshot
  const handleCornerDragEnd = () => {
    setActiveGuides([]);
    if (!cropGesture.end()) return;
    useCropStore.getState().pushCropHistory(makeCropHistoryEntry());
  };

  const handleEdgeDragStartWithGesture = (e: Konva.KonvaEventObject<DragEvent>) => {
    handleDragStart();
    beginCropGesture('edge', e);
  };

  // Wrap edge drag end to also commit a history snapshot
  const handleEdgeDragEndWithHistory = () => {
    handleEdgeDragEnd();
    if (!cropGesture.end()) return;
    useCropStore.getState().pushCropHistory(makeCropHistoryEntry());
  };

  // option+pan (image under a stationary box) and the element-move watcher
  const {
    panStart,
    elementPositionRef,
    overlayCropRect,
    onPanDragStart,
    panDragBoundFunc,
    onPanDragMove,
    onPanDragEnd,
  } = useCropPan({
    element,
    fullBounds,
    fullBoundsX,
    fullBoundsY,
    cropRect,
    setCropRect,
    contentRotationLiveRef,
    onElementDrag,
    makeCropHistoryEntry,
  });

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

  const handleCropRectDragStart = (e: Konva.KonvaEventObject<DragEvent>) => beginCropGesture('box', e);

  const handleCropRectDragEnd = () => {
    setActiveGuides([]);
    if (!cropGesture.end()) return;
    useCropStore.getState().pushCropHistory(makeCropHistoryEntry());
  };

  // Undo/redo restore + Straighten history entries
  const { rotationRestoreInProgressRef, beginRotationDrag, endRotationDrag } = useCropHistorySync({
    elementPositionRef,
    contentRotation,
    contentRotationLiveRef,
    onElementDrag,
    onElementScale,
    onContentRotationChange,
    makeCropHistoryEntry,
  });

  // Listen for Enter/Escape keys; expose Apply to the toolbar
  useCropConfirmKeys({ onCancel, onCropConfirm, confirmCrop, applyRef });

  // Option/Alt + scroll wheel zoom
  const zoomRefs = useCropZoom({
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
  });

  // Zoom-to-fit when the Straighten angle changes
  const { reanchorRef } = useCropRotationRefit({
    cropRect,
    setCropRect,
    fullBounds,
    existingCropW,
    existingCropH,
    contentRotation,
    contentRotationLiveRef,
    rotationRestoreInProgressRef,
    zoomRefs,
    onElementScale,
  });

  // Content-rotation live preview (must stay the last layout effect)
  const { rotationPreviewRef, rotatedShadow } = useCropRotationPreview({
    canvasElement,
    element,
    canvasRotation,
    contentRotation,
    fullBounds,
    fullBoundsX,
    fullBoundsY,
    existingCropX,
    existingCropY,
    overlayCropRect,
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
          onDragStart={handleCropRectDragStart}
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
          onEdgeDragStart={handleEdgeDragStartWithGesture}
          onEdgeDrag={handleEdgeDrag}
          onEdgeDragEnd={handleEdgeDragEndWithHistory}
          onCornerDragStart={handleCornerDragStart}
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
          beginRotationDrag();
          // Pin the zoom reference to the state the gesture starts from, so
          // the whole drag scales against one fixed baseline and returning to
          // the starting angle returns to the starting size.
          reanchorRef.current();
        }}
        onRotateEnd={endRotationDrag}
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
        onDragStart={onPanDragStart}
        dragBoundFunc={panDragBoundFunc}
        onDragMove={onPanDragMove}
        onDragEnd={onPanDragEnd}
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
