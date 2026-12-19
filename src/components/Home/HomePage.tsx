import { useEffect, useState, useMemo, useRef } from 'react';
import { useProjectsStore, projectsUndoStack } from '../../stores/projectsStore';
import { useUndoStackScope } from '../../hooks/undo/useUndoScope';
import { usePreferencesStore } from '../../stores/preferencesStore';
import { useTabsStore } from '../../stores/tabsStore';
import { ProjectCard } from './ProjectCard';
import { NewProjectCard } from './NewProjectCard';
import { NewProjectModal } from './NewProjectModal';
import { RenameModal } from './RenameModal';
import { KeyboardShortcutsModal } from '../KeyboardShortcutsModal';
import { ConfirmDialog, Select } from '../common';
import { useShortcutsStore } from '../../stores/shortcutsStore';
import { searchByName } from '../../utils/projectSearch';
import { formatKeystroke } from '../../utils/keyboardShortcuts/keystroke';
import type { AspectRatio, Template } from '../../types';

const UNDO_HINT = formatKeystroke('mod+z');

const SORT_OPTIONS = [
  { value: 'accessedAt', label: 'Recently Accessed' },
  { value: 'createdAt', label: 'Date Created' },
  { value: 'name', label: 'Name' },
];

export function HomePage() {
  // Project renames and deletes are undoable from the home screen.
  useUndoStackScope(projectsUndoStack);

  const { projects, isLoading, loadProjects, createProject, deleteProject, renameProject } =
    useProjectsStore();
  const { preferences, setSortBy } = usePreferencesStore();
  const { openProject } = useTabsStore();

  const [isNewModalOpen, setIsNewModalOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);
  const isShortcutsOpen = useShortcutsStore((s) => s.modalOpen);
  const setIsShortcutsOpen = useShortcutsStore((s) => s.setModalOpen);

  // Global Cmd+/ — open the shortcuts modal from anywhere on the home page.
  // The editor wires this same action through useEditorShortcuts; this
  // listener is for the home screen where that hook isn't mounted.
  // Cmd+F focuses the project search, as in any app with a search field.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const id = useShortcutsStore.getState().matchEvent(e);
      if (id === 'openShortcuts') {
        e.preventDefault();
        setIsShortcutsOpen(true);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [setIsShortcutsOpen]);
  const [renameState, setRenameState] = useState<{
    isOpen: boolean;
    id: string;
    name: string;
  }>({ isOpen: false, id: '', name: '' });
  const [deleteState, setDeleteState] = useState<{
    isOpen: boolean;
    id: string;
    name: string;
  }>({ isOpen: false, id: '', name: '' });

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  const sortedProjects = useMemo(() => {
    const sorted = [...projects];
    switch (preferences.sortBy) {
      case 'accessedAt':
        return sorted.sort(
          (a, b) => new Date(b.accessedAt).getTime() - new Date(a.accessedAt).getTime()
        );
      case 'createdAt':
        return sorted.sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
      case 'name':
        return sorted.sort((a, b) => a.name.localeCompare(b.name));
      default:
        return sorted;
    }
  }, [projects, preferences.sortBy]);

  // Search filters the sorted list; matches nearer the front of the name
  // rank first, ties keep the chosen sort.
  const visibleProjects = useMemo(
    () => searchByName(sortedProjects, searchQuery),
    [sortedProjects, searchQuery]
  );
  const isSearching = searchQuery.trim() !== '';

  const existingNames = useMemo(() => projects.map((p) => p.name), [projects]);

  const handleCreateProject = async (
    name: string,
    aspectRatio: AspectRatio,
    mediaPaths: string[],
    startingTemplate: Template | null
  ) => {
    const projectId = await createProject(name, aspectRatio, mediaPaths, startingTemplate);
    if (projectId) {
      openProject(projectId, name);
    }
    setIsNewModalOpen(false);
  };

  const handleOpenProject = (id: string) => {
    const project = projects.find((p) => p.id === id);
    if (project) {
      openProject(project.id, project.name);
    }
  };

  const handleRename = (id: string, currentName: string) => {
    setRenameState({ isOpen: true, id, name: currentName });
  };

  const handleConfirmRename = async (newName: string) => {
    await renameProject(renameState.id, newName);
    setRenameState({ isOpen: false, id: '', name: '' });
  };

  const handleDelete = (id: string, name: string) => {
    setDeleteState({ isOpen: true, id, name });
  };

  const handleConfirmDelete = async () => {
    await deleteProject(deleteState.id);
    setDeleteState({ isOpen: false, id: '', name: '' });
  };

  return (
    <div className="h-full flex flex-col bg-theme-bg">
      {/* Header */}
      <header className="flex items-center justify-between px-5 py-3 border-b border-theme-border">
        <h1 className="text-lg font-semibold text-theme-text">Photogram</h1>
        <div className="flex items-center gap-3">
          <input
            ref={searchInputRef}
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setSearchQuery('');
                e.currentTarget.blur();
              }
            }}
            placeholder="Search projects"
            aria-label="Search projects"
            spellCheck={false}
            autoComplete="off"
            className="w-56 px-2.5 py-1.5 text-sm rounded-md bg-theme-bg-tertiary border border-theme-border text-theme-text placeholder:text-theme-text-muted hover:border-theme-border-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-theme-focus transition-colors"
          />
          <Select
            options={SORT_OPTIONS}
            value={preferences.sortBy}
            onChange={(e) => setSortBy(e.target.value as typeof preferences.sortBy)}
            className="w-40"
          />
        </div>
      </header>

      {/* Content */}
      <main className="flex-1 overflow-y-auto p-5">
        {isLoading ? (
          <div className="flex items-center justify-center h-full">
            <div className="text-theme-text-muted">Loading projects…</div>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
            {!isSearching && <NewProjectCard onClick={() => setIsNewModalOpen(true)} />}
            {visibleProjects.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                onOpen={handleOpenProject}
                onRename={handleRename}
                onDelete={handleDelete}
              />
            ))}
          </div>
        )}

        {!isLoading && projects.length === 0 && (
          <div className="text-center text-theme-text-muted mt-8">
            <p>No projects yet. Create your first one!</p>
          </div>
        )}

        {!isLoading && isSearching && projects.length > 0 && visibleProjects.length === 0 && (
          <div className="text-center text-theme-text-muted mt-8">
            <p>No projects match “{searchQuery.trim()}”.</p>
          </div>
        )}
      </main>

      {/* Modals */}
      <NewProjectModal
        isOpen={isNewModalOpen}
        onClose={() => setIsNewModalOpen(false)}
        onCreate={handleCreateProject}
        existingNames={existingNames}
      />

      <RenameModal
        isOpen={renameState.isOpen}
        onClose={() => setRenameState({ ...renameState, isOpen: false })}
        onRename={handleConfirmRename}
        currentName={renameState.name}
        existingNames={existingNames}
      />

      <KeyboardShortcutsModal
        isOpen={isShortcutsOpen}
        onClose={() => setIsShortcutsOpen(false)}
      />

      <ConfirmDialog
        isOpen={deleteState.isOpen}
        onClose={() => setDeleteState({ ...deleteState, isOpen: false })}
        onConfirm={handleConfirmDelete}
        title="Delete Project"
        // True to the backend: the project goes to a trash that ⌘Z on this
        // screen restores from; the trash is emptied at the next launch.
        message={`Delete "${deleteState.name}"? You can undo this with ${UNDO_HINT} until you quit Photogram.`}
        confirmLabel="Delete"
        danger
      />
    </div>
  );
}
