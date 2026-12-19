import { useRef, useState, useCallback, useMemo } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import clsx from 'clsx';
import { useProjectStore } from '../../../stores/projectStore';
import { useMediaStore } from '../../../stores/mediaStore';
import { usePanelStore } from '../../../stores/panelStore';
import { ConfirmDialog } from '../../common/ConfirmDialog';
import { MediaPreviewModal } from '../MediaPreviewModal';
import { checkMediaExists } from '../../../services/tauri';
import type { MediaItem } from '../../../types';
import { MEDIA_DROPZONE_ATTR } from '../../../utils/dropZones';
import { MediaPoolTile } from './media/MediaPoolTile';
import { MediaContextMenu, EmptyAreaContextMenu } from './media/MediaContextMenus';
import { RelinkSummaryToast } from './media/RelinkSummaryToast';
import { MediaPoolToolbar } from './media/MediaPoolToolbar';
import { MediaPoolEmptyState } from './media/MediaPoolEmptyState';
import { useMediaRelink } from '../../../hooks/media/useMediaRelink';
import { useMediaImport } from '../../../hooks/media/useMediaImport';
import { useMediaDelete } from '../../../hooks/media/useMediaDelete';
import { useMediaDragOut } from '../../../hooks/media/useMediaDragOut';
import { useMediaContextMenu } from '../../../hooks/media/useMediaContextMenu';

const BASE_THUMBNAIL_SIZE = 80; // Base size in pixels at 100% zoom

