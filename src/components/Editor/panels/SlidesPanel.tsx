import { useRef, useState, useEffect, useCallback } from 'react';
import { Stage, Layer, Group, Image as KonvaImage, Rect } from 'react-konva';
import { convertFileSrc } from '@tauri-apps/api/core';
import type { Element, MediaItem } from '../../../types';
import { useProjectStore } from '../../../stores/projectStore';
import { useSlideStore } from '../../../stores/slideStore';
import { useElementStore } from '../../../stores/elementStore';
import { usePanelStore } from '../../../stores/panelStore';
import { useTemplatesStore } from '../../../stores/templatesStore';
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from '../../common/ContextMenu';
import { useColorPopoverStore } from '../../../stores/colorPopoverStore';
import { getSlideBackground } from '../../../utils/slideBackground';
import { getBorder, getBorderRect } from '../../../utils/photoBorder';

import { planPhotoDraw } from '../../../utils/konvaPhotoProps';
import { getCachedImage, preloadImage } from '../../../utils/imageCache';
import { DESIGN_HEIGHT, getDesignSize } from '../../../utils/designConstants';
import { MAX_SLIDES } from '../../../constants/canvasLayout';
import { useGestureSession } from '../../../services/gestureSession';
const THUMBNAIL_HEIGHT = 80;

interface SlidePreviewProps {
  slideIndex: number;
  backgroundColor: string;
  elements: Element[];
  designSize: { width: number; height: number };
  isSelected: boolean;
  isDragging: boolean;
  dropIndicator: 'left' | 'right' | null;
  showDeleteButton: boolean;
  onClick: () => void;
  onMouseDown: (e: React.MouseEvent) => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onDelete: () => void;
  canDelete: boolean;
  renderVersion: number;
}

