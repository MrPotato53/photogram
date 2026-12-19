import { useEffect, useRef } from 'react';
import type { RelinkResult } from '../../../../services/tauri';

const AUTO_DISMISS_MS = 3500;

export interface RelinkSummary {
  results: RelinkResult[];
  scannedCount: number;
  requestedCount: number;
}

// Toast shown after a bulk relink completes. Counts each tier separately and
// lists not-found / ambiguous filenames so the user can manually resolve them.
interface RelinkSummaryToastProps {
  summary: RelinkSummary;
  onDismiss: () => void;
}

export function RelinkSummaryToast({ summary, onDismiss }: RelinkSummaryToastProps) {
  const { results, scannedCount, requestedCount } = summary;
  const exact = results.filter((r) => r.status === 'exact').length;
  const renamed = results.filter((r) => r.status === 'renamed').length;
  const resaved = results.filter((r) => r.status === 'resaved').length;
  const ambiguous = results.filter((r) => r.status === 'ambiguous').length;
  const notFound = results.filter((r) => r.status === 'notFound').length;
  const linked = exact + renamed + resaved;

  // Auto-dismiss when everything resolved cleanly. Stay open if anything
  // needs the user's attention (ambiguous / not found).
  // The timer must not restart when the parent re-renders, so it reads the
  // latest onDismiss through a ref instead of depending on it.
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  useEffect(() => {
    if (ambiguous === 0 && notFound === 0) {
      const t = setTimeout(() => onDismissRef.current(), AUTO_DISMISS_MS);
      return () => clearTimeout(t);
    }
  }, [ambiguous, notFound]);

  return (
    <div className="fixed bottom-6 right-6 z-[200] w-80 bg-theme-bg-elevated border border-theme-border rounded-lg shadow-2xl p-3 select-none">
      <div className="flex items-center justify-between mb-1.5">
        <span className="text-sm font-medium text-theme-text">
          {`Relinked ${linked} of ${requestedCount}`}
        </span>
        <button
          onClick={onDismiss}
          className="text-theme-text-muted hover:text-theme-text ml-2 leading-none"
          aria-label="Dismiss"
        >
          ×
        </button>
      </div>
      <div className="text-xs text-theme-text-muted space-y-0.5">
        {exact > 0 && <div>{`${exact} exact match${exact === 1 ? '' : 'es'}`}</div>}
        {renamed > 0 && <div>{`${renamed} renamed (matched by size + dimensions)`}</div>}
        {resaved > 0 && <div>{`${resaved} re-saved (matched by name + dimensions)`}</div>}
        {ambiguous > 0 && <div className="text-theme-warning">{`${ambiguous} ambiguous — multiple candidates`}</div>}
        {notFound > 0 && <div className="text-theme-danger">{`${notFound} not found`}</div>}
        <div className="mt-1 opacity-70">{`Scanned ${scannedCount} file${scannedCount === 1 ? '' : 's'}`}</div>
      </div>
    </div>
  );
}
