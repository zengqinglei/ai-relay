import { PERMISSIONS } from '../../src/app/shared/constants/permission.constants';
import {
  AccountTokenOutputDto,
  CreateAccountTokenInputDto,
  providers,
} from '../../src/app/shared/dtos/account-token.dto';
import { MockException, MockRequest, MockResponse } from '../core/models';
import { PreviewStream } from '../core/preview-stream';
import { getCurrentUser } from '../utils/current-user';
import { requirePermission } from './authorization';

const projects = ['Atlas', 'Studio', 'Orbit', 'Beacon', 'Nova', 'Delta'];
export const accounts: AccountTokenOutputDto[] = Array.from({ length: 24 }, (_, i) => {
  const provider = providers[i % providers.length]!;
  const status =
    i % 11 === 1
      ? 'rateLimited'
      : i % 13 === 2
        ? 'error'
        : i % 11 === 4
          ? 'partiallyRateLimited'
          : 'normal';
  const lockedUntil = new Date(Date.now() + 1800000).toISOString();
  const usageToday = i % 6 === 5 ? 0 : 1354 - i * 47;
  return {
    id: `account-${i + 1}`,
    name: `${projects[i % projects.length]} · ${provider.charAt(0).toUpperCase() + provider.slice(1)} ${i + 1}`,
    provider,
    authMethod:
      provider === 'antigravity' || (i % 3 === 1 && provider !== 'openAICompatible')
        ? 'oAuth'
        : 'apiKey',
    status,
    isActive: i % 6 !== 5,
    rateLimitScope: status === 'partiallyRateLimited' ? 'model' : 'account',
    limitedModels: status === 'partiallyRateLimited' ? [{ modelKey: 'light', lockedUntil }] : [],
    lockedUntil: status === 'rateLimited' ? lockedUntil : undefined,
    statusDescription:
      status === 'error' ? 'HTTP 503' : status !== 'normal' ? 'HTTP 429' : undefined,
    priority: (i % 3) + 1,
    weight: 10,
    maxConcurrency: 8,
    currentConcurrency: status === 'normal' && usageToday ? i % 5 : 0,
    providerGroupIds: [`group-${(i % 4) + 1}`],
    supportedRouteProfiles: [],
    creationTime: new Date(Date.now() - (i + 2) * 86400000).toISOString(),
    usageToday,
    usageTotal: 15670 + i * 121,
    costToday: usageToday * 0.014,
    costTotal: 267 + i * 19,
    tokensToday: usageToday * 634,
    tokensTotal: 12547297 + i * 54314,
    successRateToday: status === 'normal' ? 99.8 : 86.4,
    successRateTotal: 99.1,
    allowOfficialClientMimic: false,
    isCheckStreamHealth: true,
  };
});

function find(req: MockRequest, manage = false) {
  requirePermission(manage ? PERMISSIONS.accounts.update : PERMISSIONS.accounts.default);
  const account = accounts.find((item) => item.id === req.params.id);
  if (!account) throw new MockException(404, { message: 'Account not found' });
  return account;
}

function toggle(req: MockRequest, isActive: boolean) {
  find(req, true).isActive = isActive;
  return new MockResponse({ status: 204 });
}

function fields(body: CreateAccountTokenInputDto) {
  const {
    name,
    extraProperties,
    description,
    baseUrl,
    priority,
    weight,
    maxConcurrency,
    providerGroupIds,
    modelWhites,
    modelMapping,
    rateLimitScope,
    allowOfficialClientMimic,
    isCheckStreamHealth,
  } = body;
  return {
    name,
    extraProperties,
    description,
    baseUrl,
    priority,
    weight,
    maxConcurrency,
    providerGroupIds,
    modelWhites,
    modelMapping,
    rateLimitScope: rateLimitScope ?? 'account',
    allowOfficialClientMimic: allowOfficialClientMimic ?? false,
    isCheckStreamHealth: isCheckStreamHealth ?? true,
  };
}

const authorizations = new Map<
  string,
  { userId: string; provider: string; accountId: string; expires: number }
