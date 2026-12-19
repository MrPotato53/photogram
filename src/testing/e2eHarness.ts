import Konva from 'konva';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';
import { FakeBackend, QUADRANT_COLOURS } from './fakeBackend';
import { useProjectStore } from '../stores/projectStore';
import { useProjectsStore } from '../stores/projectsStore';
import { useElementStore } from '../stores/elementStore';
import { useSlideStore } from '../stores/slideStore';
import { useHistoryStore } from '../stores/historyStore';
import { useCropStore } from '../stores/cropStore';
import { useMediaStore } from '../stores/mediaStore';
import { useSaveStatusStore } from '../stores/saveStatusStore';
import { useTabsStore } from '../stores/tabsStore';
import { usePreferencesStore } from '../stores/preferencesStore';
import { useTemplatesStore } from '../stores/templatesStore';
import { useTaskStore } from '../stores/taskStore';
import { flushAllPendingSaves } from '../services/projectPersistence';

/**
 * Test-only bootstrap for `vite --mode e2e` (see main.tsx and e2e/).
 *
 * Replaces the Tauri IPC with FakeBackend and exposes the app's stores and
 * Konva on `window.__e2e`, so Playwright specs can drive the real UI with
 * synthetic mouse/keyboard input and assert on exact state, not just pixels.
 *
 * A spec can prepare the backend before the app boots by defining
 * `window.__E2E_SETUP__ = (backend) => { ... }` in an init script.
 */

export interface E2EHandle {
  backend: FakeBackend;
  Konva: typeof Konva;
  colours: typeof QUADRANT_COLOURS;
  stores: {
    project: typeof useProjectStore;
    projects: typeof useProjectsStore;
    element: typeof useElementStore;
    slide: typeof useSlideStore;
    history: typeof useHistoryStore;
    crop: typeof useCropStore;
    media: typeof useMediaStore;
    saveStatus: typeof useSaveStatusStore;
    tabs: typeof useTabsStore;
    preferences: typeof usePreferencesStore;
    templates: typeof useTemplatesStore;
    tasks: typeof useTaskStore;
  };
  flushSaves: () => Promise<boolean>;
  /** Emit a backend event (e.g. 'app:quit-requested') into the app. */
  emit: (event: string, payload?: unknown) => Promise<void>;
}

declare global {
  interface Window {
    __e2e?: E2EHandle;
    __E2E_SETUP__?: (backend: FakeBackend) => void;
  }
}

interface TauriInternals {
  invoke: (cmd: string, args?: unknown, options?: { headers?: Record<string, string> }) => Promise<unknown>;
  convertFileSrc: (path: string, protocol?: string) => string;
}

export function installE2EHarness(): void {
  const backend = new FakeBackend();
  window.__E2E_SETUP__?.(backend);

  mockWindows('main');
  mockIPC((cmd, args) => backend.invoke(cmd, args), { shouldMockEvents: true });

  const internals = (window as unknown as { __TAURI_INTERNALS__: TauriInternals }).__TAURI_INTERNALS__;
  // The mock drops request headers; export's raw-body command needs them.
  const mockedInvoke = internals.invoke;
  internals.invoke = async (cmd, args, options) => {
    if (cmd === 'write_export_slide') {
      return backend.invokeExportSlide(args as Uint8Array, (options?.headers ?? {}) as Record<string, string>);
    }
    return mockedInvoke(cmd, args, options);
  };
  internals.convertFileSrc = (path) => backend.resolveFileSrc(path);

  window.__e2e = {
    backend,
    Konva,
    colours: QUADRANT_COLOURS,
    stores: {
      project: useProjectStore,
      projects: useProjectsStore,
      element: useElementStore,
      slide: useSlideStore,
      history: useHistoryStore,
      crop: useCropStore,
      media: useMediaStore,
      saveStatus: useSaveStatusStore,
      tabs: useTabsStore,
      preferences: usePreferencesStore,
      templates: useTemplatesStore,
      tasks: useTaskStore,
    },
    flushSaves: flushAllPendingSaves,
    emit: (event, payload) => emit(event, payload),
  };
}
