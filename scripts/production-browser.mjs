// Only run with the isolated production stack. Never log HTTP bodies, URLs with queries or credentials.
import { readFileSync, mkdirSync } from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import { createServer, request } from 'node:http';
import { createServer as secureServer } from 'node:https';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { signIn } from '../frontend/e2e/support/accounts.ts';

const { chromium, expect } = createRequire(new URL('../frontend/package.json', import.meta.url))(
  '@playwright/test',
);
const origin = 'https://localhost:18443';
const vendor = 'http://127.0.0.1:18087';
const cases = JSON.parse(readFileSync('contracts/proxy/Cases/billing.json', 'utf8')).slice(0, 8);
const random = () => randomBytes(24).toString('hex');
const check = (condition, reason) => {
  if (!condition) {
    console.error('Check failed', reason);
    throw Error(reason);
  }
};
let phase = 'setup',
  current = null,
  mode = 'ok';
function step(name) {
  phase = name;
  console.log(name);
}
const gateway = secureServer(
  {
    key: readFileSync(process.env.RUNNER_TEMP + '/test.key'),
    cert: readFileSync(process.env.RUNNER_TEMP + '/test.crt'),
  },
  (req, res) => {
    const toApi = request(
      {
        hostname: '127.0.0.1',
        port: 18080,
        method: req.method,
        path: req.url,
        headers: {
          ...req.headers,
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'localhost:18443',
        },
      },
      (reply) => {
        res.writeHead(reply.statusCode, reply.headers);
        reply.pipe(res);
        res.on('close', () => reply.destroy());
      },
    );
    toApi.on('error', () => res.destroy());
    res.on('close', () => toApi.destroy());
    req.pipe(toApi);
  },
);
const invalidMessage = 'Please revise **input** now';
const upstream = createServer(async (req, res) => {
  req.resume();
  if (req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json');
    return res.end(
      JSON.stringify({
        object: 'list',
        data: [{ id: 'relay-demo', object: 'model', owned_by: 'local' }],
      }),
    );
  }
  const scenario = current;
  if (scenario) {
    const expected = scenario.upstream[0];
    if (req.url.split('?')[0] !== expected.target.split('?')[0]) {
      console.error('Unexpected upstream route for', scenario.id);
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, expected.reply.headers);
    if (expected.reply.body) return res.end(JSON.stringify(expected.reply.body));
    for (const chunk of expected.reply.chunks) {
      res.write(chunk);
      await delay(30);
    }
    return res.end();
  }
  if (mode === 'invalid') {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    return res.end(
      JSON.stringify({ error: { type: 'invalid_request_error', message: invalidMessage } }),
    );
  }
  if (mode === 'error') {
    res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '3' });
    return res.end(
      JSON.stringify({ error: { type: 'overloaded_error', message: 'Unavailable at ' + vendor } }),
    );
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const chunk of ['First part', ' complete']) {
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'chat',
          model: 'relay-demo',
          choices: [{ index: 0, delta: { content: chunk } }],
        }) +
        '\n\n',
    );
    if (mode === 'hold') {
      await once(res, 'close');
      return;
    }
    await delay(100);
  }
  res.end(
    'data: ' +
      JSON.stringify({
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 11, completion_tokens: 5 },
      }) +
      '\n\ndata: [DONE]\n\n',
  );
});
const endpoint = '/api/v1/';
const api = async (page, path, data, expected = [200, 201, 204]) => {
  const reply = await page.evaluate(
    async ({ url, data }) => {
      const response = await fetch(
        url,
        data === undefined
          ? {}
          : {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(data),
            },
      );
      const body = await response.text();
      return {
        status: response.status,
        json:
          body && response.headers.get('content-type')?.includes('json') ? JSON.parse(body) : null,
      };
    },
    { url: endpoint + path, data },
  );
  if (!expected.includes(reply.status)) {
    console.log('API status', path.split('/')[0].split('?')[0], reply.status);
    throw Error('unexpected response');
  }
  return reply.json;
};
// Exercise independent checks even when a prior check failed. Never emit exception messages or request data.
function reportFailure(error) {
  const line = error.stack?.match(/production-browser\.mjs:(\d+):/)?.[1];
  console.error('Failure in', phase, error.name, 'line', line);
}
async function verify(action) {
  try {
    await action();
  } catch (error) {
    reportFailure(error);
    process.exitCode = 1;
  } finally {
    current = null;
    mode = 'ok';
  }
}
const shots = 'test-reports/browser';
async function capture(page, name) {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
  await page.screenshot({ path: shots + '/' + name + '.png', animations: 'disabled' });
}
async function open(browser, profile, username, password) {
  const context = await browser.newContext({
    baseURL: origin,
    ignoreHTTPSErrors: true,
    viewport: { width: profile.width, height: 950 },
    locale: profile.lang,
  });
  await context.addInitScript((lang) => localStorage.setItem('app_lang', lang), profile.lang);
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.goto('/auth/login');
  await page.locator('#usernameOrEmail').waitFor();
  await expect(page.getByTestId('login-test-account')).toHaveCount(0);
  const loginClient = {
    post: (path, options) =>
      context.request.post(path, {
        ...options,
        headers: { ...options?.headers, Origin: origin, 'Sec-Fetch-Site': 'same-origin' },
      }),
  };
  await signIn(loginClient, { username, password });
  await page.goto('/workspace/dashboard');
  await page.getByTestId('relay-summary').waitFor();
  await expect(page.locator('html')).toHaveAttribute('lang', profile.lang);
  return page;
}
async function createViaForm(page, section, apiPath, name, fill) {
  await page.goto('/platform/' + section);
  await page.getByTestId(section + '-new').click();
  await page.locator('#editor-name').fill(name);
  await fill();
  const pending = page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === endpoint + apiPath,
  );
  await page.getByTestId(section + '-save').click();
  const response = await pending;
  console.log('Create status', response.status());
  check(response.ok(), 'form save');
  await page.locator('#editor-name').waitFor({ state: 'hidden' });
  return response.json();
}
async function exerciseProtocols(page, subscription) {
  const records = [];
  for (const sample of cases) {
    step('Protocol ' + sample.id);
    current = sample;
    const result = await page.evaluate(
      async ({ request, key }) => {
        const headers = { 'Content-Type': 'application/json' };
        for (const [name, value] of Object.entries(request.headers))
          headers[name] = value.replace('$client', key);
        const res = await fetch(request.target, {
          method: 'POST',
          headers,
          body: JSON.stringify(request.body),
        });
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let body = '';
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          body += decoder.decode(part.value, { stream: true });
        }
        return { status: res.status, media: res.headers.get('content-type'), body };
      },
      { request: sample.request, key: subscription.secret },
    );
    current = null;
    console.log('Protocol status', result.status);
    check(
      result.status === 200 && result.media?.includes(sample.expect.headers['Content-Type']),
      'content type',
    );
    const reply = sample.upstream[0].reply;
    if (reply.chunks) check(result.body.replaceAll('\r', '') === reply.chunks.join(''), 'stream');
    else expect(JSON.parse(result.body)).toEqual(reply.body);
    records.push(sample.expect.usage);
  }
  return {
    count: records.length,
    tokens: records.reduce((n, r) => n + r.billing.total, 0),
    cost: records.reduce((n, r) => n + r.billing.finalCost, 0),
    records,
  };
}
const close = (a, b) => Math.abs(a - b) < 1e-6;
const totalsPath =
  'usage/query/metrics?startTime=' +
  encodeURIComponent(new Date(Date.now() - 86400000).toISOString()) +
  '&endTime=' +
  encodeURIComponent(new Date(Date.now() + 3600000).toISOString());
