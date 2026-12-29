import { expect, test } from '@playwright/test';

import { authStatePath, restricted } from './support/accounts';

test.use({ storageState: authStatePath(restricted()) });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('app_lang', 'en'));
});

test(
  'opens the protected role list with a restricted session',
  { tag: ['@auth', '@proves:auth-session'] },
  async ({ page }) => {
    await page.goto('/platform/roles');
    await expect(page.getByRole('row').filter({ hasText: 'E2E viewer' })).toBeVisible();
  },
);
