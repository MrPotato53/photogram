import { create } from 'zustand';
import { useElementStore } from './elementStore';
import { useProjectStore } from './projectStore';
import type { Element } from '../types';
import { flushPendingPersistProject, schedulePersistProject } from '../services/projectPersistence';
import type { Bounds } from '../utils/coordinates';

export type CropRect = Bounds;

// A local crop-mode history entry captures everything that changes inside
// crop mode: the dashed rectangle AND the underlying element position
// (shift+pan moves the element and the crop rect together). Undo must
// restore both to keep the visual in sync with the image.
export interface CropHistoryEntry {
  cropRect: CropRect;
  elementX: number;
  elementY: number;
  // Element crop values — needed for undo/redo of in-crop scaling
  elementCropX: number;
  elementCropY: number;
  elementCropWidth: number;
  elementCropHeight: number;
  // Straighten (content rotation) value, degrees
  contentRotation: number;
}

/**
 * The cropped element's fields as they were when crop mode opened. A crop
 * session writes its live state into the project LOCALLY (option+pan,
 * option+scroll, angle refit); leaving any way other than Apply must put
 * these back, or the transient framing gets persisted/parked as if applied.
 */
export type CropOriginalState = Pick<
  Element,
  'x' | 'y' | 'cropX' | 'cropY' | 'cropWidth' | 'cropHeight'
>;

interface CropStoreState {
  cropModeElementId: string | null;
  /** Pre-session snapshot of the cropped element (see CropOriginalState). */
  cropOriginal: CropOriginalState | null;
  /**
   * The element exactly as it was on entry. Cancel restores the session's
   * fields from it — including fields that were absent (an uncropped photo
   * has no crop fields, and cancel must not add them).
   */
  cropOriginalElement: Element | null;

  // Local crop history (lives only while in crop mode)
  cropHistory: CropHistoryEntry[];
  cropHistoryIndex: number;
  // Signal fields used to notify listeners to apply a restored target
  restoreVersion: number;
  restoreTarget: CropHistoryEntry | null;

  enterCropMode: (elementId: string) => void;
  /** Leave crop mode keeping whatever is on the element (used after Apply). */
  exitCropMode: () => void;
  /**
   * Leave crop mode DISCARDING the session: restore the element's pre-crop
   * position and crop (local, no history, no backend write — the session
   * never wrote either), then exit. Safe to call when not cropping. Anything
   * that ends a session without Apply (Escape, Cancel, tab switch, actions
   * that rewrite the project) should come through here.
   */
  cancelCropMode: () => void;

  initCropHistory: (entry: CropHistoryEntry) => void;
  pushCropHistory: (entry: CropHistoryEntry) => void;
  /**
   * Put the crop session back to `entry` without moving through history —
   * how a cancelled gesture returns to where it started.
   */
  restoreCropEntry: (entry: CropHistoryEntry) => void;
  undoCropRect: () => boolean;
  redoCropRect: () => boolean;
}

const MAX_CROP_HISTORY = 50;

const entriesEqual = (a: CropHistoryEntry | undefined, b: CropHistoryEntry) =>
  !!a &&
  a.cropRect.x === b.cropRect.x &&
  a.cropRect.y === b.cropRect.y &&
  a.cropRect.width === b.cropRect.width &&
  a.cropRect.height === b.cropRect.height &&
  a.elementX === b.elementX &&
  a.elementY === b.elementY &&
  a.elementCropX === b.elementCropX &&
  a.elementCropY === b.elementCropY &&
  a.elementCropWidth === b.elementCropWidth &&
  a.elementCropHeight === b.elementCropHeight &&
  a.contentRotation === b.contentRotation;

const cloneEntry = (e: CropHistoryEntry): CropHistoryEntry => ({
  cropRect: { ...e.cropRect },
  elementX: e.elementX,
  elementY: e.elementY,
  elementCropX: e.elementCropX,
  elementCropY: e.elementCropY,
  elementCropWidth: e.elementCropWidth,
  elementCropHeight: e.elementCropHeight,
  contentRotation: e.contentRotation,
});

/** The element fields a crop session edits; cancel puts back exactly these. */
const SESSION_FIELDS = ['x', 'y', 'cropX', 'cropY', 'cropWidth', 'cropHeight'] as const;

function restoreSessionFields(current: Element, original: Element): Element {
  const restored: Element = { ...current };
  for (const key of SESSION_FIELDS) {
    if (original[key] === undefined) delete restored[key];
    else (restored as unknown as Record<string, unknown>)[key] = original[key];
  }
  return restored;
}

const SESSION_FIELD_DEFAULTS: Partial<Record<(typeof SESSION_FIELDS)[number], number>> = {
  cropX: 0,
  cropY: 0,
  cropWidth: 1,
  cropHeight: 1,
};

/**
 * Same framing, reading an absent crop field as its default (crop mode
 * fills the defaults in on entry; that isn't a change worth saving).
 */