async function checkBilling(page, subscription, expected, before) {
  step('Billing and per-request settlement');
  await expect
    .poll(
      async () => {
        const key = await api(page, 'api-keys/' + subscription.id);
        return key.usageTotal;
      },
      { timeout: 30000 },
    )
    .toBe(expected.count);
  const key = await api(page, 'api-keys/' + subscription.id);
  console.log('Subscription counters', key.usageTotal, key.tokensTotal, key.costTotal);
  const report = await api(page, 'usage-records?offset=0&limit=100');
  check(key.tokensTotal === expected.tokens && close(key.costTotal, expected.cost), 'key counters');
  const rows = report.items.filter((row) => row.apiKeyName === subscription.name);
  check(rows.length === expected.count, 'usage list');
  for (const record of expected.records) {
    const b = record.billing;
    const index = rows.findIndex(
      (row) =>
        row.isStreaming === record.streaming &&
        row.status === 'success' &&
        row.inputTokens === b.input &&
        row.outputTokens === b.output &&
        row.cacheReadTokens === b.cacheRead &&
        (row.cacheCreationTokens ?? 0) === b.cacheCreation &&
        row.totalTokens === b.total &&
        close(row.finalCost, b.finalCost),
    );
    if (index === -1) {
      for (const row of rows) {
        console.error(
          'Unmatched billing',
          row.status,
          row.isStreaming,
          row.inputTokens,
          row.outputTokens,
          row.cacheReadTokens,
          row.cacheCreationTokens,
          row.totalTokens,
          row.finalCost,
        );
      }
    }
    check(index !== -1, 'billed fields');
    rows.splice(index, 1);
  }
  step('Dashboard totals');
  await expect
    .poll(
      async () => {
        const totals = await api(page, totalsPath);
        return (
          totals.totalRequests - before.totalRequests === expected.count &&
          totals.totalTokens - before.totalTokens === expected.tokens &&
          close(totals.totalCost - before.totalCost, expected.cost)
        );
      },
      { timeout: 35000 },
    )
    .toBe(true);
}
async function authorizationCode(page, clientId) {
  step('Open application authorization code with PKCE');
  const callback = origin + '/client/callback';
  const client = await api(page, 'open-applications', {
    clientId,
    displayName: clientId,
    applicationType: 'web',
    clientType: 'public',
    redirectUris: [callback],
    postLogoutRedirectUris: [],
    requirements: ['ft:pkce'],
    sessionBound: true,
    permissions: [
      'ept:authorization',
      'ept:token',
      'gt:authorization_code',
      'rst:code',
      'scp:openid',
      'scp:profile',
      'scp:airelay-api',
    ],
  });
  const verifier = random(),
    state = random();
  const auth = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: callback,
    response_type: 'code',
    scope: 'openid profile airelay-api',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    state,
  });
  await page.route(callback + '*', (route) =>
    route.fulfill({ body: 'OK', contentType: 'text/html' }),
  );
  await page.goto('/connect/authorize?' + auth);
  const redirect = new URL(page.url());
  check(
    redirect.pathname === '/client/callback' && redirect.searchParams.get('state') === state,
    'callback',
  );
  step('Exchange authorization code');
  const res = await page.context().request.post('/connect/token', {
    form: {
      grant_type: 'authorization_code',
      client_id: client.clientId,
      code: redirect.searchParams.get('code'),
      redirect_uri: callback,
      code_verifier: verifier,
    },
  });
  check(res.ok(), 'authorization code');
  const { access_token: access, id_token: identity } = await res.json();
  check(access && identity, 'tokens');
  step('Userinfo');
  const info = await page
    .context()
    .request.get('/connect/userinfo', { headers: { Authorization: 'Bearer ' + access } });
  check(info.ok() && (await info.json()).sub, 'user info');
}
const usageFields = new Set([
  'id',
  'creationTime',
  'source',
  'apiKeyName',
  'sessionId',
  'provider',
  'providerGroupName',
  'downModelId',
  'upModelId',
  'downRequestUrl',
  'downRequestMethod',
  'isStreaming',
  'downUserAgent',
  'downClientIp',
  'inputTokens',
  'outputTokens',
  'cacheReadTokens',
  'cacheCreationTokens',
  'totalTokens',
  'finalCost',
  'status',
  'durationMs',
  'attemptCount',
  'upStatusCode',
  'downStatusCode',
  'statusDescription',
]);
const detailFields = new Set([
  'usageRecordId',
  'totalTokens',
  'source',
  'apiKeyName',
  'downRequestUrl',
  'downRequestHeaders',
  'downRequestBody',
  'downResponseBody',
  'attempts',
]);
const attemptFields = new Set([
  'attemptNumber',
  'provider',
  'upModelId',
  'upStatusCode',
  'durationMs',
  'status',
  'startTime',
  'endTime',
  'statusDescription',
]);
function verifyFields(value, allowed) {
  check(
    Object.keys(value).every((key) => allowed.has(key)),
    'unexpected workspace field',
  );
}

