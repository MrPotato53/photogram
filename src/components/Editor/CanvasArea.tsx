import { useRef, useEffect, useState, useMemo } from 'react';
import type Konva from 'konva';
import type { AspectRatio, Element } from '../../types';
import { useProjectStore } from '../../stores/projectStore';
import { useSlideStore } from '../../stores/slideStore';
import { useElementStore } from '../../stores/elementStore';
import { useSnapStore } from '../../stores/snapStore';
import { useCropStore } from '../../stores/cropStore';
import { usePanelStore } from '../../stores/panelStore';
import { slideBackdropStyle } from './CanvasSlideBackgrounds';
import { CanvasSlideIndicators } from './CanvasSlideIndicators';
import { CanvasZoomControls } from './CanvasZoomControls';
import { CanvasCropToolbar } from './CanvasCropToolbar';
import { CanvasContextMenu } from './CanvasContextMenu';
import { CanvasStage } from './CanvasStage';
import { CanvasAddSlideButtons, ADD_SLIDE_BUTTONS_RESERVE } from './CanvasAddSlideButtons';
import { DESIGN_HEIGHT, getDesignSize } from '../../utils/designConstants';
import { useCanvasZoom, useCanvasFileDrop, useCanvasImages, useCanvasMediaDrop, useCanvasFillMode } from '../../hooks/canvas';
import { useCanvasKeyboardBindings } from '../../hooks/canvas/useCanvasKeyboardBindings';
import { useCanvasViewport } from '../../hooks/canvas/useCanvasViewport';
import { useProjectViewMemory, useRememberedView } from '../../hooks/canvas/useProjectViewMemory';
import { useDropPreviewState } from '../../hooks/canvas/useDropPreviewState';
import { useCanvasSelectionClicks } from '../../hooks/canvas/useCanvasSelectionClicks';
import { useCanvasRasterPolicy } from '../../hooks/canvas/useCanvasRasterPolicy';
import { useMediaDragAffordance } from '../../hooks/canvas/useMediaDragAffordance';
import { useCanvasAutoScroll } from '../../hooks/canvas/useCanvasAutoScroll';
import { useSlideExport } from '../../hooks/canvas/useSlideExport';
import { useCanvasPan } from '../../hooks/canvas/useCanvasPan';
import {
  SLIDE_INDICATOR_GUTTER,
  useCanvasSizeObserver,
  useCanvasSlideScroll,
  type CanvasSize,
} from '../../hooks/canvas/useCanvasLayout';
import { useCropSession } from '../../hooks/canvas/useCropSession';
import { useCanvasContextMenu } from '../../hooks/canvas/useCanvasContextMenu';
import { useTransformSnap } from '../../hooks/canvas/useTransformSnap';
import { useCanvasModifierKeys } from '../../hooks/canvas/useCanvasModifierKeys';
import { useElementClamp } from '../../hooks/canvas/useElementClamp';
import { useElementDragController } from '../../hooks/canvas/useElementDragController';
import { CANVAS_SIDE_MARGIN, MAX_SLIDES } from '../../constants/canvasLayout';

interface CanvasAreaProps {
  aspectRatio: AspectRatio;
  onRenderSlideThumbnail?: (fn: (slideIndex: number) => string | null) => void;
  onRenderSlideForPreview?: (fn: (slideIndex: number, targetWidth: number) => string | null) => void;
}

// Scroll layout (see render): the scroll content is sized by layout alone
// (canvas + margins, never smaller than the viewport) and clips its
// children, so the absolutely positioned Konva Stage can never change the
// scroll extent. The Stage may cover any part of that content
// (useCanvasViewport), which is exactly the area the user can scroll to.

// Layout constants: SLIDE_INDICATOR_GUTTER (hooks/canvas/useCanvasLayout),
// CANVAS_SIDE_MARGIN (constants/canvasLayout), ADD_SLIDE_BUTTONS_RESERVE
// (CanvasAddSlideButtons).

