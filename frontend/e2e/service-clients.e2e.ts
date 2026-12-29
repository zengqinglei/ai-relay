import { expect, test } from '@playwright/test';

import { admin, authStatePath } from './support/accounts';

test.use({ storageState: authStatePath(admin()) });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('app_lang', 'en'));
});

test(
  'registers a service API, grants it to an internal client, refuses deleting its owner and disables it',
  { tag: ['@crud', '@proves:main-flow'] },
  async ({ page }) => {
    const stamp = Date.now();
    const clientId = `e2e-owner-${stamp}`;
    const apiName = `e2e.orders${stamp}`;

    // 所属客户端只能是内部服务：先建一个，密钥只显示这一次
    await page.goto('/platform/open-applications?tab=clients');
    await page.getByRole('button', { name: 'New machine client' }).click();
    await page.getByRole('menuitem', { name: 'Internal service' }).click();
    const createClient = page.getByRole('dialog');
    await createClient.getByLabel('Client ID').fill(clientId);
    await createClient.getByRole('button', { name: 'Save' }).click();
    // 新建对话框收起与密钥对话框打开有重叠：按标题取密钥对话框
    const secretDialog = page.getByRole('dialog', { name: 'Client credentials created' });
    await expect(secretDialog).toBeVisible();
    await secretDialog.getByRole('button', { name: 'Close', exact: true }).first().click();
    await expect(secretDialog).toBeHidden();
    const clientRow = page.getByRole('row').filter({ hasText: clientId });
    await expect(clientRow).toBeVisible();

    // 新建服务 API，所属客户端选刚建的内部服务
    await page.getByRole('tab', { name: 'Service APIs' }).click();
    await expect(page).toHaveURL(/tab=apis/);
    await page.getByRole('button', { name: 'New service API' }).click();
    const createApi = page.getByRole('dialog');
    await createApi.getByLabel('Name (scope)').fill(apiName);
    await createApi.getByLabel('Audience').fill(`https://${apiName}.e2e.internal`);
    await createApi.getByLabel('Owner client').click();
    await page.getByRole('option', { name: clientId }).click();
    await createApi.getByRole('button', { name: 'Save' }).click();
    const apiRow = page.getByRole('row').filter({ hasText: apiName });
    await expect(apiRow).toBeVisible();

    // 把这个 API 授予客户端：按 API 勾选，不接触原始权限串
    await page.getByRole('tab', { name: 'Machine clients' }).click();
    await clientRow.getByRole('button', { name: 'Edit' }).click();
    const editClient = page.getByRole('dialog');
    await editClient.getByRole('checkbox', { name: apiName }).click();
    await editClient.getByRole('button', { name: 'Save' }).click();
    await expect(editClient).toBeHidden();

    // 仍是所属客户端时删除被拒，错误说明列出它拥有的 API，客户端还在
    await clientRow.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'OK' }).click();
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: apiName })).toBeVisible();
    await expect(clientRow).toBeVisible();

    // 服务 API 没有删除，只能停用
    await page.getByRole('tab', { name: 'Service APIs' }).click();
    await apiRow.getByRole('button', { name: 'Edit' }).click();
    const editApi = page.getByRole('dialog');
    await editApi.getByLabel('Disabled').click();
    await editApi.getByRole('button', { name: 'Save' }).click();
    await expect(apiRow.getByText('Disabled')).toBeVisible();
  },
);
