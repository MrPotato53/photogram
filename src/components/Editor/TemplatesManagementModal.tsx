import { useState, useCallback, useRef, useEffect } from 'react';
import type { AspectRatio } from '../../types';
import { useTemplatesStore, templatesUndoStack } from '../../stores/templatesStore';
import { useUndoStackScope } from '../../hooks/undo/useUndoScope';
import { TemplateCard } from './TemplateCard';
import { usePreferencesStore } from '../../stores/preferencesStore';
import { isDefaultTemplate } from '../../utils/projectDefaults';

const DRAG_THRESHOLD = 5;

interface RenameDraft {
  id: string;
  value: string;
}

interface TemplatesManagementModalProps {
  isOpen: boolean;
  onClose: () => void;
  aspectRatio: AspectRatio;
}

export function TemplatesManagementModal({
  isOpen,
  onClose,
  aspectRatio,
}: TemplatesManagementModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const {
    deleteTemplate,
    renameTemplate,
    reorderTemplates,
    getTemplatesForAspectRatio,
  } = useTemplatesStore();

  const matchingTemplates = getTemplatesForAspectRatio(aspectRatio);
  const templateDefaults = usePreferencesStore((s) => s.preferences.defaultTemplateByRatio);
  const setDefaultTemplate = usePreferencesStore((s) => s.setDefaultTemplate);

  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState<RenameDraft | null>(null);
  // Mirrors renameDraft so commits from blur/close never see a stale closure,
  // and so a second commit (Enter, then the resulting blur) is a no-op.
  const renameDraftRef = useRef<RenameDraft | null>(null);
  const isRenaming = renameDraft !== null;

  const setDraft = useCallback((draft: RenameDraft | null) => {
    renameDraftRef.current = draft;
    setRenameDraft(draft);
  }, []);

  const commitRename = useCallback(() => {
    const draft = renameDraftRef.current;
    if (!draft) return;
    setDraft(null);
    const name = draft.value.trim();
    const original = useTemplatesStore.getState().templates.find((t) => t.id === draft.id);
    if (name && original && name !== original.name) {
      renameTemplate(draft.id, name);
    }
  }, [renameTemplate, setDraft]);

  const cancelRename = useCallback(() => setDraft(null), [setDraft]);

  const startRename = useCallback((templateId: string) => {
    const template = useTemplatesStore.getState().templates.find((t) => t.id === templateId);
    if (!template) return;
    commitRename();
    setSelectedTemplateId(templateId);
    setDraft({ id: templateId, value: template.name });
  }, [commitRename, setDraft]);

  const handleDeleteTemplate = useCallback((templateId: string) => {
    if (renameDraftRef.current?.id === templateId) setDraft(null);
    deleteTemplate(templateId);
    setSelectedTemplateId((current) => (current === templateId ? null : current));
  }, [deleteTemplate, setDraft]);

  // Clicking dead space (anywhere outside a tile) deselects, like Finder.
  const handleContentClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (didDragRef.current) return;
    if ((e.target as HTMLElement).closest('[data-template-id]')) return;
    commitRename();
    setSelectedTemplateId(null);
  }, [commitRename]);

  // Every way out of the modal saves a pending rename first.
  const handleClose = useCallback(() => {
    commitRename();
    onClose();
  }, [commitRename, onClose]);

  // Deletes, renames and reorders here are undoable while the manager is open.
  useUndoStackScope(templatesUndoStack, isOpen);

  // Drag state
  const [draggedTemplateId, setDraggedTemplateId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [dropSide, setDropSide] = useState<'left' | 'right' | null>(null);
  const isDraggingRef = useRef(false);
  const dragStartPos = useRef<{ x: number; y: number } | null>(null);
  const pendingDragId = useRef<string | null>(null);
  const didDragRef = useRef(false);

  // Keyboard: Escape closes, Enter renames (Finder convention), Delete removes.
  // The inline name field stops propagation, so none of these fire while typing.
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isRenaming) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        handleClose();
      } else if (e.key === 'Enter' && selectedTemplateId) {
        e.preventDefault();
        startRename(selectedTemplateId);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        // Claimed even with nothing selected: the modal owns these keys, so
        // they must never delete the canvas element behind it.
        e.preventDefault();
        if (selectedTemplateId) handleDeleteTemplate(selectedTemplateId);
      } else if (e.key.startsWith('Arrow')) {
        // Mark as handled without blocking native scrolling, so the canvas
        // behind the modal doesn't nudge its selected element.
        e.stopPropagation();
      }
    };

    // Capture phase so the preventDefault above is seen by the canvas's
    // window (bubble) listeners — otherwise Delete also removes the
    // selected canvas element.
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, handleClose, selectedTemplateId, isRenaming, startRename, handleDeleteTemplate]);

  // Close on click outside
  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      if (modalRef.current && !modalRef.current.contains(e.target as Node)) {
        handleClose();
      }
    };

    const timer = setTimeout(() => {
      window.addEventListener('mousedown', handleClickOutside);
    }, 0);

    return () => {
      clearTimeout(timer);
      window.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen, onClose]);

  // Handle mouse move/up for dragging
  useEffect(() => {
    if (!isOpen) return;

    const handleMouseMove = (e: MouseEvent) => {
      // Check if we have a pending drag that hasn't started yet
      if (pendingDragId.current && dragStartPos.current && !isDraggingRef.current) {
        const dx = e.clientX - dragStartPos.current.x;
        const dy = e.clientY - dragStartPos.current.y;
        const distance = Math.sqrt(dx * dx + dy * dy);

        if (distance >= DRAG_THRESHOLD) {
          isDraggingRef.current = true;
          didDragRef.current = true;
          setDraggedTemplateId(pendingDragId.current);
          document.body.style.cursor = 'grabbing';
        }
        return;
      }

      if (!isDraggingRef.current || !draggedTemplateId || !gridRef.current) return;

      // Find which template we're over
      const templateElements = gridRef.current.querySelectorAll('[data-template-id]');
      for (const el of templateElements) {
        const rect = el.getBoundingClientRect();
        if (e.clientX >= rect.left && e.clientX <= rect.right &&
            e.clientY >= rect.top && e.clientY <= rect.bottom) {
          const templateId = el.getAttribute('data-template-id');
          if (templateId && templateId !== draggedTemplateId) {
            const midpoint = rect.left + rect.width / 2;
            const side = e.clientX < midpoint ? 'left' : 'right';
            setDropTargetId(templateId);
            setDropSide(side);
            return;
          }
        }
      }
      setDropTargetId(null);
      setDropSide(null);
    };

    const handleMouseUp = () => {
      if (pendingDragId.current && !isDraggingRef.current) {
        // Was just a click, not a drag
        pendingDragId.current = null;
        dragStartPos.current = null;
        return;
      }

      if (!isDraggingRef.current) return;

      // Execute reorder
      if (dropTargetId && dropSide && draggedTemplateId && draggedTemplateId !== dropTargetId) {
        const currentOrder = matchingTemplates.map((t) => t.id);
        const draggedIndex = currentOrder.indexOf(draggedTemplateId);
        let targetIndex = currentOrder.indexOf(dropTargetId);

        if (dropSide === 'right') {
          targetIndex += 1;
        }
        if (draggedIndex < targetIndex) {
          targetIndex -= 1;
        }

        const newOrder = [...currentOrder];
        newOrder.splice(draggedIndex, 1);
        newOrder.splice(targetIndex, 0, draggedTemplateId);
        reorderTemplates(newOrder);
      }

      // Reset state
      isDraggingRef.current = false;
      pendingDragId.current = null;
      dragStartPos.current = null;
      setDraggedTemplateId(null);
      setDropTargetId(null);
      setDropSide(null);
      document.body.style.cursor = '';
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isOpen, draggedTemplateId, dropTargetId, dropSide, matchingTemplates, reorderTemplates]);

  const handleMouseDown = useCallback((e: React.MouseEvent, templateId: string) => {
    if (e.button !== 0) return;
    pendingDragId.current = templateId;
    dragStartPos.current = { x: e.clientX, y: e.clientY };
    didDragRef.current = false;
  }, []);

  const getDropIndicator = (templateId: string): 'left' | 'right' | null => {
    if (dropTargetId !== templateId || !draggedTemplateId) return null;
    if (draggedTemplateId === templateId) return null;
    return dropSide;
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-theme-overlay/50">
      <div
        ref={modalRef}
        className="bg-theme-bg-elevated rounded-xl shadow-2xl border border-theme-border w-[1000px] max-w-[92vw] max-h-[85vh] flex flex-col"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-theme-border">
          <h2 className="text-lg font-medium text-theme-text">Manage Templates</h2>
          <button
            onClick={handleClose}
            aria-label="Close"
            title="Close (Esc)"
            className="p-1 text-theme-text-muted hover:text-theme-text hover:bg-theme-hover rounded transition-colors"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4" onClick={handleContentClick}>
          {matchingTemplates.length === 0 ? (
            <div className="text-center py-12">
              <svg
                className="w-16 h-16 mx-auto mb-4 text-theme-text-muted"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={1}
                  d="M4 5a1 1 0 011-1h14a1 1 0 011 1v2a1 1 0 01-1 1H5a1 1 0 01-1-1V5zM4 13a1 1 0 011-1h6a1 1 0 011 1v6a1 1 0 01-1 1H5a1 1 0 01-1-1v-6zM16 13a1 1 0 011-1h2a1 1 0 011 1v6a1 1 0 01-1 1h-2a1 1 0 01-1-1v-6z"
                />
              </svg>
              <p className="text-theme-text-secondary mb-2">No templates for this aspect ratio</p>
              <p className="text-theme-text-muted text-sm">
                Right-click on a slide and select "Save Slide as Template" to create one.
              </p>
            </div>
          ) : (
            <>
              <p className="text-xs text-theme-text-muted mb-3">
                Click a selected template's name (or press Return) to rename. Drag to reorder. Press Delete to remove. Star one to start new projects with it.
              </p>
              <div ref={gridRef} className="flex flex-wrap gap-3 px-2">
                {matchingTemplates.map((template) => (
                  <TemplateCard
                    key={template.id}
                    template={template}
                    isSelected={selectedTemplateId === template.id}
                    isDragging={draggedTemplateId === template.id}
                    dropIndicator={getDropIndicator(template.id)}
                    editingName={renameDraft?.id === template.id ? renameDraft.value : null}
                    onSelect={() => setSelectedTemplateId(template.id)}
                    onStartRename={() => startRename(template.id)}
                    onNameClick={() => {
                      // Finder: clicking the name of an already-selected item renames it.
                      if (selectedTemplateId === template.id && !didDragRef.current) {
                        startRename(template.id);
                      }
                    }}
                    onEditingNameChange={(value) => setDraft({ id: template.id, value })}
                    onCommitRename={commitRename}
                    onCancelRename={cancelRename}
                    onDelete={() => handleDeleteTemplate(template.id)}
                    isDefault={isDefaultTemplate(templateDefaults, template)}
                    onToggleDefault={() =>
                      void setDefaultTemplate(
                        template.aspectRatio,
                        isDefaultTemplate(templateDefaults, template) ? null : template.id
                      )
                    }
                    onMouseDown={(e) => handleMouseDown(e, template.id)}
                  />
                ))}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-theme-border flex justify-end">
          <button
            onClick={handleClose}
            className="px-4 py-2 text-sm bg-theme-bg-tertiary text-theme-text rounded-lg hover:bg-theme-hover transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
