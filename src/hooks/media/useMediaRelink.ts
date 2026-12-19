import { useCallback, useEffect, useRef, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { useProjectStore } from '../../stores/projectStore';
import { useMediaStore } from '../../stores/mediaStore';
import { checkMediaExists } from '../../services/tauri';
import { relinkMediaKeepingEdits, bulkRelinkMediaKeepingEdits } from '../../services/mediaRelink';
import type { MediaItem, Project } from '../../types';
import type { RelinkSummary } from '../../components/Editor/panels/media/RelinkSummaryToast';

export type RelinkPickMode = 'folder' | 'files';

interface SingleRelinkConfirmState {
  isOpen: boolean;
  media: MediaItem | null;
  selectedPath: string;
  reason: string;
}

const CLOSED_SINGLE_RELINK_CONFIRM: SingleRelinkConfirmState = {
  isOpen: false,
  media: null,
  selectedPath: '',
  reason: '',
};

/**
 * Missing-file detection plus the single and bulk relink flows for the media
 * pool: the missing-id set, the filename-mismatch confirm dialog state and the
 * bulk-relink summary toast state.
 */
export function useMediaRelink(project: Project | null, mediaPool: MediaItem[]) {
  const setProject = useProjectStore((s) => s.setProject);
  const bumpThumbnailVersions = useMediaStore((s) => s.bumpThumbnailVersions);

  // Track which media files are missing
  const [missingMediaIds, setMissingMediaIds] = useState<Set<string>>(new Set());

  // Summary toast shown after a bulk relink finishes. `null` = hidden.
  const [relinkSummary, setRelinkSummary] = useState<RelinkSummary | null>(null);

  // Single-file relink mismatch confirm dialog. When the user explicitly
  // picks one file for one missing media item and signals don't agree, we
  // ask them to confirm rather than silently relinking.
  const [singleRelinkConfirm, setSingleRelinkConfirm] = useState<SingleRelinkConfirmState>(
    CLOSED_SINGLE_RELINK_CONFIRM
  );

  // Track the filePath each media id was last existence-checked at. Keying
  // on (id → filePath) — not just id — means a relink (filePath change)
  // invalidates the prior result and forces a fresh check. This is the
  // single source of truth for missing-state recovery and works whether the
  // relink came from this panel, the single-tile path, or any future caller.
  const checkedPathsRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    const checkMissingMedia = async () => {
      const currentIds = new Set(mediaPool.map((m) => m.id));

      // Drop ids no longer in the pool from missingMediaIds.
      setMissingMediaIds((prev) => {
        const next = new Set(prev);
        for (const id of prev) {
          if (!currentIds.has(id)) next.delete(id);
        }
        return next.size !== prev.size ? next : prev;
      });
      // Same cleanup for the path-tracking ref.
      for (const id of Array.from(checkedPathsRef.current.keys())) {
        if (!currentIds.has(id)) checkedPathsRef.current.delete(id);
      }

      // Items needing a (re)check: never checked, or filePath changed since
      // last check (e.g. just relinked).
      const toCheck = mediaPool.filter((m) => {
        const prevPath = checkedPathsRef.current.get(m.id);
        return prevPath !== m.filePath;
      });
      if (toCheck.length === 0) return;

      for (const media of toCheck) {
        const exists = await checkMediaExists(media.filePath);
        checkedPathsRef.current.set(media.id, media.filePath);
        setMissingMediaIds((prev) => {
          const has = prev.has(media.id);
          if (!exists && !has) return new Set(prev).add(media.id);
          if (exists && has) {
            const next = new Set(prev);
            next.delete(media.id);
            return next;
          }
          return prev;
        });
      }
    };
    checkMissingMedia();
  }, [mediaPool]);

  // Flag one media id as missing (after an on-demand existence check failed).
  const markMissing = useCallback((mediaId: string) => {
    setMissingMediaIds((prev) => new Set(prev).add(mediaId));
  }, []);

  // Apply a single-media relink with optional dimension/size verification.
  // Used by both the direct path (signals agree) and the post-confirm-dialog
  // path (signals disagree but user overrode).
  const applySingleRelink = useCallback(async (mediaId: string, newPath: string) => {
    if (!project) return;
    try {
      // Merges only the relinked media into the live project, so edits made
      // while the relink ran (and thumbnails already announced) survive.
      await relinkMediaKeepingEdits(project.id, mediaId, newPath);
      setMissingMediaIds((prev) => {
        const next = new Set(prev);
        next.delete(mediaId);
        return next;
      });
      bumpThumbnailVersions([mediaId]);
    } catch (error) {
      console.error('Failed to relink media:', error);
    }
  }, [project, setProject, bumpThumbnailVersions]);

  // Run bulk relink against a set of media ids and scan paths. Updates the
  // project store, clears resolved missing flags, surfaces a summary toast.
  // Always runs with maxDepth=3 (chosen with user; deep enough for typical
  // nested Lightroom-style folders without scanning huge trees).
  const runBulkRelink = useCallback(
    async (mediaIds: string[], scanPaths: string[]) => {
      if (!project || mediaIds.length === 0 || scanPaths.length === 0) return;
      try {
        // Same merge-not-replace as the single relink.
        const { response } = await bulkRelinkMediaKeepingEdits(project.id, mediaIds, scanPaths, 3);
        // Clear missing flag for everything that got relinked.
        const resolvedIds = new Set(
          response.results
            .filter(
              (r) => r.status === 'exact' || r.status === 'renamed' || r.status === 'resaved'
            )
            .map((r) => r.mediaId)
        );
        if (resolvedIds.size > 0) {
          setMissingMediaIds((prev) => {
            const next = new Set(prev);
            for (const id of resolvedIds) next.delete(id);
            return next;
          });
          bumpThumbnailVersions(Array.from(resolvedIds));
        }
        setRelinkSummary({
          results: response.results,
          scannedCount: response.scannedCount,
          requestedCount: mediaIds.length,
        });
      } catch (error) {
        console.error('Bulk relink failed:', error);
      }
    },
    [project, setProject, bumpThumbnailVersions]
  );

  // Open the directory/file picker for a bulk relink of every currently-missing
  // item, OR a caller-provided subset (e.g. multi-selected missing tiles).
  const startBulkRelink = useCallback(
    async (mediaIds?: string[], pick: RelinkPickMode = 'folder') => {
      const ids =
        mediaIds && mediaIds.length > 0 ? mediaIds : Array.from(missingMediaIds);
      if (ids.length === 0) return;

      try {
        // A native picker can offer files OR directories, never both, so the
        // choice is made before the dialog opens. The backend treats either as
        // a scan root — a file path is simply a one-entry scan — so picking
        // files directly needs no separate command.
        const selected = await open(
          pick === 'files'
            ? {
                multiple: true,
                directory: false,
                title: `Choose the file${ids.length === 1 ? '' : 's'} for ${ids.length} missing item${ids.length === 1 ? '' : 's'}`,
                filters: [
                  {
                    name: 'Images',
                    extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tiff', 'tif'],
                  },
                ],
              }
            : {
                multiple: true,
                directory: true,
                title: `Choose folder(s) to search for ${ids.length} missing item${ids.length === 1 ? '' : 's'}`,
              }
        );
        if (!selected) return;
        const paths = Array.isArray(selected) ? selected : [selected];
        await runBulkRelink(ids, paths);
      } catch (error) {
        console.error('Failed to open relink dialog:', error);
      }
    },
    [missingMediaIds, runBulkRelink]
  );

  // Single-file picker for one missing media item. The caller is responsible
  // for the `project` guard and closing its context menu first.
  const pickSingleRelink = useCallback(async (media: MediaItem) => {
    try {
      const selected = await open({
        multiple: false,
        directory: false,
        filters: [
          { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'] },
        ],
      });
      if (!selected || typeof selected !== 'string') return;

      const chosenName = selected.split(/[\\/]/).pop() || '';
      const nameMatch = chosenName.toLowerCase() === media.fileName.toLowerCase();

      // Without reading the picked file we can't compare size/dimensions
      // here. Filename mismatch is the only cheap signal — surface a confirm
      // dialog mirroring the Lightroom UX. The backend will refresh dims
      // and size after the relink applies.
      if (!nameMatch) {
        setSingleRelinkConfirm({
          isOpen: true,
          media,
          selectedPath: selected,
          reason: `Filename differs: "${media.fileName}" → "${chosenName}"`,
        });
        return;
      }

      await applySingleRelink(media.id, selected);
    } catch (error) {
      console.error('Failed to relink media:', error);
    }
  }, [applySingleRelink]);

  const closeSingleRelinkConfirm = () =>
    setSingleRelinkConfirm({ ...singleRelinkConfirm, isOpen: false });

  const confirmSingleRelink = async () => {
    const { media, selectedPath } = singleRelinkConfirm;
    setSingleRelinkConfirm(CLOSED_SINGLE_RELINK_CONFIRM);
    if (media) await applySingleRelink(media.id, selectedPath);
  };

  const dismissRelinkSummary = () => setRelinkSummary(null);

  return {
    missingMediaIds,
    markMissing,
    startBulkRelink,
    pickSingleRelink,
    singleRelinkConfirm,
    closeSingleRelinkConfirm,
    confirmSingleRelink,
    relinkSummary,
    dismissRelinkSummary,
  };
}
