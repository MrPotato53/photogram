/**
 * New-project defaults self-validation harness.
 *
 * Run:  npm run validate:defaults
 *
 * Checks utils/projectDefaults and utils/templateSlide: which background a
 * new project's first slide gets (template colour > default colour > white),
 * that a deleted default template means a blank start and undoing the delete
 * brings the default back, the startup prune, and that a project's first
 * slide and an added template slide are built the same way.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'photogram-defaults-'));
const entry = join(dir, 'entry.ts');
writeFileSync(
  entry,
  `export * from ${JSON.stringify(join(ROOT, 'src/utils/projectDefaults.ts'))};\n` +
    `export * from ${JSON.stringify(join(ROOT, 'src/utils/templateSlide.ts'))};\n`
);
const outfile = join(dir, 'bundle.mjs');
execFileSync(
  join(ROOT, 'node_modules/.bin/esbuild'),
  [entry, '--bundle', '--format=esm', '--log-level=error', `--outfile=${outfile}`],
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
function eq(got, want, msg) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) throw new Error(`${msg}: got ${g}, want ${w}`);
}

const PORTRAIT = { width: 4, height: 5, name: 'Portrait' };
const SQUARE = { width: 1, height: 1, name: 'Square' };
const frame = { id: 'f1', type: 'placeholder', x: 100, y: 50, width: 400, height: 300, rotation: 0, scale: 1, locked: false, zIndex: 0 };
const template = (id, ratio, extra = {}) => ({ id, name: id, aspectRatio: ratio, elements: [frame], createdAt: '', ...extra });
const plain = template('plain', PORTRAIT);
const red = template('red', PORTRAIT, { backgroundColor: '#ff0000' });
const white = template('white', PORTRAIT, { backgroundColor: '#ffffff' });
const square = template('sq', SQUARE);
const library = [plain, red, white, square];
const base = { id: 'slide-0', order: 0 };

check('first slide background: template colour > default colour > white', () => {
  eq(M.firstSlideBackground(null, undefined), '#ffffff', 'blank, no default');
  eq(M.firstSlideBackground(null, '#00ff00'), '#00ff00', 'blank takes default');
  eq(M.firstSlideBackground(plain, '#00ff00'), '#00ff00', 'colourless template takes default');
  eq(M.firstSlideBackground(red, '#00ff00'), '#ff0000', 'coloured template keeps its colour');
  eq(M.firstSlideBackground(plain, undefined), '#ffffff', 'colourless template, no default');
});

check('buildFirstSlide stores the same background the preview shows', () => {
  for (const t of [null, plain, red, white]) {
    for (const bg of [undefined, '#ffffff', '#00ff00']) {
      const { slide } = M.buildFirstSlide(base, t, bg, 864);
      eq(slide.backgroundColor ?? '#ffffff', M.firstSlideBackground(t, bg), `${t?.id ?? 'blank'} / ${bg}`);
      eq(slide.id, 'slide-0', 'keeps the backend slide id');
    }
  }
});

check('white is stored as no colour on the first slide', () => {
  eq(M.buildFirstSlide(base, null, '#ffffff', 864).slide, base, 'blank + white default');
  eq(M.buildFirstSlide({ ...base, backgroundColor: '#123456' }, null, undefined, 864).slide, base, 'resets base colour');
});

check('a template start brings its frames onto slide 0', () => {
  const { elements } = M.buildFirstSlide(base, plain, undefined, 864);
  eq(elements.length, 1, 'one frame');
  eq([elements[0].x, elements[0].y, elements[0].zIndex], [100, 50, 0], 'position and stacking');
  if (elements[0].id === frame.id) throw new Error('frame ids must be new');
});

check('first slide and an added template slide are built alike', () => {
  const first = M.buildFirstSlide(base, plain, undefined, 864).elements[0];
  const added = M.slideFromTemplate(plain, { slideIndex: 2, designWidth: 864, previousSlide: undefined, baseZIndex: 5 }).elements[0];
  const strip = ({ id, x, zIndex, ...rest }) => rest;
  eq(strip(first), strip(added), 'same frame fields');
  eq(added.x, 100 + 2 * 864, 'offset onto its slide');
  eq(added.zIndex, 5, 'stacked from baseZIndex');
});

check('default resolves per ratio, and only to a template of that ratio', () => {
  const defaults = { [M.ratioKey(PORTRAIT)]: 'red', [M.ratioKey(SQUARE)]: 'sq' };
  eq(M.resolveDefaultTemplate(defaults, library, PORTRAIT)?.id, 'red', 'portrait');
  eq(M.resolveDefaultTemplate(defaults, library, SQUARE)?.id, 'sq', 'square');
  eq(M.resolveDefaultTemplate(defaults, library, { width: 9, height: 16 }), null, 'no default');
  eq(M.resolveDefaultTemplate({ [M.ratioKey(SQUARE)]: 'red' }, library, SQUARE), null, 'wrong-ratio template ignored');
});

check('deleting the default means blank; undoing the delete restores it', () => {
  const defaults = M.withDefaultTemplate({}, PORTRAIT, 'red');
  const afterDelete = library.filter((t) => t.id !== 'red');
  eq(M.resolveDefaultTemplate(defaults, afterDelete, PORTRAIT), null, 'deleted → blank');
  // Template undo restores the library snapshot: same ids come back.
  eq(M.resolveDefaultTemplate(defaults, library, PORTRAIT)?.id, 'red', 'undo → default again');
});

check('setting and clearing a default', () => {
  const set = M.withDefaultTemplate({}, PORTRAIT, 'plain');
  eq(set, { '4x5': 'plain' }, 'set');
  eq(M.withDefaultTemplate(set, PORTRAIT, 'red'), { '4x5': 'red' }, 'replace (one per ratio)');
  eq(M.withDefaultTemplate(set, PORTRAIT, null), {}, 'clear');
  const none = {};
  if (M.withDefaultTemplate(none, PORTRAIT, null) !== none) throw new Error('clearing nothing returns the same object');
  eq(M.isDefaultTemplate(set, plain), true, 'isDefault');
  eq(M.isDefaultTemplate(set, red), false, 'not default');
});

check('startup prune drops only missing templates', () => {
  const defaults = { '4x5': 'red', '1x1': 'gone' };
  eq(M.pruneDefaultTemplates(defaults, library), { '4x5': 'red' }, 'pruned');
  const kept = { '4x5': 'red' };
  if (M.pruneDefaultTemplates(kept, library) !== kept) throw new Error('unchanged map must be returned as-is');
});

if (failures.length > 0) {
  for (const f of failures) console.error(`✗ ${f.describe}\n    ${f.message}`);
  console.error(`\n${failures.length} defaults check(s) failed, ${passed} passed`);
  process.exit(1);
}
console.log(`✓ ${passed} defaults checks passed`);