async function runProfile(browser, profile) {
  const id = profile.lang;
  const name = 'Integration-' + id;
  const member = 'member' + id.replace('-', '').toLowerCase();
  const password = random() + 'Aa1!';
  step(id + ' admin session');
  const page = await open(browser, profile, 'admin', process.env.TEST_ADMIN);
  step(id + ' create provider group');
  const group = await createViaForm(page, 'groups', 'provider-groups', name, () =>
    page.locator('#editor-multiplier').fill('1.5'),
  );
  check(group.rateMultiplier === 1.5, 'group multiplier');
  await capture(page, id + '-groups');
  const accounts = {};
  for (const provider of ['openAICompatible', 'openAI', 'claude', 'gemini']) {
    step(id + ' new ' + provider + ' account');
    accounts[provider] = await api(page, 'account-tokens', {
      name: name + '-' + provider,
      provider,
      authMethod: 'apiKey',
      baseUrl: vendor,
      credential: random(),
      modelWhites: ['relay-demo'],
      providerGroupIds: [group.id],
      // OpenAI also supports chat via protocol conversion. Prefer the native chat fixture.
      priority: provider === 'openAI' ? 2 : 1,
      weight: 1,
      maxConcurrency: 8,
      rateLimitScope: 'account',
      isCheckStreamHealth: false,
    });
    const created = accounts[provider];
    check(
      created.provider === provider &&
        created.authMethod === 'apiKey' &&
        created.status === 'normal',
      'account enum serialization',
    );
  }
  step(id + ' provider filter');
  const filterGroup = await api(page, 'provider-groups', { name: 'Empty-' + id });
  const filtered = await api(page, 'provider-groups?provider=gemini&limit=100');
  check(
    filtered.items.some((g) => g.id === group.id) &&
      !filtered.items.some((g) => g.id === filterGroup.id),
    'group provider filter',
  );
  step(id + ' account list');
  await page.goto('/platform/accounts');
  await page.locator('app-accounts tbody tr').filter({ hasText: name }).first().waitFor();
  await capture(page, id + '-accounts');
  step(id + ' create subscription');
  const subscription = await createViaForm(page, 'subscriptions', 'api-keys', name, async () => {
    await page.locator('#edit-groups').click();
    await page.getByRole('option', { name, exact: true }).click();
    await page.keyboard.press('Escape');
  });
  check(
    subscription.secret && subscription.bindings.some((b) => b.providerGroupId === group.id),
    'subscription',
  );
  await verify(async () => {
    const before = await api(page, totalsPath);
    const expected = await exerciseProtocols(page, subscription);
    await checkBilling(page, subscription, expected, before);
    console.log('Verified all billed requests and dashboard totals');
    step(id + ' usage table');
    await page.goto('/platform/usage');
    await page.locator('app-usage tbody tr').filter({ hasText: 'relay-demo' }).first().waitFor();
    await capture(page, id + '-usage');
    step(id + ' dashboard display');
    await page.goto('/platform');
    await page.getByTestId('relay-summary').waitFor();
    const totals = await api(page, totalsPath);
    check(totals.previousRequests === 0, 'platform previous count');
    await expect(page.getByTestId('dashboard-comparison')).toHaveText(/^-/);
    await expect(page.getByTestId('dashboard-requests')).toHaveText(String(totals.totalRequests));
    await expect(page.getByTestId('dashboard-cost')).toContainText(totals.totalCost.toFixed(2));
    await expect(page.getByText('relay-demo', { exact: true }).first()).toBeVisible();
    await capture(page, id + '-dashboard');
    step(id + ' per-account counters');
    for (const account of Object.values(accounts)) {
      const row = await api(page, 'account-tokens/' + account.id);
      const records = (await api(page, 'usage-records?limit=100')).items.filter(
        (r) => r.accountTokenName === account.name && r.apiKeyName === name,
      );
      check(
        records.length === 2 &&
          row.usageTotal === records.length &&
          row.tokensTotal === records.reduce((sum, r) => sum + r.totalTokens, 0) &&
          close(
            row.costTotal,
            records.reduce((sum, r) => sum + r.finalCost, 0),
          ),
        'account counters',
      );
    }
  });
  step(id + ' member provisioning');
  await api(page, 'users', {
    username: member,
    email: member + '@example.test',
    displayName: 'Demo member',
    password,
    isActive: true,
    isEmailVerified: true,
    roleIds: [],
  });
  await verify(() => authorizationCode(page, 'browser-' + member));
  await page.goto('/platform');
  step(id + ' member isolation');
  const personal = await open(browser, profile, member, password);
  const mine = await api(personal, 'workspace/api-keys', {
    name: 'Personal-' + id,
    bindings: [{ providerGroupId: group.id, priority: 1 }],
  });
  const keys = await api(personal, 'workspace/api-keys?offset=0&limit=50');
  check(
    keys.items.some((row) => row.id === mine.id) &&
      !keys.items.some((row) => row.id === subscription.id),
    'subscription isolation',
  );
  await api(personal, 'workspace/api-keys/' + subscription.id, undefined, [403, 404]);
  await api(personal, 'account-tokens', undefined, [403]);
  console.log('Cross-owner subscription and platform API access denied');
  check(
    (await api(personal, 'workspace/usage-records?limit=50')).totalCount === 0,
    'usage isolation',
  );
  step(id + ' platform route denied');
  await personal.goto('/platform/accounts');
  await personal.locator('app-forbidden').waitFor();
  await capture(personal, id + '-denied');
  step(id + ' member subscriptions');
  await personal.goto('/workspace/subscriptions');
  await expect(personal.getByText('Personal-' + id, { exact: true }).first()).toBeVisible();
  await capture(personal, id + '-member');
  step(id + ' chat session');
  const session = await api(personal, 'chat-sessions', {
    title: name,
    modelId: 'relay-demo',
    providerGroupId: group.id,
    accountId: accounts.openAICompatible.id,
  });
  await personal.goto('/workspace/chat?session=' + session.id);
  const send = async (scenario) => {
    mode = scenario;
    await personal.getByTestId('chat-input').fill('Hello');
    await personal.getByTestId('chat-send').click();
  };
  const last = personal.getByTestId('chat-reply').last();
  const sessionId = session.id.replaceAll('-', '');
  const usagePath = 'workspace/usage-records?source=workspaceChat&sessionId=' + sessionId;
  const waitSettled = async (count) => {
    await expect
      .poll(
        async () => {
          const rows = (await api(personal, usagePath)).items;
          return rows.filter((r) => r.status !== 'inProgress').length;
        },
        { timeout: 30000 },
      )
      .toBe(count);
    return (await api(personal, usagePath)).items;
  };
  await send('ok');
  await expect(last).toContainText('First part complete', { timeout: 15000 });
  await personal.getByTestId('chat-send').waitFor();
  step(id + ' first chat settlement');
  const first = await waitSettled(1);
  console.log('First chat result', first[0].status, first[0].totalTokens, first[0].finalCost);
  check(first[0].status === 'success' && first[0].totalTokens === 16, 'chat settlement');
  step(id + ' stop stream');
  await send('hold');
  await expect(last).toContainText('First part');
  await personal.getByTestId('chat-stop').click();
  await expect(personal.getByTestId('chat-send')).toBeVisible();
  step(id + ' stopped stream settlement');
  const afterStop = await waitSettled(2);
  const stopped = afterStop.find((r) => r.id !== first[0].id);
  console.log('Settled stopped stream', stopped?.status, stopped?.totalTokens, stopped?.finalCost);
  check(
    stopped?.sessionId === sessionId &&
      stopped.source === 'workspaceChat' &&
      stopped.status === 'failed',
    'stopped request not finalized',
  );
  check(
    stopped.totalTokens === 0 && Number(stopped.finalCost ?? 0) === 0,
    'stop before usage must not charge',
  );
  check((await api(personal, usagePath.slice(0, -1))).totalCount === 0, 'session exact match');
  check((await api(page, usagePath)).totalCount === 0, 'cross-owner session');
  check(
    (await api(page, usagePath.replace('workspace/', ''))).totalCount === 2,
    'admin session filter',
  );
  const account = accounts.openAICompatible;
  const accountState = async () => (await api(page, 'account-tokens/' + account.id)).status;
  const visibleToMember = (value) => {
    const body = JSON.stringify(value);
    check(
      !body.includes('127.0.0.1:18087') &&
        !Object.values(accounts).some((a) => body.includes(a.name)),
      'upstream data exposed',
    );
  };
  const retry = personal.getByTestId('retry-chat');
  const alert = personal.getByTestId('chat-error');
  for (const edit of [false, true]) {
    step(id + (edit ? ' edit after 400' : ' immediate retry after 400'));
    await send('invalid');
    await expect(alert).toHaveText(invalidMessage, { timeout: 15000 });
    await expect(alert.locator('b,strong')).toHaveCount(0);
    await expect(retry).toBeEnabled();
    visibleToMember(await last.innerText());
    check((await accountState()) === 'normal', '400 must leave the account usable');
    mode = 'ok';
    if (edit) {
      await capture(personal, id + '-invalid');
      await personal.getByTestId('edit-chat').click();
      await expect(personal.getByTestId('chat-input')).toHaveValue('Hello');
      await personal.getByTestId('chat-input').fill('Revised');
      await personal.getByTestId('chat-send').click();
    } else {
      await retry.click();
    }
    await expect(last).toContainText('First part complete', { timeout: 15000 });
    await expect(retry).toHaveCount(0);
    await personal.getByTestId('chat-send').waitFor();
  }
  const afterInput = await waitSettled(6);
  check(
    afterInput.filter((r) => r.upStatusCode === 400 && r.status === 'failed').length === 2,
    'two rejected requests',
  );
  step(id + ' 503 and automatic recovery');
  await send('error');
  await expect(alert).toHaveText(
    id === 'en'
      ? 'Service temporarily unavailable. Please try again later.'
      : '服务暂时不可用，请稍后重试',
    { timeout: 20000 },
  );
  check((await accountState()) === 'rateLimited', '503 should open the circuit');
  visibleToMember(await last.innerText());
  await expect(personal.getByTestId('edit-chat')).toHaveCount(0);
  await capture(personal, id + '-retry');
  mode = 'ok';
  await expect.poll(accountState, { timeout: 12000 }).toBe('normal');
  await retry.click();
  await expect(last).toContainText('First part complete', { timeout: 15000 });
  await expect(retry).toHaveCount(0);
  await capture(personal, id + '-chat');
  step(id + ' retry settlement');
  const final = await waitSettled(8);
  check(
    final.filter((r) => r.status === 'success' && r.totalTokens === 16 && close(r.finalCost, 0.315))
      .length === 4,
    'retry settlement',
  );
  check(
    final.filter((r) => r.status === 'failed' && !r.totalTokens && !r.finalCost).length === 4,
    'failed settlement',
  );
  check(
    (await api(page, usagePath)).totalCount === 0,
    'other workspace cannot read member history',
  );
  step(id + ' workspace response projection');
  visibleToMember(final);
  check(
    (await api(personal, usagePath + '&authMethod=oAuth')).totalCount === final.length,
    'workspace ignores auth filter',
  );
  for (const row of final) {
    verifyFields(row, usageFields);
    const detail = await api(personal, 'workspace/usage-records/' + row.id + '/detail');
    verifyFields(detail, detailFields);
    visibleToMember(detail);
    check(
      detail.usageRecordId === row.id && detail.attempts.length === row.attemptCount,
      'attempt count',
    );
    for (const attempt of detail.attempts) verifyFields(attempt, attemptFields);
  }
  check(
    (await api(personal, usagePath + '&keyword=' + encodeURIComponent(account.name))).totalCount ===
      0,
    'account search isolation',
  );
  await personal.goto('/workspace/usage?sessionId=' + sessionId);
  await personal.locator('app-usage tbody tr').filter({ hasText: 'relay-demo' }).first().waitFor();
  await expect(personal.getByTestId('usage-auth')).toHaveCount(0);
  visibleToMember(await personal.locator('app-usage').textContent());
  await capture(personal, id + '-chat-usage');
  const outage = final.find((row) => row.upStatusCode === 503);
  check(outage?.status === 'failed', '503 usage status');
  await personal.goto('/workspace/usage?sessionId=' + sessionId + '&detail=' + outage.id);
  const drawer = personal.getByTestId('usage-drawer');
  await drawer.locator('dl').waitFor();
  await expect(drawer.getByTestId('upstream-account')).toHaveCount(0);
  await expect(drawer.getByTestId('upstream-request')).toHaveCount(0);
  visibleToMember(await drawer.textContent());
  await capture(personal, id + '-member-detail');
  step(id + ' personal dashboard');
  const stats = await api(personal, 'workspace/' + totalsPath);
  check(stats.previousRequests === 0 && stats.totalRequests === final.length, 'member requests');
  check(
    stats.totalTokens === final.reduce((sum, r) => sum + r.totalTokens, 0) &&
      close(
        stats.totalCost,
        final.reduce((sum, r) => sum + r.finalCost, 0),
      ),
    'member billing',
  );
  await personal.goto('/workspace/dashboard');
  await expect(personal.getByTestId('dashboard-comparison')).toHaveText(/^-/);
  await expect(personal.getByTestId('dashboard-requests')).toHaveText(String(stats.totalRequests));
  await expect(personal.getByTestId('dashboard-cost')).toContainText(stats.totalCost.toFixed(2));
  await expect(personal.getByTestId('dashboard-tokens')).toHaveText(String(stats.totalTokens));
  await capture(personal, id + '-member-dashboard');
  await personal.context().close();
  await page.context().close();
}
gateway.listen(18443);
upstream.listen(18087, '127.0.0.1');
const browser = await chromium.launch();
try {
  mkdirSync(shots, { recursive: true });
  for (const profile of [
    { lang: 'zh-CN', width: 1440 },
    { lang: 'en', width: 390 },
  ])
    await runProfile(browser, profile);
  if (!process.exitCode) console.log('Production checks passed');
} catch (error) {
  reportFailure(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  upstream.closeAllConnections();
  upstream.close();
  gateway.closeAllConnections();
  gateway.close();
}
