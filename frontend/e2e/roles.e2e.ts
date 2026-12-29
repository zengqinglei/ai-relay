import { expect, test } from '@playwright/test';

import { admin, authStatePath } from './support/accounts';

test.use({ storageState: authStatePath(admin()) });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('app_lang', 'en'));
});

test(
  'creates, edits and deletes a role',
  { tag: ['@crud', '@proves:main-flow'] },
  async ({ page }) => {
    const name = `e2e_${Date.now()}`;
    const displayName = `Role ${name}`;
    const renamed = `${displayName} renamed`;
    // 外壳带内容安全策略，单测与 ng serve 都没有这个响应头：在部署形态的主流程里确认没有拦到自己的资源
    const blocked: string[] = [];
    page.on('console', (message) => {
      if (message.text().includes('Content Security Policy')) blocked.push(message.text());
    });
    await page.goto('/platform/roles');

    await page.getByRole('button', { name: 'New role' }).click();
    const createDialog = page.getByRole('dialog');
    await createDialog.getByLabel('Name', { exact: true }).fill(name);
    await createDialog.getByLabel('Display name').fill(displayName);
    await createDialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('row').filter({ hasText: displayName })).toBeVisible();

    await page.getByRole('button', { name: `Edit - ${displayName}` }).click();
    const editDialog = page.getByRole('dialog');
    await editDialog.getByLabel('Display name').fill(renamed);
    await editDialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('row').filter({ hasText: renamed })).toBeVisible();

    await page.getByRole('button', { name: `Delete - ${renamed}` }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByRole('row').filter({ hasText: renamed })).toHaveCount(0);
    expect(blocked).toEqual([]);
  },
);
