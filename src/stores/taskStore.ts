import { create } from 'zustand';

/**
 * User-started background work (exports), shown in the task tray and on the
 * project's tab.
 *
 * Only things the user asked for go here. Automatic housekeeping such as
 * thumbnail saves is deliberately left out — surfacing it would raise
 * "what is this doing?" for work nobody started.
 */
export type TaskPhase = 'preparing' | 'rendering' | 'saving' | 'done' | 'error' | 'cancelled';

export interface UserTask {
  id: string;
  projectId: string;
  projectName: string;
  current: number;
  total: number;
  phase: TaskPhase;
  errorMessage?: string;
  startedAt: number;
  /** Last time progress moved — drives the "may be stuck" notice. */
  lastProgressAt: number;
}

const ACTIVE_PHASES: ReadonlySet<TaskPhase> = new Set(['preparing', 'rendering', 'saving']);

export function isTaskActive(task: UserTask): boolean {
  return ACTIVE_PHASES.has(task.phase);
}

interface TaskState {
  tasks: UserTask[];
  addTask: (task: UserTask) => void;
  updateTask: (id: string, patch: Partial<Omit<UserTask, 'id'>>) => void;
  removeTask: (id: string) => void;
}

export const useTaskStore = create<TaskState>((set) => ({
  tasks: [],
  addTask: (task) => set((state) => ({ tasks: [...state.tasks, task] })),
  updateTask: (id, patch) =>
    set((state) => ({
      tasks: state.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    })),
  removeTask: (id) => set((state) => ({ tasks: state.tasks.filter((t) => t.id !== id) })),
}));
