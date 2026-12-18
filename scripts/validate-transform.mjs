/**
 * Transform-commit self-validation harness.
 *
 * Run:  npm run validate:transform
 *
 * Checks utils/transformCommit: the element frame read back after a
 * Transformer rotate/resize is the same however Konva describes the node —
 * in particular a flipped photo, which Konva re-expresses as
 * scaleX +1 / scaleY −1 / rotation +180° (that used to squash it to 20px).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outfile = join(mkdtempSync(join(tmpdir(), 'photogram-transform-')), 'bundle.mjs');
execFileSync(
  join(ROOT, 'node_modules/.bin/esbuild'),
  [join(ROOT, 'src/utils/transformCommit.ts'), '--bundle', '--format=esm', '--log-level=error', `--outfile=${outfile}`],
  { stdio: ['ignore', 'ignore', 'inherit'] }
);
const M = await import(pathToFileURL(outfile).href);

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
function near(got, want, msg) {
  for (const key of Object.keys(want)) {
    if (Math.abs(got[key] - want[key]) > 1e-6) {
      throw new Error(`${msg}: ${key} got ${got[key]}, want ${want[key]}`);
    }
  }
}

/** Konva's local→parent matrix: translate · rotate · scale · translate(−offset). */
function konvaMatrix({ x, y, rotation, scaleX, scaleY, offsetX, offsetY }) {
  const r = (rotation * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const a = cos * scaleX;
  const b = sin * scaleX;
  const c = -sin * scaleY;
  const d = cos * scaleY;
  return [a, b, c, d, x - a * offsetX - c * offsetY, y - b * offsetX - d * offsetY];
}

const W = 400;
const H = 300;

check('unflipped node reads back its own frame', () => {
  const m = konvaMatrix({ x: 100, y: 50, rotation: 30, scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 });
  near(M.frameFromNodeMatrix(m, W, H, false, false, 20), { x: 100, y: 50, width: W, height: H, rotation: 30 }, 'frame');
});

check('flipped photo rotated by the Transformer keeps its size (Konva decomposed form)', () => {
  // What the renderer draws: flipX at 30°.
  const drawn = konvaMatrix({ x: 100, y: 50, rotation: 30, scaleX: -1, scaleY: 1, offsetX: W, offsetY: 0 });
  // How the Transformer hands it back: positive scaleX, negative scaleY, +180°.
  const decomposed = konvaMatrix({ x: 100, y: 50, rotation: 210, scaleX: 1, scaleY: -1, offsetX: W, offsetY: 0 });
  drawn.forEach((v, i) => {
    if (Math.abs(v - decomposed[i]) > 1e-9) throw new Error('fixture: forms differ');
  });
  near(M.frameFromNodeMatrix(decomposed, W, H, true, false, 20), { x: 100, y: 50, width: W, height: H, rotation: 30 }, 'frame');
});

check('flipped photo resized by the Transformer gets the scaled size', () => {
  const m = konvaMatrix({ x: 10, y: 20, rotation: 180 + 15, scaleX: 1.5, scaleY: -2, offsetX: W, offsetY: 0 });
  near(M.frameFromNodeMatrix(m, W, H, true, false, 20), { x: 10, y: 20, width: W * 1.5, height: H * 2, rotation: 15 }, 'frame');
});

check('photo flipped both ways reads back correctly', () => {
  const m = konvaMatrix({ x: 5, y: 6, rotation: 300, scaleX: -1, scaleY: -1, offsetX: W, offsetY: H });
  near(M.frameFromNodeMatrix(m, W, H, true, true, 20), { x: 5, y: 6, width: W, height: H, rotation: 300 }, 'frame');
});

check('canonical attrs redraw the same frame as the read-back matrix', () => {
  const m = konvaMatrix({ x: 100, y: 50, rotation: 210, scaleX: 1.2, scaleY: -1.2, offsetX: W, offsetY: 0 });
  const frame = M.frameFromNodeMatrix(m, W, H, true, false, 20);
  const attrs = M.canonicalNodeAttrs(frame, true, false);
  const redrawn = konvaMatrix({ ...attrs });
  // Map the frame-sized local rect through both and compare corners.
  const sx = frame.width / W;
  const sy = frame.height / H;
  for (const [u, v] of [[0, 0], [W, 0], [0, H], [W, H]]) {
    const p = [m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]];
    const q = [redrawn[0] * u * sx + redrawn[2] * v * sy + redrawn[4], redrawn[1] * u * sx + redrawn[3] * v * sy + redrawn[5]];
    if (Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6) throw new Error(`corner ${u},${v} moved`);
  }
});

check('minimum size still applies', () => {
  const m = konvaMatrix({ x: 0, y: 0, rotation: 0, scaleX: 0.01, scaleY: 0.01, offsetX: 0, offsetY: 0 });
  near(M.frameFromNodeMatrix(m, W, H, false, false, 20), { width: 20, height: 20 }, 'min');
});

const total = passed + failures.length;
if (failures.length) {
  for (const f of failures) console.error(`✗ ${f.describe}\n    ${f.message}`);
  console.error(`\n${failures.length}/${total} transform checks failed`);
  process.exit(1);
}
console.log(`✓ ${total} transform checks passed`);
