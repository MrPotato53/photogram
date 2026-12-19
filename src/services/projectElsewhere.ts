import type { Project } from '../types';
import { pendingProjectSave, persistProjectSnapshot } from './projectPersistence';
import { updateParkedProjects } from './projectSessions';
import { getProject } from './tauri';

/**
 * Apply a change to a project that is NOT open in the editor — for slow work
 * (an import, a relink) that finishes after the user has moved on. Dropping
 * the result instead would silently lose what the user asked for.
 *
 * The change is applied to the newest copy of the project there is: its
 * parked in-memory session, else a save still waiting to be written (e.g.
 * one being retried after a failure), else the file on disk. Saved with the
 * saver's usual retries. `update` returns its input unchanged to skip.
 */
export async function updateProjectElsewhere(
  projectId: string,
  update: (project: Project) => Project
): Promise<void> {
  let parkedCopy: Project | null = null;
  updateParkedProjects((project) => {
    if (project.id !== projectId) return project;
    const next = update(project);
    if (next !== project) parkedCopy = next;
    return next;
  });
  if (parkedCopy) {
    await persistProjectSnapshot(parkedCopy);
    return;
  }
  const base = pendingProjectSave(projectId) ?? (await getProject(projectId));
  const next = update(base);
  if (next !== base) await persistProjectSnapshot(next);
}
