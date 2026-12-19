/**
 * Save pipeline self-validation harness.
 *
 * Run:  node scripts/validate-saves.mjs
 *
 * Bundles the REAL stores and services/projectPersistence against a fake
 * backend and checks two promises:
 *
 *  1. Edits are never lost to a slow action. Add, paste, duplicate and
 *     duplicate-slide wait on asset copies; anything that lands in the store
 *     meanwhile (a drag, another element) must survive, and the result is
 *     built from the latest state.
 *  2. Saves heal themselves. A failed write keeps memory as it is, stays
 *     pending, retries with backoff, writes the NEWEST version when it
 *     succeeds, and reports status while failing. A deleted project's write
 *     is dropped instead of retried forever.
 *
 * Timers run 100× faster so backoff tests take milliseconds.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = mkdtempSync(join(tmpdir(), 'photogram-saves-'));
const src = (p) => JSON.stringify(join(ROOT, 'src', p));

const fakeCore = join(outDir, 'fake-core.mjs');
writeFileSync(
  fakeCore,
  `export function invoke(cmd, args) { return globalThis.__fakeInvoke(cmd, args); }
export function convertFileSrc(p) { return p; }
`
);
const fakeEvent = join(outDir, 'fake-event.mjs');
writeFileSync(fakeEvent, `export async function listen() { return () => {}; }\n`);

const entry = join(outDir, 'entry.ts');
writeFileSync(
  entry,
  `export * as Persist from ${src('services/projectPersistence.ts')};
export { useProjectStore } from ${src('stores/projectStore.ts')};
export { useElementStore } from ${src('stores/elementStore.ts')};
export { useSlideStore } from ${src('stores/slideStore.ts')};
export { useMediaStore } from ${src('stores/mediaStore.ts')};
export { useHistoryStore } from ${src('stores/historyStore.ts')};
export { useClipboardStore } from ${src('stores/clipboardStore.ts')};
export { useSaveStatusStore, describeSaveError } from ${src('stores/saveStatusStore.ts')};
export { getSlideWidth } from ${src('utils/designConstants.ts')};
`
);

// Browser globals the stores touch at import time.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms = 0, ...args) => realSetTimeout(fn, ms / 100, ...args);
globalThis.requestIdleCallback = (cb) => cb();
const storage = new Map();
globalThis.window = {
  addEventListener: () => {},
  removeEventListener: () => {},
  requestIdleCallback: globalThis.requestIdleCallback,
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
};
globalThis.localStorage = {
  getItem: (k) => storage.get(k) ?? null,
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k),
};
globalThis.document = { documentElement: { dataset: {}, setAttribute: () => {}, classList: { toggle: () => {} } } };
globalThis.crypto ??= (await import('node:crypto')).webcrypto;

const outfile = join(outDir, 'bundle.mjs');
execFileSync(
  join(ROOT, 'node_modules/.bin/esbuild'),
  [
    entry,
    '--bundle',
    '--format=esm',
    '--log-level=error',
    `--alias:@tauri-apps/api/core=${fakeCore}`,
    `--alias:@tauri-apps/api/event=${fakeEvent}`,
    `--outfile=${outfile}`,
  ],
  { stdio: ['ignore', 'ignore', 'inherit'] }
);
const M = await import(pathToFileURL(outfile).href);
const { Persist, useProjectStore, useElementStore, useSlideStore, useMediaStore, useHistoryStore } = M;

// The failure tests log expected errors; keep the output readable.
const reportError = console.error;
console.error = () => {};

// ── Fake backend ──────────────────────────────────────────────────────────
const disk = new Map(); // projectId → last written project
let writes = [];
let failNext = 0; // number of upcoming update_project calls to fail
let failMessage = 'Failed to write temp file: No space left on device (os error 28)';
let embedDelayMs = 0;
let onEmbed = null; // runs while an embed is "in flight"

globalThis.__fakeInvoke = async (cmd, args) => {
  if (cmd === 'update_project') {
    await new Promise((r) => realSetTimeout(r, 1));
    if (failNext > 0) {
      failNext--;
      throw failMessage;
    }
    disk.set(args.project.id, args.project);
    writes.push(args.project);
    return args.project;
  }
  if (cmd === 'embed_element_asset') {
    if (onEmbed) {
      const run = onEmbed;
      onEmbed = null;
      run();
    }
    await new Promise((r) => realSetTimeout(r, embedDelayMs));
    return `/assets/${args.projectId}/${args.elementId}.jpg`;
  }
  if (cmd === 'sweep_orphaned_assets') return { files: 0, bytes: 0, failed: 0 };
  return null;
};

// ── Harness ───────────────────────────────────────────────────────────────
let passed = 0;
const failures = [];
async function check(describe, fn) {
  await reset();
  try {
    await fn();
    passed++;
  } catch (err) {
    failures.push({ describe, message: err.message });
  }
}
function assert(cond, message) {
  if (!cond) throw new Error(message);
}
const sleep = (ms) => new Promise((r) => realSetTimeout(r, ms));
async function waitFor(cond, label, ms = 2000) {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for: ${label}`);
    await sleep(2);
  }
}

const SLIDE_W = M.getSlideWidth({ width: 4, height: 5, name: '4:5' });

function photo(id, x, extra = {}) {
  return {
    id, type: 'photo', x, y: 100, width: 300, height: 300, rotation: 0, scale: 1,
    locked: false, zIndex: 0, mediaId: 'm1', assetPath: `/assets/p1/${id}.jpg`, ...extra,
  };
}

function makeProject(id = 'p1', elements = []) {
  const now = new Date().toISOString();
  return {
    id, name: id, aspectRatio: { width: 4, height: 5, name: '4:5' },
    slides: [{ id: 's1', order: 0 }, { id: 's2', order: 1 }],
    elements, mediaPool: [{ id: 'm1', filePath: '/photos/a.jpg', fileName: 'a.jpg' }],
    templates: [], createdAt: now, updatedAt: now, accessedAt: now, thumbnail: null,
  };
}

async function reset() {
  // Let the previous check's in-flight writes land before forgetting them.
  failNext = 0;
  await Persist.flushAllPendingSaves();
  await sleep(5);
  Persist.resetPersistenceForTests();
  disk.clear();
  writes = [];
  failNext = 0;
  failMessage = 'Failed to write temp file: No space left on device (os error 28)';
  embedDelayMs = 0;
  onEmbed = null;
  useHistoryStore.getState().clear();
  useElementStore.setState({ selectedElementId: null });
  useSlideStore.setState({ currentSlideIndex: 0 });
}

/** Open a project the way projectStore.loadProject does: undo baseline. */
function load(project) {
  useProjectStore.getState().setProjectSilent(project);
  useHistoryStore.getState().clear();
  useHistoryStore.getState().pushState(project, { source: 'element', actionType: 'add' });
  return project;
}
const live = () => useProjectStore.getState().project;
const el = (id, project = live()) => project.elements.find((e) => e.id === id);

