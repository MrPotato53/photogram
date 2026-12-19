import type Konva from 'konva';

/**
 * A photo owned by one offscreen slide renderer (export, home thumbnail).
 *
 * Deliberately NOT shared with the editor's image cache:
 * - The renderer decodes photos ahead of drawing them. In WebKit, drawing an
 *   image while a decode() of that same image object is in flight can draw
 *   nothing, so decoding the editor's own image objects could blank a photo
 *   on the live canvas mid-export.
 * - Owning the image lets the renderer free it the moment its last slide is
 *   drawn. Shared images stay decoded for as long as anything holds them,
 *   and a long export of camera-sized photos would hold several GB.
 */
export class RendererPhoto {
  private image: HTMLImageElement | null;
  private ready: Promise<void> | null = null;

  constructor(
    private readonly url: string,
    image: HTMLImageElement,
    private readonly node: Konva.Image
  ) {
    this.image = image;
  }

  /** False after `release` until the next `prepare`. */
  get isLoaded(): boolean {
    return this.image !== null;
  }

  /** Load (if released) and decode off the main thread. Idempotent. */
  prepare(): Promise<void> {
    if (!this.ready) this.ready = this.load();
    return this.ready;
  }

  /** Drop the image so its memory can be reclaimed. `prepare` reloads it. */
  release(): void {
    if (!this.image) return;
    this.image.src = '';
    this.image = null;
    this.ready = null;
  }

  private async load(): Promise<void> {
    let image = this.image;
    if (!image) {
      image = await loadPrivateImage(this.url);
      if (!image) throw new Error('A photo could not be reloaded during export');
      this.image = image;
      this.node.image(image);
    }
    // A failed decode() isn't fatal — drawing still decodes on demand.
    await image.decode().catch(() => undefined);
  }
}

/** Load an image into a fresh element, outside the shared image cache. */
export function loadPrivateImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    // Without this, asset-protocol images taint the canvas and it can't be
    // encoded (same setting as the shared image cache).
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      image.onload = null;
      image.onerror = null;
      resolve(image.naturalWidth > 0 ? image : null);
    };
    image.onerror = () => {
      image.onload = null;
      image.onerror = null;
      resolve(null);
    };
    image.src = url;
  });
}
