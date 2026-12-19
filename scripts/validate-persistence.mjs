/**
 * Project-write ordering self-validation harness.
 *
 * Run:  node scripts/validate-persistence.mjs
 *
 * The backend's project commands run off the main thread, so they can finish
 * in any order. services/tauri queues every write per file
 * (utils/serialQueue) so the last call issued is the last write to land.
 * This bundles the REAL services/tauri with a fake `invoke` whose latency is
 * chosen per call (later calls finish faster — the worst case) and checks:
 *   - the last-issued update is what ends on "disk";
 *   - at most one command per project runs at a time;
 *   - different projects don't wait on each other;
 *   - a failed write doesn't stall the queue;
 *   - getProject / relink / import / rename / delete share the project queue;
 * plus utils/relinkMerge (relink results never overwrite newer edits).
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = mkdtempSync(join(tmpdir(), 'photogram-persist-'));

// Fake @tauri-apps/api/core: delegates to a handler the test installs.
const fakeCore = join(outDir, 'fake-core.mjs');
writeFileSync(
  fakeCore,
  `export function invoke(cmd, args) { return globalThis.__fakeInvoke(cmd, args); }
export function convertFileSrc(p) { return p; }
`
);

function bundle(entry, name) {
  const outfile = join(outDir, name);
  execFileSync(
    join(ROOT, 'node_modules/.bin/esbuild'),
    [
      join(ROOT, entry),
      '--bundle',
      '--format=esm',
      '--log-level=error',
      `--alias:@tauri-apps/api/core=${fakeCore}`,
      `--outfile=${outfile}`,
    ],
    { stdio: ['ignore', 'ignore', 'inherit'] }
  );
  return import(pathToFileURL(outfile).href);
}

const T = await bundle('src/services/tauri.ts', 'tauri.mjs');
const Q = await bundle('src/utils/serialQueue.ts', 'queue.mjs');
const M = await bundle('src/utils/relinkMerge.ts', 'merge.mjs');
// historyStore schedules deletions with requestIdleCallback; run them inline.
globalThis.requestIdleCallback = (cb) => cb();
globalThis.window = { requestIdleCallback: globalThis.requestIdleCallback, addEventListener: () => {} };
const H = await bundle('src/stores/historyStore.ts', 'history.mjs');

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
function assert(cond, message) {
  if (!cond) throw new Error(message);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A fake backend. `delayFor(cmd, n)` picks each call's latency; it records
 * the order calls START and the max per-project concurrency.
 */
function fakeBackend(delayFor) {
  const state = { disk: new Map(), started: [], running: new Map(), maxRunning: new Map(), n: 0 };
  globalThis.__fakeInvoke = async (cmd, args) => {
    const n = state.n++;
    if (cmd === 'sweep_orphaned_assets') return { files: 0, bytes: 0, orphanDirs: 0, keptFiles: 0, failed: 0 };
    const id = args?.project?.id ?? args?.projectId ?? args?.id ?? 'global';
    state.started.push(`${cmd}:${id}:${n}`);
    const now = (state.running.get(id) ?? 0) + 1;
    state.running.set(id, now);
    state.maxRunning.set(id, Math.max(state.maxRunning.get(id) ?? 0, now));
    try {
      await sleep(delayFor(cmd, n));
      if (args?.project?.fail) throw new Error('disk full');
      if (cmd === 'update_project') state.disk.set(id, args.project);
      if (cmd === 'get_project') return state.disk.get(id) ?? { id, rev: -1 };
      return args?.project ?? null;
    } finally {
      state.running.set(id, state.running.get(id) - 1);
    }
  };
  return state;
}

await check('last-issued update wins even when earlier calls are slower', async () => {
  const backend = fakeBackend((_cmd, n) => 40 - n * 2);
  const writes = [];
  for (let rev = 0; rev < 15; rev++) writes.push(T.updateProject({ id: 'p1', rev }));
  await Promise.all(writes);
  assert(backend.disk.get('p1').rev === 14, `disk rev ${backend.disk.get('p1').rev}, expected 14`);
  assert(backend.maxRunning.get('p1') === 1, `max concurrent ${backend.maxRunning.get('p1')}`);
});

