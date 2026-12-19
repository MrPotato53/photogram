import clsx from 'clsx';

interface MediaPoolEmptyStateProps {
  isDraggingOver: boolean;
}

// Placeholder shown when the pool has no media yet.
export function MediaPoolEmptyState({ isDraggingOver }: MediaPoolEmptyStateProps) {
  return (
    <div
      className={clsx(
        'flex-1 flex flex-col items-center justify-center text-theme-text-muted border-2 border-dashed rounded-lg transition-colors',
        isDraggingOver ? 'border-theme-accent bg-theme-accent/5' : 'border-theme-border'
      )}
    >
      <svg
        className="w-10 h-10 mb-2 opacity-50"
        fill="none"
        stroke="currentColor"
        viewBox="0 0 24 24"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1}
          d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
        />
      </svg>
      <p className="text-sm text-center">No media imported</p>
      <p className="text-xs text-center mt-1 opacity-70">
        Drag & drop images or click Import
      </p>
    </div>
  );
}
