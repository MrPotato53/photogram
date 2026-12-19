import { useCallback, useState } from 'react';
import { useMediaStore } from '../../stores/mediaStore';
import { showInFolder, checkMediaExists } from '../../services/tauri';
import type { MediaItem, Project } from '../../types';
import type { RelinkPickMode } from './useMediaRelink';

interface MediaContextMenuState {
  isOpen: boolean;
  x: number;
  y: number;
  media: MediaItem | null;
}

interface UseMediaContextMenuOptions {
  project: Project | null;
  mediaPool: MediaItem[];
  selectedMediaIds: string[];
  missingMediaIds: Set<string>;
  markMissing: (mediaId: string) => void;
  setPreviewIndex: (index: number) => void;
  setDeleteConfirmOpen: (open: boolean) => void;
  pickSingleRelink: (media: MediaItem) => Promise<void>;
  startBulkRelink: (mediaIds?: string[], pick?: RelinkPickMode) => Promise<void>;
}

/**
 * State and actions for the per-tile right-click menu (preview, show in
 * Finder, relink, delete).
 */
export function useMediaContextMenu({
  project,
  mediaPool,
  selectedMediaIds,
  missingMediaIds,
  markMissing,
  setPreviewIndex,
  setDeleteConfirmOpen,
  pickSingleRelink,
  startBulkRelink,
}: UseMediaContextMenuOptions) {
  const selectMedia = useMediaStore((s) => s.selectMedia);
  const removeMedia = useMediaStore((s) => s.removeMedia);
  const isMediaInUse = useMediaStore((s) => s.isMediaInUse);

  const [contextMenu, setContextMenu] = useState<MediaContextMenuState>({
    isOpen: false,
    x: 0,
    y: 0,
    media: null,
  });

  const handleContextMenu = useCallback((e: React.MouseEvent, media: MediaItem) => {
    e.preventDefault();
    setContextMenu({
      isOpen: true,
      x: e.clientX,
      y: e.clientY,
      media,
    });
  }, []);

  const closeContextMenu = () => setContextMenu({ ...contextMenu, isOpen: false });

  const handleShowInFinder = useCallback(async () => {
    if (!contextMenu.media) return;

    // Check if file still exists
    const exists = await checkMediaExists(contextMenu.media.filePath);
    if (!exists) {
      // Mark as missing
      markMissing(contextMenu.media!.id);
      setContextMenu({ ...contextMenu, isOpen: false });
      return;
    }

    try {
      await showInFolder(contextMenu.media.filePath);
    } catch (error) {
      console.error('Failed to show in folder:', error);
    }
    setContextMenu({ ...contextMenu, isOpen: false });
  }, [contextMenu]);

  const handleRelink = useCallback(async () => {
    if (!contextMenu.media || !project) return;
    const media = contextMenu.media;
    setContextMenu({ ...contextMenu, isOpen: false });
    await pickSingleRelink(media);
  }, [contextMenu, project, pickSingleRelink]);

  // "Relink N selected…" — bulk relink only the selected items that are
  // currently flagged missing. `pick` chooses which native dialog opens.
  const relinkSelected = useCallback(
    async (pick: RelinkPickMode) => {
      setContextMenu((prev) => ({ ...prev, isOpen: false }));
      const ids = selectedMediaIds.filter((id) => missingMediaIds.has(id));
      if (ids.length === 0) return;
      await startBulkRelink(ids, pick);
    },
    [selectedMediaIds, missingMediaIds, startBulkRelink]
  );
  const handleRelinkSelected = useCallback(() => void relinkSelected('folder'), [relinkSelected]);
  const handleRelinkSelectedFromFiles = useCallback(
    () => void relinkSelected('files'),
    [relinkSelected]
  );

  const handleContextMenuPreview = useCallback(async () => {
    if (!contextMenu.media) {
      setContextMenu({ ...contextMenu, isOpen: false });
      return;
    }

    // Check if already known to be missing
    if (missingMediaIds.has(contextMenu.media.id)) {
      setContextMenu({ ...contextMenu, isOpen: false });
      return;
    }

    // Check if file still exists
    const exists = await checkMediaExists(contextMenu.media.filePath);
    if (!exists) {
      // Mark as missing
      markMissing(contextMenu.media!.id);
      setContextMenu({ ...contextMenu, isOpen: false });
      return;
    }

    const idx = mediaPool.findIndex((m) => m.id === contextMenu.media!.id);
    if (idx !== -1) setPreviewIndex(idx);
    setContextMenu({ ...contextMenu, isOpen: false });
  }, [contextMenu, missingMediaIds, mediaPool]);

  const handleContextMenuDelete = useCallback(async () => {
    if (!contextMenu.media) return;

    if (isMediaInUse(contextMenu.media.id)) {
      selectMedia(contextMenu.media.id);
      setDeleteConfirmOpen(true);
    } else {
      await removeMedia(contextMenu.media.id);
    }
    setContextMenu({ ...contextMenu, isOpen: false });
  }, [contextMenu, isMediaInUse, selectMedia, removeMedia]);

  return {
    contextMenu,
    handleContextMenu,
    closeContextMenu,
    handleShowInFinder,
    handleRelink,
    handleRelinkSelected,
    handleRelinkSelectedFromFiles,
    handleContextMenuPreview,
    handleContextMenuDelete,
  };
}
