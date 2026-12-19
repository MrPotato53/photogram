import { test, expect } from './fixtures';
import {
  clickExport,
  expectPhotoOnEverySlide,
  exportedFiles,
  exportedSize,
  EXPORT_FOLDER,
  onePhotoPerSlide,
  openExport,
  startExport,
  waitForExportedFiles,
} from './exportHelpers';

/**
 * Export, end to end: dialog → render → stream to backend → commit. Every
 * test that produces files decodes them and checks the photo's pixels, so a
 * slide that renders blank or misplaced fails here.
 *
 * Interference from other actions while an export runs (leaving the project,
 * editing, quitting, …) is covered in export-interference.spec.ts.
 */

const TRIP = {
  name: 'Trip',
  slides: 2,
  photos: [
    { photo: 'landscape' as const, x: 80, y: 120, width: 420, height: 280 },
    { photo: 'portrait' as const, x: 1200, y: 200, width: 400, height: 600 },
  ],
};

test('export streams every slide and commits them to the folder', async ({ app, page }) => {
  await app.open(TRIP);
  await startExport(page, 2);
  await waitForExportedFiles(page, 2, 15_000);
  expect(await exportedFiles(page)).toEqual([`${EXPORT_FOLDER}/Trip_1.png`, `${EXPORT_FOLDER}/Trip_2.png`]);
  expect(await page.evaluate(() => window.__e2e!.backend.callsOf('write_export_slide').length)).toBe(2);
});

test('cancelling an export mid-way writes nothing', async ({ app, page }) => {
  await app.open(TRIP);
  await page.evaluate(() => window.__e2e!.backend.delay('write_export_slide', 1500));
  await startExport(page, 2);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect
    .poll(() => page.evaluate(() => window.__e2e!.backend.callsOf('abort_export').length), { timeout: 10_000 })
    .toBe(1);
  expect(await exportedFiles(page)).toEqual([]);
});

/**
 * Regression: a long export at the largest size came out with the later
 * slides blank.
 */
test('a long high-resolution export draws the photo on every slide', async ({ app, page }) => {
  test.setTimeout(120_000);
  await app.open(onePhotoPerSlide('Long', 16));
  await openExport(page);
  await page.getByText('Instagram (3240) — high detail').click();
  await clickExport(page, 16);
  await waitForExportedFiles(page, 16, 100_000);
  const files = await exportedFiles(page);
  await expectPhotoOnEverySlide(page, files);
  expect(await exportedSize(page, files[0])).toEqual({ width: 3240, height: 4050 });
});

test('JPEG export writes .jpg files with the photo in place', async ({ app, page }) => {
  await app.open(onePhotoPerSlide('Jpeg', 2));
  await openExport(page);
  await page.getByText('JPEG', { exact: true }).click();
  await clickExport(page, 2);
  await waitForExportedFiles(page, 2);
  const files = await exportedFiles(page);
  expect(files).toEqual([`${EXPORT_FOLDER}/Jpeg_1.jpg`, `${EXPORT_FOLDER}/Jpeg_2.jpg`]);
  const isJpeg = await page.evaluate(
    (file) => {
      const bytes = window.__e2e!.backend.exportedBytes.get(file)!;
      return bytes[0] === 0xff && bytes[1] === 0xd8;
    },
    files[0]
  );
  expect(isJpeg).toBe(true);
  await expectPhotoOnEverySlide(page, files);
});

test('exporting a subset writes only those slides, named by slide number', async ({ app, page }) => {
  await app.open(onePhotoPerSlide('Subset', 4));
  await openExport(page);
  await page.getByRole('button', { name: 'Deselect All' }).click();
  await page.getByLabel('Select slide 2').click();
  await page.getByLabel('Select slide 4').click();
  await clickExport(page, 2);
  await waitForExportedFiles(page, 2);
  const files = await exportedFiles(page);
  expect(files).toEqual([`${EXPORT_FOLDER}/Subset_2.png`, `${EXPORT_FOLDER}/Subset_4.png`]);
  await expectPhotoOnEverySlide(page, files);
});

test('a photo whose file went missing stops the export before anything is written', async ({ app, page }) => {
  await app.open(onePhotoPerSlide('Missing', 2));
  await page.evaluate(() => {
    const backend = window.__e2e!.backend;
    backend.missingFiles.add(backend.photoPath('landscape'));
  });
  await startExport(page, 2);
  await expect(page.getByText(/2 photos couldn't be loaded/)).toBeVisible({ timeout: 10_000 });
  expect(await exportedFiles(page)).toEqual([]);
  expect(await page.evaluate(() => window.__e2e!.backend.callsOf('begin_export').length)).toBe(0);
});

test('a failed slide write (disk full) fails the export and leaves no files', async ({ app, page }) => {
  await app.open(onePhotoPerSlide('Full', 3));
  await page.evaluate(() => window.__e2e!.backend.failNext('write_export_slide', 1));
  await startExport(page, 3);
  await expect(page.getByText(/No space left on device/)).toBeVisible({ timeout: 10_000 });
  await expect
    .poll(() => page.evaluate(() => window.__e2e!.backend.callsOf('abort_export').length))
    .toBe(1);
  expect(await exportedFiles(page)).toEqual([]);
});

test('a slide that renders blank fails the export instead of writing an empty file', async ({ app, page }) => {
  await app.open(TRIP);
  // Stand-in for WebKit refusing canvas memory: layers draw nothing.
  await page.evaluate(() => {
    const { Layer } = window.__e2e!.Konva;
    Layer.prototype.drawScene = function (this: InstanceType<typeof Layer>) {
      this.getCanvas().getContext().clear();
      return this;
    };
  });
  await startExport(page, 2);
  await expect(page.getByText(/rendered blank/)).toBeVisible({ timeout: 10_000 });
  expect(await exportedFiles(page)).toEqual([]);
  expect(await page.evaluate(() => window.__e2e!.backend.callsOf('abort_export').length)).toBe(1);
});

test('without OffscreenCanvas (macOS < 13.3) export falls back to main-thread encoding', async ({ app, page }) => {
  await page.addInitScript(() => {
    (window as unknown as { OffscreenCanvas?: unknown }).OffscreenCanvas = undefined;
  });
  await app.open(onePhotoPerSlide('Fallback', 2));
  await startExport(page, 2);
  await waitForExportedFiles(page, 2);
  await expectPhotoOnEverySlide(page, await exportedFiles(page));
});

test('a high-resolution export keeps the window responsive', async ({ app, page }) => {
  test.setTimeout(120_000);
  await app.open(onePhotoPerSlide('Smooth', 12));
  await openExport(page);
  await page.getByText('Instagram (3240) — high detail').click();
  // Record the gap between animation frames for the whole export.
  await page.evaluate(() => {
    const w = window as unknown as { frameGaps: number[] };
    w.frameGaps = [];
    let last = performance.now();
    const tick = () => {
      const now = performance.now();
      w.frameGaps.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await clickExport(page, 12);
  await waitForExportedFiles(page, 12, 100_000);
  const gaps = await page.evaluate(() => (window as unknown as { frameGaps: number[] }).frameGaps);
  // Encoding on the main thread blocked ~150 ms per slide; allow the odd hitch.
  expect(gaps.filter((gap) => gap > 100).length).toBeLessThanOrEqual(2);
});