await check('different projects run concurrently', async () => {
  const backend = fakeBackend(() => 30);
  await Promise.all([T.updateProject({ id: 'a', rev: 1 }), T.updateProject({ id: 'b', rev: 1 })]);
  const concurrentAcross = backend.started.length === 2;
  assert(concurrentAcross, 'both started');
  // Started before either finished: both are in `started` after the first 5ms.
  const backend2 = fakeBackend(() => 30);
  const p = Promise.all([T.updateProject({ id: 'a', rev: 2 }), T.updateProject({ id: 'b', rev: 2 })]);
  await sleep(5);
  assert(backend2.started.length === 2, `only ${backend2.started.length} started while other ran`);
  await p;
});

await check('a failed write does not stall later writes', async () => {
  const backend = fakeBackend(() => 5);
  const failed = T.updateProject({ id: 'p2', rev: 0, fail: true });
  const ok = T.updateProject({ id: 'p2', rev: 1 });
  let rejected = false;
  await failed.catch(() => {
    rejected = true;
  });
  await ok;
  assert(rejected, 'failure must still reach its caller');
  assert(backend.disk.get('p2').rev === 1, 'later write landed');
});

await check('get/relink/import/rename/delete share the project queue in issue order', async () => {
  const backend = fakeBackend((_cmd, n) => 30 - n * 3);
  await Promise.all([
    T.updateProject({ id: 'p3', rev: 1 }),
    T.getProject('p3'),
    T.importMediaFiles('p3', ['/a.jpg']),
    T.relinkMedia('p3', 'm', '/b.jpg'),
    T.bulkRelinkMedia('p3', ['m'], ['/dir']),
    T.renameProject('p3', 'New'),
    T.deleteProject('p3'),
  ]);
  const order = backend.started.map((s) => s.split(':')[0]);
  const expected = [
    'update_project',
    'get_project',
    'import_media_files',
    'relink_media',
    'bulk_relink_media',
    'rename_project',
    'delete_project',
  ];
  assert(JSON.stringify(order) === JSON.stringify(expected), `order ${order.join(',')}`);
  assert(backend.maxRunning.get('p3') === 1, 'one at a time');
});

await check('getProject sees the update issued before it', async () => {
  fakeBackend((_cmd, n) => (n === 0 ? 30 : 1));
  const write = T.updateProject({ id: 'p4', rev: 7 });
  const read = await T.getProject('p4');
  await write;
  assert(read.rev === 7, `read rev ${read.rev}`);
});

await check('template writes are serialized', async () => {
  const backend = fakeBackend((_cmd, n) => 20 - n);
  await Promise.all([
    T.saveTemplate({ id: 't1' }),
    T.deleteTemplateApi('t1'),
    T.replaceTemplatesApi([]),
    T.reorderTemplates([]),
  ]);
  assert(backend.maxRunning.get('global') === 1, 'templates one at a time');
});

await check('serialQueue: queue empties itself when idle', async () => {
  let ran = 0;
  await Q.runSerially('k', async () => {
    ran++;
  });
  await Q.runSerially('k', async () => {
    ran++;
  });
  assert(ran === 2, 'both ran');
});

// ---------- relink merge ----------
const live = {
  id: 'p',
  name: 'Live name',
  elements: [{ id: 'e1', x: 99 }],
  mediaPool: [
    { id: 'm1', filePath: '/old/a.jpg', thumbnailPath: '/t/m1.jpg', width: 1, height: 1 },
    { id: 'm2', filePath: '/old/b.jpg', thumbnailPath: '/t/m2.jpg', width: 1, height: 1 },
    { id: 'm3', filePath: '/new-import.jpg', thumbnailPath: null, width: 1, height: 1 },
  ],
};
const disk = {
  id: 'p',
  name: 'Old name',
  elements: [{ id: 'e1', x: 0 }],
  mediaPool: [
    { id: 'm1', filePath: '/new/a.jpg', thumbnailPath: null, width: 2, height: 3 },
    { id: 'm2', filePath: '/old/b.jpg', thumbnailPath: '/t/m2.jpg', width: 1, height: 1 },
  ],
};

