import type { Element, ElementBorder, MediaItem } from '../types';
import { useProjectStore } from '../stores/projectStore';
import { useElementStore } from '../stores/elementStore';
import { FULL_CROP, getCropWindow, hasCrop } from '../utils/photoFraming';
import { getElementCenter, getUncroppedFrame, positionForCenter } from '../utils/elementGeometry';
import { DEFAULT_BORDER, clampBorderWidth } from '../utils/photoBorder';
import { normalizeHex } from '../utils/color';

/**
 * Element commands shared by every surface that offers them — the edit bar,
 * the canvas context menu and keyboard shortcuts. Each surface used to carry
 * its own copy, and the copies drifted (edit-bar Reset Crop squashed the
 * photo into the cropped frame while the menu version un-cropped in place).
 * A command lives here once; surfaces only decide when to show it.
 */

/** Relative difference below which two aspect ratios count as equal. */
const ASPECT_TOLERANCE = 0.005;

function findElement(elementId: string): Element | undefined {
  return useProjectStore.getState().project?.elements.find((e) => e.id === elementId);
}

/**
 * The element if it may be edited. Locked elements refuse every command
 * here, whichever surface (edit bar, menu, popover, shortcut) sends it.
 */
function findEditableElement(elementId: string): Element | undefined {
  const element = findElement(elementId);
  return element && !element.locked ? element : undefined;
}

function findMedia(element: Element): MediaItem | undefined {
  if (!element.mediaId) return undefined;
  return useProjectStore.getState().project?.mediaPool.find((m) => m.id === element.mediaId);
}

export function toggleFlip(elementId: string, axis: 'x' | 'y'): void {
  const element = findEditableElement(elementId);
  if (!element) return;
  const updates = axis === 'x' ? { flipX: !element.flipX } : { flipY: !element.flipY };
  void useElementStore.getState().updateElement(elementId, updates);
}

/** Crop or straighten that Reset Crop would undo. */
export function canResetCrop(element: Element): boolean {
  return element.type === 'photo' && (hasCrop(element) || !!element.contentRotation);
}

/** Show the whole image again, keeping the visible part where it is. */
export function resetCrop(elementId: string): void {
  const element = findEditableElement(elementId);
  if (!element || !canResetCrop(element)) return;
  void useElementStore.getState().updateElement(elementId, {
    ...FULL_CROP,
    ...getUncroppedFrame(element),
    contentRotation: 0,
  });
}

/** Width/height ratio the photo's visible region has in the source. */
function sourceAspect(element: Element, media: MediaItem): number | null {
  if (!media.width || !media.height) return null;
  const crop = getCropWindow(element);
  return (crop.cropWidth * media.width) / (crop.cropHeight * media.height);
}

/** The frame's shape no longer matches the image region it shows (stretched). */
export function isAspectDistorted(element: Element): boolean {
  const media = findMedia(element);
  const target = media ? sourceAspect(element, media) : null;
  if (!target || !element.height) return false;
  return Math.abs(element.width / element.height / target - 1) > ASPECT_TOLERANCE;
}

/** Un-stretch: reshape the frame to the image's ratio, same area and centre. */
export function resetAspectRatio(elementId: string): void {
  const element = findEditableElement(elementId);
  const media = element ? findMedia(element) : undefined;
  const target = element && media ? sourceAspect(element, media) : null;
  if (!element || !target) return;
  const height = Math.sqrt((element.width * element.height) / target);
  const width = height * target;
  const position = positionForCenter(getElementCenter(element), width, height, element.rotation ?? 0);
  void useElementStore.getState().updateElement(elementId, { ...position, width, height });
}

/** Centre the element on the slide its centre is currently over. */
export function centerOnSlide(
  elementId: string,
  slideSize: { width: number; height: number },
  slideCount: number
): void {
  const element = findEditableElement(elementId);
  if (!element) return;
  const center = getElementCenter(element);
  const slide = Math.min(Math.max(Math.floor(center.x / slideSize.width), 0), Math.max(slideCount - 1, 0));
  const target = { x: (slide + 0.5) * slideSize.width, y: slideSize.height / 2 };
  void useElementStore.getState().updateElement(elementId, {
    x: element.x + target.x - center.x,
    y: element.y + target.y - center.y,
  });
}

/**
 * Photos and empty frames both take a border. A frame's border stays with the
 * frame when a photo is dropped into it (photoTransfer only rewrites photo
 * fields), so templates can define bordered slots.
 */
export function canHaveBorder(element: Element): boolean {
  return element.type === 'photo' || element.type === 'placeholder';
}

/**
 * Change the photo's border. `live` repaints without an undo step (picker
 * drag, width scrub); `commit` records it. Fields not given keep their value,
 * and a photo without a border starts from DEFAULT_BORDER.
 */
export function setBorder(
  elementId: string,
  changes: Partial<ElementBorder>,
  phase: 'live' | 'commit' = 'commit'
): void {
  const element = findEditableElement(elementId);
  if (!element || !canHaveBorder(element)) return;
  const base = element.border ?? DEFAULT_BORDER;
  const color = changes.color !== undefined ? normalizeHex(changes.color) : base.color;
  if (!color) return;
  const width = changes.width !== undefined ? clampBorderWidth(changes.width) : base.width;
  const border: ElementBorder = { width, color };
  const store = useElementStore.getState();
  if (phase === 'live') store.updateElementLocal(elementId, { border });
  else void store.updateElement(elementId, { border });
}

export function removeBorder(elementId: string): void {
  const element = findEditableElement(elementId);
  if (!element?.border) return;
  void useElementStore.getState().updateElement(elementId, { border: undefined });
}
