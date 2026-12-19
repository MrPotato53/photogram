import { useState, useRef, useCallback, useEffect, type ReactNode } from 'react';
import clsx from 'clsx';
import { usePanelStore, type PanelId } from '../../stores/panelStore';
import { useMediaStore } from '../../stores/mediaStore';
import { keepPanelReachable } from '../../utils/viewMemory';

// A restored panel keeps at least this much on screen to grab it by.
const PANEL_GRAB_MARGIN = 80;

interface FloatingPanelProps {
  title: string;
  panelId: PanelId;
  children: ReactNode;
  defaultPosition: { x: number; y: number };
  minWidth?: number;
  minHeight?: number;
  onDock?: () => void;
}

export function FloatingPanel({
  title,
  panelId,
  children,
  defaultPosition,
  minWidth = 200,
  minHeight = 150,
  onDock,
}: FloatingPanelProps) {
  const panelWidth = usePanelStore((s) => s.panels[panelId].width);
  const panelHeight = usePanelStore((s) => s.panels[panelId].height);
  const setPanelSize = usePanelStore((s) => s.setPanelSize);
  const setPanelPosition = usePanelStore((s) => s.setPanelPosition);
  const closePanel = usePanelStore((s) => s.closePanel);
  const draggingMediaId = useMediaStore((s) => s.draggingMediaId);

  // Allow drop events to bubble up to EditorLayout when media is being dragged
  const handleDragOver = (e: React.DragEvent) => {
    if (draggingMediaId || e.dataTransfer.types.includes('application/photogram-media')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  // Opens where it was last left (remembered app-wide), else its default.
  const [position, setPosition] = useState(() =>
    keepPanelReachable(
      usePanelStore.getState().panels[panelId].position ?? defaultPosition,
      { width: window.innerWidth, height: window.innerHeight },
      PANEL_GRAB_MARGIN
    )
  );
  const [isDragging, setIsDragging] = useState(false);
  const [isResizing, setIsResizing] = useState(false);

  // Remember the spot once a move or resize ends (not on every frame).
  useEffect(() => {
    if (isDragging || isResizing) return;
    setPanelPosition(panelId, position);
  }, [isDragging, isResizing, position, panelId, setPanelPosition]);
  const [resizeDirection, setResizeDirection] = useState<string | null>(null);

  // Local size state for smooth resize (avoids store updates on every frame)
  const [localSize, setLocalSize] = useState<{ width: number; height: number } | null>(null);

  const panelRef = useRef<HTMLDivElement>(null);
  const dragStartRef = useRef({ x: 0, y: 0, posX: 0, posY: 0 });
  const resizeStartRef = useRef({ x: 0, y: 0, width: 0, height: 0, posX: 0, posY: 0 });

  // Ref to track pending store commit (for cancellation)
  const commitTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Ref to track the pending size to commit
  const pendingSizeRef = useRef<{ width: number; height: number } | null>(null);

  // Dragging handlers
  const handleDragStart = useCallback(
    (e: React.MouseEvent) => {
      if ((e.target as HTMLElement).closest('.panel-controls')) return;
      e.preventDefault();
      setIsDragging(true);
      dragStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        posX: position.x,
        posY: position.y,
      };
    },
    [position]
  );

  const handleDrag = useCallback(
    (e: MouseEvent) => {
      if (!isDragging) return;
      const dx = e.clientX - dragStartRef.current.x;
      const dy = e.clientY - dragStartRef.current.y;
      setPosition({
        x: Math.max(0, dragStartRef.current.posX + dx),
        y: Math.max(0, dragStartRef.current.posY + dy),
      });
    },
    [isDragging]
  );

  const handleDragEnd = useCallback(() => {
    setIsDragging(false);
  }, []);

  // Resize handlers
  const handleResizeStart = useCallback(
    (e: React.MouseEvent, direction: string) => {
      e.preventDefault();
      e.stopPropagation();

      // Cancel any pending store commit from previous resize
      if (commitTimeoutRef.current) {
        clearTimeout(commitTimeoutRef.current);
        commitTimeoutRef.current = null;
      }

      // Set global cursor so it persists even when mouse leaves the handle
      const cursorMap: Record<string, string> = {
        e: 'ew-resize', w: 'ew-resize', s: 'ns-resize', n: 'ns-resize',
        se: 'nwse-resize', nw: 'nwse-resize', sw: 'nesw-resize', ne: 'nesw-resize',
      };
      document.body.style.cursor = cursorMap[direction] || 'default';

      setIsResizing(true);
      setResizeDirection(direction);

      // Use pending size, local size, or panel state as starting point
      const currentWidth = pendingSizeRef.current?.width ?? localSize?.width ?? panelWidth;
      const currentHeight = pendingSizeRef.current?.height ?? localSize?.height ?? panelHeight;

      // If there was a pending size, apply it to local state immediately
      if (pendingSizeRef.current) {
        setLocalSize(pendingSizeRef.current);
        pendingSizeRef.current = null;
      }

      resizeStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        width: currentWidth,
        height: currentHeight,
        posX: position.x,
        posY: position.y,
      };
    },
    [panelWidth, panelHeight, localSize, position]
  );

  const handleResize = useCallback(
    (e: MouseEvent) => {
      if (!isResizing || !resizeDirection) return;

      const start = resizeStartRef.current;
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;

      let newWidth = start.width;
      let newHeight = start.height;
      let newPosX = start.posX;
      let newPosY = start.posY;

      if (resizeDirection.includes('e')) {
        newWidth = Math.max(minWidth, start.width + dx);
      }
      if (resizeDirection.includes('w')) {
        const candidateWidth = start.width - dx;
        newWidth = Math.max(minWidth, candidateWidth);
        // Move position so the right edge stays fixed
        newPosX = start.posX + (start.width - newWidth);
      }
      if (resizeDirection.includes('s')) {
        newHeight = Math.max(minHeight, start.height + dy);
      }
      if (resizeDirection.includes('n')) {
        const candidateHeight = start.height - dy;
        newHeight = Math.max(minHeight, candidateHeight);
        // Move position so the bottom edge stays fixed
        newPosY = start.posY + (start.height - newHeight);
      }

      setLocalSize({ width: newWidth, height: newHeight });
      setPosition({ x: Math.max(0, newPosX), y: Math.max(0, newPosY) });
    },
    [isResizing, resizeDirection, minWidth, minHeight]
  );

  const handleResizeEnd = useCallback(() => {
    document.body.style.cursor = '';
    if (localSize) {
      // Store the size to commit and schedule a debounced commit
      pendingSizeRef.current = localSize;

      // Cancel any existing pending commit
      if (commitTimeoutRef.current) {
        clearTimeout(commitTimeoutRef.current);
      }

      // Debounce the store commit - if another resize starts within 150ms, this will be cancelled
      commitTimeoutRef.current = setTimeout(() => {
        if (pendingSizeRef.current) {
          setPanelSize(panelId, pendingSizeRef.current);
          pendingSizeRef.current = null;
          // Clear local size so display uses store value
          setLocalSize(null);
        }
        commitTimeoutRef.current = null;
      }, 150);
    }
    setIsResizing(false);
    setResizeDirection(null);
    // Keep localSize so it's used for display until store commits
  }, [localSize, panelId, setPanelSize]);

  // Attach global listeners ONLY when actively dragging or resizing
  useEffect(() => {
    // Only attach listeners when needed
    if (!isDragging && !isResizing) return;

    const handleMouseMove = (e: MouseEvent) => {
      if (isDragging) handleDrag(e);
      if (isResizing) handleResize(e);
    };

    const handleMouseUp = () => {
      if (isDragging) handleDragEnd();
      if (isResizing) handleResizeEnd();
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging, isResizing, handleDrag, handleResize, handleDragEnd, handleResizeEnd]);

  // Cleanup timeout on unmount
  useEffect(() => {
    return () => {
      if (commitTimeoutRef.current) {
        clearTimeout(commitTimeoutRef.current);
      }
    };
  }, []);

  // Calculate display size: prefer local (during resize), then pending (after resize, before commit), then store
  const displayWidth = localSize?.width ?? pendingSizeRef.current?.width ?? panelWidth;
  const displayHeight = localSize?.height ?? pendingSizeRef.current?.height ?? panelHeight;

  return (
    <div
      ref={panelRef}
      className={clsx(
        'absolute bg-theme-bg-secondary border border-theme-border rounded-lg shadow-xl overflow-hidden',
        'flex flex-col',
        (isDragging || isResizing) && 'select-none'
      )}
      style={{
        left: position.x,
        top: position.y,
        width: displayWidth,
        height: displayHeight,
        zIndex: 100,
      }}
      onDragOver={handleDragOver}
    >
      {/* Header */}
      <div
        className="flex items-center justify-between px-3 py-2 bg-theme-bg-tertiary cursor-move border-b border-theme-border"
        onMouseDown={handleDragStart}
      >
        <span className="text-sm font-medium text-theme-text">{title}</span>
        <div className="flex items-center gap-1 panel-controls">
          {onDock && (
            <button
              className="p-0.5 text-theme-text-muted hover:text-theme-text hover:bg-theme-bg rounded transition-colors"
              onClick={onDock}
              title="Dock to sidebar"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                  d="M11 16l-4-4m0 0l4-4m-4 4h14m-5 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h7a3 3 0 013 3v1" />
              </svg>
            </button>
          )}
          <button
            className="p-0.5 text-theme-text-muted hover:text-theme-text hover:bg-theme-bg rounded transition-colors"
            onClick={() => closePanel(panelId)}
            aria-label="Close panel"
            title="Close panel"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-auto">{children}</div>

      {/* Resize handles — edges */}
      <div className="absolute right-0 top-0 w-2 h-full cursor-ew-resize" onMouseDown={(e) => handleResizeStart(e, 'e')} />
      <div className="absolute left-0 top-0 w-2 h-full cursor-ew-resize" onMouseDown={(e) => handleResizeStart(e, 'w')} />
      <div className="absolute left-0 bottom-0 w-full h-2 cursor-ns-resize" onMouseDown={(e) => handleResizeStart(e, 's')} />
      <div className="absolute left-0 top-0 w-full h-2 cursor-ns-resize" onMouseDown={(e) => handleResizeStart(e, 'n')} />
      {/* Resize handles — corners (overlap edges, higher z) */}
      <div className="absolute right-0 bottom-0 w-3 h-3 cursor-nwse-resize z-10" onMouseDown={(e) => handleResizeStart(e, 'se')} />
      <div className="absolute left-0 top-0 w-3 h-3 cursor-nwse-resize z-10" onMouseDown={(e) => handleResizeStart(e, 'nw')} />
      <div className="absolute right-0 top-0 w-3 h-3 cursor-nesw-resize z-10" onMouseDown={(e) => handleResizeStart(e, 'ne')} />
      <div className="absolute left-0 bottom-0 w-3 h-3 cursor-nesw-resize z-10" onMouseDown={(e) => handleResizeStart(e, 'sw')} />
    </div>
  );
}
