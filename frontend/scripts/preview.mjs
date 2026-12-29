import { mkdir, readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';

const live = process.env.PREVIEW_URL;
const base = new URL(live || 'http://localhost/ai-relay/');
const root = resolve('dist/airelay-web/browser');
const types = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
const variants = [
  ['desktop', 1440, 1000, 'light', 'zh-CN'],
  ['dark', 1440, 1000, 'dark', 'zh-CN'],
  ['mobile', 390, 844, 'light', 'zh-CN'],
  ['english', 1440, 1000, 'light', 'en'],
  ['viewer', 1440, 1000, 'light', 'zh-CN'],
];

await mkdir('screenshots', { recursive: true });
const browser = await chromium.launch();
const issues = [];
try {
  for (const [name, width, height, mode, lang] of variants) {
    const page = await browser.newPage({ viewport: { width, height }, locale: 'en-US' });
    page.setDefaultTimeout(15000);
    const issue = (kind) => issues.push(name + ' ' + kind);
    page.on('console', (message) => {
      if (message.type() === 'error') {
        const kind =
          message
            .text()
            .match(
              /NG\d+|Global error caught|ViewTransition|Failed to load resource|TypeError|ExpressionChanged|AbortError|Failed to execute|permission|ARIA|blocked|Error|transition|Content Security Policy/i,
            )?.[0] ?? 'unclassified';
        issue(
          'console ' +
            kind +
            ' ' +
            new URL(page.url()).hash.split('?')[0] +
            ' line ' +
            message.location().lineNumber,
        );
      }
    });
    page.on('pageerror', (error) => issue('exception ' + error.name));
    page.on('response', (response) => {
      if (response.status() >= 400)
        issue(response.status() + ' ' + new URL(response.url()).pathname);
    });
    page.on('requestfailed', (request) => {
      if (request.failure()?.errorText !== 'net::ERR_ABORTED')
        issue('request failed ' + new URL(request.url()).pathname);
    });
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (
        url.origin !== base.origin ||
        !url.pathname.startsWith(base.pathname) ||
        /\/(api|connect|v1)\//.test(url.pathname)
      ) {
        issue('unexpected network request ' + url.pathname);
        return route.abort();
      }
      if (live) return route.continue();
      const path = resolve(root, url.pathname.slice(base.pathname.length) || 'index.html');
      if (!path.startsWith(root + '/')) return route.abort();
      try {
        const body = await readFile(path);
        return route.fulfill({
          body,
          contentType: types[extname(path)] || 'application/octet-stream',
        });
      } catch {
        return route.fulfill({ status: 404 });
      }
    });
    await page.addInitScript(
      ({ lang, mode }) => {
        if (lang === 'en') localStorage.setItem('app_lang', lang);
        localStorage.setItem('theme_config', JSON.stringify({ mode }));
      },
      { lang, mode },
    );
    const shot = async (id) => {
      await page.waitForLoadState('networkidle');
      const pending = page.locator(
        '[data-slot="skeleton"]:visible,[aria-busy="true"]:visible,[data-sonner-toast]:visible,[role="status"][data-toast]:visible',
      );
      await expect(pending).toHaveCount(0, { timeout: 15000 });
      await expect(page.getByTestId('system-switcher')).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      if (lang === 'en') {
        const clipped = await page.evaluate(() => {
          const fields = document.querySelectorAll(
            'table thead th,table tbody td:is([data-column-type="datetime"],[data-column-type="actions"],[data-numeric])',
          );
          const failures = new Set();
          for (const cell of fields) {
            if (!cell.offsetWidth || cell.closest('[aria-hidden="true"]')) continue;
            const parts = [cell, ...cell.querySelectorAll('button,.truncate')];
            if (
              parts.some(
                (el) => el.offsetWidth && el.clientWidth > 1 && el.scrollWidth > el.clientWidth + 1,
              )
            ) {
              failures.add(cell.tagName + '#' + cell.cellIndex + '-' + cell.dataset.columnType);
            }
          }
          return [...failures];
        });
        if (clipped.length) issue('clipped ' + id + ' ' + clipped.join(','));
      }
      await page.screenshot({
        path: 'screenshots/' + name + '-' + id + '.png',
        fullPage: true,
        animations: 'disabled',
      });
      const valid = await page.evaluate(
        ({ mode, lang }) => {
          const el = document.documentElement;
          return (
            el.scrollWidth <= el.clientWidth &&
            el.lang === lang &&
            el.classList.contains('dark') === (mode === 'dark')
          );
        },
        { mode, lang },
      );
      if (!valid) issue('layout, language or theme ' + id);
    };
    try {
      if (name === 'viewer')
        await page.addInitScript(() => sessionStorage.setItem('previewRole', 'viewer'));
      if (name !== 'viewer') {
        await page.goto(base.href + (name === 'desktop' ? '#/landing' : '#/'));
        await page.locator('app-landing h1').waitFor();
        await page.locator('app-landing code').first().waitFor();
        await expect(page.getByTestId('preview-badge')).toBeVisible();
        await expect(page.locator('app-landing a[href$="/auth/register"]').first()).toBeVisible();
        await shot('landing');
        if (name === 'desktop') {
          const language = page.locator('app-landing app-language-switcher button');
          for (const [label, locale] of [
            ['English', 'en'],
            ['中文', 'zh-CN'],
          ]) {
            await language.focus();
            await page.keyboard.press('Enter');
            await page.getByRole('menuitem', { name: label, exact: true }).press('Enter');
            await expect(page.locator('html')).toHaveAttribute('lang', locale);
          }
          await page.emulateMedia({ reducedMotion: 'reduce' });
          const theme = page.locator('app-landing app-theme-mode-toggle button');
          const initial = await theme.getAttribute('aria-label');
          await theme.press('Enter');
          await expect(theme).not.toHaveAttribute('aria-label', initial);
          await theme.press('Enter');
          await expect(page.locator('html')).toHaveClass(/\bdark\b/);
          await theme.press('Enter');
          await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
        }
        await page
          .locator('app-landing')
          .getByRole('button', { name: 'Gemini', exact: true })
          .click();
        await expect(page.locator('app-landing code').first()).toContainText('/v1beta/');
        await page.goto(base.href + '#/auth/register');
        await page.locator('app-register #username').waitFor();
        await shot('register');
        await page.goto(base.href + '#/auth/forgot-password');
        await page.locator('app-forgot-password #email').waitFor();
        await shot('forgot');
        if (name === 'desktop') {
          await page.evaluate(() => sessionStorage.setItem('previewRegistration', 'closed'));
          await page.reload();
          await page.locator('app-forgot-password').waitFor();
          await page.goto(base.href + '#/auth/register');
          await page.getByTestId('registration-closed').waitFor();
          await expect(page.locator('app-register form')).toHaveCount(0);
          await shot('register-closed');
          await page.goto(base.href + '#/');
          await page.locator('app-landing h1').waitFor();
          await expect(page.locator('app-landing a[href$="/auth/register"]')).toHaveCount(0);
          await shot('landing-closed');
          await page.goto(base.href + '#/auth/login');
          await page.getByTestId('login-test-account').waitFor();
          await expect(page.getByTestId('register-prompt')).toHaveCount(0);
          await shot('login-closed');
          await page.evaluate(() => sessionStorage.removeItem('previewRegistration'));
          await page.reload();
        }
      }
      await page.goto(base.href + '#/auth/login');
      const demo = page.getByTestId('login-test-account');
      await expect(demo).toBeVisible({ timeout: 15000 });
      await expect(page.getByTestId('register-prompt')).toBeVisible();
      await shot('login');
      await demo.click();
      await page.waitForURL(/#\/platform/);
      if (name === 'viewer') {
        for (const section of ['accounts', 'groups', 'subscriptions', 'usage']) {
          await page.goto(base.href + '#/platform/' + section);
          await page
            .locator('app-' + section + ' tbody tr')
            .first()
            .waitFor();
          await page
            .locator('app-' + section + ' tbody td')
            .first()
            .waitFor();
          await page
            .getByText(
              section === 'accounts'
                ? 'Atlas · OpenAI 1'
                : section === 'groups'
                  ? 'Production'
                  : section === 'subscriptions'
                    ? 'Atlas'
                    : 'gpt-4.1',
              { exact: true },
            )
            .first()
            .waitFor();
          await shot('readonly-' + section);
          await expect(
            page.locator('[data-testid$="-new"], [data-testid$="-edit"], [data-testid$="-toggle"]'),
          ).toHaveCount(0);
        }
        await page.goto(base.href + '#/platform/roles');
        await page.locator('app-forbidden').waitFor();
        await shot('forbidden');
        await page.goto(base.href + '#/workspace/dashboard');
        await page.getByTestId('relay-summary').waitFor();
        await page.locator('app-relay-dashboard app-list-empty').first().waitFor();
        await expect(page.getByTestId('recent-row')).toHaveCount(0);
        await expect(page.getByTestId('relay-summary')).not.toContainText('0%');
        await shot('empty-workspace');
        for (const path of ['subscriptions', 'usage']) {
          await page.goto(base.href + '#/workspace/' + path);
          const empty = page.locator('app-' + path + ' app-list-empty');
          await empty.waitFor();
          await expect(empty.getByRole('alert')).toHaveCount(0);
          await shot('empty-' + path);
        }
        continue;
      }
      await page.getByTestId('relay-summary').waitFor();
      await expect(
        page.locator('app-relay-dashboard tanstack-chart:not([aria-hidden])').first(),
      ).toBeVisible();
      await expect(page.getByText('Gemini 2.5 Pro', { exact: true })).toBeVisible();
      await shot('dashboard');
      await page.getByTestId('dashboard-range').locator('button').last().click();
      await page.waitForURL(/startDate=/);
      await page.goto(base.href + '#/platform/users');
      await page.reload();
      await page
        .locator('app-user-table tbody')
        .getByText('Demo 01', { exact: true })
        .first()
        .waitFor();
      await shot('users');
      for (const [path, tag] of [
        ['roles', 'app-role-table'],
        ['open-applications', 'app-open-application-table'],
        ['operation-records', 'app-operation-record-table'],
      ]) {
        await page.goto(base.href + '#/platform/' + path);
        await page
          .locator(tag + ' tbody td')
          .first()
          .waitFor();
        if (path === 'open-applications' && width >= 1280) {
          const count = page.getByTestId('permission-count').first();
          await expect(count).toBeVisible();
          await expect(count).toHaveText(/^\+\d+$/);
          await expect
            .poll(() =>
              count.evaluate(
                (el) =>
                  el.getBoundingClientRect().right <=
                  el.closest('td').getBoundingClientRect().right + 1,
              ),
            )
            .toBeTruthy();
        }
        await shot(path);
      }
      await page.goto(base.href + '#/platform/settings');
      await page.locator('app-system-settings').waitFor();
      await shot('settings');
      await page.goto(base.href + '#/workspace/settings/profile');
      await page.locator('#profile-username').waitFor();
      await shot('profile');
      for (const [route, selector, id] of [
        ['workspace/settings/security', 'app-security-panel', 'security'],
        [
          'workspace/settings/preferences',
          'app-personal-settings app-setting-section',
          'preferences',
        ],
        ['platform/sign-ins', 'app-dashboard', 'sign-ins'],
        ['page-unavailable', 'app-not-found', 'not-found'],
      ]) {
        await page.goto(base.href + '#/' + route);
        await page.locator(selector).waitFor();
        await shot(id);
      }
      await page.evaluate(() => sessionStorage.setItem('previewListFailure', 'groups'));
      await page.goto(base.href + '#/platform/groups');
      const retry = page.getByTestId('list-retry');
      await retry.waitFor();
      await shot('load-error');
      await retry.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByText('Production', { exact: true }).first()).toBeVisible();
      await expect(retry).toHaveCount(0);
      await page.goto(base.href + '#/platform/accounts');
      await page.locator('app-accounts tbody tr').filter({ hasText: 'Atlas' }).first().waitFor();
      await expect(page.locator('app-accounts tbody')).not.toContainText(/group-\d+/);
      if (width >= 1280) await expect(page.locator('app-accounts tbody')).toContainText('Research');
      await shot('accounts');
      const accountAction = async (action) => {
        if (width < 640) await page.getByTestId('account-more').first().click();
        await page
          .getByTestId('account-' + action)
          .first()
          .click();
      };
      await accountAction('edit');
      const input = page.locator('#editor-name');
      await expect(input).toHaveValue(/Atlas/);
      await expect(page.locator('#account-groups')).toContainText('Production');
      await shot('account-edit');
      if (name === 'desktop') {
        await input.focus();
        await page.keyboard.press('Tab');
        await expect(input).not.toBeFocused();
        await page.keyboard.press('Shift+Tab');
        await expect(input).toBeFocused();
      }
      const originalName = await input.inputValue();
      await input.fill('Atlas review');
      await page.getByTestId('account-save').click();
      await page.getByText('Atlas review', { exact: true }).waitFor();
      await accountAction('edit');
      await input.fill(originalName);
      await page.getByTestId('account-save').click();
      await page.getByText(originalName, { exact: true }).first().waitFor();
      await accountAction('details');
      await page.locator('[hlmSheetTitle]').waitFor();
      await shot('account-details');
      await page.keyboard.press('Escape');
      await page.waitForURL(/accounts$/);
      await page.locator('[hlmSheetTitle]').waitFor({ state: 'hidden' });
      await page.getByTestId('account-more').first().click();
      await page.getByTestId('account-test').click();
      const chooseModel = async (id, value, custom = false) => {
        await page.locator('#' + id).click();
        await page.locator('#' + id + '-search').fill(value);
        if (custom) await page.getByTestId('custom-model-option').click();
        else
          await page.locator('hlm-combobox-item').getByText(value, { exact: true }).first().click();
        await expect(page.locator('#' + id)).toContainText(value);
      };
      await chooseModel('test-model', 'gpt-4.1');
      await page.locator('#test-message').fill('Hello');
      await page.getByTestId('test-send').click();
      await expect(page.getByTestId('test-output')).toContainText('OK');
      await shot('account-test');
      if (name === 'desktop') {
        await page.evaluate(() => sessionStorage.setItem('previewModelFailure', 'error'));
        await page.getByTestId('test-send').click();
        await expect(page.getByTestId('test-diagnostic')).toHaveText('Hidden diagnostic');
      }
      await page.keyboard.press('Escape');
      await page.locator('#test-model').waitFor({ state: 'hidden' });
      if (width < 640) await page.getByTestId('account-more').nth(1).click();
      await page
        .getByTestId('account-edit')
        .nth(width < 640 ? 0 : 1)
        .click();
      await page.getByTestId('account-authorize').click();
      await page.getByTestId('demo-authorized').waitFor();
      await shot('account-auth');
      await page.keyboard.press('Escape');
      await input.waitFor({ state: 'hidden' });
      await accountAction('edit');
      await page.locator('#account-models').click();
      await page.getByRole('option', { name: 'gpt-4.1', exact: true }).click();
      await page.keyboard.press('Escape');
      await page.getByTestId('add-mapping').click();
      await chooseModel('model-from-0', 'standard', true);
      await chooseModel('model-to-0', 'gpt-4.1');
      await shot('account-mapping');
      await page.keyboard.press('Escape');
      await page
        .getByRole('button', { name: lang === 'en' ? 'Discard changes' : '放弃修改' })
        .click();
      await input.waitFor({ state: 'hidden' });
      for (const section of ['groups', 'subscriptions', 'usage']) {
        await page.goto(base.href + '#/platform/' + section);
        await page
          .locator('app-' + section + ' tbody tr')
          .first()
          .waitFor();
        const open = async (action) => {
          if (width < 640 && section !== 'usage')
            await page
              .getByTestId(section + '-more')
              .first()
              .click();
          await page
            .getByTestId(section + '-' + action)
            .first()
            .click();
        };
        await page
          .locator('app-' + section + ' tbody button')
          .first()
          .waitFor();
        await shot(section);
        if (section === 'groups' && width >= 1280) {
          await page.getByTestId('protocol-count').first().click();
          await expect(page.getByTestId('readonly-list').locator('li')).toHaveCount(4);
          await shot('group-protocols');
          await page.keyboard.press('Escape');
          await page.getByTestId('readonly-list-panel').waitFor({ state: 'hidden' });
        }
        if (section === 'usage' && width >= 1280) {
          const amount = page.getByTestId('usage-charge').first();
          await expect(amount).toHaveText(/\.\d{6}$/);
          await expect(amount).toHaveCSS('text-align', /right|end/);
        }
        if (section !== 'usage') {
          await open('edit');
          await page.locator('#editor-name').waitFor();
          if (section === 'subscriptions') {
            const date = page.locator('app-date-time-field hlm-date-picker-trigger');
            const clock = page.locator('app-date-time-field input');
            if (lang === 'zh-CN') {
              await expect(date).toHaveText(/\d{4}-\d{2}-\d{2}/);
              await expect(clock).toHaveValue(/^\d\d:\d\d$/);
            } else {
              await expect(date).toHaveText(/[a-z]{3}/i);
              await expect(clock).toHaveValue(/[AP]M/i);
            }
          }
          await shot(section + '-edit');
          await page.keyboard.press('Escape');
          await page.locator('#editor-name').waitFor({ state: 'hidden' });
        }
        if (section !== 'groups') {
          await open('details');
          await page
            .getByTestId(section + '-drawer')
            .locator('dl')
            .waitFor();
          await shot(section + '-details');
          await page.keyboard.press('Escape');
          await page.waitForURL((url) => url.hash.endsWith('/' + section));
        }
      }

      await page.goto(base.href + '#/workspace/dashboard');
      await page.getByTestId('recent-row').first().waitFor();
      await expect(
        page.locator('app-relay-dashboard tanstack-chart:not([aria-hidden])').first(),
      ).toBeVisible();
      await shot('workspace');
      await page.getByTestId('recent-row').first().click();
      await page.getByTestId('usage-drawer').locator('dl').waitFor();
      await expect(page.getByTestId('usage-drawer').getByTestId('upstream-account')).toHaveCount(0);
      await expect(page.getByTestId('usage-drawer').getByTestId('upstream-request')).toHaveCount(0);
      await shot('my-usage-detail');
      await page.keyboard.press('Escape');
      await page.getByTestId('usage-drawer').waitFor({ state: 'hidden' });
      for (const section of ['subscriptions', 'usage']) {
        await page.goto(base.href + '#/workspace/' + section);
        await page
          .locator('app-' + section + ' tbody button')
          .first()
          .waitFor();
        await expect(page.locator('app-' + section + ' tbody')).not.toContainText('Beacon');
        if (section === 'usage') await expect(page.getByTestId('usage-auth')).toHaveCount(0);
        await shot('my-' + section);
        if (name === 'desktop') {
          await page.reload();
          await page
            .locator('app-' + section + ' tbody button')
            .first()
            .waitFor();
          await expect(page.locator('app-' + section + ' tbody')).not.toContainText('Beacon');
        }
      }
      await page.goto(base.href + '#/workspace/chat');
      await page.getByTestId('chat-reply').first().waitFor();
      if (name === 'desktop') {
        await expect(page.getByTestId('session').first()).toContainText('AI Relay');
        await expect(page.getByTestId('session').first()).not.toContainText('**');
        const compose = async (target) => {
          for (const state of [
            { isComposing: true, keyCode: 13 },
            { isComposing: false, keyCode: 229 },
          ]) {
            await target.dispatchEvent('keydown', { key: 'Enter', bubbles: true, ...state });
          }
        };
        await page.getByTestId('chat-rename').click();
        const title = page.getByTestId('chat-title');
        await title.fill('Review');
        await compose(title);
        await expect(title).toBeVisible();
        await title.press('Enter');
        await expect(title).toHaveCount(0);
        await expect(page.getByTestId('session').first()).toContainText('Review');
        const input = page.getByTestId('chat-input');
        await input.fill('Hello');
        await compose(input);
        await expect(input).toHaveValue('Hello');
        await input.press('End');
        await input.press('Shift+Enter');
        await expect(input).toHaveValue('Hello\n');
      }
      await page.getByTestId('chat-new').click();
      await expect(page.getByTestId('chat-reply')).toHaveCount(0);
      await page.getByTestId('chat-input').fill('Hello');
      await page.getByTestId('chat-input').press('Enter');
      await expect(page.getByTestId('chat-reply').last()).toContainText('Streaming');
      await expect(page.getByTestId('chat-reply').last()).toContainText('OK');
      await shot('chat');
      await page.getByTestId('chat-input').fill('Cancel');
      await page.getByTestId('chat-send').click();
      await page.getByTestId('chat-stop').click();
      await expect(page.getByTestId('chat-send')).toBeVisible();
      if (name === 'desktop') {
        const ask = async (mode) => {
          await page.evaluate((value) => sessionStorage.setItem('previewStream', value), mode);
          await page.getByTestId('chat-input').fill('Review');
          await page.getByTestId('chat-send').click();
        };
        const image = await page.evaluate(() => {
          const canvas = document.createElement('canvas');
          canvas.width = 80;
          canvas.height = 60;
          const context = canvas.getContext('2d');
          context.fillStyle = '#3377bb';
          context.fillRect(0, 0, 80, 60);
          return canvas.toDataURL().split(',')[1];
        });
        await page.getByTestId('chat-file').setInputFiles({
          name: 'sample.png',
          mimeType: 'image/png',
          buffer: Buffer.from(image, 'base64'),
        });
        await page.getByTestId('remove-image').waitFor();
        await ask('error');
        await page.getByTestId('retry-chat').waitFor();
        await expect(page.getByTestId('sent-image')).toBeVisible();
        await expect(page.getByTestId('chat-reply').last()).toContainText('Streaming');
        await expect(page.getByTestId('chat-reply').last().getByTestId('retry-chat')).toBeVisible();
        await expect(page.getByTestId('chat-reply').last()).not.toContainText('OK');
        await expect(page.getByTestId('chat-error')).toHaveText('服务暂时不可用，请稍后重试');
        await expect(page.getByTestId('chat-reply').last()).not.toContainText('Hidden diagnostic');
        await shot('chat-interrupted');
        await page.getByTestId('retry-chat').click();
        await page.getByTestId('chat-stop').waitFor();
        await page.getByTestId('chat-send').waitFor();
        await ask('disconnect');
        await page.getByTestId('retry-chat').waitFor();
        await page.getByTestId('retry-chat').click();
        await page.getByTestId('chat-stop').waitFor();
        await page.getByTestId('chat-send').waitFor();
        await expect(page.getByTestId('retry-chat')).toHaveCount(0);
        await expect(page.getByTestId('chat-reply').last()).toContainText('OK');
        await ask('invalid');
        await expect(page.getByTestId('chat-error')).toHaveText('<b>Check input</b>');
        await expect(page.getByTestId('chat-error').locator('b')).toHaveCount(0);
        await shot('chat-invalid');
        await page.getByTestId('edit-chat').click();
        await expect(page.getByTestId('chat-input')).toHaveValue('Review');
        await page.getByTestId('chat-input').fill('Revised');
        await page.getByTestId('chat-send').click();
        await expect(page.getByTestId('chat-reply').last()).toContainText('OK');
        await expect(page.getByTestId('retry-chat')).toHaveCount(0);
        await ask('long');
        const scroll = page.getByTestId('chat-scroll');
        await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
        await page.getByTestId('chat-send').waitFor();
        await expect
          .poll(() => scroll.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
          .toBeLessThan(5);
        await shot('chat-long');
        await ask('long');
        await page.getByTestId('chat-stop').waitFor();
        await page.getByTestId('session').nth(1).click();
        await expect(page.getByTestId('chat-reply').first()).toContainText('AI Relay');
        await expect(page.getByTestId('chat-stop')).toHaveCount(0);
        await page.getByTestId('session').first().click();
        await page.getByTestId('sent-image').first().waitFor();
        await ask('error');
        await page.getByTestId('retry-chat').waitFor();
        await page.getByTestId('session').nth(1).click();
        await expect(page.getByTestId('chat-reply').first()).toContainText('AI Relay');
        await expect(page.getByTestId('retry-chat')).toHaveCount(0);
      }
    } catch (error) {
      await page.screenshot({ path: 'screenshots/' + name + '-failure.png' });
      console.error(name, new URL(page.url()).hash.split('?')[0], issues);
      throw error;
    } finally {
      await page.close();
    }
  }
  expect(issues).toEqual([]);
} finally {
  await browser.close();
}
