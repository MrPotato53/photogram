import { useEffect } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { useProjectStore } from '../stores/projectStore';
import { preloadImage } from '../utils/imageCache';
import type { MediaItem } from '../types';

/**
 * Warms the image cache with everything the slide thumbnails will draw.
 *
 * Mount ONCE for the editing session, independently of the slides panel.
 * The panel used to be the only thing that ever decoded these images, so
 * every toggle started from nothing and the user watched them appear. Worse,
 * it awaited each image in sequence, so the wait grew linearly with the
 * number of photos instead of the loads overlapping.
 *
 * Decoding here — off the panel's lifecycle, after the canvas has had its
 * turn — makes opening the panel a cache read.
 */
export function useSlideThumbnailPreload(): void {
  const elements = useProjectStore((s) => s.project?.elements);
  const mediaPool = useProjectStore((s) => s.project?.mediaPool);

  // Only image identity matters. Keying on the elements array itself would
  // re-run this on every drag frame; this string changes only when a photo is
  // added, removed, or swapped.
  const identity = (elements ?? [])
    .filter((el) => el.type === 'photo' && el.mediaId)
    .map((el) => `${el.id}:${el.mediaId}:${el.assetPath || ''}`)
    .join('|');

  useEffect(() => {
    if (!elements || elements.length === 0) return;

    let cancelled = false;

    // Yield first: the canvas is the visible surface and should get the
    // decode budget before offscreen thumbnails do.
    const schedule: (cb: () => void) => number =
      typeof requestIdleCallback === 'function'
        ? (cb) => requestIdleCallback(cb)
        : (cb) => window.setTimeout(cb, 200);

    const handle = schedule(() => {
      if (cancelled) return;
      // id → media, first occurrence wins (same result as mediaPool.find).
      const mediaById = new Map<string, MediaItem>();
      for (const m of mediaPool ?? []) {
        if (!mediaById.has(m.id)) mediaById.set(m.id, m);
      }
      for (const element of elements) {
        if (element.type !== 'photo' || !element.mediaId) continue;
        const media = mediaById.get(element.mediaId);
        // Same source the panel picks — pool thumbnail first. Warming the
        // full-resolution `assetPath` instead would decode originals the
        // thumbnails never draw, and would evict the canvas's own images
        // from the bounded cache while doing it.
        const path = media?.thumbnailPath || element.assetPath || media?.filePath;
        if (!path) continue;
        // Fire-and-forget; preloadImage de-dupes concurrent requests per URL
        // and keeps the decoded element for the panel to pick up.
        void preloadImage(convertFileSrc(path));
      }
    });

    return () => {
      cancelled = true;
      if (typeof cancelIdleCallback === 'function') {
        cancelIdleCallback(handle);
      } else {
        clearTimeout(handle);
      }
    };
    // `elements` is intentionally excluded — `identity` is its image-relevant
    // projection, and depending on the array would re-fire during drags.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity, mediaPool]);
}
