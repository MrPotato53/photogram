import { expect, type Page } from '@playwright/test';
import type { Box } from './fixtures';

/** Design width of a 4:5 slide (the seeded projects' aspect ratio). */
export const SLIDE_WIDTH = 864;
export const EXPORT_FOLDER = '/Users/test/Exports';
export const ALL_QUADRANTS = ['red', 'green', 'blue', 'yellow'];
export const DEFAULT_PHOTO: Box = { x: 100, y: 200, width: 600, height: 400 };

/** A project with `slides` slides and one landscape photo on each. */
export function onePhotoPerSlide(name: string, slides: number, photo: Box = DEFAULT_PHOTO) {
  return {
    name,
    slides,
    photos: Array.from({ length: slides }, (_, i) => ({
      photo: 'landscape' as const,
      ...photo,
      x: i * SLIDE_WIDTH + photo.x,
    })),
  };
}

/** Open the export dialog and pick the output folder. */
export async function openExport(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+e');
  await expect(page.getByText('Export Slides')).toBeVisible();
  await page.evaluate((folder) => window.__e2e!.backend.queueDialog(folder), EXPORT_FOLDER);
  await page.getByRole('button', { name: 'Choose…' }).click();
  await expect(page.getByText(EXPORT_FOLDER)).toBeVisible();
}

/** Click Export for `slides` selected slides (dialog already open). */
export async function clickExport(page: Page, slides: number): Promise<void> {
  const label = slides === 1 ? 'slide' : 'slides';
  await page.getByRole('button', { name: new RegExp(`^Export \\(${slides} ${label}\\)$`) }).click();
}

/** Open the dialog and start exporting every slide. */
export async function startExport(page: Page, slides: number): Promise<void> {
  await openExport(page);
  await clickExport(page, slides);
}

export async function exportedFiles(page: Page): Promise<string[]> {
  return page.evaluate(() => [...window.__e2e!.backend.exportedFiles]);
}

/** Wait until the fake backend has committed `count` exported files. */
export async function waitForExportedFiles(page: Page, count: number, timeout = 60_000): Promise<void> {
  await expect.poll(() => page.evaluate(() => window.__e2e!.backend.exportedFiles.length), { timeout }).toBe(count);
}

/** Wait until some export has rendered at least `slides` slides. */
export async function waitForExportProgress(page: Page, slides: number): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => Math.max(0, ...window.__e2e!.stores.tasks.getState().tasks.map((t) => t.current))))
    .toBeGreaterThanOrEqual(slides);
}

/** Wait until no export is running (finished, failed or cancelled). */
export async function waitForExportsToSettle(page: Page, timeout = 60_000): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          window.__e2e!.stores.tasks
            .getState()
            .tasks.some((t) => t.phase === 'preparing' || t.phase === 'rendering' || t.phase === 'saving')
        ),
      { timeout }
    )
    .toBe(false);
}

/**
 * Quadrant colours of the photo at `photo` (slide-relative design
 * coordinates) in each of `files`, decoded from the exported bytes.
 */
export async function photoColoursIn(page: Page, files: string[], photo: Box = DEFAULT_PHOTO): Promise<string[][]> {
  return page.evaluate(
    async ({ files, photo, slideWidth }) => {
      const backend = window.__e2e!.backend;
      const classify = ([r, g, b, a]: Uint8ClampedArray) => {
        if (a < 200) return 'transparent';
        const hi = (v: number) => v > 180;
        const lo = (v: number) => v < 80;
        if (hi(r) && lo(g) && lo(b)) return 'red';
        if (lo(r) && hi(g) && lo(b)) return 'green';
        if (lo(r) && lo(g) && hi(b)) return 'blue';
        if (hi(r) && hi(g) && lo(b)) return 'yellow';
        if (hi(r) && hi(g) && hi(b)) return 'white';
        return `rgb(${r},${g},${b})`;
      };
      const results: string[][] = [];
      for (const file of files) {
        const bytes = backend.exportedBytes.get(file);
        if (!bytes) throw new Error(`No bytes exported for ${file}`);
        const bitmap = await createImageBitmap(new Blob([bytes]));
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        const scale = bitmap.width / slideWidth;
        const at = (fx: number, fy: number) =>
          classify(
            ctx.getImageData(
              Math.round((photo.x + photo.width * fx) * scale),
              Math.round((photo.y + photo.height * fy) * scale),
              1,
              1
            ).data
          );
        results.push([at(0.25, 0.25), at(0.75, 0.25), at(0.25, 0.75), at(0.75, 0.75)]);
        bitmap.close();
        canvas.width = 0;
        canvas.height = 0;
      }
      return results;
    },
    { files, photo, slideWidth: SLIDE_WIDTH }
  );
}

/** Every file shows the full photo, quadrants in place. */
export async function expectPhotoOnEverySlide(page: Page, files: string[], photo: Box = DEFAULT_PHOTO): Promise<void> {
  expect(await photoColoursIn(page, files, photo)).toEqual(files.map(() => ALL_QUADRANTS));
}

/** Pixel size of an exported file. */
export async function exportedSize(page: Page, file: string): Promise<{ width: number; height: number }> {
  return page.evaluate(async (path) => {
    const bitmap = await createImageBitmap(new Blob([window.__e2e!.backend.exportedBytes.get(path)!]));
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  }, file);
}
