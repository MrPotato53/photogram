import type { Element, MediaItem, Project } from '../types';
import type { HistoryOperationContext } from '../types/history';
import { useProjectStore } from '../stores/projectStore';
import { settleCropForProjectWrite } from '../stores/cropWriteGuard';
import { persistProjectNow } from './projectPersistence';
import { withOwnAssetCopy } from './elementAssets';
import { nextZIndex } from '../utils/zIndex';

/**
 * The one way photos are copied: paste, duplicate and duplicate slide.
 *
 * A copy gets a fresh id, its own image file (copies never share a file —
 * see withOwnAssetCopy), and a media pool entry in the project it lands in.
 * That last part keeps the rule "the pool lists every image the project
 * uses": a photo pasted from another project brings its media item along.
 */

/**
 * Point each copy at a media item in `pool`. A copy whose media isn't in
 * the pool (pasted from another project) reuses a pool item for the same
 * file if there is one, otherwise brings its source media item along.
 */
export function reconcileCopyMedia(
  pool: MediaItem[],
  copies: Element[],
  sourceMedia: MediaItem[]
): { copies: Element[]; added: MediaItem[] } {
  const poolIds = new Set(pool.map((m) => m.id));
  const poolByPath = new Map(pool.map((m) => [m.filePath, m]));
  const sourceById = new Map(sourceMedia.map((m) => [m.id, m]));
  const added = new Map<string, MediaItem>();

  const reconciled = copies.map((copy) => {
    if (!copy.mediaId || poolIds.has(copy.mediaId)) return copy;
    const source = sourceById.get(copy.mediaId);
    if (!source) return copy;
    const samePath = poolByPath.get(source.filePath);
    if (samePath) return { ...copy, mediaId: samePath.id };
    added.set(source.id, source);
    return copy;
  });

  return { copies: reconciled, added: [...added.values()] };
}

/** Give every copy its own image file. Sequential: each is a disk copy. */
export async function withOwnAssetCopies(project: Project, copies: Element[]): Promise<Element[]> {
  const result: Element[] = [];
  for (const copy of copies) result.push(await withOwnAssetCopy(project, copy));
  return result;
}

interface InsertCopiesOptions {
  /** Elements to copy, as they should be copied (already positioned). */
  sources: Element[];
  /** Media items the sources reference, for copies into another project. */
  sourceMedia: MediaItem[];
  /** The undo entry's context, given the copies about to be added. */
  history: (copies: Element[]) => HistoryOperationContext;
}

/**
 * Add copies of `sources` to the open project on top of every layer, as one
 * undo step, and save. Returns the new elements ([] if the project changed
 * while the image files were being copied).
 */
export async function insertElementCopies({ sources, sourceMedia, history }: InsertCopiesOptions): Promise<Element[]> {
  const project = useProjectStore.getState().project;
  if (!project || sources.length === 0) return [];

  const { copies, added } = reconcileCopyMedia(
    project.mediaPool,
    sources.map((source) => ({ ...source, id: crypto.randomUUID() })),
    sourceMedia
  );
  // The asset copy prefers the pool original, so let it see brought-along media.
  const withAssets = await withOwnAssetCopies({ ...project, mediaPool: [...project.mediaPool, ...added] }, copies);

  // Build from the LATEST state: the copies took time, and anything that
  // landed meanwhile (a drag, a nudge, thumbnails) must survive.
  const latest = settleCropForProjectWrite();
  if (!latest || latest.id !== project.id) return [];
  const latestMediaIds = new Set(latest.mediaPool.map((m) => m.id));
  const baseZIndex = nextZIndex(latest.elements);
  const stacked = withAssets.map((element, index) => ({ ...element, zIndex: baseZIndex + index }));

  useProjectStore.getState().setProject(
    {
      ...latest,
      elements: [...latest.elements, ...stacked],
      mediaPool: [...latest.mediaPool, ...added.filter((m) => !latestMediaIds.has(m.id))],
    },
    history(stacked)
  );
  void persistProjectNow();
  return stacked;
}
