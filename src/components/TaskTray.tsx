import { useEffect, useState } from 'react';
import { useTaskStore, isTaskActive, type UserTask } from '../stores/taskStore';
import { useTabsStore } from '../stores/tabsStore';
import { cancelExport, dismissTask } from '../services/exportRunner';

/**
 * Bottom-right tray listing every user-started task across ALL projects, so
 * an export keeps reporting after you leave its project. Mounted once at the
 * app root.
 */

/** No progress for this long → tell the user it may be stuck. */
const STALL_AFTER_MS = 20_000;
const TICK_MS = 1000;

function useNow(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [enabled]);
  return now;
}

function photos(n: number): string {
  return `${n} ${n === 1 ? 'photo' : 'photos'}`;
}

function labelFor(task: UserTask): string {
  switch (task.phase) {
    case 'preparing':
      return 'Preparing export…';
    case 'rendering':
      return `Exporting ${task.current} of ${task.total}`;
    case 'saving':
      return `Saving ${photos(task.total)}…`;
    case 'done':
      return `Exported ${photos(task.total)}`;
    case 'cancelled':
      return 'Export cancelled';
    case 'error':
      return 'Export failed';
  }
}

function barClass(task: UserTask): string {
  if (task.phase === 'error') return 'bg-theme-danger';
  if (task.phase === 'done') return 'bg-theme-success';
  if (task.phase === 'cancelled') return 'bg-theme-text-muted';
  return 'bg-theme-accent';
}

function barWidth(task: UserTask): number {
  if (task.phase === 'rendering') return Math.round((task.current / Math.max(task.total, 1)) * 100);
  return 100;
}

interface TaskRowProps {
  task: UserTask;
  now: number;
  isCurrentProject: boolean;
}

function TaskRow({ task, now, isCurrentProject }: TaskRowProps) {
  const active = isTaskActive(task);
  const idleMs = now - task.lastProgressAt;
  const isStalled = active && idleMs > STALL_AFTER_MS;
  const isIndeterminate = task.phase === 'preparing' || task.phase === 'saving';

  return (
    <div className="w-72 bg-theme-bg-secondary border border-theme-border rounded-lg shadow-2xl p-3 select-none">
      <div className="flex items-start justify-between gap-2 mb-1.5">
        <div className="min-w-0">
          <div className="text-xs font-medium text-theme-text truncate">{labelFor(task)}</div>
          {!isCurrentProject && (
            <div className="text-[11px] text-theme-text-muted truncate">{task.projectName}</div>
          )}
        </div>
        {active ? (
          <button
            onClick={() => cancelExport(task.id)}
            className="text-[11px] text-theme-text-muted hover:text-theme-text shrink-0"
            title={
              task.phase === 'saving'
                ? 'Writing files can’t be interrupted — this only hides it'
                : 'Stop this export'
            }
          >
            {task.phase === 'saving' ? 'Hide' : 'Cancel'}
          </button>
        ) : (
          <button
            onClick={() => dismissTask(task.id)}
            className="text-theme-text-muted hover:text-theme-text leading-none shrink-0"
            aria-label="Dismiss"
          >
            ×
          </button>
        )}
      </div>
      <div className="h-1.5 bg-theme-bg-tertiary rounded-full overflow-hidden">
        <div
          className={`h-full ${barClass(task)} transition-all duration-150 ${isIndeterminate ? 'animate-pulse' : ''}`}
          style={{ width: `${barWidth(task)}%` }}
        />
      </div>
      {isStalled && (
        <div className="text-[11px] text-theme-warning mt-1.5">
          No progress for {Math.floor(idleMs / 1000)}s — it may be stuck.
        </div>
      )}
      {task.phase === 'error' && task.errorMessage && (
        <div className="text-xs text-theme-danger mt-1.5 break-words">{task.errorMessage}</div>
      )}
    </div>
  );
}

export function TaskTray() {
  const tasks = useTaskStore((s) => s.tasks);
  const activeProjectId = useTabsStore(
    (s) => s.tabs.find((t) => t.id === s.activeTabId)?.projectId ?? null
  );
  const now = useNow(tasks.some(isTaskActive));

  if (tasks.length === 0) return null;

  return (
    <div className="fixed bottom-6 right-6 z-50 flex flex-col gap-2">
      {tasks.map((task) => (
        <TaskRow
          key={task.id}
          task={task}
          now={now}
          isCurrentProject={task.projectId === activeProjectId}
        />
      ))}
    </div>
  );
}
