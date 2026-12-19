import { useState, useRef, useEffect } from 'react';
import clsx from 'clsx';
import { useProjectStore } from '../../stores/projectStore';
import { useElementStore } from '../../stores/elementStore';
import { usePanelStore } from '../../stores/panelStore';
import { useCropStore } from '../../stores/cropStore';
import { useSnapStore, type SnapSettings, type SnapSettingsUpdate, type GuideType } from '../../stores/snapStore';
import { getCropWindow } from '../../utils/photoFraming';
import { transformAboutCenter } from '../../utils/elementGeometry';
import { canHaveBorder, canResetCrop, resetCrop, setBorder, toggleFlip } from '../../services/elementActions';
import { useColorPopoverStore, COLOR_POPOVER_TRIGGER_ATTR } from '../../stores/colorPopoverStore';
import { NumberInput } from '../common/NumberInput';
import {
  BorderIcon,
  CropIcon,
  FlipHorizontalIcon,
  FlipVerticalIcon,
  LockIcon,
  MagnetIcon,
  ResetCropIcon,
  UnlockIcon,
} from '../common/icons';
import type { Element } from '../../types';
import { DESIGN_HEIGHT, getSlideWidth } from '../../utils/designConstants';
import { getHomeSlideIndex, toGlobalX, toSlideLocalX } from '../../utils/slidePosition';
import { formatKeystroke } from '../../utils/keyboardShortcuts/keystroke';
import { REGISTRY_BY_ID } from '../../utils/keyboardShortcuts/registry';

const LOCK_SHORTCUT_HINT = formatKeystroke(REGISTRY_BY_ID['canvas.toggleLock']?.defaultBinding ?? '');

// Toolbar icon button
interface IconButtonProps {
  icon: React.ReactNode;
  label: string;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean;
  active?: boolean;
  /** Opens the colour popover: clicking it again shouldn't count as an outside click. */
  isPopoverTrigger?: boolean;
}

function IconButton({ icon, label, onClick, disabled = false, active = false, isPopoverTrigger }: IconButtonProps) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={label}
      {...(isPopoverTrigger ? { [COLOR_POPOVER_TRIGGER_ATTR]: '' } : {})}
      className={clsx(
        'p-1.5 rounded transition-colors',
        disabled
          ? 'text-theme-text-muted opacity-50 cursor-not-allowed'
          : active
          ? 'text-theme-accent-text bg-theme-accent/20 hover:bg-theme-accent/30'
          : 'text-theme-text-secondary hover:text-theme-text hover:bg-theme-bg-tertiary'
      )}
    >
      {icon}
    </button>
  );
}

// Snapping settings popover
interface SnapSettingsPopoverProps {
  isOpen: boolean;
  onClose: () => void;
  // The dropdown trigger button — excluded from the click-outside handler so
  // clicking it while open doesn't both close (via outside) AND re-toggle open.
  triggerRef: React.RefObject<HTMLElement>;
  snapEnabled: boolean;
  setSnapEnabled: (enabled: boolean) => void;
  snapSettings: SnapSettings;
  updateSnapSettings: (updates: SnapSettingsUpdate) => void;
  setSnapTypeEnabled: (type: GuideType, enabled: boolean) => void;
  setSnapTypeShow: (type: GuideType, show: boolean) => void;
}

