import { defineConfig, devices } from '@playwright/test';

/**
 * UI tests: the real React app in headless WebKit (the engine behind the
 * macOS app's WKWebView) with the Tauri backend replaced by an in-memory
 * fake (src/testing/fakeBackend.ts). Input is synthetic and goes to the
 * page, not the OS: nothing appears on screen and the mouse is untouched.
 *
 *   npm run e2e            run everything
 *   npm run e2e -- --ui    Playwright's inspector, to watch or debug a spec
 */
const PORT = 1431;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list']],
  timeout: 30_000,
  expect: { timeout: 5_000 },
  use: {
    baseURL: `http://localhost:${PORT}`,
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } } }],
  webServer: {
    command: `npx vite --mode e2e --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
