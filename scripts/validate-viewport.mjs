/**
 * Viewport-sized Stage self-validation harness.
 *
 * Run:  npm run validate:viewport
 *
 * Checks utils/canvasViewport: the Konva Stage only covers the visible
 * window (+ overscan) of the full-size "virtual stage", and must
 *   - always cover everything visible,
 *   - never be larger than the old full-size Stage,
 *   - keep content pixel-aligned with the DOM at any zoom/scroll,
 *   - not reposition (redraw) while scrolling inside the overscan.
 * And utils/photoRaster: photo cache density follows zoom per the
 * canvas-resolution setting, in coarse steps with downgrade hysteresis,
 * never above the photo's own pixels or the per-canvas size limit.
 * Bundled with the esbuild binary that ships inside vite.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = mkdtempSync(join(tmpdir(), 'photogram-viewport-'));
const outfile = join(outDir, 'viewport.mjs');
execFileSync(
  join(ROOT, 'node_modules/.bin/esbuild'),
  [join(ROOT, 'src/utils/canvasViewport.ts'), '--bundle', '--format=esm', '--log-level=error', `--outfile=${outfile}`],
  { stdio: ['ignore', 'ignore', 'inherit'] }
);
const V = await import(pathToFileURL(outfile).href);
const rasterFile = join(outDir, 'raster.mjs');
execFileSync(
  join(ROOT, 'node_modules/.bin/esbuild'),
  [join(ROOT, 'src/utils/photoRaster.ts'), '--bundle', '--format=esm', '--log-level=error', `--outfile=${rasterFile}`],
  { stdio: ['ignore', 'ignore', 'inherit'] }
);
const R = await import(pathToFileURL(rasterFile).href);

let passed = 0;
const failures = [];
function check(describe, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    failures.push({ describe, message: err.message });
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const OVERFLOW = 60;
// Ten 4:5 slides, 900px tall on screen at 100% — a realistic carousel.
const SLIDE_W = 720;
const SLIDE_H = 900;
const SLIDES = 10;
const VIEW = { width: 1400, height: 900 };
const virtualSize = (zoom) => ({
  w: SLIDES * SLIDE_W * zoom + 2 * OVERFLOW,
  h: SLIDE_H * zoom + 2 * OVERFLOW,
});

const box = (w, h) => ({ x: 0, y: 0, width: w, height: h });

function covers(win, visible, vw, vh) {
  const l = Math.max(0, visible.x);
  const t = Math.max(0, visible.y);
  const r = Math.min(vw, visible.x + visible.width);
  const b = Math.min(vh, visible.y + visible.height);
  return l >= win.x && t >= win.y && r <= win.x + win.width && b <= win.y + win.height;
}

check('window covers the visible region at every zoom and scroll position', () => {
  for (const zoom of [0.25, 0.5, 1, 1.5, 2, 3, 4]) {
    const { w, h } = virtualSize(zoom);
    for (let sx = -200; sx < w; sx += 137) {
      for (let sy = -200; sy < h; sy += 211) {
        const visible = { x: sx, y: sy, ...VIEW };
        const win = V.computeStageWindow(visible, box(w, h));
        assert(covers(win, visible, w, h), `zoom ${zoom} scroll ${sx},${sy}: window misses visible area`);
        assert(win.x >= 0 && win.y >= 0, 'window starts inside the virtual stage');
        assert(win.x + win.width <= Math.ceil(w) + 1 && win.y + win.height <= Math.ceil(h) + 1, 'window ends inside the virtual stage');
      }
    }
  }
});

check('canvas pixel cost stops growing with zoom', () => {
  const area = (zoom) => {
    const { w, h } = virtualSize(zoom);
    const win = V.computeStageWindow({ x: 500, y: 0, ...VIEW }, box(w, h));
    return win.width * win.height;
  };
  const oldArea = (zoom) => virtualSize(zoom).w * virtualSize(zoom).h;
  assert(area(4) <= area(1.5) * 1.01, `400% window (${area(4)}) bigger than 150% (${area(1.5)})`);
  assert(area(4) < oldArea(4) / 20, 'window is a small fraction of the old full Stage at 400%');
});

check('small content: window is exactly the old full-size Stage', () => {
  const { w, h } = { w: 2 * SLIDE_W * 0.5 + 2 * OVERFLOW, h: SLIDE_H * 0.5 + 2 * OVERFLOW };
  const win = V.computeStageWindow({ x: -300, y: -200, ...VIEW }, box(w, h));
  assert(win.x === 0 && win.y === 0, 'starts at origin');
  assert(win.width === Math.ceil(w) && win.height === Math.ceil(h), `full size (got ${win.width}x${win.height})`);
});

check('scrolling inside the overscan keeps the window (no redraw)', () => {
  const { w, h } = virtualSize(2);
  const start = { x: 3000, y: 200, ...VIEW };
  const win = V.computeStageWindow(start, box(w, h));
  for (const dx of [-100, -40, 0, 40, 100]) {
    const moved = { ...start, x: start.x + dx };
    assert(V.windowStillValid(win, moved, box(w, h)), `scroll by ${dx} should not reposition`);
  }
  const far = { ...start, x: start.x + VIEW.width };
  assert(!V.windowStillValid(win, far, box(w, h)), 'scrolling a full screen away repositions');
});

check('zoom or resize that changes the window size forces a reposition', () => {
  const small = virtualSize(0.25);
  const visible = { x: 0, y: 0, ...VIEW };
  const win = V.computeStageWindow(visible, box(small.w, small.h));
  const big = virtualSize(2);
  assert(!V.windowStillValid(win, visible, box(big.w, big.h)), 'size change detected');
  assert(!V.windowStillValid(null, visible, box(big.w, big.h)), 'no window yet → apply');
});

check('content stays aligned with the DOM for any window (offsets cancel)', () => {
  // Stage DOM left = originLeft + win.x; Layer x = OVERFLOW - win.x.
  // A design point's DOM x must not depend on which window is active.
  const originLeft = 24 - OVERFLOW;
  const layerScale = 0.833 * 3;
  const designX = 1234.5;
  const domX = (win) => originLeft + win.x + (OVERFLOW - win.x) + designX * layerScale;
  const { w, h } = virtualSize(3);
  const a = V.computeStageWindow({ x: 0, y: 0, ...VIEW }, box(w, h));
  const b = V.computeStageWindow({ x: 9000, y: 1500, ...VIEW }, box(w, h));
  assert(a.x !== b.x, 'test windows differ');
  assert(Math.abs(domX(a) - domX(b)) < 1e-9, 'design point lands on the same DOM pixel');
  assert(Number.isInteger(a.x) && Number.isInteger(b.y), 'window origin is whole pixels');
});

check('off-canvas: window fills the whole visible area the scroll area allows', () => {
  // Small content centred in a big viewport: the scroll area is the whole
  // client area, which starts well left of / above the virtual origin.
  const { w, h } = virtualSize(0.25);
  const scrollArea = { x: -500, y: -300, width: VIEW.width, height: VIEW.height + 2 * OVERFLOW };
  const bounds = V.unionBounds(box(w, h), scrollArea);
  const visible = { x: -500, y: -300 + OVERFLOW, ...VIEW };
  const win = V.computeStageWindow(visible, bounds);
  assert(win.x <= visible.x && win.x + win.width >= visible.x + visible.width, 'covers visible width');
  assert(win.y <= visible.y && win.y + win.height >= visible.y + visible.height, 'covers visible height');
});

check('window never leaves the bounds, so it cannot grow the scroll extent', () => {
  for (const zoom of [0.25, 1, 4]) {
    const { w, h } = virtualSize(zoom);
    const scrollArea = { x: -36.4, y: -90.2, width: Math.max(VIEW.width, w - 36), height: Math.max(VIEW.height, h + 30) };
    const bounds = V.unionBounds(box(w, h), scrollArea);
    for (let sx = -600; sx < w; sx += 173) {
      const win = V.computeStageWindow({ x: sx, y: 0, ...VIEW }, bounds);
      assert(win.x >= bounds.x && win.y >= bounds.y, `zoom ${zoom} sx ${sx}: starts inside`);
      assert(win.x + win.width <= bounds.x + bounds.width, `zoom ${zoom} sx ${sx}: ends inside (x)`);
      assert(win.y + win.height <= bounds.y + bounds.height, `zoom ${zoom} sx ${sx}: ends inside (y)`);
      assert(V.windowStillValid(win, { x: sx, y: 0, ...VIEW }, bounds), 'fresh window is valid');
    }
  }
});

check('huge bounds never make the window bigger than view + overscan', () => {
  const bounds = { x: -1e6, y: -1e6, width: 2e6, height: 2e6 };
  const win = V.computeStageWindow({ x: 0, y: 0, ...VIEW }, bounds);
  const cap = (VIEW.width + 2 * Math.max(V.VIEWPORT_OVERSCAN_MIN, VIEW.width * V.VIEWPORT_OVERSCAN_RATIO))
    * (VIEW.height + 2 * Math.max(V.VIEWPORT_OVERSCAN_MIN, VIEW.height * V.VIEWPORT_OVERSCAN_RATIO));
  assert(win.width * win.height <= cap + 1e-6, 'capped at view + overscan');
});

check('bounds shrinking under the window forces a reposition', () => {
  const { w, h } = virtualSize(1);
  const wide = V.unionBounds(box(w, h), { x: -800, y: 0, width: w + 800, height: h });
  const visible = { x: -700, y: 0, ...VIEW };
  const win = V.computeStageWindow(visible, wide);
  assert(win.x < 0, 'window uses the extra room');
  assert(!V.windowStillValid(win, visible, box(w, h)), 'stale window outside new bounds repositions');
});

// ── Photo raster density (utils/photoRaster) ───────────────────────────────
const RETINA = { scale: 900 / 1080, devicePixelRatio: 2 };
const display = (zoom) => ({ setting: { kind: 'display' }, zoom, ...RETINA });
const fixed1080 = (zoom) => ({ setting: { kind: 'fixed', baseRatio: 1 }, zoom, ...RETINA });
// A 24MP photo filling one 4:5 slide: plenty of native detail.
const BIG = { nativeRatio: 4.5, maxSideDesign: 1350 };
const near = (a, b) => Math.abs(a - b) < 1e-9;

check('match display: exact screen density at 100%, never below it when zoomed', () => {
  const at100 = R.targetRasterRatio(display(1), BIG);
  assert(near(at100, RETINA.scale * 2), `100% = screen density (got ${at100})`);
  for (const zoom of [0.3, 0.7, 1.2, 1.5, 2, 2.6, 3]) {
    const r = R.targetRasterRatio(display(zoom), BIG);
    const screen = RETINA.scale * 2 * zoom;
    assert(r >= Math.min(screen, BIG.nativeRatio) - 1e-9, `zoom ${zoom}: ${r} below screen ${screen}`);
    assert(r <= screen * R.RASTER_STEP + 1e-9, `zoom ${zoom}: ${r} overshoots more than one step`);
  }
});

check('fixed 1080p: same as before at 100%, scales with zoom, never above screen', () => {
  assert(near(R.targetRasterRatio(fixed1080(1), BIG), 1), '100% keeps the old 1x density');
  assert(near(R.targetRasterRatio(fixed1080(1.5), BIG), 1.5), '150% → 1.5x so the view stays 1080p');
  const lowDpr = { setting: { kind: 'fixed', baseRatio: 4 }, zoom: 1, scale: 0.8, devicePixelRatio: 1 };
  assert(R.targetRasterRatio(lowDpr, BIG) <= 0.8 * R.RASTER_STEP + 1e-9, 'capped near what the screen can show');
});

check('capped by the photo’s own pixels and the canvas size limit', () => {
  const small = { nativeRatio: 0.9, maxSideDesign: 1350 };
  assert(near(R.targetRasterRatio(display(4), small), 0.9), 'no upscaling past source pixels');
  const huge = { nativeRatio: 50, maxSideDesign: 4000 };
  const r = R.targetRasterRatio(display(4), huge);
  assert(r * huge.maxSideDesign <= R.MAX_CACHE_SIDE + 1e-6, `cache side ${r * huge.maxSideDesign} > limit`);
  assert(R.targetRasterRatio({ ...display(2), setting: { kind: 'full' } }, BIG) === null, 'Full → no cache');
});

check('small zoom changes do no work; steps and hysteresis prevent thrash', () => {
  const base = R.targetRasterRatio(display(1.05), BIG);
  assert(!R.shouldRerasterize(base, R.targetRasterRatio(display(1.1), BIG)), 'same step → no rebuild');
  const up = R.targetRasterRatio(display(2), BIG);
  assert(R.shouldRerasterize(base, up), 'zooming in a step rebuilds sharper');
  // Zoom back out by one step: keep the sharper cache (no downgrade thrash).
  assert(!R.shouldRerasterize(up, R.targetRasterRatio(display(1.4), BIG)), 'one step down keeps cache');
  assert(R.shouldRerasterize(up, R.targetRasterRatio(display(0.4), BIG)), 'far out releases memory');
  assert(R.shouldRerasterize(undefined, 1) && R.shouldRerasterize(1, null) && R.shouldRerasterize(null, 1), 'mode switches rebuild');
});

check('photo detail ceiling comes from the visible crop', () => {
  const info = R.photoRasterInfo({ width: 1000, height: 500, cropWidth: 0.5, cropHeight: 0.5 }, { naturalWidth: 4000, naturalHeight: 2000 });
  assert(near(info.nativeRatio, 2), `2000 source px over 1000 design px (got ${info.nativeRatio})`);
  assert(info.maxSideDesign === 1000, 'max side');
});

rmSync(outDir, { recursive: true, force: true });

if (failures.length > 0) {
  for (const f of failures) console.error(`✗ ${f.describe}\n    ${f.message}`);
  console.error(`\n${passed} passed, ${failures.length} failed`);
  process.exit(1);
}
console.log(`✓ ${passed} viewport + raster checks passed`);
