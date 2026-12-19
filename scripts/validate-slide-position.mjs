/**
 * Slide-relative position self-validation harness.
 *
 * Run:  node scripts/validate-slide-position.mjs
 *
 * Checks utils/slidePosition (the EditBar's slide-relative X field):
 *  - the home slide is the one under the element's VISIBLE centre, so a
 *    rotated element is filed where it appears, and is clamped to the
 *    existing slides for elements hanging off either end of the strip;
 *  - local ↔ global x conversion round-trips, and "X = 0" on a captured
 *    home slide lands on that slide's left edge even when the new position
 *    moves the centre onto another slide.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outfile = join(mkdtempSync(join(tmpdir(), 'photogram-slidepos-')), 'bundle.mjs');
execFileSync(
  join(ROOT, 'node_modules/.bin/esbuild'),
  [join(ROOT, 'src/utils/slidePosition.ts'), '--bundle', '--format=esm', '--log-level=error', `--outfile=${outfile}`],
  { stdio: ['ignore', 'ignore', 'inherit'] }
);
const { getHomeSlideIndex, toSlideLocalX, toGlobalX } = await import(pathToFileURL(outfile).href);

let passed = 0;
const failures = [];
function check(describe, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    failures.push(`${describe}: ${err.message}`);
  }
}
function eq(actual, expected) {
  if (actual !== expected) throw new Error(`expected ${expected}, got ${actual}`);
}

const W = 1080;
const el = (x, width, rotation = 0) => ({ x, y: 100, width, height: 200, rotation });

check('element inside slide 1 → index 0', () => eq(getHomeSlideIndex(el(100, 300), W, 3), 0));
check('element in slide 3 → index 2', () => eq(getHomeSlideIndex(el(2200, 300), W, 3), 2));
check('straddling element goes by its centre', () => {
  eq(getHomeSlideIndex(el(900, 300), W, 3), 0); // centre 1050
  eq(getHomeSlideIndex(el(1000, 300), W, 3), 1); // centre 1150
});
check('rotated element is filed under its visible centre', () => {
  // 180° about the top-left anchor: the footprint is entirely LEFT of x.
  // Unrotated centre (x + w/2 = 1230) says slide 2; visible centre (930) says slide 1.
  eq(getHomeSlideIndex(el(1080, 300, 180), W, 3), 0);
});
check('off the left end clamps to the first slide', () => eq(getHomeSlideIndex(el(-500, 300), W, 3), 0));
check('off the right end clamps to the last slide', () => eq(getHomeSlideIndex(el(5000, 300), W, 3), 2));
check('zero slides never yields a negative index', () => eq(getHomeSlideIndex(el(100, 300), W, 0), 0));

check('local x round-trips', () => {
  for (const [x, idx] of [[0, 0], [2160, 2], [2300.5, 2], [-40, 0]]) {
    eq(toGlobalX(toSlideLocalX(x, idx, W), idx, W), x);
  }
});
check('x shown on slide 3 is relative to its left edge', () => eq(toSlideLocalX(2200, 2, W), 40));
check('typing 0 aligns to the captured slide\'s left edge', () => {
  const home = getHomeSlideIndex(el(1500, 300), W, 3); // slide 2
  eq(toGlobalX(0, home, W), 1080);
});
check('a typed value that crosses slides still uses the captured slide', () => {
  const home = getHomeSlideIndex(el(1500, 300), W, 3); // slide 2 (index 1)
  const x = toGlobalX(1000, home, W); // centre now on slide 3
  eq(x, 2080);
  eq(getHomeSlideIndex(el(x, 300), W, 3), 2);
});

if (failures.length) {
  console.error(`✗ ${failures.length} slide-position check(s) failed:`);
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
console.log(`✓ ${passed} slide-position checks passed`);
