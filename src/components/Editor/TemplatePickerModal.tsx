import { useEffect, useMemo, useRef, useState } from 'react';
import type { Template, AspectRatio } from '../../types';
import { useTemplatesStore } from '../../stores/templatesStore';
import { usePreferencesStore } from '../../stores/preferencesStore';
import { isDefaultTemplate } from '../../utils/projectDefaults';
import { StarIcon } from '../common/icons';
import { TemplatesManagementModal } from './TemplatesManagementModal';
import {
  DEFAULT_TEMPLATE_TITLE,
  TemplateThumbnail,
  TEMPLATES_EMPTY_HINT,
} from './TemplateThumbnail';

const PREVIEW_HEIGHT = 100;

interface TemplatePickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (template: Template) => void;
  aspectRatio: AspectRatio;
}

interface TemplatePreviewProps {
  template: Template;
  isDefault: boolean;
  onClick: () => void;
  onToggleDefault: () => void;
}

function TemplatePreview({ template, isDefault, onClick, onToggleDefault }: TemplatePreviewProps) {
  return (
    <div className="group relative">
      <button
        onClick={onClick}
        className="w-full flex flex-col items-center gap-2 p-2 rounded-lg hover:bg-theme-bg-tertiary transition-colors"
        title={`Add slide with: ${template.name}`}
      >
        {/* The star toggle below stands in for the thumbnail's own badge. */}
        <TemplateThumbnail template={template} height={PREVIEW_HEIGHT} className="ring-1 ring-theme-border" />
        <span className="text-xs text-theme-text-secondary truncate max-w-[120px]">{template.name}</span>
      </button>
      {/* Same star toggle as the management cards */}
      <button
        type="button"
        title={isDefault ? `${DEFAULT_TEMPLATE_TITLE} (click to stop)` : 'Use for new projects'}
        aria-label={isDefault ? `Stop using ${template.name} for new projects` : `Use ${template.name} for new projects`}
        aria-pressed={isDefault}
        onClick={onToggleDefault}
        className={`absolute top-3 left-3 z-10 p-0.5 rounded bg-hud-bg/60 hover:bg-hud-bg/80 transition-opacity ${
          isDefault ? 'text-amber-400' : 'text-hud-text hover:text-amber-400 opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
        }`}
      >
        <StarIcon filled={isDefault} className="w-3 h-3" />
      </button>
    </div>
  );
}

export function TemplatePickerModal({
  isOpen,
  onClose,
  onSelect,
  aspectRatio,
}: TemplatePickerModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  // Same list and order as the Templates panel and management modal.
  const templates = useTemplatesStore((s) => s.templates);
  const getTemplatesForAspectRatio = useTemplatesStore((s) => s.getTemplatesForAspectRatio);
  const templateDefaults = usePreferencesStore((s) => s.preferences.defaultTemplateByRatio);
  const setDefaultTemplate = usePreferencesStore((s) => s.setDefaultTemplate);
  const [isManagementOpen, setIsManagementOpen] = useState(false);

  // `templates` is a dep so the list follows store changes.
  const matchingTemplates = useMemo(
    () => getTemplatesForAspectRatio(aspectRatio),
    [templates, aspectRatio, getTemplatesForAspectRatio]
  );

  const toggleDefault = (template: Template) => {
    const isDefault = isDefaultTemplate(templateDefaults, template);
    void setDefaultTemplate(template.aspectRatio, isDefault ? null : template.id);
  };

  // Close on Escape key
  useEffect(() => {
    if (!isOpen || isManagementOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Claim it (capture phase, ahead of the canvas's window listeners)
        // so closing the picker doesn't also deselect / cancel a crop.
        e.preventDefault();
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, isManagementOpen, onClose]);

  // Close on click outside
  useEffect(() => {
    if (!isOpen || isManagementOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      if (modalRef.current && !modalRef.current.contains(e.target as Node)) {
        onClose();
      }
    };

    // Delay to prevent immediate close
    const timer = setTimeout(() => {
      window.addEventListener('mousedown', handleClickOutside);
    }, 0);

    return () => {
      clearTimeout(timer);
      window.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen, isManagementOpen, onClose]);

  if (!isOpen) return null;

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-theme-overlay/50">
        <div
          ref={modalRef}
          className="bg-theme-bg-elevated rounded-xl shadow-2xl border border-theme-border max-w-lg w-full max-h-[80vh] flex flex-col"
        >
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-theme-border">
            <h2 className="text-lg font-medium text-theme-text">Select a Template</h2>
            <button
              onClick={onClose}
              aria-label="Close"
              title="Close (Esc)"
              className="p-1 text-theme-text-muted hover:text-theme-text hover:bg-theme-bg-tertiary rounded transition-colors"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          {/* Content */}
          <div className="flex-1 overflow-y-auto p-4">
            {matchingTemplates.length === 0 ? (
              <div className="text-center py-8">
                <p className="text-theme-text-secondary mb-2">No templates for this aspect ratio.</p>
                <p className="text-theme-text-muted text-sm">{TEMPLATES_EMPTY_HINT}</p>
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-3">
                {matchingTemplates.map((template) => (
                  <TemplatePreview
                    key={template.id}
                    template={template}
                    isDefault={isDefaultTemplate(templateDefaults, template)}
                    onClick={() => onSelect(template)}
                    onToggleDefault={() => toggleDefault(template)}
                  />
                ))}
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="px-4 py-3 border-t border-theme-border flex justify-between">
            <button
              onClick={() => setIsManagementOpen(true)}
              className="px-4 py-2 text-sm text-theme-text-secondary hover:text-theme-text hover:bg-theme-bg-tertiary rounded-lg transition-colors flex items-center gap-2"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
              </svg>
              Manage Templates
            </button>
            <button
              onClick={onClose}
              className="px-4 py-2 text-sm text-theme-text-secondary hover:text-theme-text hover:bg-theme-bg-tertiary rounded-lg transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      </div>

      {/* Management Modal */}
      <TemplatesManagementModal
        isOpen={isManagementOpen}
        onClose={() => setIsManagementOpen(false)}
        aspectRatio={aspectRatio}
      />
    </>
  );
}
