/**
 * Undo framework self-validation harness.
 *
 * Run:  npm run validate:undo
 *
 * Checks the shared undo stack (utils/undo/undoStack) and the scope stack
 * that decides which area ⌘Z reaches (services/undoScopes). Bundled with
 * the esbuild binary that ships inside vite, like validate-geometry.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = mkdtempSync(join(tmpdir(), 'photogram-undo-'));

function bundle(entry, name) {
  const outfile = join(outDir, name);
  execFileSync(
    join(ROOT, 'node_modules/.bin/esbuild'),
    [join(ROOT, entry), '--bundle', '--format=esm', '--log-level=error', `--outfile=${outfile}`],
    { stdio: ['ignore', 'ignore', 'inherit'] }
  );
  return import(pathToFileURL(outfile).href);
}

const U = await bundle('src/utils/undo/undoStack.ts', 'undostack.mjs');
const S = await bundle('src/services/undoScopes.ts', 'undoscopes.mjs');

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

/** A fake async, disk-backed store whose changes are recorded as snapshots. */
function makeLibrary(stack, initial) {
  let value = initial;
  const apply = async (next) => {
    await new Promise((r) => setTimeout(r, 1));
    value = next;
  };
  return {
    get: () => value,
    change: async (label, next) => {
      const before = value;
      await apply(next);
      stack.pushSnapshot({ label, before, after: next, apply });
    },
  };
}

// ── undo stack ───────────────────────────────────────────────────────
await check('deleting a template then pressing undo brings it back; redo deletes it again', async () => {
  const stack = U.createUndoStack();
  const lib = makeLibrary(stack, ['a', 'b', 'c']);
  await lib.change('Delete', ['a', 'c']);
  await stack.undo();
  eq(lib.get(), ['a', 'b', 'c'], 'undo restores the deleted entry in place');
  await stack.redo();
  eq(lib.get(), ['a', 'c'], 'redo deletes it again');
});

await check('mashing undo over slow writes applies every step, in order', async () => {
  const stack = U.createUndoStack();
  const lib = makeLibrary(stack, [1]);
  await lib.change('x', [1, 2]);
  await lib.change('y', [1, 2, 3]);
  await lib.change('z', [1, 2, 3, 4]);
  const results = await Promise.all([stack.undo(), stack.undo(), stack.undo(), stack.undo()]);
  eq(lib.get(), [1], 'three undos land on the original');
  eq(results, [true, true, true, false], 'the fourth has nothing left');
});

await check('a new change after undo discards the redo branch', async () => {
  const stack = U.createUndoStack();
  const lib = makeLibrary(stack, 'v0');
  await lib.change('1', 'v1');
  await stack.undo();
  await lib.change('2', 'v2');
  eq(await stack.redo(), false, 'nothing to redo');
  eq(stack.useState.getState().past.length, 1, 'one entry');
});

await check('store actions called from inside undo do not record themselves again', async () => {
  const stack = U.createUndoStack();
  let value = 'a';
  const setValue = (next) => {
    const before = value;
    value = next;
    stack.push({ label: 'set', undo: () => setValue(before), redo: () => setValue(next) });
  };
  setValue('b');
  await stack.undo();
  eq(value, 'a', 'undone');
  eq(stack.useState.getState().past.length, 0, 'no stray entry from the inner push');
  eq(stack.useState.getState().future.length, 1, 'redo available');
});

await check('a failed undo leaves the entry in place so it can be retried', async () => {
  const stack = U.createUndoStack();
  let fail = true;
  stack.push({ label: 'flaky', undo: () => { if (fail) throw new Error('disk'); }, redo: () => {} });
  const origError = console.error;
  console.error = () => {};
  const first = await stack.undo();
  console.error = origError;
  eq(first, false, 'reported failure');
  eq(stack.useState.getState().past.length, 1, 'still undoable');
  fail = false;
  eq(await stack.undo(), true, 'retry works');
});

await check('history is capped at maxEntries, dropping the oldest', async () => {
  const stack = U.createUndoStack({ maxEntries: 3 });
  for (let i = 0; i < 5; i++) stack.push({ label: String(i), undo: () => {}, redo: () => {} });
  eq(stack.useState.getState().past.map((c) => c.label), ['2', '3', '4'], 'newest three kept');
});

// ── scopes ───────────────────────────────────────────────────────────
await check('a modal opened over the editor owns ⌘Z until it closes', () => {
  const calls = [];
  const offEditor = S.registerUndoScope({ undo: () => calls.push('editor'), redo: () => {} });
  const offModal = S.registerUndoScope({ undo: () => calls.push('modal'), redo: () => {} });
  S.getActiveUndoScope().undo();
  offModal();
  S.getActiveUndoScope().undo();
  offEditor();
  eq(calls, ['modal', 'editor'], 'top scope wins, then falls back');
  eq(S.getActiveUndoScope(), null, 'no scopes left');
});

await check('closing a lower scope first keeps the top one active', () => {
  const calls = [];
  const offA = S.registerUndoScope({ undo: () => calls.push('a'), redo: () => {} });
  const offB = S.registerUndoScope({ undo: () => calls.push('b'), redo: () => {} });
  offA();
  S.getActiveUndoScope().undo();
  offB();
  eq(calls, ['b'], 'b still on top');
});

// ── editor history: debounced transforms ─────────────────────────────
// The Tauri invoke used to persist an undo is not available in Node; the
// store calls it in a microtask, so stub the IPC bridge.
globalThis.window = { __TAURI_INTERNALS__: { invoke: async (_cmd, args) => args?.project ?? null } };
const H = await bundle('src/stores/historyStore.ts', 'history.mjs');

function makeProjectStore(initialX) {
  let project = {
    id: 'p', elements: [{ id: 'e', x: initialX }], slides: [], mediaPool: [],
  };
  return {
    get: () => project,
    store: () => ({
      project,
      setProjectSilent: (next) => { project = next; },
      // Undo/redo save through this; the save path has its own tests.
      persistNow: () => {},
    }),
    set: (next) => { project = next; },
  };
}

function moveTo(ps, x, source) {
  const next = { ...ps.get(), elements: [{ id: 'e', x }] };
  ps.set(next);
  H.useHistoryStore.getState().pushState(next, { source, actionType: 'update' });
}

await check('undo straight after a drop (inside the debounce) reverts THAT drop', () => {
  const ps = makeProjectStore(0);
  H.setProjectStoreGetter(ps.store);
  const hs = H.useHistoryStore.getState();
  hs.clear();
  hs.pushState(ps.get(), { source: 'element', actionType: 'add' });
  moveTo(ps, 10, 'element');
  moveTo(ps, 20, 'transform'); // still pending: no timer has fired
  H.useHistoryStore.getState().undo();
  eq(ps.get().elements[0].x, 10, 'undo reverts the just-finished move, not the one before');
  eq(H.useHistoryStore.getState().pendingSnapshot, null, 'nothing left to commit on top later');
  H.useHistoryStore.getState().redo();
  eq(ps.get().elements[0].x, 20, 'redo brings the move back');
});

rmSync(outDir, { recursive: true, force: true });

if (failures.length > 0) {
  for (const f of failures) console.error(`✗ ${f.describe}\n    ${f.message}`);
  console.error(`\n${passed} passed, ${failures.length} failed`);
  process.exit(1);
}
console.log(`✓ ${passed} undo checks passed`);
