import { useEffect, useState } from 'react';
import { Modal, Button } from './common';
import {
  usePreferencesStore,
  DEFAULT_PROJECT_UNLOAD_DELAY_SECONDS,
  MAX_PROJECT_UNLOAD_DELAY_SECONDS,
} from '../stores/preferencesStore';
import { CANVAS_RESOLUTIONS } from '../constants/canvasResolutions';
import { NewProjectDefaults } from './NewProjectDefaults';
import clsx from 'clsx';
import type { Preferences } from '../types';

const THEME_OPTIONS: { value: Preferences['theme']; label: string; iconPath: string }[] = [
  {
    value: 'light',
    label: 'Light',
    iconPath:
      'M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z',
  },
  {
    value: 'dark',
    label: 'Dark',
    iconPath: 'M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z',
  },
  {
    value: 'system',
    label: 'System',
    iconPath:
      'M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z',
  },
];

interface PreferencesModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenShortcuts: () => void;
}

export function PreferencesModal({ isOpen, onClose, onOpenShortcuts }: PreferencesModalProps) {
  const { preferences, setTheme, setCanvasResolution, setProjectUnloadDelaySeconds } =
    usePreferencesStore();

  // Draft text so the field can be cleared/edited freely; committed on blur
  // or Enter, and reverted if it isn't a usable number.
  const savedDelay = preferences.projectUnloadDelaySeconds ?? DEFAULT_PROJECT_UNLOAD_DELAY_SECONDS;
  const [delayDraft, setDelayDraft] = useState(String(savedDelay));
  useEffect(() => setDelayDraft(String(savedDelay)), [savedDelay, isOpen]);
  const commitDelay = () => {
    const parsed = Number(delayDraft);
    if (delayDraft.trim() === '' || !Number.isFinite(parsed) || parsed < 0) {
      setDelayDraft(String(savedDelay));
      return;
    }
    void setProjectUnloadDelaySeconds(parsed);
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Preferences" size="sm">
      <div className="space-y-5">
        <div className="space-y-2">
          <label className="block text-sm font-medium text-theme-text-secondary">Theme</label>
          <div className="flex gap-2" role="radiogroup" aria-label="Theme">
            {THEME_OPTIONS.map((option) => {
              const isSelected = preferences.theme === option.value;
              return (
                <button
                  key={option.value}
                  role="radio"
                  aria-checked={isSelected}
                  onClick={() => setTheme(option.value)}
                  title={option.value === 'system' ? 'Follow the macOS appearance' : undefined}
                  className={clsx(
                    'flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-md border text-sm transition-all',
                    isSelected
                      ? 'border-theme-accent bg-theme-accent/10 text-theme-accent-text'
                      : 'border-theme-border bg-theme-bg-tertiary text-theme-text-secondary hover:border-theme-border-hover'
                  )}
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d={option.iconPath} />
                  </svg>
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        <NewProjectDefaults />

        <div className="space-y-2">
          <label className="block text-sm font-medium text-theme-text-secondary">Canvas resolution</label>
          <select
            value={preferences.canvasResolution}
            onChange={(e) => setCanvasResolution(e.target.value)}
            className="w-full px-3 py-2 rounded-md border border-theme-border bg-theme-bg-tertiary text-sm text-theme-text hover:border-theme-border-hover focus:border-theme-accent focus:outline-none transition-colors"
          >
            {CANVAS_RESOLUTIONS.map((opt) => (
              <option key={opt.key} value={opt.key}>
                {opt.label}
              </option>
            ))}
          </select>
          <p className="text-xs text-theme-text-muted">
            How sharp photos look on the canvas, at any zoom. "Match display" is as sharp as
            your screen can show; fixed resolutions trade sharpness for memory; "Full" draws photos
            un-rasterized. Does not affect export quality.
          </p>
        </div>

        <div className="space-y-2">
          <label
            htmlFor="project-unload-delay"
            className="block text-sm font-medium text-theme-text-secondary"
          >
            Keep projects in memory
          </label>
          <div className="flex items-center gap-2">
            <input
              id="project-unload-delay"
              type="number"
              min={0}
              max={MAX_PROJECT_UNLOAD_DELAY_SECONDS}
              step={1}
              value={delayDraft}
              onChange={(e) => setDelayDraft(e.target.value)}
              onBlur={commitDelay}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
              className="w-24 px-3 py-2 rounded-md border border-theme-border bg-theme-bg-tertiary text-sm text-theme-text hover:border-theme-border-hover focus:border-theme-accent focus:outline-none transition-colors"
            />
            <span className="text-sm text-theme-text-secondary">seconds after leaving</span>
          </div>
          <p className="text-xs text-theme-text-muted">
            A project you switch away from stays loaded this long, so switching back is instant.
            0 unloads it right away. Projects with an export still running stay loaded until it
            finishes.
          </p>
        </div>

        <div className="space-y-2">
          <label className="block text-sm font-medium text-theme-text-secondary">Input</label>
          <button
            onClick={() => {
              onClose();
              onOpenShortcuts();
            }}
            className="w-full flex items-center justify-between px-3 py-2 rounded-md border border-theme-border bg-theme-bg-tertiary text-sm text-theme-text hover:border-theme-border-hover transition-colors"
          >
            <span className="flex items-center gap-2">
              <svg className="w-4 h-4 text-theme-text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={1.5}
                  d="M3 8a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V8z"
                />
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={1.5}
                  d="M7 10h.01M11 10h.01M15 10h.01M7 14h10"
                />
              </svg>
              Keyboard Shortcuts…
            </span>
            <span className="text-theme-text-muted text-xs">customize</span>
          </button>
        </div>

        <div className="flex justify-end">
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </Modal>
  );
}
