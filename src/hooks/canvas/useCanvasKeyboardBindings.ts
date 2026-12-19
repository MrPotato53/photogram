import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { Element } from '../../types';
import { useElementStore } from '../../stores/elementStore';
import { useCropStore } from '../../stores/cropStore';
import { useCanvasKeyboard } from './useCanvasKeyboard';
import { getViewportPasteCenter } from './viewportPaste';

interface CanvasKeyboardBindingsOptions {
  scrollContainerRef: RefObject<HTMLDivElement>;
  stageContainerRef: RefObject<HTMLDivElement>;
  selectedElementId: string | null;
  elements: Element[];
  cropModeElementId: string | null;
  selectElement: (id: string | null) => void;
  updateElementClamped: (elementId: string, updates: Partial<Element>) => void;
  updateElementLocalClamped: (elementId: string, updates: Partial<Element>) => void;
  getLiveElement: (elementId: string) => Element | undefined;
  exitCropMode: () => void;
  setCropPanModifierPressed: Dispatch<SetStateAction<boolean>>;
  zoomIn: () => void;
  zoomOut: () => void;
  resetZoom: () => void;
  scale: number;
  zoomLevel: number;
  designSize: { width: number; height: number };
  slideCount: number;
  numSlides: number;
  currentSlideIndex: number;
  setCurrentSlide: (index: number) => void;
}

/**
 * Wires CanvasArea's state and the element-store commands into
 * useCanvasKeyboard (the canvas shortcut handler).
 */
export function useCanvasKeyboardBindings({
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
  setCropPanModifierPressed,
  zoomIn,
  zoomOut,
  resetZoom,
  scale,
  zoomLevel,
  designSize,
  slideCount,
  numSlides,
  currentSlideIndex,
  setCurrentSlide,
}: CanvasKeyboardBindingsOptions): void {
  const focusElement = useElementStore((s) => s.focusElement);
  const toggleLock = useElementStore((s) => s.toggleLock);
  const removeElement = useElementStore((s) => s.removeElement);
  const sendToFront = useElementStore((s) => s.sendToFront);
  const sendToBack = useElementStore((s) => s.sendToBack);
  const moveLayerForward = useElementStore((s) => s.moveLayerForward);
  const moveLayerBackward = useElementStore((s) => s.moveLayerBackward);
  const duplicateSelectedElement = useElementStore((s) => s.duplicateSelectedElement);
  const copySelectedElement = useElementStore((s) => s.copySelectedElement);
  const pasteElements = useElementStore((s) => s.pasteElements);
  const enterCropMode = useCropStore((s) => s.enterCropMode);

  useCanvasKeyboard({
    selectedElementId,
    elements,
    cropModeElementId,
    onSelectElement: selectElement,
    onFocusElement: focusElement,
    onUpdateElement: updateElementClamped,
    onUpdateElementLocal: updateElementLocalClamped,
    getElement: getLiveElement,
    onToggleLock: toggleLock,
    onRemoveElement: removeElement,
    onEnterCropMode: enterCropMode,
    onExitCropMode: exitCropMode,
    onZoomIn: zoomIn,
    onZoomOut: zoomOut,
    onResetZoom: resetZoom,
    // Escape mid-crop: the same discard-and-exit as the Cancel path (the
    // keyboard hook's onExitCropMode afterwards is then a no-op).
    onRestoreCropState: () => {
      useCropStore.getState().cancelCropMode();
      setCropPanModifierPressed(false);
    },
    onCopy: copySelectedElement,
    onPaste: async () => {
      // Calculate viewport center in design coordinates
      if (scrollContainerRef.current && stageContainerRef.current) {
        const center = getViewportPasteCenter({
          container: scrollContainerRef.current,
          stageContainer: stageContainerRef.current,
          scale,
          zoomLevel,
          designSize,
          slideCount,
        });

        // Paste target is the (clamped) viewport center, so the pasted
        // elements land on screen by construction — no scroll needed.
        await pasteElements(center);
      }
    },
    onDuplicate: duplicateSelectedElement,
    onBringForward: moveLayerForward,
    onSendBackward: moveLayerBackward,
    onBringToFront: sendToFront,
    onSendToBack: sendToBack,
    onPrevSlide: () => setCurrentSlide(Math.max(0, currentSlideIndex - 1)),
    onNextSlide: () => setCurrentSlide(Math.min(numSlides - 1, currentSlideIndex + 1)),
  });
}