/** Simulate a drag landing while an action is mid-await. */
function dragDuring(id, x) {
  onEmbed = () => useElementStore.getState().updateElement(id, { x });
}

// ── 1. Edits survive slow actions ─────────────────────────────────────────
await check('duplicate keeps a drag that lands while the asset copies', async () => {
  load(makeProject('p1', [photo('a', 10), photo('b', 500)]));
  useElementStore.getState().selectElement('a');
  dragDuring('b', 777);
  embedDelayMs = 5;
  const newId = await useElementStore.getState().duplicateSelectedElement();
  assert(newId, 'duplicate returned no id');
  assert(el('b').x === 777, `drag reverted: b.x=${el('b').x}`);
  assert(el(newId), 'duplicate missing');
  await Persist.flushAllPendingSaves();
  assert(el('b', disk.get('p1')).x === 777, 'drag lost on disk');
  assert(el(newId, disk.get('p1')), 'duplicate missing on disk');
});

await check('add keeps a drag that lands while the asset embeds', async () => {
  load(makeProject('p1', [photo('b', 500)]));
  dragDuring('b', 321);
  embedDelayMs = 5;
  await useElementStore.getState().addElement(photo('n', 50, { assetPath: undefined }));
  assert(el('b').x === 321, `drag reverted: b.x=${el('b').x}`);
  assert(el('n')?.assetPath === '/assets/p1/n.jpg', 'added element missing its asset');
});

