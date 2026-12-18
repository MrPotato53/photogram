import { useState } from 'react';
import { usePreferencesStore } from '../stores/preferencesStore';
import { ColorPicker } from './common/ColorPicker';
import { useRecordColorOnClose } from '../hooks/useRecordColorOnClose';
import { DEFAULT_SLIDE_BACKGROUND } from '../utils/slideBackground';

type PickerChange = Parameters<typeof ColorPicker>[0]['onChange'];

/**
 * Preferences section for how new projects start: the first slide's
 * background colour. The starting slide itself is chosen per aspect ratio
 * from the templates, since each template belongs to one ratio.
 */
export function NewProjectDefaults() {
  const saved = usePreferencesStore((s) => s.preferences.newProjectBackground) ?? DEFAULT_SLIDE_BACKGROUND;
  const setNewProjectBackground = usePreferencesStore((s) => s.setNewProjectBackground);
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  // Shown while dragging in the picker; saved once the colour settles.
  const [draft, setDraft] = useState<string | null>(null);
  const color = draft ?? saved;

  const apply = (hex: string) => {
    setDraft(null);
    void setNewProjectBackground(hex);
  };

  return (
    <div className="space-y-2">
      <label className="block text-sm font-medium text-theme-text-secondary">New projects</label>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setIsPickerOpen((open) => !open)}
          aria-expanded={isPickerOpen}
          className="flex-1 flex items-center gap-2 px-3 py-2 rounded-md border border-theme-border bg-theme-bg-tertiary text-sm text-theme-text hover:border-theme-border-hover transition-colors"
        >
          <span
            className="w-4 h-4 rounded-sm border border-black/20 shrink-0"
            style={{ backgroundColor: color }}
          />
          <span>Background</span>
          <span className="ml-auto font-mono text-xs text-theme-text-muted uppercase">{color}</span>
        </button>
        {saved !== DEFAULT_SLIDE_BACKGROUND && (
          <button
            type="button"
            onClick={() => apply(DEFAULT_SLIDE_BACKGROUND)}
            className="px-2.5 py-2 text-xs rounded-md text-theme-text-secondary hover:text-theme-text hover:bg-theme-bg-tertiary transition-colors"
            title="Back to white"
          >
            Reset
          </button>
        )}
      </div>
      {isPickerOpen && (
        <InlinePicker
          color={color}
          onChange={(hex, phase) => (phase === 'live' ? setDraft(hex) : apply(hex))}
        />
      )}
      <p className="text-xs text-theme-text-muted">
        To start new projects from a template, right-click it and choose "Use for New Projects"
        (or star it in Manage Templates). Each aspect ratio has its own.
      </p>
    </div>
  );
}

function InlinePicker({ color, onChange }: { color: string; onChange: PickerChange }) {
  // Collapsing the picker or closing Preferences counts as "done picking".
  useRecordColorOnClose(color);
  return (
    <div className="p-3 rounded-md border border-theme-border bg-theme-bg-secondary">
      <ColorPicker value={color} onChange={onChange} />
    </div>
  );
}
