/** @type {import('tailwindcss').Config} */

// Colour tokens live in src/styles/themes.css as bare RGB channels; this
// maps them so Tailwind opacity modifiers work (e.g. bg-theme-accent/10).
const token = (name) => `rgb(var(--c-${name}) / <alpha-value>)`;

export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  // The resolved theme is set as data-theme on <html> by preferencesStore.
  darkMode: ['selector', '[data-theme="dark"]'],
  theme: {
    extend: {
      colors: {
        surface: {
          50: '#fafafa',
          100: '#f4f4f5',
          200: '#e4e4e7',
          300: '#d4d4d8',
          400: '#a1a1aa',
          500: '#71717a',
          600: '#52525b',
          700: '#3f3f46',
          800: '#27272a',
          900: '#18181b',
          950: '#09090b',
        },
        // Semantic, theme-aware app chrome colours.
        theme: {
          bg: token('bg'),
          'bg-secondary': token('bg-secondary'),
          'bg-tertiary': token('bg-tertiary'),
          'bg-elevated': token('bg-elevated'),
          hover: token('hover'),
          active: token('active'),
          border: token('border'),
          'border-hover': token('border-hover'),
          text: token('text'),
          'text-secondary': token('text-secondary'),
          'text-muted': token('text-muted'),
          accent: token('accent'),
          'accent-hover': token('accent-hover'),
          'accent-text': token('accent-text'),
          'on-accent': token('on-accent'),
          danger: token('danger'),
          'danger-fill': token('danger-fill'),
          'danger-fill-hover': token('danger-fill-hover'),
          warning: token('warning'),
          success: token('success'),
          focus: token('focus'),
          overlay: token('overlay'),
        },
        // Floating canvas controls; dark in every theme (see themes.css).
        hud: {
          bg: token('hud-bg'),
          border: token('hud-border'),
          text: token('hud-text'),
          'text-muted': token('hud-text-muted'),
          hover: token('hud-hover'),
          active: token('hud-active'),
        },
      },
    },
  },
  plugins: [],
};
