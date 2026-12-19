import { useLayoutEffect, type MutableRefObject, type RefObject } from 'react';
import { Stage, Layer, Group, Transformer } from 'react-konva';
import type Konva from 'konva';
import type { Element, Slide } from '../../types';
import type { SnapSettings } from '../../stores/snapStore';
import type { RasterPolicy } from '../../utils/photoRaster';
import type { Bounds } from '../../utils/coordinates';
import type { useCropSession } from '../../hooks/canvas/useCropSession';
import { CropOverlay } from './CropOverlay';
import { CanvasSlideBackgrounds } from './CanvasSlideBackgrounds';
import { CanvasSnapGuides } from './CanvasSnapGuides';
import { CanvasElementRenderer } from './CanvasElementRenderer';
import { CanvasDropPreviews } from './CanvasDropPreviews';
import { MIN_TRANSFORM_SIZE } from '../../constants/canvasLayout';

interface CanvasStageProps {
  stageRef: RefObject<Konva.Stage>;
  transformerRef: RefObject<Konva.Transformer>;
  /** Visible window of the canvas the Stage covers (useCanvasViewport). */
  stageWindow: { x: number; y: number; width: number; height: number };
  /** Re-fits the Stage to the visible window (useCanvasViewport's sync). */
  onStageMount: () => void;
  scale: number;
  zoomLevel: number;
  slides: Slide[];
  elements: Element[];
  sortedElements: Element[];
  loadedImages: Map<string, HTMLImageElement>;
  designSize: { width: number; height: number };
  totalDesignWidth: number;
  numSlides: number;
  selectedElementId: string | null;
  cropModeElementId: string | null;
  snapEnabled: boolean;
  snapSettings: SnapSettings;
  rasterPolicyRef: MutableRefObject<RasterPolicy>;
  fillPreview: Bounds | null;
  replacePreview: Bounds | null;
  swapPreview: Bounds | null;
  cropSession: ReturnType<typeof useCropSession>;
  handleStageClick: (e: Konva.KonvaEventObject<MouseEvent>) => void;
  handleStageContextMenu: (e: Konva.KonvaEventObject<PointerEvent>) => void;
  handleElementClick: (elementId: string, e: Konva.KonvaEventObject<MouseEvent>) => void;
  handleDragStart: (elementId: string) => void;
  handleDragMove: (elementId: string, e: Konva.KonvaEventObject<DragEvent>) => void;
  handleDragEnd: (elementId: string, e: Konva.KonvaEventObject<DragEvent>) => void;
  handleTransformStart: (e: Konva.KonvaEventObject<Event>) => void;
  handleTransform: (e: Konva.KonvaEventObject<Event>) => void;
  handleTransformEnd: (elementId: string, e: Konva.KonvaEventObject<Event>) => void;
}

/**
 * The Konva Stage: slide backgrounds, elements, snap guides, drop previews,
 * the Transformer and the crop overlay. Handlers arrive from CanvasArea with
 * stable identities (CanvasElementRenderer is memoized on them).
 */
