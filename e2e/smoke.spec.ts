import { test, expect } from './fixtures';

test('app boots on the fake backend and lists a seeded project', async ({ page }) => {
  await page.addInitScript(() => {
    window.__E2E_SETUP__ = (backend) => {
      backend.seedProject('Seeded trip');
    };
  });
  await page.goto('/');
  await expect(page.getByText('Seeded trip')).toBeVisible();
});

test('a seeded project opens with its photo drawn on the canvas', async ({ app }) => {
  await app.open({ photos: [{ photo: 'landscape', x: 100, y: 200, width: 600, height: 400 }] });
  const box = await app.box('photo-0');
  expect(box.width).toBeGreaterThan(50);
  expect(await app.element('photo-0')).toMatchObject({ x: 100, y: 200 });
});
