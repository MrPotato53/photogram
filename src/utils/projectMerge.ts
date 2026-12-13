import type { Project } from '../types';

/**
 * Carry live thumbnail paths onto a project copy that is missing them.
 *
 * Thumbnails are NOT user-editable state: the backend generates them on a
 * background thread and announces each one with `thumbnails-ready`. Any
 * project object produced before that thread finished — a command's return
 * value, a history snapshot — therefore carries `thumbnailPath: null` for
 * media whose thumbnail has since arrived.
 *
 * Applying such a copy verbatim silently un-does the announcement. Relink is
 * the sharpest case: it deletes the old thumbnail, returns immediately with
 * null, and regenerates in the background. Regeneration is fast enough that
 * the event routinely lands BEFORE the caller applies the response, so the
 * response's null overwrote the path that had just arrived and the tile sat
 * on its loading placeholder indefinitely.
 *
 * Only fills gaps — an incoming path always wins, so a genuine change still
 * applies. Never mutates either argument: history snapshots share these
 * objects by reference.
 */
export function preserveLiveThumbnails(incoming: Project, live: Project | null): Project {
  if (!live) return incoming;

  const livePaths = new Map(live.mediaPool.map((m) => [m.id, m.thumbnailPath]));
  let changed = false;

  const mediaPool = incoming.mediaPool.map((media) => {
    if (media.thumbnailPath) return media;
    const livePath = livePaths.get(media.id);
    if (!livePath) return media;
    changed = true;
    return { ...media, thumbnailPath: livePath };
  });

  return changed ? { ...incoming, mediaPool } : incoming;
}

/**
 * Apply backend-announced thumbnail paths (by media id) to a project.
 * Returns the same object when nothing changed, so callers can skip work.
 */
export function withThumbnailPaths(
  project: Project,
  updates: ReadonlyArray<{ mediaId: string; thumbnailPath: string }>
): Project {
  if (updates.length === 0) return project;
  const byId = new Map(updates.map((u) => [u.mediaId, u.thumbnailPath]));
  let changed = false;
  const mediaPool = project.mediaPool.map((media) => {
    const path = byId.get(media.id);
    if (path === undefined || media.thumbnailPath === path) return media;
    changed = true;
    return { ...media, thumbnailPath: path };
  });
  return changed ? { ...project, mediaPool } : project;
}
