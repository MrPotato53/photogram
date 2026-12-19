import { create } from 'zustand';
import type { Project } from '../types';
import type {
  HistoryEntry,
  HistorySnapshot,
  HistoryOperationContext,
  HistoryConfig,
  DeletedAssetInfo,
} from '../types/history';
import { DEFAULT_HISTORY_CONFIG } from '../types/history';
import { preserveLiveThumbnails } from '../utils/projectMerge';
import {
  softDeleteAsset,
  restoreAsset,
  scheduleAssetCleanup,
  clearPendingDeletions,
  setCurrentProjectId,
} from '../services/assetRetention';

// Lazy getter to avoid circular dependency - set by projectStore on init
let getProjectStore: (() => {
  project: Project | null;
  setProjectSilent: (project: Project) => void;
  // Saves the live project now. Comes through the getter rather than an
  // import: importing services/projectPersistence here closes an import
  // cycle (it imports projectStore, which imports this store).
  persistNow: () => void;
}) | null = null;

export function setProjectStoreGetter(getter: typeof getProjectStore) {
  getProjectStore = getter;
}

interface HistoryState {
  // State
  entries: HistoryEntry[];
  currentIndex: number;
  isUndoRedoInProgress: boolean;
  config: HistoryConfig;
  deletedAssets: Map<string, DeletedAssetInfo>;

  // Pending state for debouncing transforms
  pendingSnapshot: HistorySnapshot | null;
  pendingContext: HistoryOperationContext | null;

  // Actions
  pushState: (project: Project, context: HistoryOperationContext) => void;
  commitPending: () => void;
  undo: () => void;
  redo: () => void;
  clear: () => void;

  // Asset management
  trackDeletedAsset: (info: DeletedAssetInfo) => void;
  // Convenience wrapper for the common case: an element's embedded asset
  // just became unreferenced (deleted, replaced, filled over). Stamps the
  // timestamp and the current history entry id so callers don't each reach
  // into `entries[currentIndex]` to do it.
  trackOrphanedAsset: (assetPath: string, mediaId?: string) => void;
  restoreDeletedAsset: (assetPath: string) => void;

  // Per-project session hand-off. Undo history belongs to a project, so
  // leaving one parks its stack and returning restores it.
  exportSession: () => HistorySessionState;
  importSession: (session: HistorySessionState) => void;
}

/** One project's undo stack, as parked while that project is in the background. */
export interface HistorySessionState {
  entries: HistoryEntry[];
  currentIndex: number;
  deletedAssets: Map<string, DeletedAssetInfo>;
}

// Debounce timeout reference (module level to persist across renders)
let debounceTimeout: ReturnType<typeof setTimeout> | null = null;

/**
 * Generate human-readable label for history entry
 */
function generateLabel(context: HistoryOperationContext): string {
  const actionLabels: Record<string, string> = {
    add: 'Add',
    update: 'Update',
    delete: 'Delete',
    move: 'Move',
    resize: 'Resize',
    rotate: 'Rotate',
    crop: 'Crop',
    flip: 'Flip',
    reorder: 'Reorder',
    duplicate: 'Duplicate',
    paste: 'Paste',
    apply: 'Apply',
  };

  const sourceLabels: Record<string, string> = {
    element: 'element',
    slide: 'slide',
    media: 'media',
    transform: 'element',
    crop: 'crop',
    reorder: 'layers',
    paste: 'element',
    template: 'template',
  };

  const action = actionLabels[context.actionType] || context.actionType;
  const source = sourceLabels[context.source] || context.source;

  return `${action} ${source}`;
}

/**
 * Create a lightweight snapshot from a project.
 *
 * Stores REFERENCES, not deep copies — O(1) per push instead of
 * re-serializing the whole document, and history entries share structure
 * with live state instead of holding up to maxEntries full copies.
 *
 * This is only correct because project state is IMMUTABLE: every mutation
 * path builds new arrays and new element/slide/media objects (verified:
 * elementStore, slideStore, mediaStore, snapStore persistence,
 * templatesStore; clipboard paste spreads elements before insert). If any
 * code ever mutates project state in place, past history entries would
 * silently change with it — keep mutations copy-on-write.
 */
function createSnapshot(project: Project): HistorySnapshot {
  return {
    elements: project.elements,
    slides: project.slides,
    mediaPool: project.mediaPool,
  };
}