export function CanvasStage({
  stageRef,
  transformerRef,
  stageWindow,
  onStageMount,
  scale,
  zoomLevel,
  slides,
  elements,
  sortedElements,
  loadedImages,
  designSize,
  totalDesignWidth,
  numSlides,
  selectedElementId,
  cropModeElementId,
  snapEnabled,
  snapSettings,
  rasterPolicyRef,
  fillPreview,
  replacePreview,
  swapPreview,
  cropSession,
  handleStageClick,
  handleStageContextMenu,
  handleElementClick,
  handleDragStart,
  handleDragMove,
  handleDragEnd,
  handleTransformStart,
  handleTransform,
  handleTransformEnd,
}: CanvasStageProps) {
  // react-konva can build a new Konva Stage in the same div without this
  // component re-rendering (React's dev double-mount re-runs its mount
  // effect a task later). That Stage starts from the props of the first
  // render, not the window useCanvasViewport applied imperatively, so the
  // content sat off the backdrop until the next scroll. This effect sits in
  // the same mount as the Stage and runs after it (children first), so it
  // re-applies the window whenever the Stage is recreated.
  useLayoutEffect(() => {
    onStageMount();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Stage
      ref={stageRef}
      width={stageWindow.width}
      height={stageWindow.height}
      style={{
        // left/top are owned by useCanvasViewport (follows scroll
        // without re-rendering); keep them out of React's style.
        position: 'absolute',
        // CanvasSlideIndicators (a DOM sibling within the same
        // positioned ancestor) sets z-30, which always paints above
        // this z-index:auto Stage regardless of DOM order — so the
        // crop rotation dial (drawn on this canvas) rendered under
        // it. Only bump while actively cropping, so normal editing
        // keeps the original stacking (elements below the tabs).
        zIndex: cropModeElementId ? 40 : undefined,
      }}
      onClick={handleStageClick}
      onContextMenu={handleStageContextMenu}
    >
      <Layer
        scaleX={scale * zoomLevel}
        scaleY={scale * zoomLevel}
        x={-stageWindow.x}
        y={-stageWindow.y}
      >
        {/* Slide background colours */}
        <CanvasSlideBackgrounds
          slides={slides}
          slideWidth={designSize.width}
          slideHeight={designSize.height}
        />
        {/* Clip group keeps element images within canvas bounds while
            allowing the Transformer (outside this Group) to draw handles beyond */}
        <Group
          clipFunc={(ctx) => {
            ctx.rect(0, 0, totalDesignWidth, designSize.height);
          }}
        >
          {/* Render all elements sorted by zIndex */}
          {sortedElements.map((element) => {
              const loadedImage = loadedImages.get(element.id);
              return (
                <CanvasElementRenderer
                  key={element.id}
                  element={element}
                  loadedImage={loadedImage || null}
                  isSelected={selectedElementId === element.id}
                  isBeingCropped={cropModeElementId === element.id}
                  onElementClick={handleElementClick}
                  onDragStart={handleDragStart}
                  onDragMove={handleDragMove}
                  onDragEnd={handleDragEnd}
                  onTransformEnd={handleTransformEnd}
                  cropModeElementId={cropModeElementId}
                  rasterPolicyRef={rasterPolicyRef}
                />
              );
            })}
        </Group>

        {/* Snap guides and slide separators */}
        <CanvasSnapGuides
          designSize={designSize}
          totalDesignWidth={totalDesignWidth}
          numSlides={numSlides}
          scale={scale}
          zoomLevel={zoomLevel}
          elements={elements}
        />

        {/* Fill / replace / swap drop-target previews */}
        <CanvasDropPreviews
          fillPreview={fillPreview}
          replacePreview={replacePreview}
          swapPreview={swapPreview}
          scale={scale}
          zoomLevel={zoomLevel}
        />

        {/* Transformer */}
        {!cropModeElementId && (
          <Transformer
            ref={transformerRef}
            boundBoxFunc={(oldBox, newBox) => {
              // The box is in screen pixels; the minimum is in design pixels
              // (the same one the commit clamps to), so scale it by the
              // layer's on-screen scale.
              const layerScale = transformerRef.current?.getLayer()?.getAbsoluteScale().x ?? 1;
              const minSize = MIN_TRANSFORM_SIZE * layerScale;
              if (Math.abs(newBox.width) < minSize || Math.abs(newBox.height) < minSize) {
                return oldBox;
              }
              return newBox;
            }}
            rotateEnabled={true}
            // Dragging a handle past the opposite edge would mirror
            // the node — a state no element field describes. Flip has
            // its own command.
            flipEnabled={false}
            rotationSnaps={[0, 90, 180, 270]}
            rotationSnapTolerance={5}
            onTransformStart={handleTransformStart}
            onTransform={handleTransform}
            enabledAnchors={[
              'top-left',
              'top-right',
              'bottom-left',
              'bottom-right',
              'middle-left',
              'middle-right',
              'top-center',
              'bottom-center',
            ]}
          />
        )}

        {/* Crop overlay */}
        {cropSession.croppingElement && cropSession.croppingFullBounds && (
          <>
            <CropOverlay
              element={cropSession.croppingElement}
              fullBounds={cropSession.croppingFullBounds}
              aspectRatio={cropSession.cropAspectRatio}
              onCropConfirm={cropSession.handleCropConfirm}
              onCancel={cropSession.handleCropCancel}
              panModifierPressed={cropSession.cropPanModifierPressed}
              onElementDrag={cropSession.handleCropElementDrag}
              onElementScale={cropSession.handleCropElementScale}
              snapEnabled={snapEnabled}
              snapSettings={snapSettings}
              elements={elements}
              totalDesignWidth={totalDesignWidth}
              canvasHeight={designSize.height}
              slideWidth={designSize.width}
              numSlides={numSlides}
              layerScale={scale * zoomLevel}
              resetKey={cropSession.cropResetKey}
              contentRotation={cropSession.cropContentRotation}
              onContentRotationChange={cropSession.setCropContentRotation}
              applyRef={cropSession.cropApplyRef}
            />
          </>
        )}
      </Layer>
    </Stage>
  );
}
