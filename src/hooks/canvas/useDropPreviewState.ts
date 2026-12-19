import { useEffect, useState } from 'react';
import type { Bounds } from '../../utils/coordinates';
import type { useCanvasMediaDrop } from './useCanvasMediaDrop';

type MediaDrop = ReturnType<typeof useCanvasMediaDrop>;

interface DropPreviewStateOptions {
  fillPreviewListenerRef: MediaDrop['fillPreviewListenerRef'];
  replacePreviewListenerRef: MediaDrop['replacePreviewListenerRef'];
}

/**
 * Highlight state for the F (fill), R (replace) and S (swap) drop targets,
 * shared by media-pool drops (via the listener refs) and element drags.
 */
export function useDropPreviewState({ fillPreviewListenerRef, replacePreviewListenerRef }: DropPreviewStateOptions) {
  // Fill preview state for F-key fill mode
  const [fillPreview, setFillPreviewState] = useState<Bounds | null>(null);
  // Replace preview state (R-key replace mode — highlights the target element)
  const [replacePreview, setReplacePreviewState] = useState<Bounds | null>(null);
  // Swap preview: the other photo whose image will trade places with the
  // dragged one (S held during a canvas element drag).
  const [swapPreview, setSwapPreviewState] = useState<Bounds | null>(null);
  // Register listeners so hooks can push preview updates without going through zustand
  useEffect(() => {
    fillPreviewListenerRef.current = setFillPreviewState;
    return () => { fillPreviewListenerRef.current = null; };
  }, [fillPreviewListenerRef]);
  useEffect(() => {
    replacePreviewListenerRef.current = setReplacePreviewState;
    return () => { replacePreviewListenerRef.current = null; };
  }, [replacePreviewListenerRef]);

  return {
    fillPreview,
    setFillPreviewState,
    replacePreview,
    setReplacePreviewState,
    swapPreview,
    setSwapPreviewState,
  };
}