/**
 * Apply a snapshot back to a project.
 *
 * Thumbnail paths are NOT user-editable state — they arrive asynchronously
 * from the backend after an import. A snapshot taken before generation
 * finished has thumbnailPath: null; restoring it verbatim would strand
 * those tiles on the loading placeholder and persist the path-less pool to
 * disk. Carry live paths over instead (new objects — snapshots are shared
 * by reference and must never be mutated).
 */
function applySnapshot(project: Project, snapshot: HistorySnapshot): Project {
  return preserveLiveThumbnails(
    {
      ...project,
      elements: snapshot.elements,
      slides: snapshot.slides,
      mediaPool: snapshot.mediaPool,
    },
    project
  );
}

export const useHistoryStore = create<HistoryState>((set, get) => ({
  entries: [],
  currentIndex: -1,
  isUndoRedoInProgress: false,
  config: DEFAULT_HISTORY_CONFIG,
  deletedAssets: new Map(),
  pendingSnapshot: null,
  pendingContext: null,

  pushState: (project: Project, context: HistoryOperationContext) => {
    const { isUndoRedoInProgress, config } = get();

    // Don't track changes during undo/redo operations
    if (isUndoRedoInProgress) return;

    const snapshot = createSnapshot(project);

    // For transform operations, debounce the commit
    if (context.source === 'transform') {
      // Store pending snapshot
      set({ pendingSnapshot: snapshot, pendingContext: context });

      // Clear existing timeout
      if (debounceTimeout) {
        clearTimeout(debounceTimeout);
      }

      // Set new timeout
      debounceTimeout = setTimeout(() => {
        get().commitPending();
      }, config.debounceMs);

      return;
    }

    // For non-transform operations, commit immediately
    // First, commit any pending transform
    if (debounceTimeout) {
      clearTimeout(debounceTimeout);
      debounceTimeout = null;
    }
    const { pendingSnapshot, pendingContext } = get();
    if (pendingSnapshot && pendingContext) {
      // Commit pending first
      commitEntry(pendingSnapshot, pendingContext, get, set);
    }

    // Then commit the new entry
    commitEntry(snapshot, context, get, set);
    set({ pendingSnapshot: null, pendingContext: null });
  },

  commitPending: () => {
    const { pendingSnapshot, pendingContext } = get();
    if (!pendingSnapshot || !pendingContext) return;

    if (debounceTimeout) {
      clearTimeout(debounceTimeout);
      debounceTimeout = null;
    }

    commitEntry(pendingSnapshot, pendingContext, get, set);
    set({ pendingSnapshot: null, pendingContext: null });
  },

  undo: () => {
    // A just-finished transform sits in pendingSnapshot for debounceMs
    // before it becomes an entry. Undo must see it: otherwise ⌘Z right
    // after a drop reverts the edit BEFORE it, and the pending commit then
    // lands on top of the restored state when its timer fires.
    get().commitPending();
    const { entries, currentIndex, isUndoRedoInProgress } = get();

    // Can't undo if already in progress or at the beginning
    if (isUndoRedoInProgress || currentIndex <= 0) return;

    const targetIndex = currentIndex - 1;
    const targetEntry = entries[targetIndex];

    // Mark as in progress to prevent recursive tracking
    set({ isUndoRedoInProgress: true });

    // Immediately update local state for instant UI feedback
    set({ currentIndex: targetIndex });

    // Check if we need to restore any deleted assets
    const currentSnapshot = entries[currentIndex]?.snapshot;
    if (currentSnapshot && targetEntry.snapshot) {
      // Find assets that exist in target but not in current (were deleted)
      const currentAssetPaths = new Set(
        currentSnapshot.elements
          .filter((el) => el.assetPath)
          .map((el) => el.assetPath!)
      );
      const targetAssetPaths = targetEntry.snapshot.elements
        .filter((el) => el.assetPath)
        .map((el) => el.assetPath!);

      for (const assetPath of targetAssetPaths) {
        if (!currentAssetPaths.has(assetPath)) {
          // This asset was deleted - restore tracking
          restoreAsset(assetPath);
          get().restoreDeletedAsset(assetPath);
        }
      }
    }

    // Async: persist to backend (non-blocking)
    if (!getProjectStore) {
      set({ isUndoRedoInProgress: false });
      return;
    }
    const projectStore = getProjectStore();
    const project = projectStore.project;

    if (project) {
      const restoredProject = applySnapshot(project, targetEntry.snapshot);

      // Update local store immediately
      projectStore.setProjectSilent(restoredProject);

      // Clear the in-progress flag synchronously once local state is
      // restored. The Tauri persist runs in the background and MUST NOT
      // gate new user actions: otherwise any pushState fired during the
      // async window is dropped, and future undo/redo appears to "skip"
      // that action, bundling it with a neighbouring entry.
      set({ isUndoRedoInProgress: false });

      // Async backend sync
      queueMicrotask(() => {
        getProjectStore?.().persistNow();
      });
    } else {
      set({ isUndoRedoInProgress: false });
    }
  },

  redo: () => {
    // Same as undo: a pending edit is the newest state, and committing it
    // truncates the redo branch, which is correct — nothing to redo into.
    get().commitPending();
    const { entries, currentIndex, isUndoRedoInProgress } = get();

    // Can't redo if already in progress or at the end
    if (isUndoRedoInProgress || currentIndex >= entries.length - 1) return;

    const targetIndex = currentIndex + 1;
    const targetEntry = entries[targetIndex];

    // Mark as in progress
    set({ isUndoRedoInProgress: true });

    // Immediately update local state
    set({ currentIndex: targetIndex });

    // Async: persist to backend
    if (!getProjectStore) {
      set({ isUndoRedoInProgress: false });
      return;
    }
    const projectStore = getProjectStore();
    const project = projectStore.project;

    if (project) {
      const restoredProject = applySnapshot(project, targetEntry.snapshot);

      // Update local store immediately
      projectStore.setProjectSilent(restoredProject);

      // Clear flag synchronously so user actions during the async Tauri
      // persist window are not silently dropped by pushState's early
      // return. Same rationale as undo().
      set({ isUndoRedoInProgress: false });

      // Async backend sync
      queueMicrotask(() => {
        getProjectStore?.().persistNow();
      });
    } else {
      set({ isUndoRedoInProgress: false });
    }
  },

  clear: () => {
    if (debounceTimeout) {
      clearTimeout(debounceTimeout);
      debounceTimeout = null;
    }

    // Forget the soft-delete tracking WITHOUT deleting: clear() runs right
    // after leaveProject parked this stack (exportSession), and the parked
    // stack can still undo into those files. Files are deleted when the
    // stack is really discarded — releaseHistoryAssets() on unload — or, if
    // the app quits first, by the startup sweep (services/assetSweep).
    clearPendingDeletions(false);

    set({
      entries: [],
      currentIndex: -1,
      pendingSnapshot: null,
      pendingContext: null,
      deletedAssets: new Map(),
    });
  },

  exportSession: () => {
    // Fold any debounced transform into the stack first, or it's lost.
    get().commitPending();
    const { entries, currentIndex, deletedAssets } = get();
    return { entries, currentIndex, deletedAssets: new Map(deletedAssets) };
  },

  importSession: (session) => {
    get().clear();
    // clear() forgets the module-level soft-delete tracking; re-register this
    // project's soft-deleted assets so undo can still restore them.
    for (const info of session.deletedAssets.values()) {
      softDeleteAsset(info);
    }
    set({
      entries: session.entries,
      currentIndex: session.currentIndex,
      deletedAssets: new Map(session.deletedAssets),
    });
  },

  trackDeletedAsset: (info: DeletedAssetInfo) => {
    softDeleteAsset(info);
    set((state) => {
      const newMap = new Map(state.deletedAssets);
      newMap.set(info.assetPath, info);
      return { deletedAssets: newMap };
    });
  },

  trackOrphanedAsset: (assetPath: string, mediaId?: string) => {
    if (!assetPath) return;
    const { entries, currentIndex } = get();
    get().trackDeletedAsset({
      assetPath,
      mediaId: mediaId || '',
      deletedAt: Date.now(),
      // The entry the asset was still live in — cleanup runs once this
      // falls off the stack, so the file survives as long as an undo could
      // still bring it back.
      historyEntryId: entries[currentIndex]?.id || '',
    });
  },

  restoreDeletedAsset: (assetPath: string) => {
    restoreAsset(assetPath);
    set((state) => {
      const newMap = new Map(state.deletedAssets);
      newMap.delete(assetPath);
      return { deletedAssets: newMap };
    });
  },
}));

