/**
 * Colour feature self-validation harness.
 *
 * Run:  npm run validate:color
 *
 * Checks utils/color (hex parsing, HSV round trips, recent-colour list),
 * utils/photoBorder (the border rect lands outside the photo on every
 * renderer, flipped or not) and the slide-background / border commands
 * (a live preview records no undo step; the commit records exactly one).
 * Bundled with the esbuild binary that ships inside vite.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = mkdtempSync(join(tmpdir(), 'photogram-color-'));

// One bundle so every module shares the same store instances.
const entry = join(outDir, 'entry.ts');
writeFileSync(
  entry,
  [
    `export * from '${join(ROOT, 'src/utils/color.ts')}';`,
    `export * from '${join(ROOT, 'src/utils/photoBorder.ts')}';`,
    `export * from '${join(ROOT, 'src/utils/slideBackground.ts')}';`,
    `export * from '${join(ROOT, 'src/services/slideActions.ts')}';`,
    `export { setBorder, removeBorder, canHaveBorder } from '${join(ROOT, 'src/services/elementActions.ts')}';`,
    `export { useProjectStore } from '${join(ROOT, 'src/stores/projectStore.ts')}';`,
    `export { useHistoryStore } from '${join(ROOT, 'src/stores/historyStore.ts')}';`,
  ].join('\n')
);

globalThis.window = {
  __TAURI_INTERNALS__: { invoke: async (_cmd, args) => args?.project ?? null, convertFileSrc: (p) => p },
  addEventListener: () => {},
  removeEventListener: () => {},
};

const outfile = join(outDir, 'bundle.mjs');
execFileSync(
  join(ROOT, 'node_modules/.bin/esbuild'),
  [entry, '--bundle', '--format=esm', '--log-level=error', `--outfile=${outfile}`],
  { stdio: ['ignore', 'ignore', 'inherit'] }
);
const M = await import(pathToFileURL(outfile).href);

let passed = 0;
const failures = [];

async function check(describe, fn) {
  try {
    await fn();
    passed++;
  } catch (err) {
    failures.push({ describe, message: err.message });
  }
}

function eq(a, b, msg) {
  const sa = JSON.stringify(a);
  const sb = JSON.stringify(b);
  if (sa !== sb) throw new Error(`${msg} (got ${sa}, want ${sb})`);
}

// ── utils/color ─────────────────────────────────────────────────────────
await check('normalizeHex accepts 3/6 digits with or without #, rejects junk', () => {
  eq(M.normalizeHex('#ABC'), '#aabbcc', 'short form');
  eq(M.normalizeHex(' 1a2B3c '), '#1a2b3c', 'no hash, padded');
  eq(M.normalizeHex('#12345'), null, '5 digits');
  eq(M.normalizeHex('red'), null, 'named colour');
});

await check('hex → HSV → hex round-trips for a spread of colours', () => {
  for (const hex of ['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#808080', '#1a2b3c', '#fedcba', '#ff8800']) {
    eq(M.hsvToHex(M.hexToHsv(hex)), hex, hex);
  }
});

await check('recent colours: newest first, deduped, capped at 5', () => {
  let list = [];
  for (const c of ['#111111', '#222222', '#333333', '#444444', '#555555', '#666666']) list = M.withRecentColor(list, c);
  eq(list, ['#666666', '#555555', '#444444', '#333333', '#222222'], 'cap');
  eq(M.withRecentColor(list, '#333'), ['#333333', '#666666', '#555555', '#444444', '#222222'], 'reuse moves to front');
  eq(M.withRecentColor(list, 'nope'), list, 'invalid ignored');
});

await check('sanitizeColorList drops invalid and duplicate persisted entries', () => {
  eq(M.sanitizeColorList(['#FFF', 'xyz', '#ffffff', 3, '#000'], 5), ['#ffffff', '#000000'], 'clean');
  eq(M.sanitizeColorList(null, 5), [], 'non-array');
});

// ── utils/photoBorder ───────────────────────────────────────────────────
/** Corners of a Konva rect after scale/offset (rotation 0), as [minX, minY, maxX, maxY]. */
function extent(r) {
  const xs = [0, r.width].map((p) => r.x + r.scaleX * (p - r.offsetX));
  const ys = [0, r.height].map((p) => r.y + r.scaleY * (p - r.offsetY));
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
const photo = { id: 'p', type: 'photo', x: 100, y: 50, width: 400, height: 300, rotation: 0 };

await check('border rect surrounds the photo by its width on every side', () => {
  eq(extent(M.getBorderRect(photo, { width: 20, color: '#fff' })), [80, 30, 520, 370], 'unflipped');
});

await check('border rect lands in the same place when following a flipped node', () => {
  const border = { width: 20, color: '#fff' };
  eq(extent(M.getBorderRect(photo, border, -1, 1)), [80, 30, 520, 370], 'flipX');
  eq(extent(M.getBorderRect(photo, border, 1, -1)), [80, 30, 520, 370], 'flipY');
  eq(extent(M.getBorderRect(photo, border, -1, -1)), [80, 30, 520, 370], 'both');
});

await check('border width is clamped to the allowed range', () => {
  eq([M.clampBorderWidth(0), M.clampBorderWidth(12.6), M.clampBorderWidth(1e6), M.clampBorderWidth(NaN)], [1, 13, 300, 20], 'clamp');
});

// ── commands + undo ─────────────────────────────────────────────────────
function freshProject() {
  const project = {
    id: 'proj',
    name: 'p',
    aspectRatio: { width: 4, height: 5, name: '4:5' },
    slides: [{ id: 's1', order: 0 }, { id: 's2', order: 1 }],
    elements: [{ ...photo, scale: 1, locked: false, zIndex: 0 }],
    mediaPool: [],
    templates: [],
  };
  M.useHistoryStore.getState().clear?.();
  M.useProjectStore.getState().setProject(project, { source: 'element', actionType: 'add' });
  M.useHistoryStore.getState().commitPending();
}
const entries = () => M.useHistoryStore.getState().entries.length;
const project = () => M.useProjectStore.getState().project;

await check('slide background: live previews add no undo step, commit adds one', () => {
  freshProject();
  const before = entries();
  M.setSlideBackground(1, '#ff0000', 'live');
  M.setSlideBackground(1, '#00ff00', 'live');
  eq(entries(), before, 'live recorded history');
  eq(project().slides[1].backgroundColor, '#00ff00', 'live repaint');
  M.setSlideBackground(1, '#00ff00', 'commit');
  eq(entries(), before + 1, 'commit after preview');
  M.setSlideBackground(1, '#00ff00', 'commit');
  eq(entries(), before + 1, 'unchanged commit recorded an empty step');
});

await check('slide background: undo restores the previous colour; white is stored as no override', () => {
  freshProject();
  M.setSlideBackground(0, '#123456');
  M.useHistoryStore.getState().undo();
  eq(project().slides[0].backgroundColor, undefined, 'undo');
  M.setSlideBackground(0, '#123456');
  M.setSlideBackground(0, '#FFFFFF');
  eq('backgroundColor' in project().slides[0], false, 'default stored as absent');
});

await check('apply to all slides colours every slide in one undo step', () => {
  freshProject();
  const before = entries();
  M.setAllSlidesBackground('#abcdef');
  eq(project().slides.map(M.getSlideBackground), ['#abcdef', '#abcdef'], 'all');
  eq(entries(), before + 1, 'one step');
});

await check('new slides inherit the previous slide background only when it has one', () => {
  eq(M.inheritedBackground({ id: 'a', order: 0, backgroundColor: '#000000' }), { backgroundColor: '#000000' }, 'inherit');
  eq(M.inheritedBackground({ id: 'a', order: 0 }), {}, 'default');
  eq(M.inheritedBackground(undefined), {}, 'none');
});

await check('border: add uses defaults, edits keep the other field, remove clears it', () => {
  freshProject();
  M.setBorder('p', {});
  eq(project().elements[0].border, M.DEFAULT_BORDER, 'default');
  M.setBorder('p', { color: '#000' }, 'live');
  eq(project().elements[0].border, { width: 20, color: '#000000' }, 'colour edit keeps width');
  M.setBorder('p', { width: 45 });
  eq(project().elements[0].border, { width: 45, color: '#000000' }, 'width edit keeps colour');
  M.removeBorder('p');
  eq(project().elements[0].border, undefined, 'removed');
});

await check('empty frames take a border too', () => {
  freshProject();
  const frame = { id: 'f', type: 'placeholder', x: 0, y: 0, width: 100, height: 100, rotation: 0, scale: 1, locked: false, zIndex: 1 };
  M.useProjectStore.getState().setProject({ ...project(), elements: [...project().elements, frame] }, { source: 'element', actionType: 'add' });
  M.setBorder('f', { width: 10, color: '#ff0000' });
  eq(project().elements[1].border, { width: 10, color: '#ff0000' }, 'frame border');
});

await check('template previews scale the border with the card', () => {
  const rect = M.getScaledBorderRect({ x: 100, y: 50, width: 400, height: 300, rotation: 0, border: { width: 20, color: '#fff' } }, 0.5);
  eq(extent(rect), [40, 15, 260, 185], 'scaled');
  eq(M.getScaledBorderRect({ x: 0, y: 0, width: 1, height: 1, rotation: 0 }, 1), null, 'no border');
});

await check('template backgrounds: previews use the saved colour; new slides take it, older templates inherit', () => {
  eq(M.getTemplateBackground({ backgroundColor: '#112233' }), '#112233', 'preview colour');
  eq(M.getTemplateBackground({}), '#ffffff', 'older template previews white');
  const prev = { id: 'a', order: 0, backgroundColor: '#000000' };
  eq(M.templateSlideBackground({ backgroundColor: '#112233' }, prev), { backgroundColor: '#112233' }, 'template colour wins');
  eq(M.templateSlideBackground({ backgroundColor: '#ffffff' }, prev), {}, 'white template gives a white slide');
  eq(M.templateSlideBackground({}, prev), { backgroundColor: '#000000' }, 'older template inherits');
});

const total = passed + failures.length;
if (failures.length) {
  for (const f of failures) console.error(`✗ ${f.describe}\n    ${f.message}`);
  console.error(`\n${failures.length}/${total} colour checks failed`);
  process.exit(1);
}
console.log(`✓ ${total} colour checks passed`);
process.exit(0);
