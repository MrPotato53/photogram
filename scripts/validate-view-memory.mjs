/**
 * Remembered-view self-validation harness.
 *
 * Run:  npm run validate:view-memory
 *
 * Checks utils/viewMemory: saved panel layouts and project views read back
 * from storage are validated field by field (bad fields fall back to the
 * default, never crash or leak through), deleted projects' views are pruned,
 * and floating panels restored into a smaller window stay reachable.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'photogram-view-memory-'));
const outfile = join(dir, 'bundle.mjs');
execFileSync(
  join(ROOT, 'node_modules/.bin/esbuild'),
  [join(ROOT, 'src/utils/viewMemory.ts'), '--bundle', '--format=esm', '--log-level=error', `--outfile=${outfile}`],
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
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
}

const panel = (isOpen, w) => ({ isOpen, width: w, height: 200, dockedWidth: w, position: null });
const DEFAULTS = {
  panels: {
    mediaPool: panel(true, 280),
    layers: panel(false, 250),
    templates: panel(false, 280),
    slides: panel(false, 0),
    editBar: panel(true, 0),
  },
  mediaPoolDocked: true,
  layersDocked: true,
  mediaPoolZoom: 1,
  mediaPoolNativeAspect: false,
};
const LIMITS = { mediaPoolZoom: { min: 0.5, max: 5 } };
const ZOOM = { min: 0.25, max: 4 };

check('missing or garbage layout gives the defaults', () => {
  eq(M.sanitizePanelLayout(null, DEFAULTS, LIMITS), DEFAULTS, 'null');
  eq(M.sanitizePanelLayout('x', DEFAULTS, LIMITS), DEFAULTS, 'string');
  eq(M.sanitizePanelLayout([], DEFAULTS, LIMITS), DEFAULTS, 'array');
});

check('a full saved layout round-trips', () => {
  const saved = {
    ...DEFAULTS,
    panels: { ...DEFAULTS.panels, layers: { isOpen: true, width: 300, height: 320, dockedWidth: 260, position: { x: 40, y: 60 } } },
    mediaPoolDocked: false,
    mediaPoolZoom: 2.5,
    mediaPoolNativeAspect: true,
  };
  eq(M.sanitizePanelLayout(JSON.parse(JSON.stringify(saved)), DEFAULTS, LIMITS), saved, 'round trip');
});

check('bad fields fall back one by one', () => {
  const out = M.sanitizePanelLayout(
    {
      panels: { mediaPool: { isOpen: 'yes', width: -5, height: Infinity, dockedWidth: 300, position: { x: 'a', y: 1 } } },
      mediaPoolDocked: 1,
      mediaPoolZoom: 99,
      mediaPoolNativeAspect: true,
    },
    DEFAULTS,
    LIMITS
  );
  eq(out.panels.mediaPool, { isOpen: true, width: 280, height: 200, dockedWidth: 300, position: null }, 'panel');
  eq(out.panels.layers, DEFAULTS.panels.layers, 'missing panel');
  eq(out.mediaPoolDocked, true, 'docked');
  eq(out.mediaPoolZoom, 1, 'zoom out of range');
  eq(out.mediaPoolNativeAspect, true, 'aspect kept');
});

check('unknown panels in storage are ignored', () => {
  const out = M.sanitizePanelLayout({ panels: { bogus: panel(true, 1) } }, DEFAULTS, LIMITS);
  eq(Object.keys(out.panels), ['mediaPool', 'layers', 'templates', 'slides', 'editBar'], 'ids');
});

check('project view: valid kept, anything off rejected', () => {
  eq(M.sanitizeProjectView({ zoom: 1.5, scrollX: 2.25, scrollY: 0.1, slideIndex: 3 }, ZOOM), { zoom: 1.5, scrollX: 2.25, scrollY: 0.1, slideIndex: 3 }, 'valid');
  eq(M.sanitizeProjectView({ zoom: 9, scrollX: 0, scrollY: 0, slideIndex: 0 }, ZOOM), null, 'zoom too big');
  eq(M.sanitizeProjectView({ zoom: 1, scrollX: -1, scrollY: 0, slideIndex: 0 }, ZOOM), null, 'negative scroll');
  eq(M.sanitizeProjectView({ zoom: 1, scrollX: 0, scrollY: 0 }, ZOOM), null, 'missing slide');
  eq(M.sanitizeProjectView({ zoom: 1, scrollX: 0, scrollY: 0, slideIndex: 2.7 }, ZOOM).slideIndex, 2, 'slide floored');
  eq(M.sanitizeProjectView('nope', ZOOM), null, 'not an object');
});

check('prune drops deleted projects only, same object when nothing goes', () => {
  const v = { zoom: 1, scrollX: 0, scrollY: 0, slideIndex: 0 };
  const views = { a: v, b: v };
  eq(M.pruneProjectViews(views, ['a']), { a: v }, 'pruned');
  if (M.pruneProjectViews(views, ['a', 'b', 'c']) !== views) throw new Error('unchanged map must be returned as-is');
});

check('restored floating panel stays grabbable', () => {
  const view = { width: 800, height: 600 };
  eq(M.keepPanelReachable({ x: 1500, y: 900 }, view, 80), { x: 720, y: 520 }, 'pulled back');
  eq(M.keepPanelReachable({ x: 100, y: 50 }, view, 80), { x: 100, y: 50 }, 'untouched');
  eq(M.keepPanelReachable({ x: 100, y: 50 }, { width: 40, height: 40 }, 80), { x: 0, y: 0 }, 'tiny window');
});

if (failures.length > 0) {
  for (const f of failures) console.error(`✗ ${f.describe}\n    ${f.message}`);
  console.error(`\n${failures.length} view-memory check(s) failed, ${passed} passed`);
  process.exit(1);
}
console.log(`✓ ${passed} view-memory checks passed`);