await check('paste stacks above layers added while it copied assets', async () => {
  load(makeProject('p1', [photo('a', 10, { zIndex: 0 })]));
  useElementStore.getState().selectElement('a');
  useElementStore.getState().copySelectedElement();
  onEmbed = () => {
    const p = live();
    useProjectStore.getState().setProject(
      { ...p, elements: [...p.elements, photo('late', 900, { zIndex: 5 })] },
      { source: 'element', actionType: 'add', elementId: 'late' }
    );
  };
  embedDelayMs = 5;
  const [pastedId] = await useElementStore.getState().pasteElements();
  assert(el('late'), 'layer added mid-paste was lost');
  assert(el(pastedId).zIndex > 5, `pasted zIndex ${el(pastedId).zIndex} not above 5`);
});

await check('duplicate slide copies the source as it is AFTER a mid-copy drag', async () => {
  load(makeProject('p1', [photo('a', 10)]));
  dragDuring('a', 60);
  embedDelayMs = 5;
  await useSlideStore.getState().duplicateSlide(0);
  const p = live();
  assert(p.slides.length === 3, `expected 3 slides, got ${p.slides.length}`);
  assert(el('a').x === 60, `source drag reverted: ${el('a').x}`);
  const dup = p.elements.find((e) => e.id !== 'a');
  assert(dup && dup.x === 60 + SLIDE_W, `duplicate x=${dup?.x}, expected ${60 + SLIDE_W}`);
  assert(dup.assetPath === `/assets/p1/${dup.id}.jpg`, 'duplicate should own its asset copy');
});

await check('duplicate slide drops the stale asset copy if the photo was replaced mid-copy', async () => {
  load(makeProject('p1', [photo('a', 10)]));
  onEmbed = () => useElementStore.getState().updateElement('a', { mediaId: 'm2', assetPath: '/assets/p1/new.jpg' });
  embedDelayMs = 5;
  await useSlideStore.getState().duplicateSlide(0);
  const dup = live().elements.find((e) => e.id !== 'a');
  assert(dup.mediaId === 'm2', 'duplicate should show the replaced photo');
  assert(dup.assetPath === undefined, `stale asset kept: ${dup.assetPath}`);
});

await check('an action whose project was closed mid-await changes nothing', async () => {
  load(makeProject('p1', [photo('a', 10)]));
  useElementStore.getState().selectElement('a');
  onEmbed = () => useProjectStore.getState().setProjectSilent(makeProject('p2'));
  embedDelayMs = 5;
  const id = await useElementStore.getState().duplicateSelectedElement();
  assert(id === null, 'duplicate should be abandoned');
  assert(live().id === 'p2' && live().elements.length === 0, 'other project was modified');
});

await check('delete applies instantly and a nudge right after it survives', async () => {
  load(makeProject('p1', [photo('a', 10), photo('b', 500)]));
  const pending = useElementStore.getState().removeElement('a');
  assert(!el('a'), 'delete not applied synchronously');
  useElementStore.getState().updateElement('b', { x: 510 });
  await pending;
  await Persist.flushAllPendingSaves();
  assert(!el('a') && el('b').x === 510, 'memory wrong after delete + nudge');
  const saved = disk.get('p1');
  assert(!el('a', saved) && el('b', saved).x === 510, 'disk wrong after delete + nudge');
});

await check('two quick slide adds both land', async () => {
  load(makeProject('p1'));
  const a = useSlideStore.getState().addSlide();
  const b = useSlideStore.getState().addSlide();
  await Promise.all([a, b]);
  await Persist.flushAllPendingSaves();
  assert(live().slides.length === 4, `memory has ${live().slides.length} slides`);
  assert(disk.get('p1').slides.length === 4, `disk has ${disk.get('p1').slides.length} slides`);
});

await check('each instant action still records one undo step', async () => {
  load(makeProject('p1', [photo('a', 10)]));
  await useSlideStore.getState().addSlide();
  await useElementStore.getState().removeElement('a');
  useHistoryStore.getState().undo();
  assert(el('a'), 'undo did not restore the deleted element');
  useHistoryStore.getState().undo();
  assert(live().slides.length === 2, 'undo did not remove the added slide');
});