await check('relink merge keeps live edits and takes only relinked media', () => {
  const merged = M.mergeRelinkedMedia(live, disk, new Set(['m1']));
  assert(merged.name === 'Live name', 'name kept');
  assert(merged.elements[0].x === 99, 'element edit kept');
  assert(merged.mediaPool.length === 3, 'media imported meanwhile kept');
  const m1 = merged.mediaPool[0];
  assert(m1.filePath === '/new/a.jpg' && m1.width === 2 && m1.height === 3, 'relinked fields taken');
  assert(m1.thumbnailPath === '/t/m1.jpg', 'live thumbnail kept over null');
  assert(merged.mediaPool[1] === live.mediaPool[1], 'untouched media identical');
  assert(live.mediaPool[0].filePath === '/old/a.jpg', 'live not mutated');
});

await check('relink merge is a no-op for other projects or nothing relinked', () => {
  assert(M.mergeRelinkedMedia(live, disk, new Set()) === live, 'empty set');
  assert(M.mergeRelinkedMedia(live, { ...disk, id: 'q' }, new Set(['m1'])) === live, 'other project');
  assert(M.mergeRelinkedMedia(live, disk, new Set(['gone'])) === live, 'unknown id');
});

// ---------- history asset cleanup ----------
function historyHarness() {
  const deleted = [];
  globalThis.__fakeInvoke = async (cmd, args) => {
    if (cmd === 'delete_element_asset') deleted.push(args.assetPath);
    return null;
  };
  const holder = { project: null };
  H.setProjectStoreGetter(() => ({
    project: holder.project,
    setProjectSilent: (p) => {
      holder.project = p;
    },
    persistNow: () => {},
  }));
  const store = H.useHistoryStore;
  store.getState().clear();
  const push = (elements) => {
    holder.project = { id: 'hp', elements, slides: [], mediaPool: [] };
    store.getState().pushState(holder.project, { source: 'element', actionType: 'update' });
  };
  return { deleted, holder, store, push };
}
const photo = (id, assetPath) => ({ id, type: 'photo', assetPath });

await check('an undone addition loses its asset once the redo branch is discarded', async () => {
  const h = historyHarness();
  h.push([]);
  h.push([photo('e1', '/assets/hp/x.jpg')]);
  h.store.getState().undo();
  h.push([photo('e2', '/assets/hp/y.jpg')]);
  await sleep(0);
  assert(JSON.stringify(h.deleted) === JSON.stringify(['/assets/hp/x.jpg']), `deleted ${h.deleted}`);
});

await check('assets still reachable by undo or the live project are kept', async () => {
  const h = historyHarness();
  h.push([photo('e1', '/assets/hp/x.jpg')]);
  h.push([]); // element deleted
  h.store.getState().trackOrphanedAsset('/assets/hp/x.jpg');
  h.push([photo('e3', '/assets/hp/z.jpg')]);
  await sleep(0);
  assert(h.deleted.length === 0, `deleted ${h.deleted}`);
});

await check('releasing a parked history deletes only what the project no longer uses', async () => {
  const h = historyHarness();
  h.push([photo('e1', '/assets/hp/x.jpg'), photo('e2', '/assets/hp/keep.jpg')]);
  h.push([photo('e2', '/assets/hp/keep.jpg')]);
  h.store.getState().trackOrphanedAsset('/assets/hp/x.jpg');
  const session = h.store.getState().exportSession();
  h.store.getState().clear();
  await sleep(0);
  assert(h.deleted.length === 0, 'clear() alone deletes nothing (stack is parked)');
  H.releaseHistoryAssets(h.holder.project, session);
  await sleep(0);
  assert(JSON.stringify(h.deleted) === JSON.stringify(['/assets/hp/x.jpg']), `deleted ${h.deleted}`);
});

rmSync(outDir, { recursive: true, force: true });
if (failures.length > 0) {
  for (const f of failures) console.error(`FAIL: ${f.describe}\n  ${f.message}`);
  console.error(`\n${failures.length} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`validate-persistence: ${passed} checks passed`);