>();
function invalidSession(): never {
  throw new MockException(400, { code: 'Relay:InvalidRequest' });
}
function redeem(body: CreateAccountTokenInputDto, account?: AccountTokenOutputDto) {
  if (!body.sessionId) {
    if (body.authCode || (!account && body.authMethod === 'oAuth')) invalidSession();
    return;
  }
  const entry = authorizations.get(body.sessionId);
  authorizations.delete(body.sessionId);
  if (
    !entry ||
    entry.userId !== getCurrentUser()?.id ||
    entry.provider !== (account?.provider ?? body.provider) ||
    entry.accountId !== (account?.id ?? '') ||
    entry.expires <= Date.now()
  )
    invalidSession();
}
export const ACCOUNT_API = {
  'GET /api/v1/account-tokens/oauth-url': ({ queryParams }: MockRequest) => {
    const accountId = String(queryParams['accountId'] ?? '');
    const provider = String(queryParams['provider'] ?? '');
    requirePermission(accountId ? PERMISSIONS.accounts.update : PERMISSIONS.accounts.create);
    const userId = getCurrentUser()?.id;
    if (
      !userId ||
      (accountId &&
        !accounts.some(
          (item) =>
            item.id === accountId && item.provider === provider && item.authMethod === 'oAuth',
        ))
    )
      invalidSession();
    const sessionId = crypto.randomUUID();
    authorizations.set(sessionId, {
      accountId,
      userId,
      provider,
      expires: Date.now() + 30 * 60 * 1000,
    });
    return { authUrl: '', sessionId };
  },
  'GET /api/v1/account-tokens/provider/:provider/models': ({ params }: MockRequest) => {
    const models: Record<string, string[]> = {
      openAI: ['gpt-4.1', 'gpt-4.1-mini'],
      claude: ['claude-sonnet-4', 'claude-opus-4'],
      gemini: ['gemini-2.5-pro', 'gemini-2.5-flash'],
      antigravity: ['gemini-2.5-flash', 'claude-sonnet-4'],
      openAICompatible: ['deepseek-chat', 'deepseek-reasoner'],
    };
    return (models[params.provider] ?? []).map((value) => ({
      label: value,
      value,
      category: 'Chat',
    }));
  },
  'POST /api/v1/account-tokens/:id/model-test': (req: MockRequest) => {
    requirePermission(PERMISSIONS.accounts.test);
    find(req);
    if (sessionStorage.getItem('previewModelFailure') === 'error') {
      sessionStorage.removeItem('previewModelFailure');
      return new PreviewStream([], undefined, 'error');
    }
    return new PreviewStream(['Preview', ' · ', req.body.modelId, ' · ', 'OK']);
  },
  'GET /api/v1/account-tokens': ({ queryParams: q }: MockRequest) => {
    requirePermission(PERMISSIONS.accounts.default);
    const items = accounts.filter(
      (a) =>
        (!q['providerGroupIds'] ||
          a.providerGroupIds.some((id) => q['providerGroupIds'].includes(id))) &&
        (!q['keyword'] || a.name.toLowerCase().includes(String(q['keyword']).toLowerCase())) &&
        (!q['provider'] || String(q['provider']) === a.provider) &&
        (!q['authMethod'] || String(q['authMethod']) === a.authMethod) &&
        (q['isActive'] == null || String(a.isActive) === String(q['isActive'])),
    );
    const offset = Number(q['offset'] ?? 0);
    return {
      totalCount: items.length,
      items: items.slice(offset, offset + Number(q['limit'] ?? 20)),
    };
  },
  'GET /api/v1/account-tokens/:id': (req: MockRequest) => ({ ...find(req) }),
  'DELETE /api/v1/account-tokens/:id': (req: MockRequest) => {
    requirePermission(PERMISSIONS.accounts.delete);
    const row = find(req);
    accounts.splice(accounts.indexOf(row), 1);
    return new MockResponse({ status: 204 });
  },
  'POST /api/v1/account-tokens/:id/reset-status': (req: MockRequest) => {
    Object.assign(find(req, true), {
      status: 'normal',
      lockedUntil: undefined,
      statusDescription: undefined,
      limitedModels: [],
    });
    return new MockResponse({ status: 204 });
  },
  'POST /api/v1/account-tokens': ({ body }: MockRequest) => {
    requirePermission(PERMISSIONS.accounts.create);
    redeem(body);
    const account: AccountTokenOutputDto = {
      ...fields(body),
      id: crypto.randomUUID(),
      provider: body.provider,
      authMethod: body.authMethod,
      isActive: true,
      status: 'normal',
      supportedRouteProfiles: [],
      currentConcurrency: 0,
      creationTime: new Date().toISOString(),
      usageToday: 0,
      usageTotal: 0,
      costToday: 0,
      costTotal: 0,
      tokensToday: 0,
      tokensTotal: 0,
      successRateToday: 0,
      successRateTotal: 0,
    };
    accounts.unshift(account);
    return account;
  },
  'PUT /api/v1/account-tokens/:id': (req: MockRequest) => {
    const row = find(req, true);
    redeem(req.body, row);
    return Object.assign(row, fields(req.body));
  },
  'PATCH /api/v1/account-tokens/:id/enable': (req: MockRequest) => toggle(req, true),
  'PATCH /api/v1/account-tokens/:id/disable': (req: MockRequest) => toggle(req, false),
};
