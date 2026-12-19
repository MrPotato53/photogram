import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTabsStore } from '../stores/tabsStore';
import { useTaskStore, isTaskActive } from '../stores/taskStore';
import { useShortcutsStore } from '../stores/shortcutsStore';
import { PreferencesModal } from './PreferencesModal';
import { SaveStatusIndicator } from './SaveStatusIndicator';
import type { Tab } from '../types';

const RING_RADIUS = 5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/**
 * Progress ring on a project tab while one of its exports runs — visible
 * from any tab, so you can leave a project and still see it working.
 */
function TabTaskIndicator({ projectId }: { projectId: string }) {
  const progress = useTaskStore((s) => {
    const active = s.tasks.filter((t) => t.projectId === projectId && isTaskActive(t));
    if (active.length === 0) return null;
    const done = active.reduce((sum, t) => sum + t.current, 0);
    const total = active.reduce((sum, t) => sum + t.total, 0);
    return total > 0 ? done / total : 0;
  });
  if (progress === null) return null;

  return (
    <svg className="w-3.5 h-3.5 -rotate-90 shrink-0" viewBox="0 0 14 14" aria-label="Export in progress">
      <title>{`Exporting — ${Math.round(progress * 100)}%`}</title>
      <circle cx="7" cy="7" r={RING_RADIUS} fill="none" strokeWidth="2" className="stroke-theme-bg-tertiary" />
      <circle
        cx="7"
        cy="7"
        r={RING_RADIUS}
        fill="none"
        strokeWidth="2"
        className="stroke-theme-accent transition-all duration-150"
        strokeDasharray={RING_CIRCUMFERENCE}
        strokeDashoffset={RING_CIRCUMFERENCE * (1 - progress)}
        strokeLinecap="round"
      />
    </svg>
  );
}

export function TabBar() {
  const { tabs, activeTabId, setActiveTab, closeTab } = useTabsStore();
  const stripRef = useRef<HTMLDivElement>(null);

  // Keep the active tab visible when it changes (e.g. a newly opened project
  // lands past the right edge of an overflowing strip).
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip || !activeTabId) return;
    const el = strip.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activeTabId)}"]`);
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId, tabs.length]);

  // A plain mouse wheel scrolls the overflowing strip sideways.
  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    e.currentTarget.scrollLeft += e.deltaY;
  };

  return (
    <div className="flex items-stretch shrink-0 bg-theme-bg-secondary border-b border-theme-border h-9">
      {/* Tabs scroll on overflow; the settings button sits outside the
          scroller so no number of open projects can push it off-screen. */}
      <div
        ref={stripRef}
        onWheel={handleWheel}
        className="flex flex-1 min-w-0 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((tab) => (
          <TabItem
            key={tab.id}
            tab={tab}
            isActive={tab.id === activeTabId}
            onClick={() => setActiveTab(tab.id)}
            onClose={tab.type === 'project' ? () => closeTab(tab.id) : undefined}
          />
        ))}
      </div>
      <SaveStatusIndicator />
      <PreferencesButton />
    </div>
  );
}

function PreferencesButton() {
  const [isOpen, setIsOpen] = useState(false);
  const openShortcuts = useShortcutsStore((s) => s.setModalOpen);

  return (
    <>
      <button
        onClick={() => setIsOpen(true)}
        className="shrink-0 flex items-center justify-center w-10 border-l border-theme-border text-theme-text-muted hover:text-theme-text hover:bg-theme-bg-tertiary transition-colors"
        title="Preferences"
        aria-label="Preferences"
      >
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={1.5}
            d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"
          />
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
        </svg>
      </button>
      <PreferencesModal
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        onOpenShortcuts={() => openShortcuts(true)}
      />
    </>
  );
}

interface TabItemProps {
  tab: Tab;
  isActive: boolean;
  onClick: () => void;
  onClose?: () => void;
}

function TabItem({ tab, isActive, onClick, onClose }: TabItemProps) {
  const isHome = tab.type === 'home';

  return (
    <div
      data-tab-id={tab.id}
      onClick={onClick}
      className={clsx(
        'group shrink-0 flex items-center gap-2 px-3 h-full border-r border-theme-border cursor-pointer',
        'transition-colors',
        isActive
          ? 'bg-theme-bg text-theme-text'
          : 'bg-theme-bg-secondary text-theme-text-secondary hover:text-theme-text hover:bg-theme-bg-tertiary'
      )}
    >
      {isHome ? (
        <svg
          className="w-4 h-4"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={1.5}
            d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6"
          />
        </svg>
      ) : (
        <>
          {tab.projectId && <TabTaskIndicator projectId={tab.projectId} />}
          <span className="text-sm truncate max-w-[150px]">{tab.projectName}</span>
          {onClose && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onClose();
              }}
              aria-label={`Close ${tab.projectName}`}
              title="Close tab"
              className={clsx(
                'p-0.5 rounded',
                'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
                'hover:bg-theme-bg-tertiary text-theme-text-muted hover:text-theme-text',
                'transition-all'
              )}
            >
              <svg
                className="w-3 h-3"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </button>
          )}
        </>
      )}
    </div>
  );
}
