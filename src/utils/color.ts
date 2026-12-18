/**
 * Colour helpers for the colour picker. Colours are stored everywhere as
 * lowercase 6-digit hex ("#1a2b3c") so equality checks and dedupe are exact.
 */

export interface Hsv {
  /** 0–360 */
  h: number;
  /** 0–1 */
  s: number;
  /** 0–1 */
  v: number;
}

export const MAX_RECENT_COLORS = 5;
export const MAX_SAVED_COLORS = 24;

const HEX_RE = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** Canonical "#rrggbb", or null when `input` isn't a hex colour. */
export function normalizeHex(input: string): string | null {
  const match = HEX_RE.exec(input.trim());
  if (!match) return null;
  const digits = match[1].toLowerCase();
  const full = digits.length === 3 ? digits.split('').map((c) => c + c).join('') : digits;
  return `#${full}`;
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

export function hexToHsv(hex: string): Hsv {
  const norm = normalizeHex(hex) ?? '#000000';
  const r = parseInt(norm.slice(1, 3), 16) / 255;
  const g = parseInt(norm.slice(3, 5), 16) / 255;
  const b = parseInt(norm.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  let h = 0;
  if (delta > 0) {
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h, s: max === 0 ? 0 : delta / max, v: max };
}

export function hsvToHex({ h, s, v }: Hsv): string {
  const sat = clamp01(s);
  const val = clamp01(v);
  const hue = ((h % 360) + 360) % 360;
  const c = val * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = val - c;
  const [r, g, b] =
    hue < 60 ? [c, x, 0] : hue < 120 ? [x, c, 0] : hue < 180 ? [0, c, x] : hue < 240 ? [0, x, c] : hue < 300 ? [x, 0, c] : [c, 0, x];
  const toHex = (n: number) => Math.round((n + m) * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/** `color` moved to the front of `list`, deduped, capped at `limit`. */
export function withRecentColor(list: readonly string[], color: string, limit = MAX_RECENT_COLORS): string[] {
  const norm = normalizeHex(color);
  if (!norm) return [...list];
  return [norm, ...list.filter((c) => c !== norm)].slice(0, limit);
}

/** Valid, deduped hex colours from untrusted persisted data. */
export function sanitizeColorList(list: unknown, limit: number): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const item of list) {
    const norm = typeof item === 'string' ? normalizeHex(item) : null;
    if (norm && !out.includes(norm)) out.push(norm);
    if (out.length >= limit) break;
  }
  return out;
}
