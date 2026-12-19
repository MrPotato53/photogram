import { useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { usePreferencesStore } from './stores/preferencesStore';
import { useTemplatesStore } from './stores/templatesStore';
import { useTabsStore } from './stores/tabsStore';
import { useShortcutsStore } from './stores/shortcutsStore';
import { TabBar } from './components/TabBar';
import { HomePage } from './components/Home';
import { EditorLayout } from './components/Editor/EditorLayout';
import { TaskTray } from './components/TaskTray';
import { useThumbnailSync } from './hooks/useThumbnailSync';
import { useUndoShortcuts } from './hooks/undo/useUndoShortcuts';
import { ensureAssetSweep } from './services/assetSweep';
import { installQuitGuard } from './services/quitGuard';

export default function App() {
  const { loadPreferences } = usePreferencesStore();
  const { loadTemplates } = useTemplatesStore();
  const { tabs, activeTabId } = useTabsStore();

  // Delete unused embedded photo copies once per launch. Starts now, before
  // any project can open; opening one waits for it (services/assetSweep).
  useEffect(() => {
    void ensureAssetSweep();
  }, []);

  useEffect(() => {
    void Promise.all([loadPreferences(), loadTemplates()]).then(() => {
      // Template undo history starts empty, so a default pointing at a
      // deleted template can never come back now: drop it.
      const { templates, error } = useTemplatesStore.getState();
      if (!error) void usePreferencesStore.getState().pruneDefaultTemplates(templates);
    });
  }, [loadPreferences, loadTemplates]);

  // Native menu → frontend bridge. The Photogram menu's "Keyboard Shortcuts…"
  // item emits this event; we flip the global store flag so whichever view
  // (HomePage or EditorLayout) is currently mounted shows the modal.
  useEffect(() => {
    const unlisten = listen('menu:open-shortcuts', () => {
      useShortcutsStore.getState().setModalOpen(true);
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  // Closing the window or quitting writes pending saves first.
  useEffect(() => installQuitGuard(), []);

  // App-wide: thumbnails keep arriving for projects in the background too.
  useThumbnailSync();

  // ⌘Z / ⇧⌘Z go to whichever area's undo scope is on top (services/undoScopes).
  useUndoShortcuts();

  const activeTab = tabs.find((t) => t.id === activeTabId);

  return (
    <div className="h-screen flex flex-col bg-theme-bg text-theme-text">
      <TabBar />
      <div className="flex-1 overflow-hidden">
        {activeTab?.type === 'home' && <HomePage />}
        {activeTab?.type === 'project' && activeTab.projectId && (
          // Keyed per project: each project gets a fresh editor tree instead
          // of inheriting the previous project's local UI state (crop refs,
          // zoom, loaded-image maps). Fast because the project itself and its
          // decoded photos come back from memory (services/projectSessions).
          <EditorLayout key={activeTab.projectId} projectId={activeTab.projectId} />
        )}
      </div>
      <TaskTray />
    </div>
  );
}
