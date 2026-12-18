import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useProjectStore } from '../../stores/projectStore';
import { usePreferencesStore } from '../../stores/preferencesStore';
import { useColorPopoverStore, COLOR_POPOVER_TRIGGER_ATTR } from '../../stores/colorPopoverStore';
import { ColorPicker } from '../common/ColorPicker';
import { NumberInput } from '../common/NumberInput';
import { setAllSlidesBackground, setSlideBackground } from '../../services/slideActions';
import { removeBorder, setBorder } from '../../services/elementActions';
import { getSlideBackground } from '../../utils/slideBackground';
import { DEFAULT_BORDER, MAX_BORDER_WIDTH, MIN_BORDER_WIDTH } from '../../utils/photoBorder';

const VIEWPORT_MARGIN = 8;

/**
 * Renders the editor's single colour popover (see colorPopoverStore) for
 * whichever target is open: a slide's background or a photo's border.
 */
export function ColorPopoverHost() {
  const target = useColorPopoverStore((s) => s.target);
  const close = useColorPopoverStore((s) => s.close);

  // Belongs to this editor: leaving the project closes it.
  useEffect(() => close, [close]);

  if (!target) return null;
  // Keyed per target so switching targets counts as close + reopen.
  return target.kind === 'slideBackground' ? (
    <SlideBackgroundPopover key={`slide:${target.slideIndex}`} slideIndex={target.slideIndex} />
  ) : (
    <BorderPopover key={`border:${target.elementId}`} elementId={target.elementId} />
  );
}

/**
 * When the popover closes, add the colour it was left on to the recent list
 * — once, and only if it changed. Recording every pick made the list fill up
 * with colours passed through while searching.
 */
function useRecordColorOnClose(color: string | undefined) {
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

function SlideBackgroundPopover({ slideIndex }: { slideIndex: number }) {
  const slides = useProjectStore((s) => s.project?.slides);
  const close = useColorPopoverStore((s) => s.close);
  const slide = slides?.[slideIndex];
  useRecordColorOnClose(slide ? getSlideBackground(slide) : undefined);

  useEffect(() => {
    if (!slide) close();
  }, [slide, close]);
  if (!slides || !slide) return null;

  const color = getSlideBackground(slide);
  const isUniform = slides.every((s) => getSlideBackground(s) === color);

  return (
    <PopoverShell title={`Slide ${slideIndex + 1} Background`}>
      <ColorPicker value={color} onChange={(hex, phase) => setSlideBackground(slideIndex, hex, phase)} />
      {slides.length > 1 && (
        <button
          onClick={() => setAllSlidesBackground(color)}
          disabled={isUniform}
          className="w-full mt-3 px-2.5 py-1.5 text-xs rounded-md border border-theme-border bg-theme-bg-tertiary text-theme-text hover:border-theme-border-hover disabled:opacity-50 disabled:cursor-default transition-colors"
          title="Use this background on every slide"
        >
          {isUniform ? 'All slides use this colour' : 'Apply to All Slides'}
        </button>
      )}
    </PopoverShell>
  );
}

function BorderPopover({ elementId }: { elementId: string }) {
  const element = useProjectStore((s) => s.project?.elements.find((e) => e.id === elementId));
  const close = useColorPopoverStore((s) => s.close);
  useRecordColorOnClose(element?.border?.color);

  useEffect(() => {
    if (!element) close();
  }, [element, close]);
  if (!element) return null;

  const border = element.border ?? DEFAULT_BORDER;

  return (
    <PopoverShell title="Border">
      <div className="flex items-center justify-between mb-3">
        <span className="text-xs text-theme-text-secondary">Width</span>
        <NumberInput
          value={border.width}
          onChange={(width) => setBorder(elementId, { width })}
          onScrub={(width) => setBorder(elementId, { width }, 'live')}
          min={MIN_BORDER_WIDTH}
          max={MAX_BORDER_WIDTH}
          step={1}
          scrubRate={0.5}
          suffix="px"
          className="w-20"
          title="Border width (drag to adjust, Shift = fine)"
        />
      </div>
      <ColorPicker value={border.color} onChange={(color, phase) => setBorder(elementId, { color }, phase)} />
      {element.border && (
        <button
          onClick={() => {
            removeBorder(elementId);
            close();
          }}
          className="w-full mt-3 px-2.5 py-1.5 text-xs rounded-md text-red-500 hover:bg-red-500/10 transition-colors"
        >
          Remove Border
        </button>
      )}
    </PopoverShell>
  );
}

/** Fixed-position panel at the store's anchor, kept on screen; closes on Esc or an outside click. */
function PopoverShell({ title, children }: { title: string; children: ReactNode }) {
  const anchor = useColorPopoverStore((s) => s.anchor);
  const close = useColorPopoverStore((s) => s.close);
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const left = Math.max(VIEWPORT_MARGIN, Math.min(anchor.x, window.innerWidth - rect.width - VIEWPORT_MARGIN));
    const top = Math.max(VIEWPORT_MARGIN, Math.min(anchor.y, window.innerHeight - rect.height - VIEWPORT_MARGIN));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }, [anchor.x, anchor.y]);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      const node = e.target as HTMLElement | null;
      if (ref.current?.contains(node)) return;
      if (node?.closest(`[${COLOR_POPOVER_TRIGGER_ATTR}]`)) return;
      close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [close]);

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={title}
      className="fixed z-50 w-60 p-3 bg-theme-bg-secondary border border-theme-border rounded-lg shadow-xl"
      style={{ left: anchor.x, top: anchor.y }}
    >
      <div className="text-xs font-medium text-theme-text mb-2.5">{title}</div>
      {children}
    </div>
  );
}
