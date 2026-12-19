import { useEffect, useRef } from 'react';
import type { Template } from '../../types';
import { StarIcon } from '../common/icons';
import { DEFAULT_TEMPLATE_TITLE, TemplateThumbnail, templatePreviewWidth } from './TemplateThumbnail';

const PREVIEW_HEIGHT = 200;

interface TemplateNameFieldProps {
  value: string;
  onChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}

/** Inline name editor, macOS Finder style: Enter/blur commits, Escape reverts. */
function TemplateNameField({ value, onChange, onCommit, onCancel }: TemplateNameFieldProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Keep typing keys (Delete, Backspace, Escape…) away from the modal/app shortcuts.
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      onCommit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    }
  };

  return (
    <input
      ref={inputRef}
      type="text"
      value={value}
      spellCheck={false}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={handleKeyDown}
      onBlur={onCommit}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="mt-2 w-full px-1 py-0.5 text-xs text-center text-theme-text bg-theme-bg-elevated rounded outline-none ring-2 ring-theme-accent"
    />
  );
}

interface TemplateCardProps {
  template: Template;
  isSelected: boolean;
  isDragging: boolean;
  dropIndicator: 'left' | 'right' | null;
  /** Draft name when this card is being renamed, otherwise null. */
  editingName: string | null;
  onSelect: () => void;
  onStartRename: () => void;
  onNameClick: () => void;
  onEditingNameChange: (value: string) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  onDelete: () => void;
  /** Starting slide for new projects of this ratio. */
  isDefault: boolean;
  onToggleDefault: () => void;
  onMouseDown: (e: React.MouseEvent) => void;
}

export function TemplateCard({
  template,
  isSelected,
  isDragging,
  dropIndicator,
  editingName,
  onSelect,
  onStartRename,
  onNameClick,
  onEditingNameChange,
  onCommitRename,
  onCancelRename,
  onDelete,
  isDefault,
  onToggleDefault,
  onMouseDown,
}: TemplateCardProps) {
  const previewWidth = templatePreviewWidth(template, PREVIEW_HEIGHT);

  return (
    <div
      className={`group relative rounded-lg cursor-pointer transition-all ${
        isSelected ? 'ring-2 ring-theme-accent' : 'ring-1 ring-theme-border-hover hover:ring-theme-text-muted'
      } ${isDragging ? 'opacity-30 scale-95' : ''}`}
      style={{ width: previewWidth + 16, padding: 8 }}
      onClick={onSelect}
      onDoubleClick={onStartRename}
      onMouseDown={onMouseDown}
      data-template-id={template.id}
    >
      {dropIndicator === 'left' && (
        <div className="absolute -left-1.5 top-0 bottom-0 w-1 bg-theme-accent z-20 rounded-full shadow-[0_0_6px_rgba(59,130,246,0.7)]" />
      )}
      {dropIndicator === 'right' && (
        <div className="absolute -right-1.5 top-0 bottom-0 w-1 bg-theme-accent z-20 rounded-full shadow-[0_0_6px_rgba(59,130,246,0.7)]" />
      )}

      <button
        type="button"
        title="Delete template"
        aria-label={`Delete ${template.name}`}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onDelete();
        }}
        onDoubleClick={(e) => e.stopPropagation()}
        className="absolute top-3 right-3 z-10 p-1 rounded-md bg-hud-bg/80 text-hud-text opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-red-400 hover:bg-hud-bg transition-opacity"
      >
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" />
        </svg>
      </button>

      <button
        type="button"
        title={isDefault ? `${DEFAULT_TEMPLATE_TITLE} (click to stop)` : 'Use for new projects'}
        aria-label={isDefault ? `Stop using ${template.name} for new projects` : `Use ${template.name} for new projects`}
        aria-pressed={isDefault}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onToggleDefault();
        }}
        onDoubleClick={(e) => e.stopPropagation()}
        className={`absolute top-3 left-3 z-10 p-1 rounded-md bg-hud-bg/80 hover:bg-hud-bg transition-opacity ${
          isDefault ? 'text-amber-400' : 'text-hud-text hover:text-amber-400 opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
        }`}
      >
        <StarIcon filled={isDefault} className="w-3.5 h-3.5" />
      </button>

      {/* The star toggle above stands in for the thumbnail's own badge. */}
      <TemplateThumbnail template={template} height={PREVIEW_HEIGHT} className="mx-auto" />

      {editingName !== null ? (
        <TemplateNameField
          value={editingName}
          onChange={onEditingNameChange}
          onCommit={onCommitRename}
          onCancel={onCancelRename}
        />
      ) : (
        <div className="mt-2 flex justify-center">
          <span
            className={`max-w-full px-1 py-0.5 text-xs text-theme-text-secondary truncate ${
              isSelected ? 'cursor-text' : ''
            }`}
            title={isSelected ? 'Click to rename' : template.name}
            onClick={onNameClick}
          >
            {template.name}
          </span>
        </div>
      )}
    </div>
  );
}
