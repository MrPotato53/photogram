import { test, expect } from './fixtures';

test('choosing Light in Preferences switches the theme and remembers it', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Preferences' }).click();
  await page.getByText('Light', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  const saved = await page.evaluate(() => window.__e2e!.backend.preferences.theme);
  expect(saved).toBe('light');
});
