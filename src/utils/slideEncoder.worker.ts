/// <reference lib="webworker" />

/**
 * Encodes rendered slides to PNG/JPEG off the main thread.
 *
 * `canvas.toBlob` encodes synchronously on the main thread in WebKit — a few
 * hundred ms per slide at export sizes, which made the window stutter for
 * the whole export. The main thread only draws the slide and hands over an
 * ImageBitmap; the blank check and the slow encode happen here.
 */

import { isBlankContext } from './blankCanvas';

export interface EncodeRequest {
  id: number;
  bitmap: ImageBitmap;
  mimeType: string;
  quality?: number;
}

export type EncodeResponse =
  | { id: number; blob: Blob }
  | { id: number; blank: true }
  | { id: number; error: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = async (event: MessageEvent<EncodeRequest>) => {
  const { id, bitmap, mimeType, quality } = event.data;
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No 2D context in the encoder');
    ctx.drawImage(bitmap, 0, 0);
    // Checked here rather than on the main thread: reading pixels back from
    // a GPU canvas there blocks until the GPU catches up.
    if (isBlankContext(ctx, canvas.width, canvas.height)) {
      scope.postMessage({ id, blank: true } satisfies EncodeResponse);
      return;
    }
    const blob = await canvas.convertToBlob({ type: mimeType, quality });
    scope.postMessage({ id, blob } satisfies EncodeResponse);
  } catch (error) {
    scope.postMessage({ id, error: error instanceof Error ? error.message : String(error) } satisfies EncodeResponse);
  } finally {
    bitmap.close();
  }
};