function SlidePreview({
  slideIndex,
  backgroundColor,
  elements,
  designSize,
  isSelected,
  isDragging,
  dropIndicator,
  showDeleteButton,
  onClick,
  onMouseDown,
  onContextMenu,
  onDelete,
  canDelete,
  renderVersion,
}: SlidePreviewProps) {
  const [loadedImages, setLoadedImages] = useState<Map<string, HTMLImageElement>>(new Map());
  const project = useProjectStore((s) => s.project);

  const thumbnailWidth = (THUMBNAIL_HEIGHT * designSize.width) / designSize.height;
  const scale = THUMBNAIL_HEIGHT / DESIGN_HEIGHT;

  // Filter elements that are visible on this slide
  const slideElements = elements.filter((element) => {
    const borderWidth = getBorder(element)?.width ?? 0;
    const elementLeft = element.x - borderWidth;
    const elementRight = element.x + element.width + borderWidth;
    const slideLeft = slideIndex * designSize.width;
    const slideRight = (slideIndex + 1) * designSize.width;
    return elementRight > slideLeft && elementLeft < slideRight;
  });

  // Create a stable key for image-relevant data only (id + mediaId + assetPath)
  // This avoids re-running image loading when only positions change (during drag)
  const imageRelevantKey = slideElements
    .filter((el) => el.type === 'photo' && el.mediaId)
    .map((el) => `${el.id}:${el.mediaId}:${el.assetPath || ''}`)
    .join('|');

  // Track last processed key to skip redundant work
  const lastProcessedKeyRef = useRef<string>('');

  // Load images for elements on this slide - only when image-relevant data changes
  useEffect(() => {
    // Skip if nothing image-relevant changed
    if (imageRelevantKey === lastProcessedKeyRef.current && loadedImages.size > 0) {
      return;
    }
    lastProcessedKeyRef.current = imageRelevantKey;

    const loadImages = async () => {
      const newLoadedImages = new Map<string, HTMLImageElement>();
      let hasChanges = false;

      // id → media, first occurrence wins (same result as mediaPool.find).
      const mediaById = new Map<string, MediaItem>();
      for (const m of project?.mediaPool ?? []) {
        if (!mediaById.has(m.id)) mediaById.set(m.id, m);
      }
      const entries = slideElements
        .filter((element) => element.type === 'photo' && element.mediaId)
        .map((element) => {
          const media = mediaById.get(element.mediaId!);
          // THUMBNAIL FIRST. These tiles are ~80px tall, but `assetPath` is
          // the element's full-resolution embedded copy — decoding those was
          // the whole reason opening this panel took seconds. The pool
          // thumbnail is generated from the same media, so it is the correct
          // image, just at a sane size. Fall back only when there isn't one
          // yet (import still running) or the element predates the pool entry.
          const imagePath =
            media?.thumbnailPath || element.assetPath || media?.filePath || null;
          // Cache key includes mediaId/assetPath so a replace (same element id,
          // new media) busts the prior loaded image instead of reusing the old one.
          const cacheKey = `${element.id}:${element.mediaId}:${element.assetPath || ''}`;
          return { cacheKey, imagePath };
        })
        .filter((entry): entry is { cacheKey: string; imagePath: string } => !!entry.imagePath);

      // Pass 1 — synchronous. Anything already decoded paints on THIS frame,
      // so opening the panel shows content immediately instead of waiting on
      // a promise for images that are sitting in the cache already.
      for (const { cacheKey, imagePath } of entries) {
        const existing = loadedImages.get(cacheKey);
        const ready =
          existing && existing.complete && existing.naturalWidth > 0
            ? existing
            : getCachedImage(convertFileSrc(imagePath));
        if (ready) {
          newLoadedImages.set(cacheKey, ready);
          if (!existing) hasChanges = true;
        }
      }
      if (hasChanges || newLoadedImages.size !== loadedImages.size) {
        setLoadedImages(new Map(newLoadedImages));
      }

      // Pass 2 — publish each remaining image AS IT LANDS rather than waiting
      // for the slowest one. A single batched update at the end is what made
      // the panel look frozen until everything was ready.
      await Promise.all(
        entries
          .filter(({ cacheKey }) => !newLoadedImages.has(cacheKey))
          .map(async ({ cacheKey, imagePath }) => {
            const img = await preloadImage(convertFileSrc(imagePath));
            if (!img || !img.complete || img.naturalWidth === 0) return;
            setLoadedImages((prev) => {
              const next = new Map(prev);
              next.set(cacheKey, img);
              return next;
            });
          })
      );
    };

    loadImages();
  }, [imageRelevantKey, project?.mediaPool, renderVersion]);

  const slideOffsetX = slideIndex * designSize.width;

  return (
    <div
      className="relative flex-shrink-0 cursor-grab active:cursor-grabbing"
      style={{ width: thumbnailWidth, height: THUMBNAIL_HEIGHT }}
      data-slide-index={slideIndex}
      onMouseDown={onMouseDown}
      onClick={onClick}
      onContextMenu={onContextMenu}
    >
      {/* Drop indicator - left */}
      {dropIndicator === 'left' && (
        <div className="absolute left-0 top-0 bottom-0 w-1 bg-theme-accent -translate-x-2 z-20 rounded" />
      )}
      {/* Drop indicator - right */}
      {dropIndicator === 'right' && (
        <div className="absolute right-0 top-0 bottom-0 w-1 bg-theme-accent translate-x-2 z-20 rounded" />
      )}
      {/* Slide content */}
      <div
        className={`w-full h-full rounded overflow-hidden transition-all pointer-events-none ${
          isSelected ? 'ring-2 ring-theme-accent' : 'ring-1 ring-theme-border-hover hover:ring-theme-text-muted'
        } ${isDragging ? 'opacity-50' : ''}`}
      >
        <Stage width={thumbnailWidth} height={THUMBNAIL_HEIGHT} listening={false}>
        <Layer listening={false}>
          {/* Slide background */}
          <Rect x={0} y={0} width={thumbnailWidth} height={THUMBNAIL_HEIGHT} fill={backgroundColor} listening={false} />

          {/* Design space → thumbnail space. Doing it as one Group transform
              (rather than multiplying every coordinate) means elements can be
              drawn from the SHARED draw plan exactly as the canvas draws
              them — which is what keeps thumbnails from quietly falling
              behind when a new image property lands. */}
          <Group x={-slideOffsetX * scale} scaleX={scale} scaleY={scale} listening={false}>
            {slideElements
              .sort((a, b) => a.zIndex - b.zIndex)
              .map((element) => {
                const cacheKey = `${element.id}:${element.mediaId}:${element.assetPath || ''}`;
                const loadedImage = loadedImages.get(cacheKey);
                const border = getBorder(element);
                const borderRect = border ? (
                  <Rect
                    key={`${element.id}-border`}
                    {...getBorderRect(element, border)}
                    listening={false}
                    perfectDrawEnabled={false}
                  />
                ) : null;
                // Empty frames (and photos still loading) show just their border.
                if (!loadedImage) return borderRect;

                const plan = planPhotoDraw(
                  element,
                  loadedImage.naturalWidth,
                  loadedImage.naturalHeight
                );

                if (plan.kind === 'rotated') {
                  return [
                    borderRect,
                    <Group
                      key={element.id}
                      {...plan.clip}
                      clipFunc={(ctx) => {
                        ctx.rect(0, 0, element.width, element.height);
                      }}
                      listening={false}
                    >
                      <KonvaImage
                        image={loadedImage}
                        {...plan.image}
                        listening={false}
                        perfectDrawEnabled={false}
                      />
                    </Group>,
                  ];
                }

                return [
                  borderRect,
                  <KonvaImage
                    key={element.id}
                    image={loadedImage}
                    {...plan.image}
                    listening={false}
                    perfectDrawEnabled={false}
                  />,
                ];
              })}
          </Group>
        </Layer>
        </Stage>

        {/* Slide number badge */}
        <div className="absolute bottom-1 left-1 px-1 py-0.5 text-[11px] bg-black/60 text-white rounded">
          {slideIndex + 1}
        </div>
      </div>
      {/* Delete button - only shown on right-click */}
      {canDelete && showDeleteButton && (
        <button
          className="absolute top-1 right-1 w-4 h-4 flex items-center justify-center bg-theme-danger/80 hover:bg-theme-danger text-theme-on-accent rounded-full transition-opacity z-20 pointer-events-auto"
          onMouseDown={(e) => {
            // Prevent drag from starting
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          title="Delete slide"
        >
          <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      )}
    </div>
  );
}

export function SlidesPanel() {
  const project = useProjectStore((s) => s.project);
  const currentSlideIndex = useSlideStore((s) => s.currentSlideIndex);
  const setCurrentSlide = useSlideStore((s) => s.setCurrentSlide);
  const addSlide = useSlideStore((s) => s.addSlide);
  const removeSlide = useSlideStore((s) => s.removeSlide);
  const reorderSlides = useSlideStore((s) => s.reorderSlides);
  const duplicateSlide = useSlideStore((s) => s.duplicateSlide);
  const slidesOpen = usePanelStore((s) => s.panels.slides.isOpen);
  const togglePanel = usePanelStore((s) => s.togglePanel);

  const templates = useTemplatesStore((s) => s.templates);
  const saveSlideAsTemplate = useTemplatesStore((s) => s.saveSlideAsTemplate);

  // Template picker modal itself is rendered in EditorLayout so the
  // Cmd+Shift+T shortcut works even when the slides panel is collapsed.
  // This panel still uses the same store flag to open it via its own button.
  const setIsTemplatePickerOpen = usePanelStore((s) => s.setTemplatePickerOpen);

  const containerRef = useRef<HTMLDivElement>(null);
  const slidesContainerRef = useRef<HTMLDivElement>(null);
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const [dropTargetIndex, setDropTargetIndex] = useState<number | null>(null);
  const [dropSide, setDropSide] = useState<'left' | 'right' | null>(null);
  const [renderVersion, setRenderVersion] = useState(0);
  const [shouldCenter, setShouldCenter] = useState(true);
  const [contextMenuSlideIndex, setContextMenuSlideIndex] = useState<number | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    isOpen: boolean;
    position: { x: number; y: number };
    slideIndex: number;
  }>({ isOpen: false, position: { x: 0, y: 0 }, slideIndex: 0 });
  const [dragPosition, setDragPosition] = useState<{ x: number; y: number } | null>(null);
  const [hasFocus, setHasFocus] = useState(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Drag state refs
  const isDraggingRef = useRef(false);
  const dragStartPos = useRef<{ x: number; y: number } | null>(null);
  const pendingDragIndex = useRef<number | null>(null);
  const DRAG_THRESHOLD = 5; // pixels before drag starts

  // State to track when global listeners should be attached (for slide drag)
  const [isSlideDragPending, setIsSlideDragPending] = useState(false);

  const slides = project?.slides || [];
  const elements = project?.elements || [];

  const designSize = project ? getDesignSize(project.aspectRatio) : { width: 1920, height: 1080 };

  const thumbnailWidth = (THUMBNAIL_HEIGHT * designSize.width) / designSize.height;

  // Check if content should be centered
  useEffect(() => {
    const checkCentering = () => {
      if (containerRef.current && slidesContainerRef.current) {
        const containerWidth = containerRef.current.clientWidth;
        const slidesWidth = slidesContainerRef.current.scrollWidth;
        setShouldCenter(slidesWidth <= containerWidth);
      }
    };

    checkCentering();
    const resizeObserver = new ResizeObserver(checkCentering);
    if (containerRef.current) {
      resizeObserver.observe(containerRef.current);
    }
    return () => resizeObserver.disconnect();
  }, [slides.length, thumbnailWidth]);

  // Debounced re-render when elements change
  useEffect(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    debounceTimerRef.current = setTimeout(() => {
      setRenderVersion((v) => v + 1);
    }, 3000);

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, [elements]);

  // Calculate drop target based on mouse position
  const calculateDropTarget = useCallback((clientX: number): { index: number; side: 'left' | 'right' } | null => {
    if (!slidesContainerRef.current) return null;

    const slideElements = slidesContainerRef.current.querySelectorAll('[data-slide-index]');
    for (const el of slideElements) {
      const rect = el.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right) {
        const index = parseInt(el.getAttribute('data-slide-index') || '0', 10);
        const midpoint = rect.left + rect.width / 2;
        const side = clientX < midpoint ? 'left' : 'right';
        return { index, side };
      }
    }
    return null;
  }, []);

  const slideGesture = useGestureSession();
  const resetSlideDrag = useCallback(() => {
    isDraggingRef.current = false;
    pendingDragIndex.current = null;
    dragStartPos.current = null;
    setDraggedIndex(null);
    setDropTargetIndex(null);
    setDropSide(null);
    setDragPosition(null);
    setIsSlideDragPending(false);
    document.body.style.cursor = '';
  }, []);

  // Handle mouse move during drag (with threshold)
  // ONLY attach listeners when a slide drag is pending/active
  useEffect(() => {
    // Don't attach listeners unless we have a pending or active slide drag
    if (!isSlideDragPending) return;

    const handleMouseMove = (e: MouseEvent) => {
      // Check if we have a pending drag that hasn't started yet
      if (pendingDragIndex.current !== null && dragStartPos.current && !isDraggingRef.current) {
        const dx = e.clientX - dragStartPos.current.x;
        const dy = e.clientY - dragStartPos.current.y;
        const distance = Math.sqrt(dx * dx + dy * dy);

        // Only start actual drag after threshold
        if (distance >= DRAG_THRESHOLD) {
          isDraggingRef.current = true;
          // Undo-safe: ⌘Z mid-drag abandons the reorder.
          slideGesture.begin('slide-reorder', resetSlideDrag);
          setDraggedIndex(pendingDragIndex.current);
          setDragPosition({ x: e.clientX, y: e.clientY });
          document.body.style.cursor = 'grabbing';
        }
        return;
      }

      // Already dragging
      if (!isDraggingRef.current || draggedIndex === null) return;

      // Update drag position for preview
      setDragPosition({ x: e.clientX, y: e.clientY });

      const target = calculateDropTarget(e.clientX);
      if (target && target.index !== draggedIndex) {
        setDropTargetIndex(target.index);
        setDropSide(target.side);
      } else {
        setDropTargetIndex(null);
        setDropSide(null);
      }
    };

    const handleMouseUp = () => {
      // If we had a pending drag that never started, it was just a click
      if (pendingDragIndex.current !== null && !isDraggingRef.current) {
        // Just a click, not a drag - reset pending state
        pendingDragIndex.current = null;
        dragStartPos.current = null;
        setIsSlideDragPending(false);
        return;
      }

      if (!isDraggingRef.current) {
        setIsSlideDragPending(false);
        return;
      }

      // Execute reorder if we have a valid drop target
      const isCommitted = slideGesture.end();
      if (isCommitted && dropTargetIndex !== null && dropSide !== null && draggedIndex !== null) {
        let targetPosition = dropTargetIndex;
        if (dropSide === 'right') {
          targetPosition = dropTargetIndex + 1;
        }
        if (draggedIndex < targetPosition) {
          targetPosition -= 1;
        }

        if (draggedIndex !== targetPosition) {
          reorderSlides(draggedIndex, targetPosition);
        }
      }

      resetSlideDrag();
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isSlideDragPending, draggedIndex, dropTargetIndex, dropSide, calculateDropTarget, reorderSlides, DRAG_THRESHOLD, slideGesture, resetSlideDrag]);

  // Handle Delete key to remove selected slide (only when panel has focus)
  useEffect(() => {
    if (!hasFocus) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.key === 'Delete' || e.key === 'Backspace') && slides.length > 1) {
        // Don't delete if user is typing in an input
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
        // If a canvas element is selected (e.g. via Tab cycling, which
        // doesn't click the canvas and so doesn't clear this panel's
        // focus), the element delete wins — never delete both at once.
        if (useElementStore.getState().selectedElementId) return;

        e.preventDefault();
        removeSlide(currentSlideIndex);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [hasFocus, currentSlideIndex, slides.length, removeSlide]);

  // Handle focus/blur for the panel
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setHasFocus(false);
      }
    };

    window.addEventListener('mousedown', handleClickOutside);
    return () => window.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Handle click outside to hide delete button
  useEffect(() => {
    if (contextMenuSlideIndex === null) return;

    const handleClickOutside = () => {
      setContextMenuSlideIndex(null);
    };

    // Delay to allow the delete button click to register
    const timer = setTimeout(() => {
      window.addEventListener('click', handleClickOutside);
    }, 0);

    return () => {
      clearTimeout(timer);
      window.removeEventListener('click', handleClickOutside);
    };
  }, [contextMenuSlideIndex]);

  const handleMouseDown = useCallback((e: React.MouseEvent, index: number) => {
    // Only handle left mouse button
    if (e.button !== 0) return;

    // Set focus to this panel. Clear canvas element selection so Delete is
    // unambiguous — otherwise the canvas keydown handler (element delete)
    // and this panel's keydown handler (slide delete) both fire on one
    // press, racing two concurrent project updates (last write wins) and
    // pushing two history entries that undo replays in confusing ways.
    setHasFocus(true);
    useElementStore.getState().selectElement(null);

    // Hide context menu
    setContextMenuSlideIndex(null);

    // Store pending drag info - actual drag starts after threshold
    pendingDragIndex.current = index;
    dragStartPos.current = { x: e.clientX, y: e.clientY };

    // Enable global listeners for drag detection
    setIsSlideDragPending(true);
  }, []);

  const handleContextMenu = useCallback((e: React.MouseEvent, index: number) => {
    e.preventDefault();
    // Set focus, select the slide and show context menu (clear element
    // selection for the same Delete-ambiguity reason as handleMouseDown)
    setHasFocus(true);
    useElementStore.getState().selectElement(null);
    setCurrentSlide(index);
    setContextMenuSlideIndex(index);
    setContextMenu({
      isOpen: true,
      position: { x: e.clientX, y: e.clientY },
      slideIndex: index,
    });
  }, [setCurrentSlide]);

  const handleAddSlide = useCallback(() => {
    if (slides.length < MAX_SLIDES) {
      addSlide();
    }
  }, [slides.length, addSlide]);

  const handleDeleteSlide = useCallback((index: number) => {
    if (slides.length > 1) {
      removeSlide(index);
    }
  }, [slides.length, removeSlide]);

  const handleBackgroundColor = useCallback(() => {
    useColorPopoverStore
      .getState()
      .open({ kind: 'slideBackground', slideIndex: contextMenu.slideIndex }, contextMenu.position);
    setContextMenu({ ...contextMenu, isOpen: false });
  }, [contextMenu]);

  const handleSaveAsTemplate = useCallback(() => {
    if (!project) return;
    const templateName = `Template ${templates.length + 1}`;
    saveSlideAsTemplate(
      contextMenu.slideIndex,
      templateName,
      project.aspectRatio,
      elements,
      designSize.width,
      getSlideBackground(project.slides[contextMenu.slideIndex])
    );
    setContextMenu({ ...contextMenu, isOpen: false });
  }, [contextMenu, saveSlideAsTemplate, templates.length, project, elements, designSize.width]);

  const handleDeleteFromContextMenu = useCallback(() => {
    if (slides.length > 1) {
      removeSlide(contextMenu.slideIndex);
    }
    setContextMenu({ ...contextMenu, isOpen: false });
  }, [contextMenu, slides.length, removeSlide]);

  const handleDuplicateSlide = useCallback(() => {
    duplicateSlide(contextMenu.slideIndex);
    setContextMenu({ ...contextMenu, isOpen: false });
  }, [contextMenu, duplicateSlide]);

  // Get drop indicator for a specific slide
  const getDropIndicator = (index: number): 'left' | 'right' | null => {
    if (dropTargetIndex !== index || draggedIndex === null) return null;
    if (draggedIndex === index) return null;
    return dropSide;
  };

  if (!project) return null;

  // Collapsed state - show a small strip at the bottom
  if (!slidesOpen) {
    return (
      <div className="flex-shrink-0 bg-theme-bg-secondary border-t border-theme-border">
        <button
          onClick={() => togglePanel('slides')}
          className="w-full py-1 text-xs text-theme-text-muted hover:text-theme-text hover:bg-theme-bg-tertiary transition-colors flex items-center justify-center gap-1"
        >
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" />
          </svg>
          Slides
        </button>
      </div>
    );
  }

  const addButtons = slides.length < MAX_SLIDES && (
    <div className="flex-shrink-0 flex flex-col items-center gap-1">
      {/* Add empty slide button */}
      <button
        onClick={handleAddSlide}
        className="flex items-center justify-center w-8 h-8 bg-theme-bg-tertiary hover:bg-theme-hover text-theme-text rounded transition-colors"
        title="Add empty slide"
      >
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
        </svg>
      </button>
      {/* Add slide with template button */}
      <button
        onClick={() => setIsTemplatePickerOpen(true)}
        className="flex items-center justify-center w-8 h-8 bg-theme-bg-tertiary hover:bg-theme-hover text-theme-text rounded transition-colors"
        title="Add slide with template"
      >
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M4 5a1 1 0 011-1h14a1 1 0 011 1v2a1 1 0 01-1 1H5a1 1 0 01-1-1V5zM4 13a1 1 0 011-1h6a1 1 0 011 1v6a1 1 0 01-1 1H5a1 1 0 01-1-1v-6zM16 13a1 1 0 011-1h2a1 1 0 011 1v6a1 1 0 01-1 1h-2a1 1 0 01-1-1v-6z"
          />
        </svg>
      </button>
    </div>
  );

  return (
    <div
      ref={containerRef}
      data-panel="slides"
      className="h-full bg-theme-bg-secondary border-t border-theme-border flex items-center px-3 gap-2 relative"
    >
      {/* Collapse button - top right */}
      <button
        onClick={() => togglePanel('slides')}
        className="absolute top-1 right-1 flex items-center justify-center w-5 h-5 text-theme-text-muted hover:text-theme-text hover:bg-theme-hover rounded transition-colors z-10"
        title="Collapse slides panel"
      >
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>
      {/* Slides list */}
      <div
        ref={slidesContainerRef}
        className={`flex-1 flex items-center gap-2 overflow-x-auto py-2 ${shouldCenter ? 'justify-center' : ''}`}
      >
        {slides.map((slide, index) => (
          <SlidePreview
            key={index}
            slideIndex={index}
            backgroundColor={getSlideBackground(slide)}
            elements={elements}
            designSize={designSize}
            isSelected={index === currentSlideIndex}
            isDragging={draggedIndex === index}
            dropIndicator={getDropIndicator(index)}
            showDeleteButton={contextMenuSlideIndex === index}
            onClick={() => setCurrentSlide(index)}
            onMouseDown={(e) => handleMouseDown(e, index)}
            onContextMenu={(e) => handleContextMenu(e, index)}
            onDelete={() => handleDeleteSlide(index)}
            canDelete={slides.length > 1}
            renderVersion={renderVersion}
          />
        ))}
        {/* Add buttons inline when centered (not overflowing) */}
        {shouldCenter && addButtons}
      </div>

      {/* Add buttons fixed on right when overflowing */}
      {!shouldCenter && addButtons}

      {/* Drag preview - follows cursor */}
      {draggedIndex !== null && dragPosition && (
        <div
          className="fixed pointer-events-none z-50"
          style={{
            left: dragPosition.x - thumbnailWidth / 2,
            top: dragPosition.y - THUMBNAIL_HEIGHT / 2,
          }}
        >
          <div
            className="rounded overflow-hidden ring-2 ring-theme-accent shadow-lg opacity-80"
            style={{ width: thumbnailWidth, height: THUMBNAIL_HEIGHT }}
          >
            <div className="w-full h-full bg-theme-bg-tertiary flex items-center justify-center">
              <span className="text-theme-text text-sm font-medium">{draggedIndex + 1}</span>
            </div>
          </div>
        </div>
      )}

      {/* Slide context menu */}
      <ContextMenu
        isOpen={contextMenu.isOpen}
        onClose={() => setContextMenu({ ...contextMenu, isOpen: false })}
        position={contextMenu.position}
      >
        {slides.length < MAX_SLIDES && (
          <ContextMenuItem onClick={handleDuplicateSlide}>
            Duplicate Slide
          </ContextMenuItem>
        )}
        <ContextMenuItem onClick={handleBackgroundColor}>
          Background Color…
        </ContextMenuItem>
        <ContextMenuItem onClick={handleSaveAsTemplate}>
          Save as Template
        </ContextMenuItem>
        {slides.length > 1 && <ContextMenuSeparator />}
        {slides.length > 1 && (
          <ContextMenuItem onClick={handleDeleteFromContextMenu} danger>
            Delete Slide
          </ContextMenuItem>
        )}
      </ContextMenu>
    </div>
  );
}
