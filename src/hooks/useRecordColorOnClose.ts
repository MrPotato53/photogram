import { useEffect, useRef } from 'react';
import { usePreferencesStore } from '../stores/preferencesStore';

/**
 * When the component holding a colour picker unmounts (the picker closes),
 * add the colour it was left on to the recent list — once, and only if it
 * changed. Recording every pick filled the list with colours passed through
 * while searching.
 */
export function useRecordColorOnClose(color: string | undefined): void {
  const initialRef = useRef(color);
  const latestRef = useRef(color);
  latestRef.current = color;
  useEffect(
    () => () => {
      const final = latestRef.current;
      if (final && final !== initialRef.current) void usePreferencesStore.getState().addRecentColor(final);
    },
    []
  );
}
