/**
 * Swaps full-resolution photos onto the canvas one per frame.
 *
 * When the canvas mounts (opening a project, or switching back to one),
 * every photo first appears from its small media thumbnail. Drawing every
 * full-resolution original at once is what made switching projects freeze:
 * Konva draws each photo synchronously, and WebKit decodes and uploads each
 * multi-megapixel source on the main thread — measured at ~1.2s of drawImage
 * plus ~1.9s of compositing for one project.
 *
 * Here each original is decoded off the main thread first (img.decode()),
 * then swapped in at most one per frame, photos in view first, and never
 * while a gesture is in flight. A photo keeps its thumbnail until its turn,
 * so nothing blanks.
 */

export interface FullResSwapQueueOptions {
  /** Put the full image on the canvas. */
  apply: (elementId: string, img: HTMLImageElement) => void;
  /** Whether the element is visible now (gets priority). */
  isInView: (elementId: string) => boolean;
  /** True while a drag / transform is in flight — swaps wait. */
  isBusy: () => boolean;
  requestFrame?: (cb: () => void) => number;
  cancelFrame?: (handle: number) => void;
}

export interface FullResSwapQueue {
  /** Decode `img`, then swap it in for `elementId` when its turn comes. */
  enqueue: (elementId: string, img: HTMLImageElement) => void;
  /** Forget a pending swap (element removed or its source changed). */
  cancel: (elementId: string) => void;
  dispose: () => void;
}

/** Decode off the main thread where supported; a failed decode still swaps. */
async function decodeQuietly(img: HTMLImageElement): Promise<void> {
  if (typeof img.decode !== 'function') return;
  try {
    await img.decode();
  } catch {
    // A decode failure on an image that already loaded is not fatal: the
    // canvas will decode on first draw, exactly as before this queue.
  }
}

export function createFullResSwapQueue(options: FullResSwapQueueOptions): FullResSwapQueue {
  const requestFrame = options.requestFrame ?? ((cb) => requestAnimationFrame(cb));
  const cancelFrame = options.cancelFrame ?? ((handle) => cancelAnimationFrame(handle));
  // Latest image requested per element (a later enqueue replaces it).
  const wanted = new Map<string, HTMLImageElement>();
  // Decoded and waiting for a frame, in arrival order.
  const ready = new Map<string, HTMLImageElement>();
  let frame: number | null = null;
  let disposed = false;

  const schedule = () => {
    if (disposed || frame !== null || ready.size === 0) return;
    frame = requestFrame(run);
  };

  const pickNext = (): string => {
    for (const id of ready.keys()) {
      if (options.isInView(id)) return id;
    }
    return ready.keys().next().value as string;
  };

  function run(): void {
    frame = null;
    if (disposed || ready.size === 0) return;
    if (options.isBusy()) {
      schedule();
      return;
    }
    const id = pickNext();
    const img = ready.get(id)!;
    ready.delete(id);
    wanted.delete(id);
    options.apply(id, img);
    schedule();
  }

  return {
    enqueue(elementId, img) {
      if (disposed) return;
      if (wanted.get(elementId) === img) return;
      wanted.set(elementId, img);
      ready.delete(elementId);
      void decodeQuietly(img).then(() => {
        // Skip if cancelled or superseded while decoding.
        if (disposed || wanted.get(elementId) !== img) return;
        ready.set(elementId, img);
        schedule();
      });
    },
    cancel(elementId) {
      wanted.delete(elementId);
      ready.delete(elementId);
    },
    dispose() {
      disposed = true;
      wanted.clear();
      ready.clear();
      if (frame !== null) cancelFrame(frame);
      frame = null;
    },
  };
}
