import { useEffect, useLayoutEffect, useState, useCallback, useRef } from 'react';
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
import { PreviewModal } from './PreviewModal';
import { TemplatePickerModal } from './TemplatePickerModal';
import { KeyboardShortcutsModal } from '../KeyboardShortcutsModal';
import { ColorPopoverHost } from './ColorPopoverHost';
import type { Template } from '../../types';
import type { ExportOptions } from '../../services/tauri';
import { openProject, leaveProject } from '../../services/projectLifecycle';
import { noteProjectChanged } from '../../services/projectThumbnail';
import { startExport } from '../../services/exportRunner';
import { undoEditor, redoEditor } from '../../hooks/useEditorHistory';
import { useUndoScope } from '../../hooks/undo/useUndoScope';
import { useEditorShortcuts } from '../../hooks/useEditorShortcuts';
import { useSlideThumbnailPreload } from '../../hooks/useSlideThumbnailPreload';
import { useShortcutsStore } from '../../stores/shortcutsStore';

interface EditorLayoutProps {
  projectId: string;
}

const EDITOR_UNDO_SCOPE = { undo: undoEditor, redo: redoEditor };

export function EditorLayout({ projectId }: EditorLayoutProps) {
  // The editor's undo scope: project history, or the crop-local stack while
  // crop mode is open (useEditorHistory decides). Modals stack over it.
  useUndoScope(EDITOR_UNDO_SCOPE);

  const project = useProjectStore((s) => s.project);
  const isLoading = useProjectStore((s) => s.isLoading);
  const error = useProjectStore((s) => s.error);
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
  const renderSlideThumbnailRef = useRef<((slideIndex: number) => string | null) | null>(null);
  const renderSlideForPreviewRef = useRef<((slideIndex: number, targetWidth: number) => string | null) | null>(null);
  const canvasContainerRef = useRef<HTMLDivElement>(null);
  // Stable wrappers over the refs. Both modals list these as effect deps, so
  // a fresh inline arrow per EditorLayout render (any project change, e.g. a
  // background thumbnails-ready merge) re-rendered every export thumbnail and
  // reset the preview carousel to slide 1.
  const renderSlideThumbnail = useCallback(
    (slideIndex: number) => renderSlideThumbnailRef.current?.(slideIndex) ?? null,
    []
  );
  const renderSlideForPreview = useCallback(
    (slideIndex: number, targetWidth: number) =>
      renderSlideForPreviewRef.current?.(slideIndex, targetWidth) ?? null,
    []
  );

  // Layout effect so a project parked in memory is restored BEFORE the first
  // paint — no "Loading project…" flash when switching back to it. The
  // cleanup parks the outgoing project (and flushes its pending save and
  // thumbnail) rather than discarding it.
  useLayoutEffect(() => {
    void openProject(projectId);
    return () => leaveProject(projectId);
  }, [projectId]);

  // Keep the home-screen thumbnail following edits. The service debounces
  // and renders from data, so this is cheap to call on every change.
  useEffect(() => {
    return useProjectStore.subscribe((state, prev) => {
      const next = state.project;
      // Edits only: opening/restoring (prev was another project or none) is
      // handled by primeProjectThumbnail and must not trigger a re-render.
      if (next && next !== prev.project && next.id === projectId && prev.project?.id === projectId) {
        noteProjectChanged(next);
      }
    });
  }, [projectId]);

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

  // Decode slide-thumbnail images ahead of time so opening the slides panel
  // is instant instead of a visible load.
  useSlideThumbnailPreload();

  // Export runs outside the editor (services/exportRunner) from a snapshot
  // of the project as it is now, so it keeps going if the user leaves this
  // project. Progress shows in the app-wide task tray.
  const handleExport = useCallback(async (slideIndices: number[], options: ExportOptions) => {
    const current = useProjectStore.getState().project;
    if (!current) return;
    startExport(current, slideIndices, options);
  }, []);

  if (error) {
    return (
      <div className="h-full flex items-center justify-center bg-theme-bg">
        <div className="text-theme-danger">Failed to load project: {error}</div>
      </div>
    );
  }

  // Also covers the first render after a tab switch, when the store still
  // holds the project being left — never mount the editor on the wrong one.
  if (isLoading || !project || project.id !== projectId) {
    return (
      <div className="h-full flex items-center justify-center bg-theme-bg">
        <div className="text-theme-text-muted">Loading project…</div>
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
        <div className="flex-shrink-0 flex items-center justify-center gap-4 py-1.5 bg-theme-bg-secondary border-t border-theme-border">
          <span className="text-theme-text-secondary text-xs">
            {project.aspectRatio.name}
          </span>
          <span className="text-theme-text-muted">•</span>
          <span className="text-theme-text-secondary text-xs">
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
        renderSlideForPreview={renderSlideForPreview}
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
          renderSlideThumbnail={renderSlideThumbnail}
        />
      )}

      {/* Template picker (global — Cmd+Shift+T or "Add with template" buttons) */}
      <TemplatePickerModal
        isOpen={isTemplatePickerOpen}
        onClose={() => setTemplatePickerOpen(false)}
        onSelect={handleSelectTemplate}
        aspectRatio={project.aspectRatio}
      />

      {/* Slide background / photo border colour popover */}
      <ColorPopoverHost />

      {/* Keyboard shortcuts (Cmd+/ or menu) */}
      <KeyboardShortcutsModal
        isOpen={isShortcutsModalOpen}
        onClose={() => setIsShortcutsModalOpen(false)}
      />
    </div>
  );
}
