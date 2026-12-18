/**
 * Project loading self-validation harness.
 *
 * Run:  npm run validate:loading
 *
 * Checks utils/fullResSwapQueue (full-resolution photos swap onto the canvas
 * one per frame after decoding, visible first, never mid-gesture) and
 * services/projectSessions (a project the user switched away from stays in
 * memory for the delay; a closed one is released at once, unless work in
 * flight still holds it).
 * Bundled with the esbuild binary that ships inside vite.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = mkdtempSync(join(tmpdir(), 'photogram-loading-'));

function bundle(entry, name) {
  const outfile = join(outDir, name);
  execFileSync(
    join(ROOT, 'node_modules/.bin/esbuild'),
    [join(ROOT, entry), '--bundle', '--format=esm', '--log-level=error', `--outfile=${outfile}`],
    { stdio: ['ignore', 'ignore', 'inherit'] }
  );
  return import(pathToFileURL(outfile).href);
}

// Tauri's IPC bridge is absent in Node; nothing here should reach it, but
// module init must not throw.
globalThis.window = { __TAURI_INTERNALS__: { invoke: async () => null, convertFileSrc: (p) => p } };

const Q = await bundle('src/utils/fullResSwapQueue.ts', 'swapqueue.mjs');
const S = await bundle('src/services/projectSessions.ts', 'sessions.mjs');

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

const settle = () => new Promise((r) => setTimeout(r, 0));
const fakeImage = (name) => ({ name, decode: () => Promise.resolve() });

/** Swap queue driven by a manual frame clock. */
function makeQueue({ inView = new Set(), busy = { value: false } } = {}) {
  const frames = [];
  const applied = [];
  const queue = Q.createFullResSwapQueue({
    apply: (id, img) => applied.push(`${id}:${img.name}`),
    isInView: (id) => inView.has(id),
    isBusy: () => busy.value,
    requestFrame: (cb) => frames.push(cb),
    cancelFrame: () => {},
  });
  const tick = () => {
    const due = frames.splice(0);
    for (const cb of due) cb();
  };
  return { queue, applied, tick };
}

// ── full-res swap queue ──────────────────────────────────────────────
await check('swaps one photo per frame, photos in view first', async () => {
  const { queue, applied, tick } = makeQueue({ inView: new Set(['c']) });
  queue.enqueue('a', fakeImage('A'));
  queue.enqueue('b', fakeImage('B'));
  queue.enqueue('c', fakeImage('C'));
  await settle();
  eq(applied, [], 'nothing applied before a frame');
  tick();
  eq(applied, ['c:C'], 'in-view photo first, alone in its frame');
  tick();
  tick();
  eq(applied, ['c:C', 'a:A', 'b:B'], 'then the rest, one per frame');
});

await check('waits while a gesture is in flight', async () => {
  const busy = { value: true };
  const { queue, applied, tick } = makeQueue({ busy });
  queue.enqueue('a', fakeImage('A'));
  await settle();
  tick();
  tick();
  eq(applied, [], 'no swap mid-gesture');
  busy.value = false;
  tick();
  eq(applied, ['a:A'], 'swaps once the gesture ends');
});

await check('only swaps after the image has decoded', async () => {
  const { queue, applied, tick } = makeQueue();
  let finishDecode;
  queue.enqueue('a', { name: 'A', decode: () => new Promise((r) => { finishDecode = r; }) });
  await settle();
  tick();
  eq(applied, [], 'still decoding');
  finishDecode();
  await settle();
  tick();
  eq(applied, ['a:A'], 'applied after decode');
});

await check('a failed decode still swaps (canvas decodes on draw, as before)', async () => {
  const { queue, applied, tick } = makeQueue();
  queue.enqueue('a', { name: 'A', decode: () => Promise.reject(new Error('EncodingError')) });
  await settle();
  tick();
  eq(applied, ['a:A'], 'applied despite decode rejection');
});

await check('a newer source replaces a pending one; cancel and dispose drop swaps', async () => {
  const { queue, applied, tick } = makeQueue();
  queue.enqueue('a', fakeImage('old'));
  queue.enqueue('a', fakeImage('new'));
  queue.enqueue('b', fakeImage('B'));
  queue.enqueue('c', fakeImage('C'));
  queue.cancel('b');
  await settle();
  tick();
  tick();
  eq(applied, ['a:new', 'c:C'], 'only the latest source for a; b cancelled');
  queue.enqueue('d', fakeImage('D'));
  await settle();
  queue.dispose();
  tick();
  eq(applied, ['a:new', 'c:C'], 'nothing after dispose');
});

// ── project sessions ─────────────────────────────────────────────────
const session = (id) => ({
  project: { id, elements: [], slides: [], mediaPool: [] },
  history: { entries: [], currentIndex: -1, deletedAssets: new Map() },
  slideIndex: 0,
  images: new Map(),
});

await check('switching away keeps the project for the delay', () => {
  S.parkSession(session('p1'));
  eq(S.takeParkedSession('p1')?.project.id, 'p1', 'still in memory right after leaving');
});

await check('closing a project releases it immediately', () => {
  S.parkSession(session('p2'));
  S.releaseParkedSession('p2');
  eq(S.takeParkedSession('p2'), null, 'gone without waiting for the delay');
});

await check('closing while an export holds it releases when the export ends', () => {
  const release = S.acquireProjectHold('p3');
  S.parkSession(session('p3'));
  S.releaseParkedSession('p3');
  S.parkSession(session('p3-other')); // unrelated project, unaffected
  release();
  eq(S.takeParkedSession('p3'), null, 'unloaded when the hold is released');
  eq(S.takeParkedSession('p3-other')?.project.id, 'p3-other', 'other project kept');
});

await check('a held project is not unloaded by closing alone', () => {
  const release = S.acquireProjectHold('p4');
  S.parkSession(session('p4'));
  S.releaseParkedSession('p4');
  eq(S.takeParkedSession('p4')?.project.id, 'p4', 'kept while the export runs');
  release();
});

rmSync(outDir, { recursive: true, force: true });

if (failures.length > 0) {
  for (const f of failures) console.error(`✗ ${f.describe}\n    ${f.message}`);
  console.error(`\n${passed} passed, ${failures.length} failed`);
  process.exit(1);
}
console.log(`✓ ${passed} loading checks passed`);
// Projects parked by these checks hold a delay timer; don't wait for it.
process.exit(0);
