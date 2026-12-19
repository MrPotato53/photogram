import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { describeSaveError, useSaveStatusStore } from '../stores/saveStatusStore';
import { flushAllPendingSaves } from '../services/projectPersistence';

/** Failures shorter than this are shown quietly: most clear on a retry. */
const ESCALATE_AFTER_MS = 30_000;

/**
 * Shown only while saves are failing. Healthy saving is silent. Edits stay
 * in memory and keep retrying in the background; clicking retries now.
 */
export function SaveStatusIndicator() {
  const failure = useSaveStatusStore((s) => s.failure);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!failure) return;
    const remaining = failure.since + ESCALATE_AFTER_MS - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), remaining);
    return () => clearTimeout(timer);
  }, [failure]);

  if (!failure) return null;
  const isEscalated = now - failure.since >= ESCALATE_AFTER_MS;
  const reason = describeSaveError(failure.message);

  return (
    <button
      type="button"
      onClick={() => void flushAllPendingSaves()}
      className={clsx(
        'shrink-0 flex items-center gap-1.5 px-3 border-l border-theme-border text-xs transition-colors hover:bg-theme-bg-tertiary',
        isEscalated ? 'text-theme-danger' : 'text-theme-warning'
      )}
      title={`${reason}\nYour changes are kept and saving is retried automatically. Click to retry now.`}
      aria-live="polite"
    >
      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
          d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"
        />
      </svg>
      {isEscalated ? "Can't save" : 'Not saved · retrying'}
    </button>
  );
}
