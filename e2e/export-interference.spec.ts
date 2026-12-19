import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';
import type { Project } from '../src/types';
import {
  ALL_QUADRANTS,
  EXPORT_FOLDER,
  expectPhotoOnEverySlide,
  exportedFiles,
  onePhotoPerSlide,
  photoColoursIn,
  startExport,
  waitForExportProgress,
  waitForExportsToSettle,
} from './exportHelpers';

/**
 * What else the user can do while an export runs, and what must still hold:
 * the export finishes, every slide shows exactly what the project looked
 * like when Export was pressed, and nothing else the user did is lost.
 *
 * Actions that can interfere with a running export:
 *   leaving the project   — go Home, switch to another project, close its tab
 *   changing the project  — edit, delete photos, undo
 *   removing the project  — delete it from Home
 *   more exports          — another project's export at the same time;
 *                           cancel and export again
 *   quitting the app      — must ask first, or the export is silently lost
 *
 * Writes are slowed (WRITE_DELAY_MS per slide) so each action lands while the
 * export is genuinely mid-way, and every test asserts that it did.
 */

const SLIDES = 6;
const WRITE_DELAY_MS = 300;
const OTHER = {
  name: 'Other',
  photos: [
    { photo: 'portrait' as const, x: 50, y: 50, width: 300, height: 450 },
    { photo: 'square' as const, x: 400, y: 400, width: 300, height: 300 },
  ],
};

/** Start a slowed export of every slide and wait until it's under way. */
async function startSlowExport(page: Page, slides = SLIDES): Promise<void> {
  await page.evaluate((ms) => window.__e2e!.backend.delay('write_export_slide', ms), WRITE_DELAY_MS);
  await startExport(page, slides);
  await waitForExportProgress(page, 1);
}

async function expectStillExporting(page: Page): Promise<void> {
  expect(await exportedFiles(page), 'the action should land while the export is still running').toEqual([]);
}

async function goHome(page: Page): Promise<void> {
  await page.locator('[data-tab-id]').first().click();
  await expect(page.getByRole('heading', { name: 'Photogram' })).toBeVisible();
}

async function expectCompleteExport(page: Page, name: string, slides = SLIDES): Promise<void> {
  await waitForExportsToSettle(page);
  const files = (await exportedFiles(page)).filter((file) => file.includes(`/${name}_`));
  expect(files).toEqual(Array.from({ length: slides }, (_, i) => `${EXPORT_FOLDER}/${name}_${i + 1}.png`));
  await expectPhotoOnEverySlide(page, files);
}

/** What the backend has on disk for the project named `name`. */
async function savedByName(page: Page, name: string): Promise<Project | undefined> {
  return page.evaluate((projectName) => {
    const { backend, stores } = window.__e2e!;
    const id = stores.projects.getState().projects.find((p) => p.name === projectName)?.id;
    return id ? backend.savedProject(id) : undefined;
  }, name);
}

async function askMessages(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    window.__e2e!.backend.callsOf('plugin:dialog|ask').map((args) => (args as { message: string }).message)
  );
}

test.describe('leaving the project mid-export', () => {
  test('going Home', async ({ app, page }) => {
    await app.open(onePhotoPerSlide('Long', SLIDES));
    await startSlowExport(page);
    await goHome(page);
    await expectStillExporting(page);
    await expectCompleteExport(page, 'Long');
  });

  test('switching to another project', async ({ app, page }) => {
    await app.open(onePhotoPerSlide('Long', SLIDES), { also: [OTHER] });
    await startSlowExport(page);
    await goHome(page);
    await page.getByText('Other', { exact: true }).dblclick();
    await app.waitForImage('photo-0');
    await expectStillExporting(page);
    await expectCompleteExport(page, 'Long');
  });

  test('closing its tab, then reopening it', async ({ app, page }) => {
    await app.open(onePhotoPerSlide('Long', SLIDES));
    await startSlowExport(page);
    await page.locator('[data-tab-id]').nth(1).hover();
    await page.getByRole('button', { name: 'Close Long' }).click();
    await expectStillExporting(page);
    await expectCompleteExport(page, 'Long');
    // The project the export held is intact and opens normally.
    await page.getByRole('heading', { name: 'Long', exact: true }).dblclick();
    await app.waitForImage('photo-0');
    expect((await app.project()).elements).toHaveLength(SLIDES);
  });
});

test.describe('changing the project mid-export', () => {
  test('edits made during the export are saved but not exported', async ({ app, page }) => {
    await app.open(onePhotoPerSlide('Long', SLIDES));
    await startSlowExport(page);
    await app.click('photo-0');
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Shift+ArrowDown');
    // The last slide is off-screen; select its photo as the Layers panel does.
    await page.evaluate((id) => window.__e2e!.stores.element.getState().selectElement(id), `photo-${SLIDES - 1}`);
    await page.keyboard.press('Backspace');
    await expectStillExporting(page);

    await expectCompleteExport(page, 'Long');
    const saved = await app.saved();
    expect(saved.elements.find((e) => e.id === 'photo-0')!.y).toBe(220);
    expect(saved.elements.some((e) => e.id === `photo-${SLIDES - 1}`)).toBe(false);
  });

  test('undo during the export does not change what is exported', async ({ app, page }) => {
    await app.open(onePhotoPerSlide('Long', SLIDES));
    // An edit before Export, so undo has something to take back.
    await app.click('photo-0');
    await page.keyboard.press('Backspace');
    await expect.poll(async () => (await app.project()).elements.length).toBe(SLIDES - 1);
    await startSlowExport(page);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await app.project()).elements.length).toBe(SLIDES);
    await expectStillExporting(page);

    await waitForExportsToSettle(page);
    const files = await exportedFiles(page);
    expect(files).toHaveLength(SLIDES);
    const colours = await photoColoursIn(page, files);
    // Slide 1's photo was deleted when Export was pressed: background only.
    expect(colours[0]).toEqual(['white', 'white', 'white', 'white']);
    expect(colours.slice(1)).toEqual(files.slice(1).map(() => ALL_QUADRANTS));
  });
});