function sessionFieldsEqual(a: Element, b: Element): boolean {
  return SESSION_FIELDS.every((key) => (a[key] ?? SESSION_FIELD_DEFAULTS[key]) === (b[key] ?? SESSION_FIELD_DEFAULTS[key]));
}

export const useCropStore = create<CropStoreState>((set, get) => ({
  cropModeElementId: null,
  cropOriginal: null,
  cropOriginalElement: null,
  cropHistory: [],
  cropHistoryIndex: -1,
  restoreVersion: 0,
  restoreTarget: null,

  enterCropMode: (elementId: string) => {
    // Refuse to open mid-drag. Crop mode snapshots the element's geometry on
    // entry and drives an imperative preview from it; opening while the
    // element is still moving captures a position that is already stale and
    // leaves the overlay detached from the image. Guarding here covers every
    // entry point (toolbar button, context menu, keyboard) at once.
    if (useElementStore.getState().isDraggingElement) return;

    // Crop cancel restores in-memory state locally and assumes the backend
    // still holds the pre-crop project. Flush any pending debounced write
    // NOW so no timer can fire mid-crop and persist transient crop state.
    const element = useProjectStore
      .getState()
      .project?.elements.find((el) => el.id === elementId);
    // A locked element can't be edited, and cropping is an edit. Guarding
    // here covers every entry point (toolbar, context menu, keyboard).
    if (element?.locked) return;
    flushPendingPersistProject();
    useElementStore.getState().selectElement(elementId);
    set({
      cropModeElementId: elementId,
      cropOriginal: element
        ? {
            x: element.x,
            y: element.y,
            cropX: element.cropX ?? 0,
            cropY: element.cropY ?? 0,
            cropWidth: element.cropWidth ?? 1,
            cropHeight: element.cropHeight ?? 1,
          }
        : null,
      cropOriginalElement: element ?? null,
      cropHistory: [],
      cropHistoryIndex: -1,
      restoreTarget: null,
    });
  },

  exitCropMode: () => {
    set({
      cropModeElementId: null,
      cropOriginal: null,
      cropOriginalElement: null,
      cropHistory: [],
      cropHistoryIndex: -1,
      restoreTarget: null,
    });
  },

  cancelCropMode: () => {
    const { cropModeElementId, cropOriginalElement } = get();
    if (!cropModeElementId) return;
    const project = useProjectStore.getState().project;
    const current = project?.elements.find((e) => e.id === cropModeElementId);
    if (project && current && cropOriginalElement) {
      const restored = restoreSessionFields(current, cropOriginalElement);
      useProjectStore.getState().setProjectSilent({
        ...project,
        elements: project.elements.map((e) => (e.id === cropModeElementId ? restored : e)),
      });
      if (!sessionFieldsEqual(current, restored)) {
        // Normally the backend already holds exactly this (entry flushed it
        // and the session only wrote locally). But an action that persists
        // the whole project mid-crop (slide add/duplicate, layer reorder)
        // wrote the transient framing to disk; re-persisting makes disk
        // match memory again. An untouched session wrote nothing transient,
        // so it needs no save.
        schedulePersistProject();
      }
    }
    get().exitCropMode();
  },

  initCropHistory: (entry: CropHistoryEntry) => {
    set({
      cropHistory: [cloneEntry(entry)],
      cropHistoryIndex: 0,
      restoreTarget: null,
    });
  },

  pushCropHistory: (entry: CropHistoryEntry) => {
    const { cropHistory, cropHistoryIndex } = get();
    if (entriesEqual(cropHistory[cropHistoryIndex], entry)) return;

    // Truncate any redo entries and append
    const truncated = cropHistory.slice(0, cropHistoryIndex + 1);
    truncated.push(cloneEntry(entry));

    const trimmed =
      truncated.length > MAX_CROP_HISTORY
        ? truncated.slice(-MAX_CROP_HISTORY)
        : truncated;

    set({
      cropHistory: trimmed,
      cropHistoryIndex: trimmed.length - 1,
    });
  },

  restoreCropEntry: (entry: CropHistoryEntry) => {
    set({ restoreTarget: cloneEntry(entry), restoreVersion: get().restoreVersion + 1 });
  },

  undoCropRect: () => {
    const { cropHistory, cropHistoryIndex, restoreVersion } = get();
    if (cropHistoryIndex <= 0) return false;
    const targetIndex = cropHistoryIndex - 1;
    set({
      cropHistoryIndex: targetIndex,
      restoreTarget: cloneEntry(cropHistory[targetIndex]),
      restoreVersion: restoreVersion + 1,
    });
    return true;
  },

  redoCropRect: () => {
    const { cropHistory, cropHistoryIndex, restoreVersion } = get();
    if (cropHistoryIndex >= cropHistory.length - 1) return false;
    const targetIndex = cropHistoryIndex + 1;
    set({
      cropHistoryIndex: targetIndex,
      restoreTarget: cloneEntry(cropHistory[targetIndex]),
      restoreVersion: restoreVersion + 1,
    });
    return true;
  },
}));