/**
 * Helper to commit an entry to history
 */
function commitEntry(
  snapshot: HistorySnapshot,
  context: HistoryOperationContext,
  get: () => HistoryState,
  set: (partial: Partial<HistoryState> | ((state: HistoryState) => Partial<HistoryState>)) => void
) {
  const { entries, currentIndex, config, deletedAssets } = get();

  const newEntry: HistoryEntry = {
    id: crypto.randomUUID(),
    timestamp: Date.now(),
    label: generateLabel(context),
    snapshot,
  };

  // Truncate any redo entries (we're branching from current point)
  const truncatedEntries = entries.slice(0, currentIndex + 1);
  const discardedRedo = entries.slice(currentIndex + 1);

  // Assets anything can still reach: the remaining entries, the new entry,
  // and the live project (an embed can land in it without a history push).
  const liveProject = getProjectStore?.().project ?? null;
  const reachable = assetPathsOf(liveProject?.elements ?? []);
  for (const entry of truncatedEntries) addAssetPaths(reachable, entry.snapshot.elements);
  addAssetPaths(reachable, snapshot.elements);

  const assetsToCleanup = new Set<string>();

  // Deleted assets that are no longer referenced
  for (const [assetPath] of deletedAssets) {
    if (!reachable.has(assetPath)) assetsToCleanup.add(assetPath);
  }

  // Assets only the discarded redo branch used (e.g. a photo dropped and
  // then undone): no undo or redo can reach them any more.
  for (const entry of discardedRedo) {
    for (const el of entry.snapshot.elements) {
      if (el.assetPath && !reachable.has(el.assetPath)) assetsToCleanup.add(el.assetPath);
    }
  }

  // Add new entry
  const newEntries = [...truncatedEntries, newEntry];

  // Enforce max entries limit - prune oldest if needed
  let finalEntries = newEntries;
  if (newEntries.length > config.maxEntries) {
    const prunedEntries = newEntries.slice(0, newEntries.length - config.maxEntries);
    finalEntries = newEntries.slice(-config.maxEntries);

    // Find assets in pruned entries that need cleanup
    const remainingAssetPaths = assetPathsOf(liveProject?.elements ?? []);
    for (const entry of finalEntries) addAssetPaths(remainingAssetPaths, entry.snapshot.elements);

    for (const entry of prunedEntries) {
      for (const el of entry.snapshot.elements) {
        // Only assets the user deleted (tracked) are removed here; the
        // redo-branch case above covers assets of undone additions.
        if (el.assetPath && !remainingAssetPaths.has(el.assetPath) && deletedAssets.has(el.assetPath)) {
          assetsToCleanup.add(el.assetPath);
        }
      }
    }
  }

  // Schedule async cleanup if needed
  if (assetsToCleanup.size > 0) {
    scheduleAssetCleanup([...assetsToCleanup], liveProject?.id);
    const remainingDeleted = new Map(deletedAssets);
    for (const path of assetsToCleanup) remainingDeleted.delete(path);
    set({ deletedAssets: remainingDeleted });
  }

  set({
    entries: finalEntries,
    currentIndex: finalEntries.length - 1,
  });
}

