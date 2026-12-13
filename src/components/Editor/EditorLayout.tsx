import { useEffect, useState, useCallback, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import { useProjectStore } from '../../stores/projectStore';
import { useSlideStore } from '../../stores/slideStore';
import { useMediaStore } from '../../stores/mediaStore';
import { usePanelStore } from '../../stores/panelStore';
import { EditorToolbar } from './EditorToolbar';
import { EditBar } from './EditBar';
import { CanvasArea } from './CanvasArea';
import { FloatingPanel } from './FloatingPanel';
import { DockedMediaPanel } from './DockedMediaPanel';
import { DockedLayersPanel } from './DockedLayersPanel';
import { MediaPoolPanel } from './panels/MediaPoolPanel';
import { LayersPanel } from './panels/LayersPanel';
import { TemplatesPanel } from './panels/TemplatesPanel';
import { SlidesPanel } from './panels/SlidesPanel';
import { DragPreview } from './DragPreview';
import { ExportModal } from './ExportModal';
import { ExportProgressToast } from './ExportProgressToast';
import { PreviewModal } from './PreviewModal';
import { TemplatePickerModal } from './TemplatePickerModal';
import { KeyboardShortcutsModal } from '../KeyboardShortcutsModal';
import type { Template } from '../../types';
import { exportSlides, showInFolder, type ExportOptions } from '../../services/tauri';
import { flushPersistProject } from '../../services/projectPersistence';
import { useEditorShortcuts } from '../../hooks/useEditorShortcuts';
import { useThumbnailSync } from '../../hooks/useThumbnailSync';
import { useSlideThumbnailPreload } from '../../hooks/useSlideThumbnailPreload';
import { useShortcutsStore } from '../../stores/shortcutsStore';

interface EditorLayoutProps {
  projectId: string;
}

export function EditorLayout({ projectId }: EditorLayoutProps) {
  const project = useProjectStore((s) => s.project);
  const isLoading = useProjectStore((s) => s.isLoading);
  const error = useProjectStore((s) => s.error);
  const loadProject = useProjectStore((s) => s.loadProject);
  const currentSlideIndex = useSlideStore((s) => s.currentSlideIndex);
  const draggingMediaId = useMediaStore((s) => s.draggingMediaId);
  // Granular selectors — only re-render when the specific value changes,
  // not when unrelated panel fields (like width) change.
  const mediaPoolOpen = usePanelStore((s) => s.panels.mediaPool.isOpen);
  const layersOpen = usePanelStore((s) => s.panels.layers.isOpen);
  const templatesOpen = usePanelStore((s) => s.panels.templates.isOpen);
  const slidesOpen = usePanelStore((s) => s.panels.slides.isOpen);
  const mediaPoolDocked = usePanelStore((s) => s.mediaPoolDocked);
  const layersDocked = usePanelStore((s) => s.layersDocked);

  // Template picker — modal lives here (not in SlidesPanel) so the
  // Cmd+Shift+T shortcut works even when the slides panel is collapsed.
  const isTemplatePickerOpen = usePanelStore((s) => s.templatePickerOpen);
  const setTemplatePickerOpen = usePanelStore((s) => s.setTemplatePickerOpen);
  const addSlideWithTemplate = useSlideStore((s) => s.addSlideWithTemplate);
  const handleSelectTemplate = useCallback((template: Template) => {
    addSlideWithTemplate(template);
    setTemplatePickerOpen(false);
  }, [addSlideWithTemplate, setTemplatePickerOpen]);

  // Export & Preview functionality
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [isPreviewModalOpen, setIsPreviewModalOpen] = useState(false);
  const closePreview = useCallback(() => setIsPreviewModalOpen(false), []);
  const renderSlideForExportRef = useRef<((slideIndex: number, pixelRatio: number, format: 'png' | 'jpeg', quality: number) => string | null) | null>(null);
  const renderSlideThumbnailRef = useRef<((slideIndex: number) => string | null) | null>(null);
  const renderSlideForPreviewRef = useRef<((slideIndex: number, targetWidth: number) => string | null) | null>(null);
  const canvasContainerRef = useRef<HTMLDivElement>(null);

  // Persistent export progress (visible after modal closes, Lightroom-style).
  // phase 'rendering' = JS toDataURL per slide; 'saving' = backend write.
  const [exportProgress, setExportProgress] = useState<{
    current: number;
    total: number;
    phase: 'rendering' | 'saving' | 'done' | 'error';
    errorMessage?: string;
  } | null>(null);

  useEffect(() => {
    // Flush any pending debounced write BEFORE switching projects — the
    // store still holds the outgoing project here, so its last edits are
    // persisted rather than dropped (or worse, written after the new
    // project loads).
    flushPersistProject();
    loadProject(projectId);
  }, [projectId, loadProject]);

  // Listen for thumbnails-ready events from the Rust backend. The payload
  // carries the updated (mediaId, thumbnailPath) pairs; merge JUST those
  // into the in-memory project. Deliberately NOT refreshProject():
  //  - a full re-fetch would clobber unsaved in-memory edits (imports now
  //    emit repeatedly while the user may be editing), and
  //  - get_project's low-res backfill would see the import's fast
  //    first-pass thumbnails and queue duplicate quality regens, whose
  //    events would re-fetch again — a feedback loop.
  useEffect(() => {
    const unlisten = listen<{ mediaId: string; thumbnailPath: string }[]>(
      'thumbnails-ready',
      (event) => {
        const updates = event.payload;
        if (!Array.isArray(updates) || updates.length === 0) return;
        const current = useProjectStore.getState().project;
        if (!current) return;
        const pathById = new Map(updates.map((u) => [u.mediaId, u.thumbnailPath]));
        let changed = false;
        const mergedPool = current.mediaPool.map((m) => {
          const path = pathById.get(m.id);
          if (path !== undefined && path !== m.thumbnailPath) {
            changed = true;
            return { ...m, thumbnailPath: path };
          }
          return m;
        });
        if (changed) {
          // Silent: disk already has these paths (the backend wrote them
          // before emitting); this is sync, not a user edit.
          useProjectStore.getState().setProjectSilent({ ...current, mediaPool: mergedPool });
        }
      }
    );

    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // Change cursor during drag
  useEffect(() => {
    if (draggingMediaId) {
      document.body.style.cursor = 'grabbing';
    } else {
      document.body.style.cursor = '';
    }

    return () => {
      document.body.style.cursor = '';
    };
  }, [draggingMediaId]);

  const isShortcutsModalOpen = useShortcutsStore((s) => s.modalOpen);
  const setIsShortcutsModalOpen = useShortcutsStore((s) => s.setModalOpen);

  useEditorShortcuts({
    onPreview: useCallback(() => setIsPreviewModalOpen(true), []),
    onExport: useCallback(() => setIsExportModalOpen(true), []),
    onOpenShortcuts: useCallback(() => setIsShortcutsModalOpen(true), [setIsShortcutsModalOpen]),
  });

  // One owner for the backend's background thumbnail stream, for the whole
  // session — it must outlive the media pool panel, which the user can close
  // mid-import.
  useThumbnailSync();

  // Decode slide-thumbnail images ahead of time so opening the slides panel
  // is instant instead of a visible load.
  useSlideThumbnailPreload();

  // Export handler — runs after modal closes. Yields to the event loop between
  // each slide render so the UI stays responsive (toDataURL at high pixelRatio
  // can take 100-300ms per slide). Progress is reported via exportProgress
  // state so the toast can show n/total.
  const handleExport = useCallback(async (slideIndices: number[], options: ExportOptions) => {
    if (!renderSlideForExportRef.current) {
      console.error('Render function not available');
      return;
    }

    const total = slideIndices.length;
    setExportProgress({ current: 0, total, phase: 'rendering' });

    // Yield = wait for the next paint, THEN return on the macrotask queue.
    // The rAF lets the browser actually commit/paint pending DOM changes
    // (modal close, progress update). The setTimeout 0 after rAF ensures
    // we resume on a macrotask so we don't block the very paint we waited
    // for. Without the rAF, setTimeout 0 alone can run before any paint
    // and the UI appears frozen.
    const yieldToBrowser = () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => setTimeout(resolve, 0));
      });

    try {
      const slideImageData: string[] = [];
      for (let i = 0; i < slideIndices.length; i++) {
        // Yield BEFORE every render — including the first, so the modal-close
        // commit paints before we start the (synchronous, blocking)
        // toDataURL call. Without this, the modal appears frozen until
        // slide 1 finishes rendering.
        await yieldToBrowser();
        const imageData = renderSlideForExportRef.current(
          slideIndices[i],
          options.pixelRatio,
          options.format,
          options.quality
        );
        if (!imageData) {
          throw new Error(`Failed to render slide ${slideIndices[i] + 1}`);
        }
        slideImageData.push(imageData);
        setExportProgress({ current: i + 1, total, phase: 'rendering' });
      }

      setExportProgress({ current: total, total, phase: 'saving' });
      const filePaths = await exportSlides(options, slideImageData);

      setExportProgress({ current: total, total, phase: 'done' });
      if (filePaths.length > 0) {
        await showInFolder(filePaths[0]);
      }

      // Auto-dismiss the toast after a short delay so the user sees the
      // completed state, then it disappears on its own.
      setTimeout(() => {
        setExportProgress((prev) => (prev?.phase === 'done' ? null : prev));
      }, 2500);
    } catch (error) {
      console.error('Export failed:', error);
      setExportProgress({
        current: 0,
        total,
        phase: 'error',
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    }
  }, []);

  const dismissExportProgress = useCallback(() => setExportProgress(null), []);

  if (isLoading) {
    return (
      <div className="h-full flex items-center justify-center bg-theme-bg">
        <div className="text-theme-text-muted">Loading project...</div>
      </div>
    );
  }

  if (error || !project) {
    return (
      <div className="h-full flex items-center justify-center bg-theme-bg">
        <div className="text-red-500">Failed to load project: {error}</div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col bg-theme-bg-tertiary select-none">
      <EditorToolbar
        projectName={project.name}
        onPreviewClick={() => setIsPreviewModalOpen(true)}
        onExportClick={() => setIsExportModalOpen(true)}
      />
      <EditBar />

      <div className="flex-1 flex flex-col min-h-0">
        {/* Canvas row: optional docked panel + canvas area */}
        <div className="flex-1 flex min-h-0">
          {/* Docked media panel */}
          {mediaPoolOpen && mediaPoolDocked && (
            <DockedMediaPanel>
              <MediaPoolPanel />
            </DockedMediaPanel>
          )}

          {/* Canvas area - takes remaining space */}
          <div ref={canvasContainerRef} className="flex-1 relative overflow-hidden min-h-0">
            <CanvasArea
              aspectRatio={project.aspectRatio}
              onRenderSlideForExport={(fn) => { renderSlideForExportRef.current = fn; }}
              onRenderSlideThumbnail={(fn) => { renderSlideThumbnailRef.current = fn; }}
              onRenderSlideForPreview={(fn) => { renderSlideForPreviewRef.current = fn; }}
            />

            {/* Floating Panels */}
            {mediaPoolOpen && !mediaPoolDocked && (
              <FloatingPanel
                title="Media Pool"
                panelId="mediaPool"
                defaultPosition={{ x: 20, y: 20 }}
                minWidth={200}
                minHeight={150}
                onDock={() => usePanelStore.getState().setMediaPoolDocked(true)}
              >
                <MediaPoolPanel />
              </FloatingPanel>
            )}

            {layersOpen && !layersDocked && (
            <FloatingPanel
              title="Layers"
              panelId="layers"
              defaultPosition={{
                x: Math.max(20, (canvasContainerRef.current?.clientWidth ?? 0) - 270),
                y: 20,
              }}
              minWidth={180}
              minHeight={200}
              onDock={() => usePanelStore.getState().setLayersDocked(true)}
            >
              <LayersPanel />
            </FloatingPanel>
          )}

          {templatesOpen && (
            <FloatingPanel
              title="Templates"
              panelId="templates"
              defaultPosition={{ x: 20, y: 250 }}
              minWidth={200}
              minHeight={200}
            >
              <TemplatesPanel />
            </FloatingPanel>
          )}
          </div>

          {/* Docked layers panel (right side) */}
          {layersOpen && layersDocked && (
            <DockedLayersPanel>
              <LayersPanel />
            </DockedLayersPanel>
          )}
        </div>

        {/* Slides panel - fixed at bottom (shows collapsed strip or full panel) */}
        <div className="flex-shrink-0" style={slidesOpen ? { height: 120 } : undefined}>
          <SlidesPanel />
        </div>

        {/* Bottom info bar - below slides panel */}
        <div className="flex-shrink-0 flex items-center justify-center gap-4 py-1.5 bg-gray-800/50 border-t border-theme-border">
          <span className="text-white text-xs">
            {project.aspectRatio.name}
          </span>
          <span className="text-gray-500">•</span>
          <span className="text-white text-xs">
            Slide {currentSlideIndex + 1} of {project.slides.length}
          </span>
        </div>
      </div>

      {/* Drag preview that follows cursor */}
      <DragPreview />

      {/* Preview modal */}
      <PreviewModal
        isOpen={isPreviewModalOpen}
        onClose={closePreview}
        aspectRatio={project.aspectRatio}
        numSlides={project.slides.length}
        renderSlideForPreview={(slideIndex, targetWidth) => renderSlideForPreviewRef.current?.(slideIndex, targetWidth) ?? null}
      />

      {/* Export modal — gated on isOpen to avoid calling renderSlideThumbnail
          (which invokes stage.toDataURL per slide) on every parent re-render.
          Measured: unmounted-gating cuts ~1.7s from drag-start on large projects. */}
      {isExportModalOpen && (
        <ExportModal
          isOpen={isExportModalOpen}
          onClose={() => setIsExportModalOpen(false)}
          projectName={project.name}
          aspectRatio={project.aspectRatio}
          numSlides={project.slides.length}
          onExport={handleExport}
          renderSlideThumbnail={(slideIndex) => renderSlideThumbnailRef.current?.(slideIndex) ?? null}
        />
      )}

      <ExportProgressToast progress={exportProgress} onDismiss={dismissExportProgress} />

      {/* Template picker (global — Cmd+Shift+T or "Add with template" buttons) */}
      <TemplatePickerModal
        isOpen={isTemplatePickerOpen}
        onClose={() => setTemplatePickerOpen(false)}
        onSelect={handleSelectTemplate}
        aspectRatio={project.aspectRatio}
      />

      {/* Keyboard shortcuts (Cmd+/ or menu) */}
      <KeyboardShortcutsModal
        isOpen={isShortcutsModalOpen}
        onClose={() => setIsShortcutsModalOpen(false)}
      />
    </div>
  );
}
