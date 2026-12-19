/**
 * Canvas keyboard self-validation harness.
 *
 * Run:  node scripts/validate-keyboard.mjs
 *
 * Drives hooks/canvas/useCanvasKeyboard's keydown handler directly (React's
 * useEffect is stubbed to run immediately, and the DOM classes are minimal
 * fakes) and checks:
 *  - crop mode: only Escape and Cmd =/−/0 act; nudge, delete, duplicate,
 *    paste, reorder, Tab and slide nav are ignored;
 *  - a key another handler already claimed (defaultPrevented) is ignored;
 *  - text fields, selects, contentEditable and role="slider" targets are ignored;
 *  - outside crop mode the ordinary shortcuts still work;
 *  - locked elements: no crop, delete, nudge or reorder; ⇧⌘L toggles lock;
 *  - nudge coalescing: with onUpdateElementLocal a burst of arrows applies
 *    locally and commits ONE update — on idle, or first when another key,
 *    a pointer press or a blur arrives.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'photogram-keyboard-'));
const reactStub = join(dir, 'react-stub.mjs');
writeFileSync(
  reactStub,
  'export function useEffect(fn) { fn(); }\nexport function useRef(v) { return { current: v }; }\n'
);
const outfile = join(dir, 'bundle.mjs');
execFileSync(
  join(ROOT, 'node_modules/.bin/esbuild'),
  [
    join(ROOT, 'src/hooks/canvas/useCanvasKeyboard.ts'),
    '--bundle',
    '--format=esm',
    '--log-level=error',
    `--alias:react=${reactStub}`,
    `--outfile=${outfile}`,
  ],
  { stdio: ['ignore', 'ignore', 'inherit'] }
);

// Minimal DOM fakes — only what the handler's instanceof checks touch.
class FakeHTMLElement {
  constructor(attrs = {}) {
    this.attrs = attrs;
    this.isContentEditable = !!attrs.contentEditable;
  }
  getAttribute(name) {
    return this.attrs[name] ?? null;
  }
}
class FakeInput extends FakeHTMLElement {}
class FakeTextArea extends FakeHTMLElement {}
class FakeSelect extends FakeHTMLElement {}
globalThis.HTMLElement = FakeHTMLElement;
globalThis.HTMLInputElement = FakeInput;
globalThis.HTMLTextAreaElement = FakeTextArea;
globalThis.HTMLSelectElement = FakeSelect;

// Latest listener per (type, phase) — each setup() re-registers them.
const listeners = new Map();
globalThis.window = {
  addEventListener: (type, fn, capture) => listeners.set(`${type}:${!!capture}`, fn),
  removeEventListener: () => {},
};
const listener = (ev) => {
  listeners.get('keydown:true')?.(ev);
  listeners.get('keydown:false')?.(ev);
};

// Fake timers so idle commits are deterministic.
let timers = [];
globalThis.setTimeout = (fn, ms) => {
  const t = { fn, ms, cancelled: false };
  timers.push(t);
  return t;
};
globalThis.clearTimeout = (t) => {
  if (t) t.cancelled = true;
};
function runTimers() {
  const due = timers.filter((t) => !t.cancelled);
  timers = [];
  for (const t of due) t.fn();
  return due.map((t) => t.ms);
}

const { useCanvasKeyboard, isKeyboardEditableTarget } = await import(pathToFileURL(outfile).href);

const PHOTO = { id: 'a', type: 'photo', x: 10, y: 20, locked: false };

function setup({ crop = false, locked = false, coalesce = false, minX = -Infinity } = {}) {
  const calls = [];
  const rec = (name) => (...args) => calls.push([name, ...args]);
  timers = [];
  // Mutable so local nudges are visible to the next keypress, as the store
  // re-render would make them in the app.
  const element = { ...PHOTO, locked };
  const elements = [element];
  useCanvasKeyboard({
    selectedElementId: 'a',
    elements,
    ...(coalesce
      ? {
          // Like the canvas: the store may clamp what a step asked for.
          onUpdateElementLocal: (id, updates) => {
            calls.push(['local', id, updates]);
            Object.assign(element, updates, { x: Math.max(minX, updates.x) });
          },
          getElement: (id) => (id === element.id ? { ...element } : undefined),
        }
      : {}),
    onToggleLock: rec('toggleLock'),
    cropModeElementId: crop ? 'a' : null,
    onSelectElement: rec('select'),
    onFocusElement: rec('focus'),
    onUpdateElement: rec('update'),
    onRemoveElement: rec('remove'),
    onEnterCropMode: rec('enterCrop'),
    onExitCropMode: rec('exitCrop'),
    onZoomIn: rec('zoomIn'),
    onZoomOut: rec('zoomOut'),
    onResetZoom: rec('resetZoom'),
    onRestoreCropState: rec('restoreCrop'),
    onCopy: rec('copy'),
    onPaste: rec('paste'),
    onDuplicate: rec('duplicate'),
    onBringForward: rec('forward'),
    onSendBackward: rec('backward'),
    onBringToFront: rec('front'),
    onSendToBack: rec('back'),
    onPrevSlide: rec('prevSlide'),
    onNextSlide: rec('nextSlide'),
  });
  const press = (key, opts = {}) => {
    const ev = {
      key,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      target: new FakeHTMLElement(),
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...opts,
    };
    listener(ev);
    return ev;
  };
  const release = (key) => listeners.get('keyup:false')?.({ key });
  const pointerDown = () => listeners.get('pointerdown:true')?.({});
  const blur = () => listeners.get('blur:false')?.({});
  return { calls, press, release, pointerDown, blur };
}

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
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`expected ${b}, got ${a}`);
}

// ── Crop mode gate ──────────────────────────────────────────────────────────
for (const [label, key, opts] of [
  ['ArrowLeft', 'ArrowLeft', {}],
  ['Shift+ArrowUp', 'ArrowUp', { shiftKey: true }],
  ['Backspace', 'Backspace', {}],
  ['Delete', 'Delete', {}],
  ['Cmd+D', 'd', { metaKey: true }],
  ['Cmd+C', 'c', { metaKey: true }],
  ['Cmd+V', 'v', { metaKey: true }],
  ['Cmd+]', ']', { metaKey: true }],
  ['Tab', 'Tab', {}],
  ['PageDown', 'PageDown', {}],
  ['Cmd+ArrowLeft', 'ArrowLeft', { metaKey: true }],
  ['c', 'c', {}],
]) {
  check(`crop mode ignores ${label}`, () => {
    const { calls, press } = setup({ crop: true });
    const ev = press(key, opts);
    eq(calls, []);
    eq(ev.defaultPrevented, false);
  });
}
check('crop mode: Escape restores and exits', () => {
  const { calls, press } = setup({ crop: true });
  press('Escape');
  eq(calls, [['restoreCrop'], ['exitCrop']]);
});
check('crop mode: zoom shortcuts stay live', () => {
  const { calls, press } = setup({ crop: true });
  press('=', { metaKey: true });
  press('-', { metaKey: true });
  press('0', { metaKey: true });
  eq(calls, [['zoomIn'], ['zoomOut'], ['resetZoom']]);
});

// ── Normal mode still works ────────────────────────────────────────────────
check('nudge left 1px', () => {
  const { calls, press } = setup();
  press('ArrowLeft');
  eq(calls, [['update', 'a', { x: 9 }]]);
});
check('shift nudge down 10px', () => {
  const { calls, press } = setup();
  press('ArrowDown', { shiftKey: true });
  eq(calls, [['update', 'a', { y: 30 }]]);
});
check('Backspace removes selected', () => {
  const { calls, press } = setup();
  press('Backspace');
  eq(calls, [['remove', 'a']]);
});
check('c enters crop on a photo', () => {
  const { calls, press } = setup();
  press('c');
  eq(calls, [['enterCrop', 'a']]);
});
check('Escape deselects', () => {
  const { calls, press } = setup();
  press('Escape');
  eq(calls, [['select', null]]);
});
check('Cmd+D duplicates', () => {
  const { calls, press } = setup();
  press('d', { metaKey: true });
  eq(calls, [['duplicate']]);
});
check('Tab focuses', () => {
  const { calls, press } = setup();
  press('Tab');
  eq(calls, [['focus', 'a']]);
});

// ── Locked elements ────────────────────────────────────────────────────────
for (const [label, key, opts] of [
  ['ArrowLeft', 'ArrowLeft', {}],
  ['Backspace', 'Backspace', {}],
  ['c (crop)', 'c', {}],
  ['Cmd+]', ']', { metaKey: true }],
  ['Cmd+Shift+[', '[', { metaKey: true, shiftKey: true }],
]) {
  check(`locked element ignores ${label}`, () => {
    const { calls, press } = setup({ locked: true });
    press(key, opts);
    eq(calls, []);
  });
}
check('locked element can still be copied and duplicated', () => {
  const { calls, press } = setup({ locked: true });
  press('c', { metaKey: true });
  press('d', { metaKey: true });
  eq(calls, [['copy'], ['duplicate']]);
});
check('Cmd+Shift+L toggles lock (locked or not)', () => {
  const a = setup();
  a.press('L', { metaKey: true, shiftKey: true });
  eq(a.calls, [['toggleLock', 'a']]);
  const b = setup({ locked: true });
  b.press('l', { metaKey: true, shiftKey: true });
  eq(b.calls, [['toggleLock', 'a']]);
});
check('crop mode ignores Cmd+Shift+L', () => {
  const { calls, press } = setup({ crop: true });
  press('l', { metaKey: true, shiftKey: true });
  eq(calls, []);
});

// ── Nudge coalescing ───────────────────────────────────────────────────────
check('held arrow: local steps, one commit after release + idle', () => {
  const { calls, press, release } = setup({ coalesce: true });
  press('ArrowRight');
  press('ArrowRight', { repeat: true });
  press('ArrowRight', { repeat: true });
  eq(calls.filter((c) => c[0] === 'update'), []);
  release('ArrowRight');
  eq(runTimers(), [500]);
  eq(calls, [
    ['local', 'a', { x: 11, y: 20 }],
    ['local', 'a', { x: 12, y: 20 }],
    ['local', 'a', { x: 13, y: 20 }],
    ['update', 'a', { x: 13, y: 20 }],
  ]);
});
check('no commit while a key is still held (only the long safety timer)', () => {
  const { calls, press } = setup({ coalesce: true });
  press('ArrowDown', { shiftKey: true });
  eq(runTimers(), [3000]);
  eq(calls.at(-1), ['update', 'a', { x: 10, y: 30 }]);
});
check('taps in quick succession coalesce into one commit', () => {
  const { calls, press, release } = setup({ coalesce: true });
  press('ArrowLeft');
  release('ArrowLeft');
  press('ArrowUp');
  release('ArrowUp');
  press('ArrowLeft', { shiftKey: true });
  release('ArrowLeft');
  runTimers();
  eq(calls.filter((c) => c[0] === 'update'), [['update', 'a', { x: -1, y: 19 }]]);
});
check('Cmd+Z mid-burst commits the burst first', () => {
  const { calls, press } = setup({ coalesce: true });
  press('ArrowRight');
  press('z', { metaKey: true });
  eq(calls.at(-1), ['update', 'a', { x: 11, y: 20 }]);
});
check('pressing Shift mid-burst does not end it', () => {
  const { calls, press } = setup({ coalesce: true });
  press('ArrowRight');
  press('Shift', { shiftKey: true });
  press('ArrowRight', { shiftKey: true });
  eq(calls.filter((c) => c[0] === 'update'), []);
});
check('C commits the burst before entering crop', () => {
  const { calls, press } = setup({ coalesce: true });
  press('ArrowRight');
  press('c');
  eq(calls.slice(-2), [['update', 'a', { x: 11, y: 20 }], ['enterCrop', 'a']]);
});
check('pointer press and blur commit the burst', () => {
  const a = setup({ coalesce: true });
  a.press('ArrowRight');
  a.pointerDown();
  eq(a.calls.at(-1), ['update', 'a', { x: 11, y: 20 }]);
  const b = setup({ coalesce: true });
  b.press('ArrowRight');
  b.blur();
  eq(b.calls.at(-1), ['update', 'a', { x: 11, y: 20 }]);
  eq(runTimers(), []);
});
check('nudging into a clamp edge records nothing', () => {
  const { calls, press, release } = setup({ coalesce: true, minX: 10 });
  press('ArrowLeft');
  press('ArrowLeft', { repeat: true });
  release('ArrowLeft');
  runTimers();
  eq(calls.filter((c) => c[0] === 'update'), []);
});
check('the commit records the clamped landing spot', () => {
  const { calls, press, release } = setup({ coalesce: true, minX: 9 });
  press('ArrowLeft', { shiftKey: true });
  release('ArrowLeft');
  runTimers();
  eq(calls.at(-1), ['update', 'a', { x: 9, y: 20 }]);
});
check('a burst that returns to its start records nothing', () => {
  const { calls, press } = setup({ coalesce: true });
  press('ArrowRight');
  press('ArrowLeft');
  press('Escape');
  eq(calls.filter((c) => c[0] === 'update'), []);
});

// ── Claimed keys and editable targets ──────────────────────────────────────
check('defaultPrevented key is ignored', () => {
  const { calls, press } = setup();
  press('ArrowLeft', { defaultPrevented: true });
  press('Escape', { defaultPrevented: true });
  press('Backspace', { defaultPrevented: true });
  eq(calls, []);
});
for (const [label, target] of [
  ['input', new FakeInput()],
  ['textarea', new FakeTextArea()],
  ['select', new FakeSelect()],
  ['contentEditable', new FakeHTMLElement({ contentEditable: true })],
  ['role=slider', new FakeHTMLElement({ role: 'slider' })],
]) {
  check(`arrow on ${label} does not nudge`, () => {
    const { calls, press } = setup();
    press('ArrowLeft', { target });
    eq(calls, []);
  });
}
check('isKeyboardEditableTarget: plain element / null are not editable', () => {
  eq(isKeyboardEditableTarget(new FakeHTMLElement()), false);
  eq(isKeyboardEditableTarget(new FakeHTMLElement({ role: 'button' })), false);
  eq(isKeyboardEditableTarget(null), false);
});

if (failures.length) {
  console.error(`✗ ${failures.length} keyboard check(s) failed:`);
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
console.log(`✓ ${passed} keyboard checks passed`);