export function CanvasArea({ aspectRatio, onRenderSlideThumbnail, onRenderSlideForPreview }: CanvasAreaProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const scrollContentRef = useRef<HTMLDivElement>(null);
  const stageContainerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage>(null);
  const transformerRef = useRef<Konva.Transformer>(null);
  const [canvasSize, setCanvasSize] = useState<CanvasSize>({ width: 0, height: 0 });

  // Design size is fixed based on aspect ratio (per slide)
  const designSize = getDesignSize(aspectRatio);

  const scale = canvasSize.height > 0 ? canvasSize.height / DESIGN_HEIGHT : 1;

  // Project store - use selectors to avoid re-renders from unrelated store changes
  const project = useProjectStore((s) => s.project);

  // Slide store
  const currentSlideIndex = useSlideStore((s) => s.currentSlideIndex);
  const setCurrentSlide = useSlideStore((s) => s.setCurrentSlide);
  const addSlide = useSlideStore((s) => s.addSlide);
  const removeSlide = useSlideStore((s) => s.removeSlide);

  // Element store
  const selectedElementId = useElementStore((s) => s.selectedElementId);
  const selectElement = useElementStore((s) => s.selectElement);
  const focusRequestId = useElementStore((s) => s.focusRequestId);
  const updateElement = useElementStore((s) => s.updateElement);
  const updateElementLocal = useElementStore((s) => s.updateElementLocal);

  // NOTE: draggingMediaId is NOT subscribed here — it would trigger a full
  // CanvasArea re-render on drag start (measured at >1.5s on large projects).
  // The two places that need it (drop-zone ring + Stage pointerEvents) are
  // toggled imperatively via refs in useMediaDragAffordance below.
  const backdropRef = useRef<HTMLDivElement>(null);

  // Snap store - activeGuides is subscribed directly in CanvasSnapGuides
  // to avoid re-rendering the entire CanvasArea on every guide change during drag
  const snapEnabled = useSnapStore((s) => s.snapEnabled);
  const snapSettings = useSnapStore((s) => s.snapSettings);
  const setActiveGuides = useSnapStore((s) => s.setActiveGuides);

  // Crop store
  const cropModeElementId = useCropStore((s) => s.cropModeElementId);
  const exitCropMode = useCropStore((s) => s.exitCropMode);

  const setProject = useProjectStore((s) => s.setProject);

  // Template picker open state lives in panelStore; the modal itself is
  // rendered by SlidesPanel. Only the setter is needed here for the
  // "Add slide from template" button below.
  const setIsTemplatePickerOpen = usePanelStore((s) => s.setTemplatePickerOpen);

  const slides = project?.slides || [];
  const elements = project?.elements || [];
  const numSlides = slides.length;

  // Latest elements for high-frequency drag handlers — lets handleDragMove
  // hit-test placeholder frames without adding `elements` to its deps
  // (which would re-render every CanvasElementRenderer on each change).
  const elementsRef = useRef(elements);
  elementsRef.current = elements;

  // Element lookup map for O(1) access by ID (replaces repeated .find() calls)
  const elementMap = useMemo(() => {
    const map = new Map<string, Element>();
    for (const el of elements) {
      map.set(el.id, el);
    }
    return map;
  }, [elements]);

  // Sorted elements for rendering (memoized to avoid re-sorting every render)
  const sortedElements = useMemo(
    () => [...elements].sort((a, b) => a.zIndex - b.zIndex),
    [elements]
  );

  // Total canvas width in design coordinates
  const totalDesignWidth = numSlides * designSize.width;

  // Image loading hook
  const loadedImages = useCanvasImages(elements);

  // Zoom hook (must be before other hooks that use zoomLevel)
  // Filled in by useCanvasViewport (declared later, next to the Stage
  // geometry) so zoom can re-fit the Stage in the same frame it scrolls.
  const viewportSyncRef = useRef<(() => void) | null>(null);
  // Per-project memory of zoom/scroll/slide (useProjectViewMemory).
  const projectId = project?.id ?? '';
  const rememberedView = useRememberedView(projectId);
  const { zoomLevel, zoomIn, zoomOut, resetZoom } = useCanvasZoom({
    scrollContainerRef,
    stageContainerRef,
    viewportSyncRef,
    initialZoom: rememberedView?.zoom,
  });
  useProjectViewMemory({
    projectId,
    remembered: rememberedView,
    scrollContainerRef,
    viewportSyncRef,
    zoomLevel,
    canvasHeight: canvasSize.height,
  });

  // Live photo-raster policy (canvas resolution preference + zoom).
  const rasterPolicyRef = useCanvasRasterPolicy({ stageRef, scrollContainerRef, zoomLevel, scale });

  // Track shift key for centered scaling
  const isShiftPressed = useRef(false);

  // Auto-scroll hook
  const { stopAutoScroll, updateScrollSpeed } = useCanvasAutoScroll({
    scrollContainerRef,
    canvasSize,
    zoomLevel,
  });

  // File drag-drop hook
  const { isFileDragOver } = useCanvasFileDrop({
    stageContainerRef,
    numSlides,
    canvasSize,
    scale,
    zoomLevel,
    designSize,
    totalDesignWidth,
  });

  // Drop-zone ring + Stage pointerEvents while a media-pool item is dragged.
  useMediaDragAffordance({ backdropRef, stageRef, isFileDragOver });

  // Fill mode hook (F-key fill, shared between media drop and element drag)
  // Replace mode hook (R-key replace, shared between media drop and element drag)
  // Swap mode (S-key swap, canvas element drags only)
  const { fillKeyRef, replaceKeyRef, swapKeyRef, getSwapTarget, fillLinesRef, getFillBoundsExcluding, getReplacementTarget } = useCanvasFillMode({
    elements,
    totalDesignWidth,
    designSize,
    numSlides,
  });

  const { fillPreviewListenerRef, replacePreviewListenerRef } = useCanvasMediaDrop({
    stageContainerRef,
    numSlides,
    canvasSize,
    scale,
    zoomLevel,
    designSize,
    totalDesignWidth,
    elements,
    fillKeyRef,
    replaceKeyRef,
    fillLinesRef,
    getReplacementTarget,
  });
  // F/R/S drop-target previews (media drops push them through the listener refs).
  const {
    fillPreview,
    setFillPreviewState,
    replacePreview,
    setReplacePreviewState,
    swapPreview,
    setSwapPreviewState,
  } = useDropPreviewState({ fillPreviewListenerRef, replacePreviewListenerRef });

  // Export hook - expose rendering functions to parent
  const { renderSlideThumbnail, renderSlideForPreview } = useSlideExport({ stageRef, project, scale });

  useEffect(() => {
    if (onRenderSlideThumbnail) {
      onRenderSlideThumbnail(renderSlideThumbnail);
    }
  }, [onRenderSlideThumbnail, renderSlideThumbnail]);

  useEffect(() => {
    if (onRenderSlideForPreview) {
      onRenderSlideForPreview(renderSlideForPreview);
    }
  }, [onRenderSlideForPreview, renderSlideForPreview]);

  // Canvas panning (space / middle mouse).
  useCanvasPan(scrollContainerRef);

  // Crop session: toolbar state, pan modifier, enter/exit seeding, and the
  // confirm / cancel handlers for CropOverlay and CanvasCropToolbar.
  const cropSession = useCropSession({
    cropModeElementId,
    elements,
    elementMap,
    updateElement,
    updateElementLocal,
    exitCropMode,
  });

  const { contextMenu, setContextMenu, handleContextMenu, handleStageContextMenu } = useCanvasContextMenu({
    selectedElementId,
    cropModeElementId,
    selectElement,
    scale,
    slideWidth: designSize.width,
    numSlides,
    currentSlideIndex,
  });

  useCanvasSizeObserver({ containerRef, aspectRatio, setCanvasSize });

  // Home-screen thumbnails are saved by services/projectThumbnail, which
  // renders from project data — so a save is never lost when this canvas
  // unmounts (the user leaving the project).

  // Transformer attachment + resize snapping.
  const { handleTransformStart, handleTransform, handleTransformEnd } = useTransformSnap({
    stageRef,
    transformerRef,
    isShiftPressedRef: isShiftPressed,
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
  });

  useCanvasModifierKeys({ cropModeElementId, isShiftPressedRef: isShiftPressed, setCropPanModifierPressed: cropSession.setCropPanModifierPressed });

  // Declared before the keyboard hook because nudges use it too.
  const { clampToVisibleBounds, updateElementClamped, updateElementLocalClamped, getLiveElement } = useElementClamp({
    elementMap,
    totalDesignWidth,
    designHeight: designSize.height,
    updateElement,
    updateElementLocal,
  });

  // Keyboard handling hook
  useCanvasKeyboardBindings({
    scrollContainerRef,
    stageContainerRef,
    selectedElementId,
    elements,
    cropModeElementId,
    selectElement,
    updateElementClamped,
    updateElementLocalClamped,
    getLiveElement,
    exitCropMode,
    setCropPanModifierPressed: cropSession.setCropPanModifierPressed,
    zoomIn,
    zoomOut,
    resetZoom,
    scale,
    zoomLevel,
    designSize,
    slideCount: slides.length,
    numSlides,
    currentSlideIndex,
    setCurrentSlide,
  });

  // Bring the current slide into view on slide change; centre an element on
  // an external focus request.
  useCanvasSlideScroll({
    scrollContainerRef,
    stageContainerRef,
    canvasSize,
    zoomLevel,
    scale,
    numSlides,
    currentSlideIndex,
    setCurrentSlide,
    slideWidth: designSize.width,
    focusRequestId,
    selectedElementId,
    elementMap,
  });

  // Click-to-select (elements) and click-to-deselect (empty stage).
  const { handleStageClick, handleElementClick } = useCanvasSelectionClicks({
    stageRef,
    elementMap,
    slideWidth: designSize.width,
    numSlides,
    selectElement,
    setCurrentSlide,
  });

  // Element drag with snapping and fill/replace/swap previews.
  const { handleDragStart, handleDragMove, handleDragEnd } = useElementDragController({
    stageRef,
    project,
    elements,
    elementsRef,
    elementMap,
    designSize,
    totalDesignWidth,
    numSlides,
    snapEnabled,
    snapSettings,
    setActiveGuides,
    clampToVisibleBounds,
    stopAutoScroll,
    updateScrollSpeed,
    fillKeyRef,
    replaceKeyRef,
    swapKeyRef,
    getFillBoundsExcluding,
    getReplacementTarget,
    getSwapTarget,
    setFillPreviewState,
    setReplacePreviewState,
    setSwapPreviewState,
    selectElement,
    setCurrentSlide,
    updateElement,
    updateElementLocal,
    setProject,
  });

  const handleAddSlide = () => {
    if (slides.length < MAX_SLIDES) {
      addSlide();
    }
  };

  const totalCanvasWidth = numSlides * canvasSize.width;

  // Konva Stage covers only the visible window (+ overscan) of the scroll
  // content; see utils/canvasViewport. Virtual origin = canvas top-left.
  const { windowRef: stageWindowRef, sync: syncViewport } = useCanvasViewport({
    viewportRef: containerRef,
    scrollContainerRef,
    scrollContentRef,
    stageContainerRef,
    stageRef,
    originLeft: CANVAS_SIDE_MARGIN,
    originTop: 0,
  });
  viewportSyncRef.current = syncViewport;
  const stageWindow = stageWindowRef.current ?? {
    x: 0,
    y: 0,
    width: totalCanvasWidth * zoomLevel,
    height: canvasSize.height * zoomLevel,
  };

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 overflow-hidden"
      onContextMenu={handleContextMenu}
    >
      {/* Scrollbar hidden; scrolling is by wheel / trackpad / pan. No
          elastic overscroll: the rubber-band pulled the canvas past its
          edges (phantom space) and the Stage window chased it. */}
      <div
        ref={scrollContainerRef}
        className="absolute inset-0 overflow-auto overscroll-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {/* Scroll content: canvas plus margins, at least the viewport's size
            (so the canvas centres when it fits, and never overflows to an
            unreachable side). overflow: clip keeps the Stage, which is
            absolutely positioned inside, from adding scroll extent. */}
        <div
          ref={scrollContentRef}
          className="relative flex"
          style={{
            width: 'max-content',
            minWidth: '100%',
            minHeight: '100%',
            paddingTop: SLIDE_INDICATOR_GUTTER,
            paddingRight: ADD_SLIDE_BUTTONS_RESERVE,
            overflow: 'clip',
          }}
        >
        <div
          ref={stageContainerRef}
          className="relative"
          style={{
            width: totalCanvasWidth * zoomLevel + 2 * CANVAS_SIDE_MARGIN,
            height: canvasSize.height * zoomLevel,
            paddingLeft: CANVAS_SIDE_MARGIN,
            paddingRight: CANVAS_SIDE_MARGIN,
            flexShrink: 0,
            // Auto margins centre in the free space and collapse to 0 when
            // there is none (unlike align-items: center, which overflows).
            margin: 'auto',
          }}
        >
          {/* Slide number indicators */}
          <CanvasSlideIndicators
            slides={slides}
            currentSlideIndex={currentSlideIndex}
            canvasSize={canvasSize}
            zoomLevel={zoomLevel}
            onSlideClick={setCurrentSlide}
            onSlideDelete={removeSlide}
          />

          {/* Canvas backdrop (slide backgrounds outside the stage window) */}
          <div
            ref={backdropRef}
            className={`absolute shadow-lg ${isFileDragOver ? 'ring-2 ring-theme-accent/50' : ''}`}
            style={{
              ...slideBackdropStyle(slides),
              left: CANVAS_SIDE_MARGIN,
              top: 0,
              width: totalCanvasWidth * zoomLevel,
              height: canvasSize.height * zoomLevel,
            }}
          />

          {/* Konva Stage */}
          {canvasSize.width > 0 && canvasSize.height > 0 && (
            <CanvasStage
              stageRef={stageRef}
              transformerRef={transformerRef}
              stageWindow={stageWindow}
              onStageMount={syncViewport}
              scale={scale}
              zoomLevel={zoomLevel}
              slides={slides}
              elements={elements}
              sortedElements={sortedElements}
              loadedImages={loadedImages}
              designSize={designSize}
              totalDesignWidth={totalDesignWidth}
              numSlides={numSlides}
              selectedElementId={selectedElementId}
              cropModeElementId={cropModeElementId}
              snapEnabled={snapEnabled}
              snapSettings={snapSettings}
              rasterPolicyRef={rasterPolicyRef}
              fillPreview={fillPreview}
              replacePreview={replacePreview}
              swapPreview={swapPreview}
              cropSession={cropSession}
              handleStageClick={handleStageClick}
              handleStageContextMenu={handleStageContextMenu}
              handleElementClick={handleElementClick}
              handleDragStart={handleDragStart}
              handleDragMove={handleDragMove}
              handleDragEnd={handleDragEnd}
              handleTransformStart={handleTransformStart}
              handleTransform={handleTransform}
              handleTransformEnd={handleTransformEnd}
            />
          )}

          {/* Add slide buttons */}
          <CanvasAddSlideButtons
            slideCount={slides.length}
            totalCanvasWidth={totalCanvasWidth}
            canvasHeight={canvasSize.height}
            zoomLevel={zoomLevel}
            onAddSlide={handleAddSlide}
            onAddSlideFromTemplate={() => setIsTemplatePickerOpen(true)}
          />
        </div>
        </div>
      </div>

      {/* Zoom controls */}
      <CanvasZoomControls
        zoomLevel={zoomLevel}
        onZoomIn={zoomIn}
        onZoomOut={zoomOut}
        onResetZoom={resetZoom}
      />

      {/* Crop toolbar */}
      <CanvasCropToolbar
        cropAspectRatio={cropSession.cropAspectRatio}
        showCustomRatio={cropSession.showCustomRatio}
        customRatioWidth={cropSession.customRatioWidth}
        customRatioHeight={cropSession.customRatioHeight}
        croppingFullBounds={cropSession.croppingFullBounds}
        contentRotation={cropSession.cropContentRotation}
        onContentRotationChange={cropSession.setCropContentRotation}
        onRatioChange={cropSession.setCropAspectRatio}
        onCustomRatioToggle={cropSession.handleCustomRatioToggle}
        onCustomWidthChange={cropSession.handleCustomWidthChange}
        onCustomHeightChange={cropSession.handleCustomHeightChange}
        onReset={cropSession.handleCropReset}
        onCancel={cropSession.handleCropCancel}
        onApply={() => cropSession.cropApplyRef.current?.()}
      />

      {/* Context menu - shows different items for elements vs empty canvas */}
      <CanvasContextMenu
        contextMenu={contextMenu}
        setContextMenu={setContextMenu}
        project={project}
        elements={elements}
        slides={slides}
        elementMap={elementMap}
        designSize={designSize}
        numSlides={numSlides}
        currentSlideIndex={currentSlideIndex}
      />
    </div>
  );
}
