import { useEffect, useRef, useState, type RefObject } from 'react';
import { useMediaStore } from '../../stores/mediaStore';
import { useElementStore } from '../../stores/elementStore';

/**
 * Deleting the selected media: Backspace/Delete while the pool is focused,
 * the footer delete button, and the "in use on canvas" confirm dialog.
 */
export function useMediaDelete(
  containerRef: RefObject<HTMLDivElement>,
  selectedMediaIds: string[]
) {
  const removeSelectedMedia = useMediaStore((s) => s.removeSelectedMedia);
  const isMediaInUse = useMediaStore((s) => s.isMediaInUse);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  // Handle keyboard events for delete
  useEffect(() => {
    const handleKeyDown = async (e: KeyboardEvent) => {
      if (e.key === 'Backspace' || e.key === 'Delete') {
        if (selectedMediaIds.length > 0 && document.activeElement === containerRef.current) {
          // Same rule as SlidesPanel: a selected canvas element (e.g. via Tab
          // cycling, which keeps this panel focused) wins — never delete both.
          if (useElementStore.getState().selectedElementId) return;
          e.preventDefault();
          // Through the ref: the handler's "in use" check must see the
          // current elements, not the ones from when selection last changed.
          handleDeleteSelectedRef.current();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedMediaIds]);

  const handleDeleteSelected = () => {
    const anyInUse = selectedMediaIds.some((id) => isMediaInUse(id));
    if (anyInUse) {
      setDeleteConfirmOpen(true);
    } else {
      removeSelectedMedia();
    }
  };
  const handleDeleteSelectedRef = useRef(handleDeleteSelected);
  handleDeleteSelectedRef.current = handleDeleteSelected;

  const confirmDelete = () => {
    removeSelectedMedia();
    setDeleteConfirmOpen(false);
  };

  return { deleteConfirmOpen, setDeleteConfirmOpen, handleDeleteSelected, confirmDelete };
}
