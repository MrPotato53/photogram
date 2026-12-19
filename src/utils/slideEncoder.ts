import type { EncodeRequest, EncodeResponse } from './slideEncoder.worker';
import { BlankRenderError, isBlankCanvas } from './blankCanvas';

/**
 * Encode a rendered canvas to an image file, off the main thread when the
 * webview supports it (OffscreenCanvas in workers: macOS 13.3+), otherwise
 * with `canvas.toBlob` on the main thread as before.
 *
 * Rejects with BlankRenderError if the canvas is fully transparent (the draw
 * failed). Callers must not redraw the canvas until the promise settles.
 */

interface Pending {
  resolve: (blob: Blob) => void;
  reject: (error: Error) => void;
}

const canUseWorker =
  typeof Worker !== 'undefined' &&
  typeof OffscreenCanvas !== 'undefined' &&
  typeof createImageBitmap === 'function' &&
  typeof OffscreenCanvas.prototype.convertToBlob === 'function';

let worker: Worker | null = null;
let isWorkerBroken = false;
let nextId = 1;
const pending = new Map<number, Pending>();

function failAll(message: string): void {
  for (const { reject } of pending.values()) reject(new Error(message));
  pending.clear();
}

function getWorker(): Worker | null {
  if (!canUseWorker || isWorkerBroken) return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./slideEncoder.worker.ts', import.meta.url), { type: 'module' });
  } catch (error) {
    console.warn('Slide encoder worker unavailable; encoding on the main thread.', error);
    isWorkerBroken = true;
    return null;
  }
  worker.onmessage = (event: MessageEvent<EncodeResponse>) => {
    const entry = pending.get(event.data.id);
    if (!entry) return;
    pending.delete(event.data.id);
    if ('blob' in event.data) entry.resolve(event.data.blob);
    else if ('blank' in event.data) entry.reject(new BlankRenderError());
    else entry.reject(new Error(event.data.error));
  };
  worker.onerror = (event) => {
    console.error('Slide encoder worker crashed:', event.message);
    isWorkerBroken = true;
    worker?.terminate();
    worker = null;
    failAll('The image encoder stopped unexpectedly');
  };
  return worker;
}

function encodeOnMainThread(canvas: HTMLCanvasElement, mimeType: string, quality?: number): Promise<Blob> {
  if (isBlankCanvas(canvas)) return Promise.reject(new BlankRenderError());
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Encoding failed'))), mimeType, quality);
  });
}

export async function encodeCanvas(canvas: HTMLCanvasElement, mimeType: string, quality?: number): Promise<Blob> {
  const encoder = getWorker();
  if (!encoder) return encodeOnMainThread(canvas, mimeType, quality);
  const bitmap = await createImageBitmap(canvas);
  return new Promise<Blob>((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    const request: EncodeRequest = { id, bitmap, mimeType, quality };
    encoder.postMessage(request, [bitmap]);
  });
}
