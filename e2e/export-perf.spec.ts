import { test, expect } from './fixtures';

/**
 * Export performance with camera-sized photos: 16 slides, 32 distinct
 * 24 MP photos, largest export size. Slow (~20 s), so opt-in:
 *   PERF=1 npm run e2e -- export-perf
 * Prints when each slide finished and every frame longer than 100 ms, and
 * fails if the window froze for more than FREEZE_MS at any point.
 */
test.skip(!process.env.PERF, 'set PERF=1 to run');

const SLIDES = 16;
const PER_SLIDE = 2;
const SLIDE_WIDTH = 864;
const FREEZE_MS = 250;

type PerfWindow = { perf: { start: number; gaps: Array<[number, number]>; slides: number[] } };

test('export of 16 slides with 32 distinct 24 MP photos stays responsive', async ({ app, page }) => {
  test.setTimeout(300_000);
  // Add the photos before the project that uses them is seeded.
  await page.addInitScript((count) => {
    let seed: ((b: never) => void) | undefined;
    Object.defineProperty(window, '__E2E_SETUP__', {
      configurable: true,
      set(fn) {
        seed = fn;
      },
      get() {
        return (backend: { addGrainyPhotos: (p: string, n: number, w: number, h: number) => void }) => {
          backend.addGrainyPhotos('cam', count, 6000, 4000);
          seed?.(backend as never);
        };
      },
    });
  }, SLIDES * PER_SLIDE);
  await app.open({
    name: 'Perf',
    slides: SLIDES,
    photos: Array.from({ length: SLIDES * PER_SLIDE }, (_, i) => ({
      photo: `cam${i}` as never,
      x: Math.floor(i / PER_SLIDE) * SLIDE_WIDTH + 60,
      y: 60 + (i % PER_SLIDE) * 500,
      width: 740,
      height: 480,
    })),
  });

  await page.keyboard.press('ControlOrMeta+e');
  await page.evaluate(() => window.__e2e!.backend.queueDialog('/Users/test/Exports'));
  await page.getByRole('button', { name: 'Choose…' }).click();
  await page.getByText('Instagram (3240) — high detail').click();
  await page.evaluate(() => {
    const w = window as unknown as PerfWindow;
    const start = performance.now();
    w.perf = { start, gaps: [], slides: [] };
    let last = start;
    const tick = () => {
      const now = performance.now();
      if (now - last > 100) w.perf.gaps.push([Math.round(last - start), Math.round(now - last)]);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    window.__e2e!.stores.tasks.subscribe((state) => {
      const current = state.tasks[0]?.current ?? 0;
      while (w.perf.slides.length < current) w.perf.slides.push(Math.round(performance.now() - start));
    });
  });
  await page.getByRole('button', { name: new RegExp(`^Export \\(${SLIDES} slides\\)$`) }).click();
  await expect
    .poll(() => page.evaluate(() => window.__e2e!.backend.exportedFiles.length), { timeout: 280_000 })
    .toBe(SLIDES);

  const perf = await page.evaluate(() => {
    const w = window as unknown as PerfWindow;
    return { ...w.perf, total: Math.round(performance.now() - w.perf.start) };
  });
  console.log(`PERF slide done at (ms): ${perf.slides.join(', ')}`);
  console.log(`PERF frames >100ms [at, length]: ${JSON.stringify(perf.gaps)}`);
  console.log(`PERF total ${perf.total} ms`);
  expect(perf.gaps.filter(([, length]) => length > FREEZE_MS)).toEqual([]);
});
