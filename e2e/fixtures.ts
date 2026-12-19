import { test as base, expect, type Page } from '@playwright/test';
import type { Element, Project } from '../src/types';

/**
 * Shared helpers for the UI suite. Every spec gets:
 *   • a page that FAILS the test on any uncaught page error (a blank window
 *     from a crash at startup is exactly what this catches);
 *   • `app`, a driver for the editor: seed a project, open it, find a canvas
 *     element's on-screen box, read live and saved state.
 */

export interface SeedPhoto extends Partial<Element> {
  photo: 'landscape' | 'portrait' | 'square';
  x: number;
  y: number;
  width: number;
  height: number;
  id?: string;
}

export interface SeedSpec {
  name?: string;
  slides?: number;
  photos: SeedPhoto[];
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export class EditorDriver {
  constructor(readonly page: Page) {}

  /**
   * Seed a project before the app boots, open it, and wait for its photos.
   * `also` seeds more projects (not opened) alongside it.
   */
  async open(spec: SeedSpec, options: { also?: SeedSpec[] } = {}): Promise<void> {
    const name = spec.name ?? 'Photo project';
    await this.page.addInitScript(
      ({ seed, also }) => {
        window.__E2E_SETUP__ = (backend) => {
          backend.seedPhotoProject(seed);
          for (const extra of also) backend.seedPhotoProject(extra);
        };
      },
      { seed: { ...spec, name }, also: options.also ?? [] }
    );
    await this.page.goto('/');
    await this.page.getByText(name, { exact: true }).dblclick();
    await this.page.waitForFunction(() => Boolean(window.__e2e?.stores.project.getState().project));
    for (const photo of spec.photos) await this.waitForImage(photo.id ?? `photo-${spec.photos.indexOf(photo)}`);
  }

  /** Wait until an element's Konva node exists and its photo has loaded. */
  async waitForImage(id: string): Promise<void> {
    await this.page.waitForFunction((elementId) => {
      const Konva = window.__e2e!.Konva;
      for (const stage of Konva.stages) {
        const node = stage.findOne(`#${elementId}`);
        if (!node) continue;
        // Flat photos are an Image; frames are a Group. A straightened
        // photo's id is on a hit-proxy shape beside its clip group, so look
        // in the parent there.
        const container = node as unknown as { find?: (s: string) => unknown[]; getParent: () => { find: (s: string) => unknown[] } | null };
        const images =
          node.getClassName() === 'Image'
            ? [node]
            : typeof container.find === 'function'
              ? container.find('Image')
              : (container.getParent()?.find('Image') ?? []);
        if ((images as { image: () => HTMLImageElement | undefined }[]).some((img) => img.image()?.complete)) return true;
      }
      return false;
    }, id);
  }

  /** The element's visible box in page (viewport) coordinates. */
  async box(id: string): Promise<Box> {
    const box = await this.page.evaluate((elementId) => {
      const Konva = window.__e2e!.Konva;
      for (const stage of Konva.stages) {
        const node = stage.findOne(`#${elementId}`);
        if (!node) continue;
        const rect = node.getClientRect();
        const origin = stage.container().getBoundingClientRect();
        return { x: origin.left + rect.x, y: origin.top + rect.y, width: rect.width, height: rect.height };
      }
      return null;
    }, id);
    if (!box) throw new Error(`No canvas node for element ${id}`);
    return box;
  }

  async center(id: string): Promise<{ x: number; y: number }> {
    const b = await this.box(id);
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  }

  /** Drag an element by (dx, dy) screen pixels with real pointer events. */
  async drag(id: string, dx: number, dy: number, steps = 8): Promise<void> {
    const c = await this.center(id);
    await this.page.mouse.move(c.x, c.y);
    await this.page.mouse.down();
    await this.page.mouse.move(c.x + dx, c.y + dy, { steps });
    await this.page.mouse.up();
  }

  async click(id: string, options?: { button?: 'left' | 'right' }): Promise<void> {
    const c = await this.center(id);
    await this.page.mouse.click(c.x, c.y, options);
  }

  async project(): Promise<Project> {
    return this.page.evaluate(() => window.__e2e!.stores.project.getState().project!);
  }

  async element(id: string): Promise<Element | undefined> {
    return this.page.evaluate((elementId) => {
      return window.__e2e!.stores.project.getState().project?.elements.find((e) => e.id === elementId);
    }, id);
  }

  async selectedId(): Promise<string | null> {
    return this.page.evaluate(() => window.__e2e!.stores.element.getState().selectedElementId);
  }

  /** Write pending saves, then return what the fake backend holds on "disk". */
  async saved(): Promise<Project> {
    return this.page.evaluate(async () => {
      const e2e = window.__e2e!;
      await e2e.flushSaves();
      const id = e2e.stores.project.getState().project!.id;
      return e2e.backend.savedProject(id)!;
    });
  }

  async undoDepth(): Promise<number> {
    return this.page.evaluate(() => window.__e2e!.stores.history.getState().currentIndex);
  }

  /**
   * The colour drawn at a page point, from the topmost canvas that has
   * something there (overlay layers are transparent). Classified as one of
   * the test photo's quadrant colours, or 'other'.
   */
  async colourAt(x: number, y: number): Promise<'red' | 'green' | 'blue' | 'yellow' | 'other'> {
    return this.page.evaluate(({ px, py }) => {
      const canvases = document
        .elementsFromPoint(px, py)
        .filter((el): el is HTMLCanvasElement => el instanceof HTMLCanvasElement);
      for (const canvas of canvases) {
        const r = canvas.getBoundingClientRect();
        const sx = Math.floor((px - r.left) * (canvas.width / r.width));
        const sy = Math.floor((py - r.top) * (canvas.height / r.height));
        const [red, green, blue, alpha] = canvas.getContext('2d')!.getImageData(sx, sy, 1, 1).data;
        if (alpha < 200) continue;
        const hi = (v: number) => v > 180;
        const lo = (v: number) => v < 80;
        if (hi(red) && lo(green) && lo(blue)) return 'red';
        if (lo(red) && hi(green) && lo(blue)) return 'green';
        if (lo(red) && lo(green) && hi(blue)) return 'blue';
        if (hi(red) && hi(green) && lo(blue)) return 'yellow';
        return 'other';
      }
      return 'other';
    }, { px: x, py: y });
  }

  /**
   * Wait until the colour at a fraction of an element's box is `colour`.
   * Polls: a layer redraws a frame or two after its photo finishes loading.
   */
  async expectColour(id: string, fx: number, fy: number, colour: 'red' | 'green' | 'blue' | 'yellow'): Promise<void> {
    await expect.poll(() => this.colourIn(id, fx, fy), { message: `${id} at (${fx}, ${fy})` }).toBe(colour);
  }

  /** Colour at a fraction (fx, fy) of an element's on-screen box. */
  async colourIn(id: string, fx: number, fy: number) {
    const b = await this.box(id);
    return this.colourAt(b.x + b.width * fx, b.y + b.height * fy);
  }

}

export const test = base.extend<{ app: EditorDriver }>({
  page: async ({ page }, use) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await use(page);
    expect(errors, 'uncaught page errors').toEqual([]);
  },
  app: async ({ page }, use) => {
    await use(new EditorDriver(page));
  },
});

export { expect };
