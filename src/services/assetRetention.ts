/**
 * Asset Retention Service
 *
 * Manages soft deletion of assets for undo support.
 * Files are only truly deleted when they fall off the history stack.
 * All cleanup operations are async and non-blocking.
 */

import type { DeletedAssetInfo } from '../types/history';
import { deleteElementAsset } from './tauri';

// Set of asset paths pending deletion
const pendingDeletions = new Map<string, DeletedAssetInfo>();

/**
 * Mark an asset as soft-deleted (removed from mediaPool but file kept)
 * This is synchronous and instant - no file I/O
 */
export function softDeleteAsset(info: DeletedAssetInfo): void {
  pendingDeletions.set(info.assetPath, info);
}

/**
 * Restore a soft-deleted asset (undo deletion)
 * This is synchronous - just removes from pending set
 */
export function restoreAsset(assetPath: string): void {
  pendingDeletions.delete(assetPath);
}

/**
 * Actually delete files from disk
 * Called when entries fall off the history stack
 * This is async and non-blocking - uses requestIdleCallback
 *
 * `projectId` is the project the files belong to. It defaults to the open
 * project, but callers that know it (a project being unloaded) must pass it:
 * by the time the idle callback runs another project may be open.
 */
export function scheduleAssetCleanup(
  assetPaths: string[],
  projectId: string | null = currentProjectId
): void {
  if (assetPaths.length === 0) return;
  if (!projectId) {
    console.warn('Cannot cleanup assets: no project ID set');
    return;
  }
  const owner = projectId;

  // Use requestIdleCallback for non-blocking cleanup
  const cleanup = () => {
    for (const assetPath of assetPaths) {
      deleteAssetFile(assetPath, owner).catch((err) => {
        console.warn(`Failed to delete asset: ${assetPath}`, err);
      });
      pendingDeletions.delete(assetPath);
    }
  };

  if ('requestIdleCallback' in window) {
    requestIdleCallback(cleanup, { timeout: 5000 });
  } else {
    // Fallback for browsers without requestIdleCallback
    setTimeout(cleanup, 100);
  }
}

/**
 * Delete a single element asset file from disk via Tauri
 * Uses the existing delete_element_asset command
 */
async function deleteAssetFile(assetPath: string, projectId: string): Promise<void> {
  try {
    await deleteElementAsset(projectId, assetPath);
  } catch (error) {
    console.error(`Failed to delete asset file: ${assetPath}`, error);
    throw error;
  }
}

// Store project ID for cleanup operations
let currentProjectId: string | null = null;

/**
 * Set the current project ID for asset cleanup operations
 */
export function setCurrentProjectId(projectId: string | null): void {
  currentProjectId = projectId;
}

/**
 * Clear all pending deletions (e.g., on project switch)
 * Optionally delete all pending files
 */
export function clearPendingDeletions(deleteFiles: boolean = false): void {
  if (deleteFiles) {
    const paths = Array.from(pendingDeletions.keys());
    scheduleAssetCleanup(paths);
  } else {
    pendingDeletions.clear();
  }
}