export function MediaPoolPanel() {
  const containerRef = useRef<HTMLDivElement>(null);
  const project = useProjectStore((s) => s.project);
  const selectedMediaIds = useMediaStore((s) => s.selectedMediaIds);
  // One pass per elements change instead of an elements.some() per tile per
  // render (same answer as isMediaInUse, which reads this same project).
  const projectElements = project?.elements;
  const usedMediaIds = useMemo(() => {
    const ids = new Set<string>();
    for (const el of projectElements ?? []) {
      if (el.mediaId) ids.add(el.mediaId);
    }
    return ids;
  }, [projectElements]);
  const draggingMediaId = useMediaStore((s) => s.draggingMediaId);
  // Per-media thumbnail cache-bust version, owned by mediaStore so it
  // survives this panel being closed mid-import. Bumped by useThumbnailSync
  // whenever the backend rewrites a thumbnail at its existing path.
  const thumbnailVersions = useMediaStore((s) => s.thumbnailVersions);

  const mediaPool = project?.mediaPool || [];
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);

  // Empty-area context menu (right-click in the grid background, not on a tile)
  const [emptyContextMenu, setEmptyContextMenu] = useState<{
    isOpen: boolean;
    x: number;
    y: number;
  }>({ isOpen: false, x: 0, y: 0 });

  // Zoom level for thumbnails (0.5 = 50%, 1 = 100%, 2 = 200%). Lives in the
  // panel store so it survives the remount when the panel pops out / docks.
  const zoomLevel = usePanelStore((s) => s.mediaPoolZoom);
  const setZoomLevel = usePanelStore((s) => s.setMediaPoolZoom);

  // Native aspect ratio display toggle — in the panel store, like the zoom
  const showNativeAspectRatio = usePanelStore((s) => s.mediaPoolNativeAspect);
  const toggleNativeAspectRatio = usePanelStore((s) => s.toggleMediaPoolNativeAspect);

  // Calculate thumbnail size based on zoom level
  const thumbnailSize = Math.round(BASE_THUMBNAIL_SIZE * zoomLevel);
  const gap = 8; // Gap between thumbnails in pixels

  // Missing-file detection + single/bulk relink. Its existence-check effect
  // was the panel's first effect, so it stays the first hook.
  const {
    missingMediaIds,
    markMissing,
    startBulkRelink,
    pickSingleRelink,
    singleRelinkConfirm,
    closeSingleRelinkConfirm,
    confirmSingleRelink,
    relinkSummary,
    dismissRelinkSummary,
  } = useMediaRelink(project, mediaPool);

  // Thumbnail arrival is handled by useThumbnailSync (mounted once by
  // EditorLayout), which writes the generated paths into the project and
  // bumps `thumbnailVersions`. Subscribing here as well would re-register
  // the listener on every batch and drop updates mid-import.

  const { isDraggingOver, handleImport } = useMediaImport();

  const { deleteConfirmOpen, setDeleteConfirmOpen, handleDeleteSelected, confirmDelete } =
    useMediaDelete(containerRef, selectedMediaIds);

  const handleMediaMouseDown = useMediaDragOut(selectedMediaIds, mediaPool);

  const handleDoubleClick = useCallback(async (media: MediaItem) => {
    // Check if already known to be missing
    if (missingMediaIds.has(media.id)) return;

    // Check if file still exists
    const exists = await checkMediaExists(media.filePath);
    if (!exists) {
      // Mark as missing
      markMissing(media.id);
      return;
    }

    const idx = mediaPool.findIndex((m) => m.id === media.id);
    if (idx !== -1) setPreviewIndex(idx);
  }, [missingMediaIds, mediaPool]);

  const {
    contextMenu,
    handleContextMenu,
    closeContextMenu,
    handleShowInFinder,
    handleRelink,
    handleRelinkSelected,
    handleRelinkSelectedFromFiles,
    handleContextMenuPreview,
    handleContextMenuDelete,
  } = useMediaContextMenu({
    project,
    mediaPool,
    selectedMediaIds,
    missingMediaIds,
    markMissing,
    setPreviewIndex,
    setDeleteConfirmOpen,
    pickSingleRelink,
    startBulkRelink,
  });

  // Right-click on empty grid background → "Relink all missing" entry point.
  const handleEmptyAreaContextMenu = useCallback(
    (e: React.MouseEvent) => {
      // Only intercept when the target IS the wrapper itself (not bubbling
      // from a tile). Tile context menus stopPropagation effectively via
      // their own handler.
      if (e.target !== e.currentTarget) return;
      e.preventDefault();
      // The menu's only entries relink missing items. With nothing missing
      // there is no menu — and no invisible "open" state left behind to pop
      // up later when something does go missing.
      if (missingMediaIds.size === 0) return;
      setEmptyContextMenu({ isOpen: true, x: e.clientX, y: e.clientY });
    },
    [missingMediaIds.size]
  );
  const closeEmptyContextMenu = useCallback(
    () => setEmptyContextMenu((menu) => ({ ...menu, isOpen: false })),
    []
  );

  const getMediaSrc = useCallback(
    (media: MediaItem, isMissing: boolean) => {
      if (isMissing) return null;
      // Use thumbnail if available for better performance
      const path = media.thumbnailPath || media.filePath;
      const url = convertFileSrc(path);
      // Append a cache-bust query when the media has been relinked in this
      // session — the thumbnail file at `path` has changed on disk but the
      // URL is identical, so without ?v=N the browser would serve the old
      // cached bytes.
      const v = thumbnailVersions[media.id];
      return v ? `${url}?v=${v}` : url;
    },
    [thumbnailVersions]
  );

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      data-panel="mediaPool"
      // Claims OS file drops landing anywhere on the panel — see dropZones.
      {...{ [MEDIA_DROPZONE_ATTR]: 'true' }}
      className={clsx(
        'p-3 h-full flex flex-col outline-none',
        isDraggingOver && 'bg-theme-accent/10'
      )}
    >
      {mediaPool.length === 0 ? (
        <MediaPoolEmptyState isDraggingOver={isDraggingOver} />
      ) : (
        <>
          {/* Zoom and display controls */}
          <MediaPoolToolbar
            zoomLevel={zoomLevel}
            setZoomLevel={setZoomLevel}
            showNativeAspectRatio={showNativeAspectRatio}
            toggleNativeAspectRatio={toggleNativeAspectRatio}
          />

          {/* Media grid */}
          <div
            className="flex-1 overflow-y-auto overflow-x-hidden"
            onContextMenu={handleEmptyAreaContextMenu}
          >
            {/* Extra padding to prevent ring clipping */}
            <div className="p-1" onContextMenu={handleEmptyAreaContextMenu}>
              <div
                className="grid justify-start"
                style={{
                  gridTemplateColumns: `repeat(auto-fill, ${thumbnailSize}px)`,
                  gap: `${gap}px`,
                }}
                onContextMenu={handleEmptyAreaContextMenu}
              >
                {mediaPool.map((media) => (
                  <div
                    key={media.id}
                    style={{ width: thumbnailSize, height: thumbnailSize }}
                  >
                    <MediaPoolTile
                      media={media}
                      isSelected={selectedMediaIds.includes(media.id)}
                      isDragging={draggingMediaId === media.id}
                      inUse={usedMediaIds.has(media.id)}
                      isMissing={missingMediaIds.has(media.id)}
                      showNativeAspectRatio={showNativeAspectRatio}
                      onMouseDown={handleMediaMouseDown}
                      onDoubleClick={handleDoubleClick}
                      onContextMenu={handleContextMenu}
                      getMediaSrc={getMediaSrc}
                    />
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}

      {/* Import + Relink-all-missing buttons */}
      <div className="mt-3 flex gap-2">
        <button
          onClick={handleImport}
          className="flex-1 py-2 border border-dashed border-theme-border rounded text-sm text-theme-text-secondary hover:border-theme-accent hover:text-theme-accent-text transition-colors"
        >
          + Import Media
        </button>
        {missingMediaIds.size > 0 && (
          <button
            onClick={() => void startBulkRelink()}
            className="px-3 py-2 border border-dashed border-theme-warning/60 text-theme-warning rounded text-sm hover:bg-theme-warning/10 transition-colors whitespace-nowrap"
            title={`Relink ${missingMediaIds.size} missing item${missingMediaIds.size === 1 ? '' : 's'}`}
          >
            {`⚠ Relink ${missingMediaIds.size}`}
          </button>
        )}
      </div>

      {/* Selected media info */}
      {selectedMediaIds.length > 0 && (
        <div className="mt-2 pt-2 border-t border-theme-border text-xs text-theme-text-muted flex justify-between items-center">
          <span className="truncate flex-1">
            {selectedMediaIds.length === 1
              ? mediaPool.find((m) => m.id === selectedMediaIds[0])?.fileName
              : `${selectedMediaIds.length} items selected`}
          </span>
          <button
            onClick={handleDeleteSelected}
            className="ml-2 p-1 text-theme-danger hover:bg-theme-danger/10 rounded transition-colors"
            title="Delete (Backspace)"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.5}
                d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
              />
            </svg>
          </button>
        </div>
      )}

      {/* Delete confirmation dialog */}
      <ConfirmDialog
        isOpen={deleteConfirmOpen}
        onClose={() => setDeleteConfirmOpen(false)}
        onConfirm={confirmDelete}
        title="Delete Media"
        message={
          selectedMediaIds.length === 1
            ? 'This image is used on your slides. Deleting it removes the image, and the photos that show it become empty frames. You can undo this.'
            : 'Some of these images are used on your slides. Deleting them removes the images, and the photos that show them become empty frames. You can undo this.'
        }
        confirmLabel="Delete"
        danger
      />

      {/* Preview modal */}
      {previewIndex !== null && mediaPool[previewIndex] && (
        <MediaPreviewModal
          mediaPool={mediaPool}
          currentIndex={previewIndex}
          onNavigate={setPreviewIndex}
          onClose={() => setPreviewIndex(null)}
        />
      )}

      {/* Context menu */}
      {contextMenu.isOpen && contextMenu.media && (
        <MediaContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          isMissing={missingMediaIds.has(contextMenu.media.id)}
          selectedMissingCount={
            selectedMediaIds.includes(contextMenu.media.id)
              ? selectedMediaIds.filter((id) => missingMediaIds.has(id)).length
              : 1
          }
          onClose={closeContextMenu}
          onShowInFinder={handleShowInFinder}
          onRelink={handleRelink}
          onRelinkSelected={handleRelinkSelected}
          onRelinkSelectedFromFiles={handleRelinkSelectedFromFiles}
          onPreview={handleContextMenuPreview}
          onDelete={handleContextMenuDelete}
        />
      )}

      {/* Empty-area context menu (right-click on the grid background) */}
      {emptyContextMenu.isOpen && (
        <EmptyAreaContextMenu
          x={emptyContextMenu.x}
          y={emptyContextMenu.y}
          missingCount={missingMediaIds.size}
          onClose={closeEmptyContextMenu}
          onRelinkAll={() => {
            closeEmptyContextMenu();
            void startBulkRelink(undefined, 'folder');
          }}
          onRelinkAllFromFiles={() => {
            closeEmptyContextMenu();
            void startBulkRelink(undefined, 'files');
          }}
        />
      )}

      {/* Single-file relink mismatch confirm */}
      <ConfirmDialog
        isOpen={singleRelinkConfirm.isOpen}
        onClose={closeSingleRelinkConfirm}
        onConfirm={confirmSingleRelink}
        title="File doesn't appear to match"
        message={`${singleRelinkConfirm.reason}\n\nRelink anyway?`}
        confirmLabel="Relink"
      />

      {/* Bulk relink summary toast */}
      {relinkSummary && (
        <RelinkSummaryToast
          summary={relinkSummary}
          onDismiss={dismissRelinkSummary}
        />
      )}
    </div>
  );
}
