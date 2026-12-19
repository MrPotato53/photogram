import type { Project } from '../types';
import { useProjectStore } from '../stores/projectStore';
import { mergeRelinkedMedia } from '../utils/relinkMerge';
import { flushPersistProject, persistProjectSnapshot } from './projectPersistence';
import { bulkRelinkMedia, getProject, relinkMedia, type BulkRelinkResponse } from './tauri';
import { updateParkedProjects } from './projectSessions';

/**
 * Relink missing media without losing edits made while the relink ran.
 *
 * 1. Any pending debounced save is written first, so the backend relinks
 *    the latest document.
 * 2. Only the relinked media entries are merged into the live project
 *    (utils/relinkMerge) — the command's full-project result is never
 *    installed over newer in-memory edits.
 * 3. The merged project is saved, so a save queued during the relink (which
 *    carried the pre-relink media paths) can't be the last word on disk.
 *
 * Both return the project now in the store, or null if the user left the
 * project meanwhile. Leaving flushes a save queued AFTER the relink, carrying
 * the old paths — so the relink is then re-applied to wherever the project
 * now lives: its parked in-memory copy (and saved), or the file on disk.
 */

async function applyRelinked(projectId: string, fromDisk: Project, ids: ReadonlySet<string>): Promise<Project | null> {
  const store = useProjectStore.getState();
  const live = store.project;
  if (!live || live.id !== projectId) {
    await applyRelinkedElsewhere(projectId, fromDisk, ids);
    return null;
  }
  const merged = mergeRelinkedMedia(live, fromDisk, ids);
  if (merged !== live) {
    store.setProjectSilent(merged);
    await flushPersistProject();
  }
  return merged;
}

async function applyRelinkedElsewhere(
  projectId: string,
  fromDisk: Project,
  ids: ReadonlySet<string>
): Promise<void> {
  if (ids.size === 0) return;
  let parkedCopy: Project | null = null;
  updateParkedProjects((project) => {
    if (project.id !== projectId) return project;
    parkedCopy = mergeRelinkedMedia(project, fromDisk, ids);
    return parkedCopy;
  });
  try {
    if (parkedCopy) {
      await persistProjectSnapshot(parkedCopy);
      return;
    }
    const current = await getProject(projectId);
    const merged = mergeRelinkedMedia(current, fromDisk, ids);
    if (merged !== current) await persistProjectSnapshot(merged);
  } catch (error) {
    console.error('Failed to re-apply relink to a project in the background:', error);
  }
}

export async function relinkMediaKeepingEdits(
  projectId: string,
  mediaId: string,
  newPath: string
): Promise<Project | null> {
  await flushPersistProject();
  const fromDisk = await relinkMedia(projectId, mediaId, newPath);
  return applyRelinked(projectId, fromDisk, new Set([mediaId]));
}

export async function bulkRelinkMediaKeepingEdits(
  projectId: string,
  mediaIds: string[],
  scanPaths: string[],
  maxDepth = 3
): Promise<{ project: Project | null; response: BulkRelinkResponse }> {
  await flushPersistProject();
  const response = await bulkRelinkMedia(projectId, mediaIds, scanPaths, maxDepth);
  const relinked = new Set(
    response.results
      .filter((r) => r.status === 'exact' || r.status === 'renamed' || r.status === 'resaved')
      .map((r) => r.mediaId)
  );
  const project = await applyRelinked(projectId, response.project, relinked);
  return { project, response };
}
