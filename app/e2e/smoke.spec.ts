import { expect, test } from '@playwright/test';

test('app shell loads with a page language and the shared time formatter', async ({ page }, info) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', /^[a-z]{2}/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('DIORAMA');
  await expect(page.getByTestId('present')).toContainText('2000');
  await page.screenshot({ path: `test-results/shots/smoke-${info.project.name}.png` });
});
