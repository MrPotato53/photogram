import { memo } from 'react';
import clsx from 'clsx';
import type { MediaItem } from '../../../../types';

// Memoized media item to prevent re-renders during panel resize
export interface MediaPoolTileProps {
  media: MediaItem;
  isSelected: boolean;
  isDragging: boolean;
  inUse: boolean;
  isMissing: boolean;
  showNativeAspectRatio: boolean;
  onMouseDown: (e: React.MouseEvent, mediaId: string) => void;
  onDoubleClick: (media: MediaItem) => void;
  onContextMenu: (e: React.MouseEvent, media: MediaItem) => void;
  getMediaSrc: (media: MediaItem, isMissing: boolean) => string | null;
}

export const MediaPoolTile = memo(function MediaPoolTile({
  media,
  isSelected,
  isDragging,
  inUse,
  isMissing,
  showNativeAspectRatio,
  onMouseDown,
  onDoubleClick,
  onContextMenu,
  getMediaSrc,
}: MediaPoolTileProps) {
  const src = getMediaSrc(media, isMissing);

  return (
    <div
      onMouseDown={(e) => onMouseDown(e, media.id)}
      onDoubleClick={() => onDoubleClick(media)}
      onContextMenu={(e) => onContextMenu(e, media)}
      className={clsx(
        'aspect-square rounded overflow-hidden cursor-grab relative select-none',
        showNativeAspectRatio ? 'bg-theme-bg-tertiary/50' : 'bg-theme-bg-tertiary',
        // Selection ring is keyed to missing state so the blue/red layers
        // don't clobber each other (both set the same Tailwind ring vars).
        // Missing + selected → bright amber with offset: distinct from both
        // "just missing" (dim red) and "selected linked" (blue).
        isSelected && isMissing && 'ring-2 ring-theme-warning ring-offset-2 ring-offset-theme-bg-secondary',
        isSelected && !isMissing && 'ring-2 ring-theme-accent ring-offset-2 ring-offset-theme-bg-secondary',
        !isSelected && isMissing && 'ring-2 ring-theme-danger/50',
        !isSelected && !isMissing && 'hover:ring-2 hover:ring-theme-border',
        isDragging && 'opacity-50 cursor-grabbing'
      )}
      title={isMissing ? `${media.fileName} (Missing)` : media.fileName}
    >
      {isMissing ? (
        <div className="w-full h-full flex flex-col items-center justify-center text-theme-danger px-1 gap-0.5">
          <svg className="w-6 h-6 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={1.5}
              d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
            />
          </svg>
          {/* End-anchored filename: shows the most distinguishing trailing
              characters when the tile is too narrow for the full name
              (e.g. "…IMG_0421.jpg"). direction:rtl flips truncation to the
              left side while keeping ltr text order via the bdi wrapper. */}
          <span
            className="text-[11px] leading-tight text-center w-full overflow-hidden whitespace-nowrap"
            style={{ direction: 'rtl', textOverflow: 'ellipsis' }}
          >
            <bdi>{media.fileName}</bdi>
          </span>
        </div>
      ) : !media.thumbnailPath ? (
        // Thumbnail still generating (fast pass lands within ~a second).
        // A lightweight pulse tile instead of <img src={original}> — the
        // webview decoding N full-resolution photos both janked the UI and
        // competed with the backend's thumbnailer for CPU.
        <div className="w-full h-full flex items-center justify-center animate-pulse bg-theme-bg-tertiary">
          <svg className="w-6 h-6 text-theme-text-muted/60" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={1.5}
              d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
            />
          </svg>
        </div>
      ) : (
        <div className={clsx(
          'w-full h-full flex items-center justify-center',
          showNativeAspectRatio && 'p-1'
        )}>
          <img
            src={src || ''}
            alt={media.fileName}
            className={clsx(
              'pointer-events-none',
              showNativeAspectRatio
                ? 'max-w-full max-h-full object-contain'
                : 'w-full h-full object-cover'
            )}
            draggable={false}
            loading="lazy"
            decoding="async"
          />
        </div>
      )}
      {/* In-use indicator */}
      {inUse && !isMissing && (
        <div
          className="absolute bottom-1 right-1 w-2.5 h-2.5 bg-theme-accent rounded-full border border-white/50 shadow-sm"
          title="On canvas"
        />
      )}
    </div>
  );
});
