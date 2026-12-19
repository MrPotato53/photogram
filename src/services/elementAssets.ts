import type { Element, Project } from '../types';
import { embedElementAsset } from './tauri';

/**
 * Give a copied element (paste, duplicate, slide duplicate) its own embedded
 * asset file. `copy` is the new element: fresh id, every other field spread
 * from its source, so `copy.assetPath` still points at the source's file.
 *
 * Copies must never share a file with their source. Asset cleanup is
 * reference-checked per project, so a shared file is deleted out from under
 * the survivor when the other element's deletion falls off history, and a
 * cross-project paste would point at another project's assets folder.
 *
 * The media pool original is preferred; the source's embedded asset is the
 * fallback when the media is gone (removed from the pool, or the element
 * was copied from another project). If neither can be embedded the path is
 * dropped and the element falls back to its media pool reference.
 */
export async function withOwnAssetCopy(project: Project, copy: Element): Promise<Element> {
  if (copy.type !== 'photo' || !(copy.mediaId || copy.assetPath)) return copy;

  const media = copy.mediaId
    ? project.mediaPool.find((m) => m.id === copy.mediaId)
    : undefined;
  const sourcePath = media?.filePath || copy.assetPath;

  try {
    if (!sourcePath) throw new Error('No source file for asset embed');
    const assetPath = await embedElementAsset(project.id, copy.id, sourcePath);
    return { ...copy, assetPath };
  } catch (error) {
    console.error('Failed to embed asset for copied element:', error);
    return { ...copy, assetPath: undefined };
  }
}
