import React from 'react';
import ReactDOM from 'react-dom/client';
import Konva from 'konva';
import App from './App';
import './index.css';

// Restrict Konva-native drags to the left mouse button. Middle-click is
// reserved for canvas panning; right-click is for context menus.
Konva.dragButtons = [0];

async function boot(): Promise<void> {
  // Playwright suite only: swap the Tauri backend for an in-memory fake.
  // MODE is a build-time constant, so production builds drop this branch.
  if (import.meta.env.MODE === 'e2e') {
    const { installE2EHarness } = await import('./testing/e2eHarness');
    installE2EHarness();
  }
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}

void boot();
