/**
 * Paste-centring and new-element z-order self-validation harness.
 *
 * Run:  node scripts/validate-paste.mjs
 *
 * Checks utils/coordinates.getGroupRotatedBounds (the box pasteElements
 * centres on) against the visible footprint of rotated elements, and
 * utils/zIndex.nextZIndex against the Math.max pattern it replaced.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'photogram-paste-'));
const entry = join(dir, 'entry.ts');
writeFileSync(
  entry,
  `export { getGroupRotatedBounds, getRotatedBounds } from ${JSON.stringify(join(ROOT, 'src/utils/coordinates.ts'))};
export { nextZIndex } from ${JSON.stringify(join(ROOT, 'src/utils/zIndex.ts'))};
`
);
const outfile = join(dir, 'bundle.mjs');
execFileSync(
  join(ROOT, 'node_modules/.bin/esbuild'),
  [entry, '--bundle', '--format=esm', '--log-level=error', `--outfile=${outfile}`],
  { stdio: ['ignore', 'ignore', 'inherit'] }
);
const { getGroupRotatedBounds, nextZIndex } = await import(pathToFileURL(outfile).href);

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
const EPS = 1e-9;
function near(actual, expected, label) {
  if (Math.abs(actual - expected) > EPS) throw new Error(`${label}: expected ${expected}, got ${actual}`);
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
}
const centre = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

// Independent reference: rotate the four corners about the top-left anchor
// (Konva's default) and take their mean — the visual centre of one element.
function visualCentre(el) {
  const rad = ((el.rotation ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = el.width / 2;
  const cy = el.height / 2;
  return { x: el.x + cx * cos - cy * sin, y: el.y + cx * sin + cy * cos };
}

check('empty list has no bounds', () => {
  eq(getGroupRotatedBounds([]), null, 'empty');
});

check('unrotated group matches the old x/width box exactly', () => {
  const els = [
    { x: 10, y: 20, width: 100, height: 50, rotation: 0 },
    { x: 200, y: -30, width: 40, height: 300 },
  ];
  const b = getGroupRotatedBounds(els);
  eq(b, { x: 10, y: -30, width: 230, height: 300 }, 'box');
});

check('400x200 at 90deg: centre is the visible one (900,400), not (1200,300)', () => {
  const el = { x: 1000, y: 200, width: 400, height: 200, rotation: 90 };
  const c = centre(getGroupRotatedBounds([el]));
  near(c.x, 900, 'cx');
  near(c.y, 400, 'cy');
});

check('single element: box centre equals the rotated visual centre at any angle', () => {
  for (const rotation of [0, 17, 45, 90, 135, 180, -30, 270, 333.3]) {
    const el = { x: 321, y: -45, width: 640, height: 360, rotation };
    const c = centre(getGroupRotatedBounds([el]));
    const v = visualCentre(el);
    near(c.x, v.x, `cx @${rotation}`);
    near(c.y, v.y, `cy @${rotation}`);
  }
});

check('pasting at a point puts the group visual centre on that point', () => {
  const els = [
    { x: 1000, y: 200, width: 400, height: 200, rotation: 90 },
    { x: 50, y: 60, width: 300, height: 100, rotation: 30 },
  ];
  const before = centre(getGroupRotatedBounds(els));
  const target = { x: 777, y: 555 };
  const moved = els.map((el) => ({ ...el, x: el.x + target.x - before.x, y: el.y + target.y - before.y }));
  const after = centre(getGroupRotatedBounds(moved));
  near(after.x, target.x, 'cx');
  near(after.y, target.y, 'cy');
});

check('input is not mutated', () => {
  const els = [{ x: 1, y: 2, width: 3, height: 4, rotation: 45 }];
  const copy = JSON.stringify(els);
  getGroupRotatedBounds(els);
  eq(JSON.stringify(els), copy, 'unchanged');
});

check('nextZIndex matches the old Math.max(...)+1 / -1+1 pattern', () => {
  const old = (els) => (els.length > 0 ? Math.max(...els.map((e) => e.zIndex)) : -1) + 1;
  for (const els of [[], [{ zIndex: 0 }], [{ zIndex: 3 }, { zIndex: 0 }, { zIndex: 7 }], [{ zIndex: 5 }, { zIndex: 5 }]]) {
    eq(nextZIndex(els), old(els), JSON.stringify(els));
  }
});

if (failures.length > 0) {
  for (const f of failures) console.error(`✗ ${f.describe}\n    ${f.message}`);
  console.error(`\n${failures.length} paste check(s) failed, ${passed} passed`);
  process.exit(1);
}
console.log(`✓ ${passed} paste checks passed`);
