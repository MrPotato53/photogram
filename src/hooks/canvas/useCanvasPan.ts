import { useEffect, type RefObject } from 'react';

// Canvas panning. Two triggers:
//   - Middle mouse button (hold + drag)
//   - Space held + left-click drag (Figma-style; hand cursor while Space
//     is held so the affordance is visible before the user clicks)
// Releases or window blur cancels. Space is suppressed while typing in
// inputs so it doesn't hijack the space bar.
export function useCanvasPan(scrollContainerRef: RefObject<HTMLDivElement>): void {
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    let panning = false;
    let spaceHeld = false;
    let startClientX = 0;
    let startClientY = 0;
    let startScrollLeft = 0;
    let startScrollTop = 0;
    const prevCursor = container.style.cursor;

    const setHandCursor = () => {
      container.style.cursor = panning ? 'grabbing' : 'grab';
    };
    const resetCursor = () => {
      container.style.cursor = prevCursor;
    };

    const onMouseDown = (e: MouseEvent) => {
      // Middle button always pans. Left button only pans when Space is held.
      if (e.button !== 1 && !(e.button === 0 && spaceHeld)) return;
      e.preventDefault();
      // Space+left: stop propagation so Konva doesn't start an element drag
      // or deselect on click.
      if (e.button === 0) e.stopPropagation();
      panning = true;
      startClientX = e.clientX;
      startClientY = e.clientY;
      startScrollLeft = container.scrollLeft;
      startScrollTop = container.scrollTop;
      container.style.cursor = 'grabbing';
    };

    const onMouseMove = (e: MouseEvent) => {
      if (!panning) return;
      const dx = e.clientX - startClientX;
      const dy = e.clientY - startClientY;
      container.scrollLeft = startScrollLeft - dx;
      container.scrollTop = startScrollTop - dy;
    };

    const endPan = () => {
      if (!panning) return;
      panning = false;
      if (spaceHeld) setHandCursor();
      else resetCursor();
    };

    const onMouseUp = () => {
      // End on any button release; we started the drag, so we finish it.
      endPan();
    };

    // Block the middle-click auto-scroll icon that some browsers show.
    const onAuxClick = (e: MouseEvent) => {
      if (e.button === 1) e.preventDefault();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      // Don't swallow Space while typing.
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      // Ignore autorepeat — only care about the first press.
      if (spaceHeld) {
        e.preventDefault();
        return;
      }
      spaceHeld = true;
      e.preventDefault();
      if (!panning) setHandCursor();
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      spaceHeld = false;
      if (!panning) resetCursor();
    };

    // Capture-phase so the Space+drag intercept beats Konva's mousedown
    // handler on the inner Stage (otherwise the click would start an
    // element drag or deselect before we see it).
    container.addEventListener('mousedown', onMouseDown, { capture: true });
    container.addEventListener('auxclick', onAuxClick);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('blur', endPan);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);

    return () => {
      container.removeEventListener('mousedown', onMouseDown, true);
      container.removeEventListener('auxclick', onAuxClick);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('blur', endPan);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      container.style.cursor = prevCursor;
    };
  }, []);
}
