import { useMemo } from 'react';
import type { Element, Project, Slide } from '../../types';
import { useSlideStore } from '../../stores/slideStore';
import { useElementStore } from '../../stores/elementStore';
import { useCropStore } from '../../stores/cropStore';
import { useTemplatesStore } from '../../stores/templatesStore';
import { useClipboardStore } from '../../stores/clipboardStore';
import { useColorPopoverStore } from '../../stores/colorPopoverStore';
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from '../common/ContextMenu';
import { getSlideBackground } from '../../utils/slideBackground';
import {
  canResetCrop,
  centerOnSlide,
  isAspectDistorted,
  resetAspectRatio,
  resetCrop,
  toggleFlip,
  canHaveBorder,
  removeBorder,
  setBorder,
} from '../../services/elementActions';
import { REGISTRY_BY_ID } from '../../utils/keyboardShortcuts/registry';
import { formatKeystroke } from '../../utils/keyboardShortcuts/keystroke';
import { v4 as uuidv4 } from 'uuid';
import { nextZIndex } from '../../utils/zIndex';
import type { CanvasContextMenuState, SetCanvasContextMenu } from '../../hooks/canvas/useCanvasContextMenu';

/** Display form of a canvas shortcut's binding, for menu hints. */
const shortcutHint = (id: string): string => formatKeystroke(REGISTRY_BY_ID[id]?.defaultBinding ?? '');

interface CanvasContextMenuProps {
  contextMenu: CanvasContextMenuState;
  setContextMenu: SetCanvasContextMenu;
  project: Project | null;
  elements: Element[];
  slides: Slide[];
  elementMap: Map<string, Element>;
  designSize: { width: number; height: number };
  numSlides: number;
  currentSlideIndex: number;
}

/**
 * The canvas right-click menu: element commands when opened on an element,
 * slide/canvas commands when opened on empty canvas. Open state comes from
 * useCanvasContextMenu in CanvasArea.
 */