test('deleting the project from Home mid-export still finishes the export', async ({ app, page }) => {
  await app.open(onePhotoPerSlide('Long', SLIDES));
  await startSlowExport(page);
  await goHome(page);
  await page.getByRole('button', { name: 'Project options' }).first().click();
  await page.locator('button', { hasText: /^Delete$/ }).first().click();
  await page.getByRole('button', { name: 'Delete', exact: true }).last().click();
  await expect(page.getByRole('heading', { name: 'Long', exact: true })).toHaveCount(0);
  await expectStillExporting(page);
  await expectCompleteExport(page, 'Long');
});

test('two projects exporting at once both come out complete', async ({ app, page }) => {
  await app.open(onePhotoPerSlide('First', SLIDES), { also: [onePhotoPerSlide('Second', SLIDES)] });
  await startSlowExport(page);
  await goHome(page);
  await page.getByText('Second', { exact: true }).dblclick();
  await app.waitForImage('photo-0');
  await startExport(page, SLIDES);
  await expectCompleteExport(page, 'First');
  await expectCompleteExport(page, 'Second');
});

test('cancelling and immediately exporting again produces a full set', async ({ app, page }) => {
  await app.open(onePhotoPerSlide('Again', SLIDES));
  await startSlowExport(page);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await waitForExportsToSettle(page);
  await page.evaluate(() => window.__e2e!.backend.delay('write_export_slide', 0));
  await startExport(page, SLIDES);
  await expectCompleteExport(page, 'Again');
});

test.describe('quitting', () => {
  test('mid-export asks first; Keep Exporting lets the export finish', async ({ app, page }) => {
    await app.open(onePhotoPerSlide('Long', SLIDES));
    await startSlowExport(page);
    await page.evaluate(() => window.__e2e!.backend.queueDialog(false)); // "Keep Exporting"
    await page.evaluate(() => window.__e2e!.emit('app:quit-requested'));
    await expect.poll(() => page.evaluate(() => window.__e2e!.backend.callsOf('cancel_quit').length)).toBe(1);
    expect((await askMessages(page))[0]).toContain('Exporting "Long" hasn\'t finished');
    await expectCompleteExport(page, 'Long');
    expect(await page.evaluate(() => window.__e2e!.backend.quitFinished)).toBe(false);
  });

  test('mid-export, Quit Anyway saves pending edits and quits', async ({ app, page }) => {
    await app.open(onePhotoPerSlide('Long', SLIDES));
    await startSlowExport(page);
    await app.click('photo-0');
    await page.keyboard.press('Shift+ArrowRight');
    await page.evaluate(() => window.__e2e!.backend.queueDialog(true)); // "Quit Anyway"
    await page.evaluate(() => window.__e2e!.emit('app:quit-requested'));
    await expect.poll(() => page.evaluate(() => window.__e2e!.backend.quitFinished)).toBe(true);
    const saved = await savedByName(page, 'Long');
    expect(saved!.elements.find((e) => e.id === 'photo-0')!.x).toBe(110);
  });

  test('with no export running, saves and quits without asking', async ({ app, page }) => {
    await app.open(onePhotoPerSlide('Idle', 2));
    await app.click('photo-0');
    await page.keyboard.press('Shift+ArrowRight');
    await page.evaluate(() => window.__e2e!.emit('app:quit-requested'));
    await expect.poll(() => page.evaluate(() => window.__e2e!.backend.quitFinished)).toBe(true);
    expect(await askMessages(page)).toEqual([]);
    const saved = await savedByName(page, 'Idle');
    expect(saved!.elements.find((e) => e.id === 'photo-0')!.x).toBe(110);
  });

  test('when saving fails, asks; Keep Open stays open and keeps the edit', async ({ app, page }) => {
    await app.open(onePhotoPerSlide('Stuck', 2));
    await page.evaluate(() => window.__e2e!.backend.failNext('update_project', 50));
    await app.click('photo-0');
    await page.keyboard.press('Shift+ArrowRight');
    await page.evaluate(() => window.__e2e!.backend.queueDialog(false)); // "Keep Open"
    await page.evaluate(() => window.__e2e!.emit('app:quit-requested'));
    await expect.poll(async () => (await askMessages(page)).length, { timeout: 15_000 }).toBe(1);
    expect((await askMessages(page))[0]).toContain("couldn't be saved");
    expect(await page.evaluate(() => window.__e2e!.backend.quitFinished)).toBe(false);
    expect(await page.evaluate(() => window.__e2e!.backend.callsOf('cancel_quit').length)).toBe(1);
    expect((await app.element('photo-0'))!.x).toBe(110);
  });
});
