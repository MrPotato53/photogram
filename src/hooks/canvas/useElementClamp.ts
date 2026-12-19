import { useCallback } from 'react';
import type { Element } from '../../types';
import { useProjectStore } from '../../stores/projectStore';
import { getRotatedBounds } from '../../utils/coordinates';

interface ElementClampOptions {
  elementMap: Map<string, Element>;
  totalDesignWidth: number;
  designHeight: number;
  updateElement: (elementId: string, updates: Partial<Element>) => Promise<void>;
  updateElementLocal: (elementId: string, updates: Partial<Element>) => void;
}

/**
 * Keeps elements recoverable: every drag and nudge lands with at least a
 * sliver of the element's visible box on the canvas.
 */
export function useElementClamp({
  elementMap,
  totalDesignWidth,
  designHeight,
  updateElement,
  updateElementLocal,
}: ElementClampOptions) {
  // Clamp element to visible bounds (can span across entire canvas).
  // Shared by drags and keyboard nudges.
  const clampToVisibleBounds = useCallback(
    (x: number, y: number, elementWidth: number, elementHeight: number, rotation = 0) => {
      const minVisible = 50;
      // Clamp the element's VISIBLE box, not the naive [x, x+w]×[y, y+h]
      // rect: elements rotate about their top-left anchor, so at 90° the
      // footprint sits entirely to the LEFT of the anchor and a naive clamp
      // stops the drag up to a full dimension early. At 0° the offsets are
      // (0, 0, w, h) and this reduces exactly to the original clamp.
      const b = getRotatedBounds(0, 0, elementWidth, elementHeight, rotation);
      const clampedX = Math.max(
        minVisible - (b.x + b.width),
        Math.min(x, totalDesignWidth - minVisible - b.x)
      );
      const clampedY = Math.max(
        minVisible - (b.y + b.height),
        Math.min(y, designHeight - minVisible - b.y)
      );
      return { x: clampedX, y: clampedY };
    },
    [totalDesignWidth, designHeight]
  );

  // Keyboard nudges go through the same visibility clamp as drags —
  // without it, arrow keys can push an element fully off-canvas where
  // only Tab-cycling or the layers panel can recover it.
  const clampPositionUpdates = useCallback(
    (elementId: string, updates: Partial<Element>): Partial<Element> => {
      if (updates.x === undefined && updates.y === undefined) return updates;
      const el = elementMap.get(elementId);
      if (!el) return updates;
      const clamped = clampToVisibleBounds(
        updates.x ?? el.x,
        updates.y ?? el.y,
        el.width,
        el.height,
        el.rotation
      );
      return { ...updates, x: clamped.x, y: clamped.y };
    },
    [elementMap, clampToVisibleBounds]
  );
  const updateElementClamped = useCallback(
    (elementId: string, updates: Partial<Element>) => {
      updateElement(elementId, clampPositionUpdates(elementId, updates));
    },
    [clampPositionUpdates, updateElement]
  );
  // Live (no-history) half of a coalesced nudge burst; the keyboard hook
  // commits the final position through updateElementClamped.
  const updateElementLocalClamped = useCallback(
    (elementId: string, updates: Partial<Element>) => {
      updateElementLocal(elementId, clampPositionUpdates(elementId, updates));
    },
    [clampPositionUpdates, updateElementLocal]
  );
  // Store state, not this render's: nudges read their start position and
  // the clamped landing spot of each local step through this.
  const getLiveElement = useCallback(
    (elementId: string) => useProjectStore.getState().project?.elements.find((el) => el.id === elementId),
    []
  );

  return { clampToVisibleBounds, updateElementClamped, updateElementLocalClamped, getLiveElement };
}
