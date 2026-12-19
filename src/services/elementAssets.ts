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
 * Sources, in order: the media pool original, then the source photo's own
 * embedded file. The original can be gone (moved, renamed, on a drive
 * that's not connected) while the photo's own copy, in app data, is still
 * there. Only if neither copies (e.g. disk full) is the path dropped and the
 * element falls back to its media pool reference.
 */
export async function withOwnAssetCopy(project: Project, copy: Element): Promise<Element> {
  if (copy.type !== 'photo' || !(copy.mediaId || copy.assetPath)) return copy;

  const media = copy.mediaId
    ? project.mediaPool.find((m) => m.id === copy.mediaId)
    : undefined;
  const sources = [...new Set([media?.filePath, copy.assetPath].filter((p): p is string => !!p))];

  let lastError: unknown = new Error('No source file for asset embed');
  for (const sourcePath of sources) {
    try {
      const assetPath = await embedElementAsset(project.id, copy.id, sourcePath);
      return { ...copy, assetPath };
    } catch (error) {
      lastError = error;
    }
  }
  console.error('Failed to embed asset for copied element:', lastError);
  return { ...copy, assetPath: undefined };
}