export function CanvasContextMenu({
  contextMenu,
  setContextMenu,
  project,
  elements,
  slides,
  elementMap,
  designSize,
  numSlides,
  currentSlideIndex,
}: CanvasContextMenuProps) {
  const removeSlide = useSlideStore((s) => s.removeSlide);
  const duplicateSlide = useSlideStore((s) => s.duplicateSlide);
  const selectElement = useElementStore((s) => s.selectElement);
  const toggleLock = useElementStore((s) => s.toggleLock);
  const removeElement = useElementStore((s) => s.removeElement);
  const sendToFront = useElementStore((s) => s.sendToFront);
  const sendToBack = useElementStore((s) => s.sendToBack);
  const moveLayerForward = useElementStore((s) => s.moveLayerForward);
  const moveLayerBackward = useElementStore((s) => s.moveLayerBackward);
  const duplicateSelectedElement = useElementStore((s) => s.duplicateSelectedElement);
  const addElement = useElementStore((s) => s.addElement);
  const pasteElements = useElementStore((s) => s.pasteElements);
  const enterCropMode = useCropStore((s) => s.enterCropMode);
  const templates = useTemplatesStore((s) => s.templates);
  const saveSlideAsTemplate = useTemplatesStore((s) => s.saveSlideAsTemplate);
  const hasClipboardData = useClipboardStore((s) => s.hasClipboardData);

  // Pre-computed zIndex for new element creation (above everything).
  const newElementZIndex = useMemo(() => nextZIndex(elements), [elements]);

  // Element the context menu is open on (photo-only items are gated on it)
  const contextMenuElement = contextMenu.elementId
    ? elementMap.get(contextMenu.elementId) ?? null
    : null;

  const closeContextMenu = () => setContextMenu((m) => ({ ...m, isOpen: false }));

  /** Run a shared element command on the right-clicked element, then close. */
  const runOnMenuElement = (action: (elementId: string) => void) => () => {
    if (contextMenu.elementId) action(contextMenu.elementId);
    closeContextMenu();
  };

  const handleFlipHorizontal = runOnMenuElement((id) => toggleFlip(id, 'x'));
  const handleFlipVertical = runOnMenuElement((id) => toggleFlip(id, 'y'));
  const handleCenterOnSlide = runOnMenuElement((id) => centerOnSlide(id, designSize, numSlides));
  const handleResetCrop = runOnMenuElement(resetCrop);
  const handleRemoveBorder = runOnMenuElement(removeBorder);

  /** Add a default border if there is none, then open its editor at the menu. */
  const handleBorderFromMenu = () => {
    const id = contextMenu.elementId;
    if (id) {
      if (!elementMap.get(id)?.border) setBorder(id, {});
      useColorPopoverStore.getState().open({ kind: 'border', elementId: id }, contextMenu.position);
    }
    closeContextMenu();
  };

  const handleSlideBackgroundFromMenu = () => {
    const slideIndex = contextMenu.slideIndex ?? currentSlideIndex;
    useColorPopoverStore.getState().open({ kind: 'slideBackground', slideIndex }, contextMenu.position);
    closeContextMenu();
  };
  const handleResetAspectRatio = runOnMenuElement(resetAspectRatio);
  const handleDuplicateFromMenu = runOnMenuElement(() => void duplicateSelectedElement());
  const handleBringForward = runOnMenuElement((id) => void moveLayerForward(id));
  const handleSendBackward = runOnMenuElement((id) => void moveLayerBackward(id));

  const handleSendToFront = () => {
    if (!contextMenu.elementId) return;
    sendToFront(contextMenu.elementId);
    closeContextMenu();
  };

  const handleSendToBack = () => {
    if (!contextMenu.elementId) return;
    sendToBack(contextMenu.elementId);
    closeContextMenu();
  };

  const handleCropFromMenu = () => {
    if (!contextMenu.elementId || contextMenuElement?.locked) return;
    enterCropMode(contextMenu.elementId);
    closeContextMenu();
  };

  const handleToggleLockFromMenu = runOnMenuElement(toggleLock);

  const handleDeleteFromMenu = () => {
    if (!contextMenu.elementId) return;
    removeElement(contextMenu.elementId);
    closeContextMenu();
  };

  const handleCreateFrame = async () => {
    if (!contextMenu.elementId) return;
    const element = elementMap.get(contextMenu.elementId!);
    if (!element) return;

    // Create a placeholder frame with same dimensions, offset diagonally
    const newFrame: Element = {
      id: uuidv4(),
      type: 'placeholder',
      x: element.x + 30,
      y: element.y + 30,
      width: element.width,
      height: element.height,
      rotation: element.rotation,
      scale: 1,
      locked: false,
      zIndex: newElementZIndex,
    };

    await addElement(newFrame);
    selectElement(newFrame.id);
    closeContextMenu();
  };

  const handleAddFrame = async () => {
    if (!contextMenu.designPosition) return;

    // Default frame size (reasonable starting size)
    const frameWidth = 300;
    const frameHeight = 200;

    // Center the frame on the click position
    const newFrame: Element = {
      id: uuidv4(),
      type: 'placeholder',
      x: contextMenu.designPosition.x - frameWidth / 2,
      y: contextMenu.designPosition.y - frameHeight / 2,
      width: frameWidth,
      height: frameHeight,
      rotation: 0,
      scale: 1,
      locked: false,
      zIndex: newElementZIndex,
    };

    await addElement(newFrame);
    selectElement(newFrame.id);
    closeContextMenu();
  };

  const handleSaveSlideAsTemplate = () => {
    if (!project) return;
    const slideIndex = contextMenu.slideIndex ?? currentSlideIndex;
    const templateName = `Template ${templates.length + 1}`;
    saveSlideAsTemplate(
      slideIndex,
      templateName,
      project.aspectRatio,
      elements,
      designSize.width,
      getSlideBackground(slides[slideIndex])
    );
    closeContextMenu();
  };

  const handleDeleteSlide = () => {
    const slideIndex = contextMenu.slideIndex ?? currentSlideIndex;
    if (slides.length > 1) {
      removeSlide(slideIndex);
    }
    closeContextMenu();
  };

  const handleCopyElement = () => {
    if (!contextMenu.elementId) return;
    const element = elementMap.get(contextMenu.elementId!);
    if (!element) return;
    useClipboardStore.getState().copyElements([element]);
    closeContextMenu();
  };

  const handlePasteAtCursor = async () => {
    // Right-click paste - use cursor position for both element and canvas
    if (!contextMenu.designPosition) return;

    // Paste target is the cursor position, already on screen — no scroll needed.
    await pasteElements({
      centerX: contextMenu.designPosition.x,
      centerY: contextMenu.designPosition.y,
    });

    closeContextMenu();
  };

  const handleDuplicateSlide = () => {
    const slideIndex = contextMenu.slideIndex ?? currentSlideIndex;
    duplicateSlide(slideIndex);
    closeContextMenu();
  };

  return (
    <ContextMenu
      isOpen={contextMenu.isOpen}
      onClose={closeContextMenu}
      position={contextMenu.position}
    >
      {contextMenu.elementId ? (
        <>
          <ContextMenuItem onClick={handleCopyElement} shortcut={shortcutHint('canvas.copy')}>
            Copy
          </ContextMenuItem>
          {hasClipboardData() && (
            <ContextMenuItem onClick={handlePasteAtCursor} shortcut={shortcutHint('canvas.paste')}>
              Paste
            </ContextMenuItem>
          )}
          <ContextMenuItem onClick={handleDuplicateFromMenu} shortcut={shortcutHint('canvas.duplicate')}>
            Duplicate
          </ContextMenuItem>
          <ContextMenuItem onClick={handleCreateFrame}>
            Duplicate as Empty Frame
          </ContextMenuItem>
          <ContextMenuSeparator />
          {contextMenuElement?.locked ? (
            // Locked: only non-editing commands, plus the way out.
            <ContextMenuItem onClick={handleToggleLockFromMenu} shortcut={shortcutHint('canvas.toggleLock')}>
              Unlock
            </ContextMenuItem>
          ) : (
            <>
              {contextMenuElement?.type === 'photo' && (
                <ContextMenuItem onClick={handleCropFromMenu} shortcut={shortcutHint('canvas.enterCrop')}>
                  Crop
                </ContextMenuItem>
              )}
              {contextMenuElement && canResetCrop(contextMenuElement) && (
                <ContextMenuItem onClick={handleResetCrop}>
                  Reset Crop
                </ContextMenuItem>
              )}
              {contextMenuElement?.type === 'photo' && isAspectDistorted(contextMenuElement) && (
                <ContextMenuItem onClick={handleResetAspectRatio}>
                  Reset Aspect Ratio
                </ContextMenuItem>
              )}
              <ContextMenuItem onClick={handleFlipHorizontal}>
                Flip Horizontal
              </ContextMenuItem>
              <ContextMenuItem onClick={handleFlipVertical}>
                Flip Vertical
              </ContextMenuItem>
              {contextMenuElement && canHaveBorder(contextMenuElement) && (
                <ContextMenuItem onClick={handleBorderFromMenu}>
                  {contextMenuElement.border ? 'Edit Border…' : 'Add Border…'}
                </ContextMenuItem>
              )}
              {contextMenuElement?.border && (
                <ContextMenuItem onClick={handleRemoveBorder}>
                  Remove Border
                </ContextMenuItem>
              )}
              <ContextMenuItem onClick={handleCenterOnSlide}>
                Center on Slide
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem onClick={handleSendToFront} shortcut={shortcutHint('canvas.bringToFront')}>
                Bring to Front
              </ContextMenuItem>
              <ContextMenuItem onClick={handleBringForward} shortcut={shortcutHint('canvas.bringForward')}>
                Bring Forward
              </ContextMenuItem>
              <ContextMenuItem onClick={handleSendBackward} shortcut={shortcutHint('canvas.sendBackward')}>
                Send Backward
              </ContextMenuItem>
              <ContextMenuItem onClick={handleSendToBack} shortcut={shortcutHint('canvas.sendToBack')}>
                Send to Back
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem onClick={handleToggleLockFromMenu} shortcut={shortcutHint('canvas.toggleLock')}>
                Lock
              </ContextMenuItem>
              <ContextMenuItem onClick={handleDeleteFromMenu} shortcut={shortcutHint('canvas.deleteSelected')} danger>
                Delete
              </ContextMenuItem>
            </>
          )}
        </>
      ) : (
        <>
          <ContextMenuItem onClick={handleAddFrame}>
            Add Frame
          </ContextMenuItem>
          {hasClipboardData() && (
            <ContextMenuItem onClick={handlePasteAtCursor} shortcut={shortcutHint('canvas.paste')}>
              Paste
            </ContextMenuItem>
          )}
          <ContextMenuSeparator />
          <ContextMenuItem onClick={handleDuplicateSlide}>
            Duplicate Slide
          </ContextMenuItem>
          <ContextMenuItem onClick={handleSlideBackgroundFromMenu}>
            Background Color…
          </ContextMenuItem>
          <ContextMenuItem onClick={handleSaveSlideAsTemplate}>
            Save Slide as Template
          </ContextMenuItem>
          {slides.length > 1 && (
            <ContextMenuItem onClick={handleDeleteSlide} danger>
              Delete Slide
            </ContextMenuItem>
          )}
        </>
      )}
    </ContextMenu>
  );
}
