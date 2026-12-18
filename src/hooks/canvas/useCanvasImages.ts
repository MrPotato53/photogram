import { useEffect, useState, useRef, useMemo } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import type { Element } from '../../types';
import { useProjectStore } from '../../stores/projectStore';
import { preloadImage, getCachedImage } from '../../utils/imageCache';
import { createFullResSwapQueue, type FullResSwapQueue } from '../../utils/fullResSwapQueue';
import { isCanvasInteracting, isRasterTargetInView } from '../../services/photoRasterQueue';

/**
 * Hook for loading and managing images for canvas elements.
 * Uses a module-level image cache so preloads started elsewhere (e.g.
 * media-pool drag start) are reused without reloading. Falls back to
 * the media's thumbnail while the full-size image is still decoding.
 *
 * On mount every photo starts from its thumbnail even when the original is
 * already in memory, and originals are swapped in one per frame after an
 * off-thread decode (see utils/fullResSwapQueue). Drawing every original in
 * the mount frame is what made switching back to a project freeze.
 */
export function useCanvasImages(elements: Element[]) {
  const [loadedImages, setLoadedImages] = useState<Map<string, HTMLImageElement>>(new Map());
  const project = useProjectStore((s) => s.project);

  // O(1) media lookup — the per-element .find() made key computation and
  // the load passes O(elements × mediaPool).
  const mediaById = useMemo(() => {
    const map = new Map<string, NonNullable<typeof project>['mediaPool'][number]>();
    for (const media of project?.mediaPool ?? []) {
      map.set(media.id, media);
    }
    return map;
  }, [project?.mediaPool]);

  // Track the image-relevant parts of elements to detect actual changes.
  // Includes the resolved media filePath + thumbnailPath so a relink (which
  // keeps mediaId stable but swaps the underlying file) re-runs the loader.
  // Position changes are still ignored because none of these fields change
  // during drag.
  const imageRelevantKey = useMemo(() => {
    return elements
      .filter((el) => el.type === 'photo' && el.mediaId)
      .map((el) => {
        const media = mediaById.get(el.mediaId!);
        return `${el.id}:${el.mediaId}:${el.assetPath || ''}:${media?.filePath || ''}:${media?.thumbnailPath || ''}`;
      })
      .join('|');
  }, [elements, mediaById]);

  const lastProcessedKeyRef = useRef<string>('');
  const loadedImagesRef = useRef<Map<string, HTMLImageElement>>(new Map());
  // Tracks which URL each element is currently displaying so we can detect
  // when a swap is needed (thumbnail → full, or media changed)
  const elementSrcRef = useRef<Map<string, string>>(new Map());
  // The first pass after mount loads a whole project at once; only then do
  // cached originals wait their turn behind thumbnails. Later passes (a drop,
  // a paste, a relink) touch one or two photos and stay instant.
  const isFirstPassRef = useRef(true);
  const swapQueueRef = useRef<FullResSwapQueue | null>(null);
  // URL each queued swap was requested for. Compared instead of img.src,
  // which the browser may normalize differently from convertFileSrc's string.
  const queuedUrlRef = useRef<Map<string, string>>(new Map());

  const getSwapQueue = (): FullResSwapQueue => {
    if (!swapQueueRef.current) {
      swapQueueRef.current = createFullResSwapQueue({
        apply: (elementId, img) => {
          // Stale guard: the element may have moved on to another source.
          const queuedUrl = queuedUrlRef.current.get(elementId);
          queuedUrlRef.current.delete(elementId);
          if (!queuedUrl || elementSrcRef.current.get(elementId) !== queuedUrl) return;
          if (loadedImagesRef.current.get(elementId) === img) return;
          const next = new Map(loadedImagesRef.current);
          next.set(elementId, img);
          loadedImagesRef.current = next;
          setLoadedImages(next);
        },
        isInView: isRasterTargetInView,
        isBusy: isCanvasInteracting,
      });
    }
    return swapQueueRef.current;
  };

  useEffect(() => () => {
    swapQueueRef.current?.dispose();
    swapQueueRef.current = null;
  }, []);

  useEffect(() => {
    if (imageRelevantKey === lastProcessedKeyRef.current) return;
    lastProcessedKeyRef.current = imageRelevantKey;

    const currentImages = loadedImagesRef.current;
    const isFirstPass = isFirstPassRef.current;
    isFirstPassRef.current = false;
    const newLoadedImages = new Map<string, HTMLImageElement>();
    const elementTargets = new Map<string, { fullUrl: string; thumbUrl: string | null }>();

    // Pass 1: synchronously build map from cache + thumbnail fallback.
    // No awaits here — this path must be instant so the drop doesn't block.
    for (const element of elements) {
      if (element.type !== 'photo' || !element.mediaId) continue;

      const media = mediaById.get(element.mediaId);
      const fullPath = element.assetPath || media?.filePath;
      const thumbPath = media?.thumbnailPath || null;
      if (!fullPath) continue;

      const fullUrl = convertFileSrc(fullPath);
      const thumbUrl = thumbPath ? convertFileSrc(thumbPath) : null;
      elementTargets.set(element.id, { fullUrl, thumbUrl });

      // Reuse existing if its source matches the full URL
      const existing = currentImages.get(element.id);
      if (existing && existing.complete && existing.naturalWidth > 0 && existing.src === fullUrl) {
        newLoadedImages.set(element.id, existing);
        continue;
      }

      const cachedFull = getCachedImage(fullUrl);
      const cachedThumb = thumbUrl ? getCachedImage(thumbUrl) : null;

      // Full image in cache — use it instantly, except on the mount pass
      // when a thumbnail can stand in (pass 2 queues the original).
      if (cachedFull && !(isFirstPass && cachedThumb)) {
        newLoadedImages.set(element.id, cachedFull);
        continue;
      }

      // Thumbnail as placeholder while full image loads
      if (cachedThumb) {
        newLoadedImages.set(element.id, cachedThumb);
      }
    }

    // Update display map immediately with whatever is ready
    const prev = loadedImagesRef.current;
    const changed =
      newLoadedImages.size !== prev.size ||
      [...newLoadedImages].some(([k, v]) => prev.get(k) !== v);
    if (changed) {
      loadedImagesRef.current = newLoadedImages;
      setLoadedImages(newLoadedImages);
    }

    // Pass 2: kick off async loads for anything not yet at full res.
    // Runs in parallel; each completion swaps its element's image in.
    for (const element of elements) {
      if (element.type !== 'photo' || !element.mediaId) continue;
      const target = elementTargets.get(element.id);
      if (!target) continue;

      const currentlyShown = loadedImagesRef.current.get(element.id);
      if (currentlyShown && currentlyShown.src === target.fullUrl) continue;

      // Start full-image load in parallel (preloadImage dedupes in-flight
      // requests); the swap queue decodes it and applies it in turn.
      preloadImage(target.fullUrl).then((img) => {
        if (!img) return;
        // Stale guard: only apply if the element still needs this URL
        const stillNeeded = elementSrcRef.current.get(element.id) === target.fullUrl;
        if (!stillNeeded) return;
        // Another run may have already applied it
        if (loadedImagesRef.current.get(element.id) === img) return;
        queuedUrlRef.current.set(element.id, target.fullUrl);
        getSwapQueue().enqueue(element.id, img);
      });

      elementSrcRef.current.set(element.id, target.fullUrl);

      // If we don't have a thumbnail fallback loaded yet, preload that too
      if (!newLoadedImages.has(element.id) && target.thumbUrl) {
        preloadImage(target.thumbUrl).then((img) => {
          if (!img) return;
          // Only apply if the full hasn't arrived in the meantime
          const existing = loadedImagesRef.current.get(element.id);
          if (existing && existing.src === target.fullUrl) return;
          const next = new Map(loadedImagesRef.current);
          next.set(element.id, img);
          loadedImagesRef.current = next;
          setLoadedImages(next);
        });
      }
    }

    // Clean up elementSrcRef for removed elements
    const neededIds = new Set(elementTargets.keys());
    for (const id of elementSrcRef.current.keys()) {
      if (!neededIds.has(id)) {
        elementSrcRef.current.delete(id);
        swapQueueRef.current?.cancel(id);
        queuedUrlRef.current.delete(id);
      }
    }
  }, [imageRelevantKey, mediaById]);

  return loadedImages;
}