function addAssetPaths(into: Set<string>, elements: ReadonlyArray<{ assetPath?: string }>): void {
  for (const el of elements) {
    if (el.assetPath) into.add(el.assetPath);
  }
}

function assetPathsOf(elements: ReadonlyArray<{ assetPath?: string }>): Set<string> {
  const paths = new Set<string>();
  addAssetPaths(paths, elements);
  return paths;
}

/**
 * A project's undo stack is being thrown away for good (its parked session
 * unloaded). Every embedded asset that only history could still reach —
 * soft-deleted ones and those of undone additions — is now unreachable:
 * delete the ones the project's current state doesn't use.
 *
 * Call with the project's LATEST state (the parked copy), never a snapshot.
 */
export function releaseHistoryAssets(project: Project, session: HistorySessionState): void {
  const inUse = assetPathsOf(project.elements);
  const candidates = new Set<string>(session.deletedAssets.keys());
  for (const entry of session.entries) addAssetPaths(candidates, entry.snapshot.elements);
  const unreachable = [...candidates].filter((path) => !inUse.has(path));
  scheduleAssetCleanup(unreachable, project.id);
}

// Note: there are deliberately no `useCanUndo`/`useCanRedo` selectors here.
// Availability depends on which history stack is active (crop mode has its
// own), and exposing a global-only selector is what let the toolbar buttons
// disagree with the keyboard shortcut. Ask `useEditorHistory` instead.

// Export for setting project context
export { setCurrentProjectId };
