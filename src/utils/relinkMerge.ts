import type { Project } from '../types';
import { preserveLiveThumbnails } from './projectMerge';

/**
 * Fold a relink's result into the project the editor holds NOW.
 *
 * Relink commands return the whole project as it is on disk. They run off
 * the main thread (a bulk relink scans folders for seconds), so the user can
 * keep editing meanwhile; installing the returned copy verbatim would throw
 * those edits away. Only the relinked media entries are taken from the
 * result — everything else stays as the user left it. A relinked entry's
 * missing thumbnail path keeps the live one (see preserveLiveThumbnails).
 *
 * Returns `live` itself when nothing changes. Never mutates its arguments.
 */
export function mergeRelinkedMedia(
  live: Project,
  fromDisk: Project,
  relinkedIds: ReadonlySet<string>
): Project {
  if (live.id !== fromDisk.id || relinkedIds.size === 0) return live;
  const relinked = new Map(
    fromDisk.mediaPool.filter((m) => relinkedIds.has(m.id)).map((m) => [m.id, m])
  );
  if (relinked.size === 0) return live;
  let changed = false;
  const mediaPool = live.mediaPool.map((media) => {
    const next = relinked.get(media.id);
    if (!next) return media;
    changed = true;
    return next;
  });
  if (!changed) return live;
  return preserveLiveThumbnails({ ...live, mediaPool }, live);
}