function SnapSettingsPopover({
  isOpen,
  onClose,
  triggerRef,
  snapEnabled,
  setSnapEnabled,
  snapSettings,
  updateSnapSettings,
  setSnapTypeEnabled,
  setSnapTypeShow,
}: SnapSettingsPopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      // Ignore clicks on the trigger button — its own onClick handles toggling.
      if (triggerRef.current?.contains(target)) return;
      if (popoverRef.current && !popoverRef.current.contains(target)) {
        onClose();
      }
    };

    const timer = setTimeout(() => {
      document.addEventListener('mousedown', handleClickOutside);
    }, 0);

    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen, onClose, triggerRef]);

  if (!isOpen) return null;

  return (
    <div
      ref={popoverRef}
      className="absolute top-full mt-1 right-0 w-64 bg-theme-bg-secondary border border-theme-border rounded-lg shadow-xl z-50"
    >
      <div className="p-3 space-y-3">
        {/* Master toggle */}
        <label className="flex items-center justify-between cursor-pointer">
          <span className="text-sm font-medium text-theme-text">Enable Snapping</span>
          <input
            type="checkbox"
            checked={snapEnabled}
            onChange={(e) => setSnapEnabled(e.target.checked)}
            className="w-4 h-4 rounded bg-theme-bg border-theme-border text-theme-accent focus:ring-theme-focus focus:ring-offset-0"
          />
        </label>

        <div className="border-t border-theme-border pt-3 space-y-2.5">
          <span className="text-xs text-theme-text-muted uppercase tracking-wide">Snap To</span>

          {/* Canvas center */}
          <div className="flex items-center justify-between">
            <span className="text-sm text-theme-text-secondary">Canvas center</span>
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setSnapTypeShow('canvas', !snapSettings.canvas.show)}
                disabled={!snapEnabled || !snapSettings.canvas.enabled}
                className={clsx(
                  'p-1 rounded transition-colors disabled:opacity-40 disabled:cursor-not-allowed',
                  snapSettings.canvas.show
                    ? 'text-theme-accent-text bg-theme-accent/20'
                    : 'text-theme-text-muted hover:text-theme-text-secondary'
                )}
                title="Show guides"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                </svg>
              </button>
              <input
                type="checkbox"
                checked={snapSettings.canvas.enabled}
                onChange={(e) => setSnapTypeEnabled('canvas', e.target.checked)}
                disabled={!snapEnabled}
                className="w-4 h-4 rounded bg-theme-bg border-theme-border text-theme-accent focus:ring-theme-focus focus:ring-offset-0 disabled:opacity-50"
              />
            </div>
          </div>

          {/* Other elements */}
          <div className="flex items-center justify-between">
            <span className="text-sm text-theme-text-secondary">Other elements</span>
            <input
              type="checkbox"
              checked={snapSettings.elements}
              onChange={(e) => updateSnapSettings({ elements: e.target.checked })}
              disabled={!snapEnabled}
              className="w-4 h-4 rounded bg-theme-bg border-theme-border text-theme-accent focus:ring-theme-focus focus:ring-offset-0 disabled:opacity-50"
            />
          </div>

          {/* Margin guides */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-sm text-theme-text-secondary">Margin guides</span>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setSnapTypeShow('margin', !snapSettings.margin.show)}
                  disabled={!snapEnabled || !snapSettings.margin.enabled}
                  className={clsx(
                    'p-1 rounded transition-colors disabled:opacity-40 disabled:cursor-not-allowed',
                    snapSettings.margin.show
                      ? 'text-theme-accent-text bg-theme-accent/20'
                      : 'text-theme-text-muted hover:text-theme-text-secondary'
                  )}
                  title="Show guides"
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                  </svg>
                </button>
                <input
                  type="checkbox"
                  checked={snapSettings.margin.enabled}
                  onChange={(e) => setSnapTypeEnabled('margin', e.target.checked)}
                  disabled={!snapEnabled}
                  className="w-4 h-4 rounded bg-theme-bg border-theme-border text-theme-accent focus:ring-theme-focus focus:ring-offset-0 disabled:opacity-50"
                />
              </div>
            </div>
            {(snapSettings.margin.enabled || snapSettings.margin.show) && (
              <div className="flex items-center gap-2 pl-2">
                <span className="text-xs text-theme-text-muted">Margin:</span>
                <NumberInput
                  value={snapSettings.margin.value}
                  onChange={(val) => updateSnapSettings({ margin: { value: val } })}
                  min={0}
                  max={500}
                  className="w-20"
                />
                <span className="text-xs text-theme-text-muted">px</span>
              </div>
            )}
          </div>

          {/* Grid guides */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-sm text-theme-text-secondary">Grid guides</span>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setSnapTypeShow('grid', !snapSettings.grid.show)}
                  disabled={!snapEnabled || !snapSettings.grid.enabled}
                  className={clsx(
                    'p-1 rounded transition-colors disabled:opacity-40 disabled:cursor-not-allowed',
                    snapSettings.grid.show
                      ? 'text-theme-accent-text bg-theme-accent/20'
                      : 'text-theme-text-muted hover:text-theme-text-secondary'
                  )}
                  title="Show guides"
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                  </svg>
                </button>
                <input
                  type="checkbox"
                  checked={snapSettings.grid.enabled}
                  onChange={(e) => setSnapTypeEnabled('grid', e.target.checked)}
                  disabled={!snapEnabled}
                  className="w-4 h-4 rounded bg-theme-bg border-theme-border text-theme-accent focus:ring-theme-focus focus:ring-offset-0 disabled:opacity-50"
                />
              </div>
            </div>
            {(snapSettings.grid.enabled || snapSettings.grid.show) && (
              <div className="space-y-1.5 pl-2">
                <div className="flex items-center gap-3">
                  <div className="flex items-center gap-1">
                    <span className="text-xs text-theme-text-muted">Rows:</span>
                    <NumberInput
                      value={snapSettings.grid.horizontal}
                      onChange={(val) => updateSnapSettings({ grid: { horizontal: Math.max(1, Math.min(12, val)) } })}
                      min={1}
                      max={12}
                      className="w-14"
                    />
                  </div>
                  <div className="flex items-center gap-1">
                    <span className="text-xs text-theme-text-muted">Cols:</span>
                    <NumberInput
                      value={snapSettings.grid.vertical}
                      onChange={(val) => updateSnapSettings({ grid: { vertical: Math.max(1, Math.min(12, val)) } })}
                      min={1}
                      max={12}
                      className="w-14"
                    />
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-theme-text-muted">Gutter:</span>
                  <NumberInput
                    value={snapSettings.grid.margin}
                    onChange={(val) => updateSnapSettings({ grid: { margin: Math.max(0, Math.min(200, val)) } })}
                    min={0}
                    max={200}
                    className="w-20"
                  />
                  <span className="text-xs text-theme-text-muted">px</span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export function EditBar() {
  const project = useProjectStore((s) => s.project);
  const selectedElementId = useElementStore((s) => s.selectedElementId);
  const updateElement = useElementStore((s) => s.updateElement);
  const updateElementLocal = useElementStore((s) => s.updateElementLocal);
  const toggleLock = useElementStore((s) => s.toggleLock);
  const editBarOpen = usePanelStore((s) => s.panels.editBar.isOpen);
  const togglePanel = usePanelStore((s) => s.togglePanel);
  const cropModeElementId = useCropStore((s) => s.cropModeElementId);
  const enterCropMode = useCropStore((s) => s.enterCropMode);
  const snapEnabled = useSnapStore((s) => s.snapEnabled);
  const setSnapEnabled = useSnapStore((s) => s.setSnapEnabled);
  const snapSettings = useSnapStore((s) => s.snapSettings);
  const updateSnapSettings = useSnapStore((s) => s.updateSnapSettings);
  const setSnapTypeEnabled = useSnapStore((s) => s.setSnapTypeEnabled);
  const setSnapTypeShow = useSnapStore((s) => s.setSnapTypeShow);

  const [snapPopoverOpen, setSnapPopoverOpen] = useState(false);
  const snapTriggerRef = useRef<HTMLButtonElement>(null);
  // Slide the X field is measured from while an edit is under way. A scrub
  // can carry the element's centre onto the next slide; re-deriving the
  // home slide mid-drag would make the value jump by a slide width and the
  // drag would land somewhere else. Valid only while the element's x is
  // still the one this field last wrote (anything else moving it resets).
  const positionFrameRef = useRef<{ elementId: string; slideIndex: number; x: number } | null>(null);

  // Get selected element from project's global elements
  const elements = project?.elements || [];
  const mediaPool = project?.mediaPool || [];
  const selectedElement = selectedElementId
    ? elements.find((el) => el.id === selectedElementId)
    : null;

  // Get the original media item for the selected element
  const selectedMedia = selectedElement?.mediaId
    ? mediaPool.find((m) => m.id === selectedElement.mediaId)
    : null;

  const isElementSelected = !!selectedElement;
  const isCropping = !!cropModeElementId;
  const isLocked = !!selectedElement?.locked;
  // Every element control below is off while cropping or locked.
  const canEdit = isElementSelected && !isCropping && !isLocked;

  // Design dimensions (canvas size)
  const designWidth = project ? getSlideWidth(project.aspectRatio) : 1920;
  const numSlides = project?.slides.length ?? 1;

  /** Slide whose left edge X is measured from (see positionFrameRef). */
  const getPositionSlide = (el: Element): number => {
    const frame = positionFrameRef.current;
    if (frame && frame.elementId === el.id && frame.x === el.x) return frame.slideIndex;
    return getHomeSlideIndex(el, designWidth, numSlides);
  };
  const positionSlideIndex = selectedElement ? getPositionSlide(selectedElement) : 0;

  // Calculate the "fit size" - size the image would be if it filled the canvas (contain fit)
  // This becomes our 100% baseline, making scale more intuitive
  const getFitSize = () => {
    if (!selectedMedia) return { width: designWidth, height: DESIGN_HEIGHT };

    const mediaAspect = selectedMedia.width / selectedMedia.height;
    const canvasAspect = designWidth / DESIGN_HEIGHT;

    if (mediaAspect > canvasAspect) {
      // Image is wider than canvas - fit to width
      return { width: designWidth, height: designWidth / mediaAspect };
    } else {
      // Image is taller than canvas - fit to height
      return { width: DESIGN_HEIGHT * mediaAspect, height: DESIGN_HEIGHT };
    }
  };

  // Calculate scale percentage relative to "fit canvas" size
  const getScalePercent = () => {
    if (!selectedElement || !selectedMedia) return 100;
    const fitSize = getFitSize();
    // Current visible width (accounting for crop)
    const currentWidth = selectedElement.width / getCropWindow(selectedElement).cropWidth;
    return Math.round((currentWidth / fitSize.width) * 100);
  };

  // Get rotation in degrees
  const getRotation = () => {
    if (!selectedElement) return 0;
    return Math.round(selectedElement.rotation ?? 0);
  };

  /**
   * Apply an edit to the selected element. Live scrub updates skip history;
   * the settled value (typed, spinner, end of drag) records one undo step.
   */
  const applyToSelected = (
    build: (el: Element) => Partial<Element> | null,
    phase: 'live' | 'commit' = 'commit'
  ) => {
    // Read fresh state: during a scrub the store moves ahead of this render.
    const el = useProjectStore.getState().project?.elements.find((e) => e.id === selectedElementId);
    if (!el || el.locked) return;
    const updates = build(el);
    if (!updates) return;
    if (phase === 'live') updateElementLocal(el.id, updates);
    else void updateElement(el.id, updates);
  };

  const handleCrop = () => {
    // Photos only — placeholders have no image to crop
    if (!selectedElement || selectedElement.type !== 'photo' || selectedElement.locked) return;
    enterCropMode(selectedElement.id);
  };

  /** Frame size for `percent` of the fit-to-canvas size, keeping the crop. */
  const scaleUpdates = (el: Element, percent: number) => {
    const fitSize = getFitSize();
    const { cropWidth, cropHeight } = getCropWindow(el);
    const scale = percent / 100;
    return transformAboutCenter(el, {
      width: fitSize.width * scale * cropWidth,
      height: fitSize.height * scale * cropHeight,
    });
  };

  const handleScale = (phase: 'live' | 'commit') => (percent: number) =>
    applyToSelected((el) => (selectedMedia ? scaleUpdates(el, percent) : null), phase);

  // Any number of degrees is accepted (typed −10, scrubbed past 360) and
  // wrapped into 0–359.
  const handleRotation = (phase: 'live' | 'commit') => (degrees: number) =>
    applyToSelected(
      (el) => transformAboutCenter(el, { rotation: ((degrees % 360) + 360) % 360 }),
      phase
    );

  // X is shown relative to the element's home slide (y is already slide-
  // local: the slides sit in one row). The point is the element's anchor,
  // its unrotated top-left, as before.
  const handlePosition = (axis: 'x' | 'y', phase: 'live' | 'commit') => (v: number) =>
    applyToSelected((el) => {
      if (axis === 'y') return { y: v };
      const slideIndex = getPositionSlide(el);
      const x = toGlobalX(v, slideIndex, designWidth);
      // Stays pinned after a commit too (released on blur, selection change
      // or an outside move), so a scrub that crossed a slide edge doesn't
      // make the shown value jump by a slide width when it ends.
      positionFrameRef.current = { elementId: el.id, slideIndex, x };
      return { x };
    }, phase);

  const handleResetScale = () => handleScale('commit')(100);
  const handleResetRotation = () => handleRotation('commit')(0);

  const isCropResettable = !!selectedElement && canResetCrop(selectedElement);
  const canEditBorder = !!selectedElement && canHaveBorder(selectedElement) && canEdit;

  /** Toggle the border editor under the button, adding a default border first. */
  const handleBorderButton = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (!selectedElement || !canEditBorder) return;
    const popover = useColorPopoverStore.getState();
    const target = popover.target;
    if (target?.kind === 'border' && target.elementId === selectedElement.id) {
      popover.close();
      return;
    }
    if (!selectedElement.border) setBorder(selectedElement.id, {});
    const rect = e.currentTarget.getBoundingClientRect();
    popover.open({ kind: 'border', elementId: selectedElement.id }, { x: rect.left, y: rect.bottom + 4 });
  };

  if (!editBarOpen) {
    return (
      <div className="flex-shrink-0 bg-theme-bg-secondary border-b border-theme-border">
        <button
          onClick={() => togglePanel('editBar')}
          className="w-full py-1 text-xs text-theme-text-muted hover:text-theme-text hover:bg-theme-bg-tertiary transition-colors flex items-center justify-center gap-1"
        >
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
          Edit Tools
        </button>
      </div>
    );
  }

  return (
    <div className="flex-shrink-0 bg-theme-bg-secondary border-b border-theme-border">
      <div className="flex items-center justify-between px-3 py-1.5">
        {/* Left: Close/collapse button */}
        <button
          onClick={() => togglePanel('editBar')}
          className="p-1 text-theme-text-muted hover:text-theme-text hover:bg-theme-bg-tertiary rounded transition-colors"
          title="Collapse edit bar"
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" />
          </svg>
        </button>

        {/* Center: Main controls */}
        <div className="flex items-center gap-3">

        {/* Lock: when on, every other element control is disabled */}
        <IconButton
          icon={isLocked ? <LockIcon /> : <UnlockIcon />}
          label={`${isLocked ? 'Unlock' : 'Lock'} (${LOCK_SHORTCUT_HINT})`}
          onClick={() => selectedElement && toggleLock(selectedElement.id)}
          disabled={!isElementSelected || isCropping}
          active={isLocked}
        />

        {/* Separator */}
        <div className="w-px h-5 bg-theme-border" />

        {/* Flip buttons */}
        <div className="flex items-center gap-0.5">
          <IconButton
            icon={<FlipHorizontalIcon />}
            label="Flip Horizontal"
            onClick={() => selectedElement && toggleFlip(selectedElement.id, 'x')}
            disabled={!canEdit}
            active={selectedElement?.flipX}
          />
          <IconButton
            icon={<FlipVerticalIcon />}
            label="Flip Vertical"
            onClick={() => selectedElement && toggleFlip(selectedElement.id, 'y')}
            disabled={!canEdit}
            active={selectedElement?.flipY}
          />
        </div>

        {/* Separator */}
        <div className="w-px h-5 bg-theme-border" />

        {/* Crop buttons */}
        <div className="flex items-center gap-0.5">
          <IconButton
            icon={<CropIcon />}
            label="Crop (C)"
            onClick={handleCrop}
            disabled={!isElementSelected || isLocked || selectedElement?.type !== 'photo'}
            active={isCropping}
          />
          <IconButton
            icon={<ResetCropIcon />}
            label="Reset Crop"
            onClick={() => selectedElement && resetCrop(selectedElement.id)}
            disabled={!isCropResettable || !canEdit}
          />
        </div>

        {/* Separator */}
        <div className="w-px h-5 bg-theme-border" />

        {/* Photo border */}
        <IconButton
          icon={
            <span className="relative block">
              <BorderIcon />
              {selectedElement?.border && (
                <span
                  className="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-sm border border-theme-bg-secondary"
                  style={{ backgroundColor: selectedElement.border.color }}
                />
              )}
            </span>
          }
          label={selectedElement?.border ? 'Edit Border' : 'Add Border'}
          onClick={handleBorderButton}
          disabled={!canEditBorder}
          active={!!selectedElement?.border}
          isPopoverTrigger
        />

        {/* Separator */}
        <div className="w-px h-5 bg-theme-border" />

        {/* Transform controls */}
        <div className="flex items-center gap-2">
          {/* Position X — leaving the field re-derives the home slide */}
          <div
            className="flex items-center gap-1"
            onBlur={() => {
              positionFrameRef.current = null;
            }}
          >
            <span className="text-xs text-theme-text-muted">X:</span>
            <NumberInput
              value={Math.round(
                selectedElement ? toSlideLocalX(selectedElement.x, positionSlideIndex, designWidth) : 0
              )}
              onChange={handlePosition('x', 'commit')}
              onScrub={handlePosition('x', 'live')}
              disabled={!canEdit}
              className="w-16"
              title={`X from the left edge of slide ${positionSlideIndex + 1} (drag to adjust, Shift = fine)`}
            />
          </div>

          {/* Position Y */}
          <div className="flex items-center gap-1">
            <span className="text-xs text-theme-text-muted">Y:</span>
            <NumberInput
              value={Math.round(selectedElement?.y ?? 0)}
              onChange={handlePosition('y', 'commit')}
              onScrub={handlePosition('y', 'live')}
              disabled={!canEdit}
              className="w-16"
              title="Y from the top edge of the slide (drag to adjust, Shift = fine)"
            />
          </div>

          {/* Scale */}
          <div className="flex items-center gap-1">
            <span className="text-xs text-theme-text-muted">Scale:</span>
            <NumberInput
              value={getScalePercent()}
              onChange={handleScale('commit')}
              onScrub={handleScale('live')}
              scrubRate={0.5}
              onDoubleClick={handleResetScale}
              min={1}
              max={500}
              step={1}
              disabled={!canEdit}
              suffix="%"
              className="w-20"
              title="Scale (drag to adjust, Shift = fine; double-click to reset to 100%)"
            />
          </div>

          {/* Rotation */}
          <div className="flex items-center gap-1">
            <span className="text-xs text-theme-text-muted">Rotation:</span>
            <NumberInput
              value={getRotation()}
              onChange={handleRotation('commit')}
              onScrub={handleRotation('live')}
              onDoubleClick={handleResetRotation}
              step={15}
              scrubRate={0.5}
              disabled={!canEdit}
              suffix="°"
              className="w-20"
              title="Rotation (drag to adjust, Shift = fine; double-click to reset)"
            />
          </div>
        </div>

        {/* Separator */}
        <div className="w-px h-5 bg-theme-border" />

        {/* Snapping controls */}
        <div className="relative">
          <div className="flex">
            <button
              onClick={() => setSnapEnabled(!snapEnabled)}
              className={clsx(
                'flex items-center gap-1 pl-2 pr-1 py-1 rounded-l text-xs transition-colors',
                snapEnabled
                  ? 'bg-theme-accent/20 text-theme-accent-text'
                  : 'text-theme-text-secondary hover:text-theme-text hover:bg-theme-bg-tertiary'
              )}
              title="Toggle snapping"
            >
              <MagnetIcon className="w-3.5 h-3.5" />
              <span>Snap</span>
            </button>
            <button
              ref={snapTriggerRef}
              onClick={() => setSnapPopoverOpen(!snapPopoverOpen)}
              className={clsx(
                'flex items-center px-1 py-1 rounded-r text-xs transition-colors border-l',
                snapEnabled
                  ? 'bg-theme-accent/20 text-theme-accent-text border-theme-accent/30'
                  : 'text-theme-text-secondary hover:text-theme-text hover:bg-theme-bg-tertiary border-theme-border'
              )}
              title="Snap settings"
            >
              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>
          </div>

          <SnapSettingsPopover
            isOpen={snapPopoverOpen}
            onClose={() => setSnapPopoverOpen(false)}
            triggerRef={snapTriggerRef}
            snapEnabled={snapEnabled}
            setSnapEnabled={setSnapEnabled}
            snapSettings={snapSettings}
            updateSnapSettings={updateSnapSettings}
            setSnapTypeEnabled={setSnapTypeEnabled}
            setSnapTypeShow={setSnapTypeShow}
          />
        </div>
        </div>

        {/* Right spacer to balance layout */}
        <div className="w-8" />
      </div>
    </div>
  );
}
