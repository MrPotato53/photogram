import type { Element, MediaItem, Project } from '../../types';
import { getCropWindow } from '../../utils/photoFraming';
import { buildPhotoPayload, emptyFramePayload } from '../../utils/photoTransfer';
import type { ReplaceTarget } from './useCanvasFillMode';

/**
 * Pure project math for the S-key swap drop (see useElementDragController):
 * returns the project with the two frames' image payloads traded. Side
 * effects (history, persist, selection, node reset) stay with the caller.
 */
export function buildSwappedProject(project: Project, element: Element, partner: Element): Project {
  const mediaPool = project.mediaPool || [];

  // Put `source`'s image into `frame`, carrying its edits across.
  // An empty source empties the frame instead — that is the "leave
  // an empty frame behind" half of a swap with a placeholder.
  // `carry` preserves the user's framing and zoom, which is what
  // separates a swap from a replace (replace re-covers the frame).
  const moveInto = (source: Element, frame: Element): Element => {
    if (!source.mediaId) return { ...frame, ...emptyFramePayload() };
    const media = mediaPool.find(m => m.id === source.mediaId);
    return {
      ...frame,
      ...buildPhotoPayload({
        mediaId: source.mediaId,
        assetPath: source.assetPath,
        mediaWidth: media?.width ?? frame.width,
        mediaHeight: media?.height ?? frame.height,
        frameWidth: frame.width,
        frameHeight: frame.height,
        contentRotation: source.contentRotation ?? 0,
        flipX: source.flipX,
        flipY: source.flipY,
        carry: getCropWindow(source),
      }),
    };
  };

  const swappedDragged = moveInto(partner, element);
  const swappedPartner = moveInto(element, partner);

  const updatedElements = project.elements.map(el => {
    if (el.id === element.id) return swappedDragged;
    if (el.id === partner.id) return swappedPartner;
    return el;
  });
  return { ...project, elements: updatedElements };
}

/**
 * Image payload for the R-key replace / F-key frame-fill drop: the dragged
 * element's photo (`mediaId` is its media id, already checked non-empty),
 * re-covering the target frame.
 */
export function buildReplacePayload(
  element: Element,
  mediaId: string,
  target: ReplaceTarget,
  mediaPool: MediaItem[]
): ReturnType<typeof buildPhotoPayload> {
  const media = mediaPool.find(m => m.id === mediaId);
  // No `carry`: replace re-covers the destination frame with a fresh
  // centred crop. The photo's own edits (straighten, flips) still
  // travel with it — the source element is being consumed, so the
  // target also takes ownership of its embedded asset file.
  return buildPhotoPayload({
    mediaId,
    assetPath: element.assetPath,
    mediaWidth: media?.width ?? element.width,
    mediaHeight: media?.height ?? element.height,
    frameWidth: target.width,
    frameHeight: target.height,
    contentRotation: element.contentRotation ?? 0,
    flipX: element.flipX,
    flipY: element.flipY,
  });
}
