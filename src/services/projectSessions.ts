import { convertFileSrc } from '@tauri-apps/api/core';
import type { Project } from '../types';
import { releaseHistoryAssets, type HistorySessionState } from '../stores/historyStore';
import { getProjectUnloadDelayMs } from '../stores/preferencesStore';
import { evictImages, getCachedImage } from '../utils/imageCache';

/**
 * Projects the user has switched away from, kept in memory for a while so
 * switching back is instant.
 *
 * The editor holds ONE project at a time in its stores. Leaving a project
 * used to throw it away immediately — undo stack, decoded photos and all —
 * so every toggle between two tabs re-read the JSON from disk, re-decoded
 * every photo and started undo history from scratch. Now leaving parks the
 * project here, and it's only released once:
 *
 *   • the configurable delay (Preferences → "Keep projects in memory") has
 *     passed since the user last left it, or its tab was closed, AND
 *   • nothing is still working on it (an export, a thumbnail save).
 *
 * Work in progress takes a "hold" on the project. A project whose delay ran
 * out while held unloads the moment its last hold is released.
 */

export interface StashedSession {
  project: Project;
  history: HistorySessionState;
  slideIndex: number;
  /** Strong refs to decoded photos so the LRU image cache can't drop them. */
  images: Map<string, HTMLImageElement>;
}

interface ParkedSession {
  session: StashedSession;
  timer: ReturnType<typeof setTimeout> | null;
  /** Delay has elapsed; waiting only on holds. */
  expired: boolean;
}

const parked = new Map<string, ParkedSession>();
const holdCounts = new Map<string, number>();

/** Every image URL a project's canvas may draw: full-res and thumbnail. */
export function projectImageUrls(project: Project): string[] {
  const mediaById = new Map(project.mediaPool.map((m) => [m.id, m]));
  const urls = new Set<string>();
  for (const element of project.elements) {
    if (element.type !== 'photo' || !element.mediaId) continue;
    const media = mediaById.get(element.mediaId);
    const full = element.assetPath || media?.filePath;
    if (full) urls.add(convertFileSrc(full));
    if (media?.thumbnailPath) urls.add(convertFileSrc(media.thumbnailPath));
  }
  return [...urls];
}

/** Capture the decoded images a project is using right now. */
export function captureProjectImages(project: Project): Map<string, HTMLImageElement> {
  const images = new Map<string, HTMLImageElement>();
  for (const url of projectImageUrls(project)) {
    const img = getCachedImage(url);
    if (img) images.set(url, img);
  }
  return images;
}

function unload(projectId: string): void {
  const entry = parked.get(projectId);
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  parked.delete(projectId);
  // The parked undo stack is gone for good: delete asset files that only it
  // could still have restored.
  releaseHistoryAssets(entry.session.project, entry.session.history);
  evictImages(entry.session.images.keys());
}

function expire(projectId: string): void {
  const entry = parked.get(projectId);
  if (!entry) return;
  entry.timer = null;
  entry.expired = true;
  if (!isProjectHeld(projectId)) unload(projectId);
}

/** Park a project the user just left, and start its unload countdown. */
export function parkSession(session: StashedSession): void {
  const projectId = session.project.id;
  const existing = parked.get(projectId);
  if (existing?.timer) clearTimeout(existing.timer);

  const entry: ParkedSession = { session, timer: null, expired: false };
  parked.set(projectId, entry);

  const delay = getProjectUnloadDelayMs();
  if (delay <= 0) {
    expire(projectId);
  } else {
    entry.timer = setTimeout(() => expire(projectId), delay);
  }
}

/** Take a parked project back for editing. Null if it was already unloaded. */
export function takeParkedSession(projectId: string): StashedSession | null {
  const entry = parked.get(projectId);
  if (!entry) return null;
  if (entry.timer) clearTimeout(entry.timer);
  parked.delete(projectId);
  return entry.session;
}

/**
 * Apply a change to every parked project — for updates that arrive from the
 * backend while a project is in the background (e.g. generated media
 * thumbnails). Without it, reopening would restore the stale copy and the
 * next save would write the stale paths back to disk.
 */
export function updateParkedProjects(update: (project: Project) => Project): void {
  for (const entry of parked.values()) {
    const next = update(entry.session.project);
    if (next !== entry.session.project) {
      entry.session = { ...entry.session, project: next };
    }
  }
}

/**
 * The project's tab was closed: release it now instead of after the delay.
 * Like the delay running out, so work still holding it (an export, a
 * thumbnail save) finishes first and the project unloads on release.
 */
export function releaseParkedSession(projectId: string): void {
  const entry = parked.get(projectId);
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  expire(projectId);
}

/** Drop a parked project right away (e.g. it was deleted). */
export function discardParkedSession(projectId: string): void {
  unload(projectId);
}

/**
 * Keep a project loaded while work on it is in flight. Returns the release
 * function; calling it more than once is harmless.
 */
export function acquireProjectHold(projectId: string): () => void {
  holdCounts.set(projectId, (holdCounts.get(projectId) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = (holdCounts.get(projectId) ?? 1) - 1;
    if (remaining > 0) {
      holdCounts.set(projectId, remaining);
      return;
    }
    holdCounts.delete(projectId);
    if (parked.get(projectId)?.expired) unload(projectId);
  };
}

export function isProjectHeld(projectId: string): boolean {
  return (holdCounts.get(projectId) ?? 0) > 0;
}
