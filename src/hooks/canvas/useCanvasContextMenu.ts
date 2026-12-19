import { useCallback, useState, type Dispatch, type MouseEvent as ReactMouseEvent, type SetStateAction } from 'react';
import type Konva from 'konva';
import { getDesignPointer } from '../../utils/canvasViewport';
import { getSlideIndex } from '../../utils/slideUtils';
import { useProjectStore } from '../../stores/projectStore';

/**
 * The canvas element a Konva node belongs to: the node itself or its nearest
 * ancestor whose id is an element id (photos can be nested groups).
 */
function elementIdForNode(node: Konva.Node): string | null {
  const ids = new Set(useProjectStore.getState().project?.elements.map((e) => e.id) ?? []);
  for (let current: Konva.Node | null = node; current; current = current.getParent()) {
    const id = current.id();
    if (id && ids.has(id)) return id;
  }
  return null;
}

export interface CanvasContextMenuState {
  isOpen: boolean;
  position: { x: number; y: number };
  elementId: string | null;
  designPosition?: { x: number; y: number }; // For canvas context menu
  slideIndex?: number; // For "Save as Template" on canvas context menu
}

export type SetCanvasContextMenu = Dispatch<SetStateAction<CanvasContextMenuState>>;

interface CanvasContextMenuOptions {
  selectedElementId: string | null;
  cropModeElementId: string | null;
  selectElement: (id: string | null) => void;
  scale: number;
  slideWidth: number;
  numSlides: number;
  currentSlideIndex: number;
}

/**
 * Open state for the canvas right-click menus (element vs empty canvas) and
 * the two handlers that open them. The menu itself is CanvasContextMenu.
 */
export function useCanvasContextMenu({
  selectedElementId,
  cropModeElementId,
  selectElement,
  scale,
  slideWidth,
  numSlides,
  currentSlideIndex,
}: CanvasContextMenuOptions) {
  // Context menu state
  const [contextMenu, setContextMenu] = useState<CanvasContextMenuState>({ isOpen: false, position: { x: 0, y: 0 }, elementId: null });

  // Context menu handlers
  const handleContextMenu = useCallback((e: ReactMouseEvent) => {
    e.preventDefault();
    // Don't show context menu during crop mode
    if (cropModeElementId) return;
    if (selectedElementId) {
      setContextMenu({
        isOpen: true,
        position: { x: e.clientX, y: e.clientY },
        elementId: selectedElementId,
      });
    }
  }, [selectedElementId, cropModeElementId]);

  // Canvas context menu for empty space right-clicks
  const handleStageContextMenu = useCallback((e: Konva.KonvaEventObject<PointerEvent>) => {
    // Don't show context menu during crop mode
    if (cropModeElementId) return;
    // Right-clicking a photo selects it first (as Finder, Figma and Keynote
    // do), so the menu always acts on the selection and the selection is
    // what was clicked.
    const clickedElementId = e.target === e.target.getStage() ? null : elementIdForNode(e.target);
    if (clickedElementId) {
      e.evt.preventDefault();
      e.evt.stopPropagation(); // The wrapper's handler would use the old selection.
      selectElement(clickedElementId);
      setContextMenu({
        isOpen: true,
        position: { x: e.evt.clientX, y: e.evt.clientY },
        elementId: clickedElementId,
      });
      return;
    }
    // Only show menu if clicking on empty stage area
    if (e.target === e.target.getStage()) {
      e.evt.preventDefault();
      e.evt.stopPropagation(); // Prevent bubbling to wrapper div's handleContextMenu

      // Deselect any selected element first
      selectElement(null);

      const designPos = getDesignPointer(e.target.getStage()) ?? { x: 0, y: 0 };

      // Calculate which slide was clicked
      const clickedSlideIndex = getSlideIndex(designPos.x, slideWidth);

      setContextMenu({
        isOpen: true,
        position: { x: e.evt.clientX, y: e.evt.clientY },
        elementId: null, // null means canvas context menu
        designPosition: designPos,
        slideIndex: clickedSlideIndex >= 0 && clickedSlideIndex < numSlides ? clickedSlideIndex : currentSlideIndex,
      });
    }
  }, [scale, selectElement, slideWidth, numSlides, currentSlideIndex, cropModeElementId]);

  return { contextMenu, setContextMenu, handleContextMenu, handleStageContextMenu };
}