// ── 2. Self-healing saves ─────────────────────────────────────────────────
await check('debounced edits coalesce into one write of the latest state', async () => {
  load(makeProject('p1', [photo('a', 10)]));
  for (const x of [11, 12, 13]) useElementStore.getState().updateElement('a', { x });
  await waitFor(() => writes.length > 0, 'debounced write');
  await sleep(10);
  assert(writes.length === 1, `expected 1 write, got ${writes.length}`);
  assert(el('a', disk.get('p1')).x === 13, 'wrote a stale version');
});

await check('a failed save keeps memory, reports, retries and writes the newest version', async () => {
  load(makeProject('p1', [photo('a', 10)]));
  failNext = 2;
  await useElementStore.getState().removeElement('a');
  assert(!el('a'), 'failed save reverted memory');
  await waitFor(() => M.useSaveStatusStore.getState().failure, 'failure status');
  const failure = M.useSaveStatusStore.getState().failure;
  assert(failure.projectId === 'p1', 'status names the wrong project');
  assert(M.describeSaveError(failure.message) === 'Your disk is full.', 'reason not translated');
  // An edit made while failing is part of what the retry writes.
  await useSlideStore.getState().addSlide();
  await waitFor(() => disk.has('p1') && !M.useSaveStatusStore.getState().failure, 'recovery');
  const saved = disk.get('p1');
  assert(!el('a', saved) && saved.slides.length === 3, 'retry wrote a stale version');
  assert(!Persist.hasPendingSaves(), 'still pending after recovery');
});

await check('quit flush reports false while failing and true once it lands', async () => {
  load(makeProject('p1'));
  failNext = 2; // the flush itself retries once
  assert((await Persist.flushAllPendingSaves()) === false, 'should report the failure');
  assert((await Persist.flushAllPendingSaves()) === true, 'should succeed on retry');
  assert(disk.has('p1'), 'not on disk');
});

await check("a deleted project's pending write is dropped, not retried", async () => {
  load(makeProject('p1'));
  failNext = 100;
  failMessage = 'Project no longer exists';
  await Persist.flushPersistProject();
  assert(!Persist.hasPendingSaves(), 'write still pending');
  assert(!M.useSaveStatusStore.getState().failure, 'reported as a failure');
});

await check('a background project keeps retrying after the user switches away', async () => {
  load(makeProject('p1', [photo('a', 10)]));
  failNext = 1;
  await useElementStore.getState().removeElement('a');
  useProjectStore.getState().setProjectSilent(makeProject('p2'));
  await waitFor(() => disk.has('p1'), 'background retry');
  assert(!el('a', disk.get('p1')), 'background retry wrote the wrong version');
  assert(!disk.has('p2'), 'untouched project was written');
});

await check('discarding a deleted project clears its pending save and status', async () => {
  load(makeProject('p1'));
  failNext = 100;
  await Persist.flushPersistProject();
  assert(M.useSaveStatusStore.getState().failure, 'expected a failure');
  Persist.discardPendingSave('p1');
  assert(!M.useSaveStatusStore.getState().failure, 'status not cleared');
  assert(!Persist.hasPendingSaves(), 'save still pending');
});

await check('a snapshot save for a non-live project retries like the live one', async () => {
  load(makeProject('p1'));
  failNext = 1;
  const ok = await Persist.persistProjectSnapshot(makeProject('p9'));
  assert(ok === false, 'first attempt should fail');
  await waitFor(() => disk.has('p9'), 'snapshot retry');
});

await check('media removal applies instantly and saves', async () => {
  load(makeProject('p1'));
  await useMediaStore.getState().removeMedia('m1');
  assert(live().mediaPool.length === 0, 'not removed in memory');
  await Persist.flushAllPendingSaves();
  assert(disk.get('p1').mediaPool.length === 0, 'not removed on disk');
});

Persist.resetPersistenceForTests();
rmSync(outDir, { recursive: true, force: true });

if (failures.length > 0) {
  for (const f of failures) reportError(`✗ ${f.describe}\n    ${f.message}`);
  reportError(`validate-saves: ${failures.length} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`validate-saves: ${passed} checks passed`);
process.exit(0);
