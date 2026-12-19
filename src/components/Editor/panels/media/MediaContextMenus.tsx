import { useEffect, useRef } from 'react';

// Context menu for a single media tile
export interface MediaContextMenuProps {
  x: number;
  y: number;
  isMissing: boolean;
  // Count of currently-selected missing items including this one. When > 1
  // the menu shows a "Relink N selected..." entry that opens the folder
  // picker for bulk relink instead of the single-file picker.
  selectedMissingCount: number;
  onClose: () => void;
  onShowInFinder: () => void;
  onRelink: () => void;
  onRelinkSelected: () => void;
  // Same bulk relink, but pointing the picker at individual files instead of
  // folders. A native dialog can offer one or the other, never both, so the
  // two modes have to be separate entries.
  onRelinkSelectedFromFiles: () => void;
  onPreview: () => void;
  onDelete: () => void;
}

export function MediaContextMenu({
  x,
  y,
  isMissing,
  selectedMissingCount,
  onClose,
  onShowInFinder,
  onRelink,
  onRelinkSelected,
  onRelinkSelectedFromFiles,
  onPreview,
  onDelete,
}: MediaContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('mousedown', handleClickOutside);
    return () => window.removeEventListener('mousedown', handleClickOutside);
  }, [onClose]);

  return (
    <div
      ref={menuRef}
      className="fixed bg-theme-bg-elevated border border-theme-border rounded-lg shadow-xl py-1 min-w-[160px] z-[150]"
      style={{ left: x, top: y }}
    >
      {!isMissing && (
        <button
          onClick={onPreview}
          className="w-full px-3 py-1.5 text-left text-sm text-theme-text hover:bg-theme-bg-tertiary transition-colors"
        >
          Preview
        </button>
      )}
      {!isMissing && (
        <button
          onClick={onShowInFinder}
          className="w-full px-3 py-1.5 text-left text-sm text-theme-text hover:bg-theme-bg-tertiary transition-colors"
        >
          Show in Finder
        </button>
      )}
      {isMissing && selectedMissingCount > 1 && (
        <button
          onClick={onRelinkSelected}
          className="w-full px-3 py-1.5 text-left text-sm text-theme-text hover:bg-theme-bg-tertiary transition-colors"
        >
          {`Relink ${selectedMissingCount} selected — choose folder…`}
        </button>
      )}
      {isMissing && selectedMissingCount > 1 && (
        <button
          onClick={onRelinkSelectedFromFiles}
          className="w-full px-3 py-1.5 text-left text-sm text-theme-text hover:bg-theme-bg-tertiary transition-colors"
        >
          {`Relink ${selectedMissingCount} selected — choose files…`}
        </button>
      )}
      {isMissing && selectedMissingCount <= 1 && (
        <button
          onClick={onRelink}
          className="w-full px-3 py-1.5 text-left text-sm text-theme-text hover:bg-theme-bg-tertiary transition-colors"
        >
          Relink Media...
        </button>
      )}
      <div className="my-1 border-t border-theme-border" />
      <button
        onClick={onDelete}
        className="w-full px-3 py-1.5 text-left text-sm text-theme-danger hover:bg-theme-danger/10 transition-colors"
      >
        Delete
      </button>
    </div>
  );
}

// Right-click on empty grid background.
export interface EmptyAreaContextMenuProps {
  x: number;
  y: number;
  missingCount: number;
  onClose: () => void;
  onRelinkAll: () => void;
  onRelinkAllFromFiles: () => void;
}

export function EmptyAreaContextMenu({
  x,
  y,
  missingCount,
  onClose,
  onRelinkAll,
  onRelinkAllFromFiles,
}: EmptyAreaContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener('mousedown', handleClickOutside);
    return () => window.removeEventListener('mousedown', handleClickOutside);
  }, [onClose]);

  // Everything was relinked while the menu was open: close it rather than
  // hide it, so it can't come back on its own.
  useEffect(() => {
    if (missingCount === 0) onClose();
  }, [missingCount, onClose]);
  if (missingCount === 0) return null;

  return (
    <div
      ref={menuRef}
      className="fixed bg-theme-bg-elevated border border-theme-border rounded-lg shadow-xl py-1 min-w-[200px] z-[150]"
      style={{ left: x, top: y }}
    >
      <button
        onClick={onRelinkAll}
        className="w-full px-3 py-1.5 text-left text-sm text-theme-text hover:bg-theme-bg-tertiary transition-colors"
      >
        {`Relink ${missingCount} missing item${missingCount === 1 ? '' : 's'} — choose folder…`}
      </button>
      <button
        onClick={onRelinkAllFromFiles}
        className="w-full px-3 py-1.5 text-left text-sm text-theme-text hover:bg-theme-bg-tertiary transition-colors"
      >
        {`Relink ${missingCount} missing item${missingCount === 1 ? '' : 's'} — choose files…`}
      </button>
    </div>
  );
}
