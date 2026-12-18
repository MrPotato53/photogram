/** Canvas zoom range. Shared with the saved-view check so a stored zoom never exceeds it. */
export const CANVAS_ZOOM_LIMITS = { min: 0.25, max: 4 } as const;

/** Media pool thumbnail zoom range. */
export const MEDIA_POOL_ZOOM_LIMITS = { min: 0.5, max: 5 } as const;
