import { PERMISSIONS } from '../../src/app/shared/constants/permission.constants';
import {
  ProviderGroupOutputDto,
  CreateProviderGroupInputDto,
} from '../../src/app/shared/dtos/provider-group.dto';
import { ApiKeyOutputDto, CreateApiKeyInputDto } from '../../src/app/shared/dtos/subscription.dto';
import {
  UsageRecordOutputDto,
  WorkspaceUsageRecordOutputDto,
  WorkspaceUsageRecordDetailOutputDto,
} from '../../src/app/shared/dtos/usage.dto';
import { MockRequest, MockResponse, MockException } from '../core/models';
import { USERS } from '../data/user';
import { getCurrentUser } from '../utils/current-user';
import { accounts } from './account-token';
import { requirePermission } from './authorization';

const now = Date.now();
const iso = (offset: number) => new Date(now + offset).toISOString();
function page<T>(items: T[], req: MockRequest) {
  const start = Number(req.queryParams['offset'] ?? 0);
  return {
    items: items.slice(start, start + Number(req.queryParams['limit'] ?? 20)),
    totalCount: items.length,
  };
}
function find<T extends { id: string }>(items: T[], req: MockRequest) {
  const item = items.find((x) => x.id === req.params.id);
  if (!item) throw new MockException(404, { message: 'Record not found' });
  return item;
}
function remove<T extends { id: string }>(items: T[], req: MockRequest) {
  items.splice(items.indexOf(find(items, req)), 1);
  return new MockResponse({ status: 204 });
}
function query(req: MockRequest, key: string) {
  return String(req.queryParams[key] ?? '');
}
function matches(req: MockRequest, key: string, value: unknown) {
  return !query(req, key) || query(req, key) === String(value);
}
function keyword(req: MockRequest, ...fields: (string | undefined)[]) {
  return fields.join(' ').toLowerCase().includes(query(req, 'keyword').toLowerCase());
}
const groupData: ProviderGroupOutputDto[] = ['Production', 'Research', 'Sandbox', 'Vision'].map(
  (name, i) => ({
    id: `group-${i + 1}`,
    name,
    description: ['Core services', 'Experiments', 'Testing', 'Images'][i],
    isDefault: i === 0,
    isPublic: i !== 1,
    scopeType: i === 1 ? 'Private' : 'Public',
    assignedUserIds: i === 1 ? [USERS[0]!.id] : [],
    enableStickySession: i !== 2,
    stickySessionExpirationHours: 12,
    rateMultiplier: [1, 0.8, 0.5, 1.2][i]!,
    creationTime: iso(-86400000 * (59 - i)),
    supportedRouteProfiles: ['chatCompletions', 'openAiResponses', 'claudeMessages', 'geminiBeta'],
    accountCount: 6,
  }),
);
function groupView(group: ProviderGroupOutputDto) {
  return {
    ...group,
    accountCount: accounts.filter((a) => a.providerGroupIds.includes(group.id)).length,
    assignedUsernames: group.assignedUserIds?.map(
      (id) => USERS.find((u) => u.id === id)?.username ?? id,
    ),
  };
}
function saveGroup(input: CreateProviderGroupInputDto, current?: ProviderGroupOutputDto) {
  const isPublic = !input.assignedUserIds?.length;
  const group: ProviderGroupOutputDto = {
    id: crypto.randomUUID(),
    accountCount: 0,
    supportedRouteProfiles: [],
    creationTime: new Date().toISOString(),
    ...current,
    ...input,
    isPublic,
    scopeType: isPublic ? 'Public' : 'Private',
  };
  if (current) Object.assign(current, group, { lastModificationTime: new Date().toISOString() });
  else groupData.unshift(group);
  return groupView(group);
}
const keys: ApiKeyOutputDto[] = Array.from({ length: 32 }, (_, i) => {
  const owner = USERS[i % 4 === 2 ? 1 : 0]!;
  const group = groupData[i % 4]!;
  const usageToday = 900 - i * 18;
  return {
    id: `sub-${i + 1}`,
    name: ['Atlas', 'Studio', 'Beacon', 'Orbit'][i % 4] + (i < 4 ? '' : ` ${i + 1}`),
    userId: owner.id,
    isActive: i % 8 !== 7,
    creationTime: iso(-86400000 * (47 - i)),
    expiresAt: i === 7 ? iso(-86400000) : i < 3 ? iso((i + 1) * 86400000) : undefined,
    lastUsedAt: iso(-63000 * i),
    usageToday,
    usageTotal: usageToday * 72,
    costToday: usageToday * 0.011,
    costTotal: usageToday * 0.762,
    tokensToday: usageToday * 823,
    tokensTotal: usageToday * 78920,
    bindings: [
      {
        priority: 1,
        providerGroupId: group.id,
        providerGroupName: group.name,
        creationTime: iso(-86400000),
        supportedRouteProfiles: group.supportedRouteProfiles,
      },
    ],
  };
});
function keyView(item: ApiKeyOutputDto) {
  return {
    ...item,
    username: USERS.find((u) => u.id === item.userId)?.username,
    bindings: item.bindings.map((b) => ({
      ...b,
      apiKeyId: item.id,
      providerGroupName: groupData.find((g) => g.id === b.providerGroupId)?.name ?? '-',
    })),
  };
}
function saveKey(
  { name, description, expiresAt, bindings }: CreateApiKeyInputDto,
  current?: ApiKeyOutputDto,
) {
  const item: ApiKeyOutputDto = {
    id: crypto.randomUUID(),
    userId: getCurrentUser()?.id ?? '',
    creationTime: new Date().toISOString(),
    isActive: true,
    usageToday: 0,
    usageTotal: 0,
    costToday: 0,
    costTotal: 0,
    tokensToday: 0,
    tokensTotal: 0,
    ...current,
    name,
    description,
    expiresAt,
    bindings: bindings.map((b) => ({
      ...b,
      providerGroupName: groupData.find((g) => g.id === b.providerGroupId)?.name ?? '-',
      creationTime: new Date().toISOString(),
      supportedRouteProfiles: [],
    })),
  };
  if (current) Object.assign(current, item);
  else keys.unshift(item);
  return keyView(item);
}
const history: UsageRecordOutputDto[] = Array.from({ length: 76 }, (_, i) => {
  const a = accounts[i % accounts.length]!;
  const k = keys[i % keys.length]!;
  const error = i % 11 === 3,
    model = ['gpt-4.1', 'claude-sonnet-4', 'gemini-2.5-pro', 'gemini-2.5-flash', 'deepseek-chat'][
      i % 5
    ]!;
  const inputTokens = 331 + i * 32,
    outputTokens = error ? 0 : 93 + i * 11,
    cacheReadTokens = 96;
  return {
    id: `request-${i + 1}`,
    userId: k.userId,
    username: USERS.find((u) => u.id === k.userId)?.username,
    creationTime: iso(-i * 1500000),
    apiKeyName: k.name,
    sessionId: `session-${Math.floor(i / 3)}`,
    provider: a.provider,
    authMethod: a.authMethod,
    providerGroupName: k.bindings[0]?.providerGroupName,
    accountTokenName: a.name,
    downModelId: model,
    upModelId: model,
    downRequestUrl: a.provider === 'claude' ? '/v1/messages' : '/v1/chat/completions',
    downRequestMethod: 'POST',
    isStreaming: i % 3 !== 0,
    downUserAgent: 'Demo client',
    downClientIp: `192.0.2.${i + 1}`,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    totalTokens: inputTokens + outputTokens + (a.provider === 'claude' ? cacheReadTokens : 0),
    source: 'apiProxy',
    finalCost: error ? 0 : (inputTokens + outputTokens) * 0.000012,
    status: error ? 'failed' : 'success',
    upStatusCode: error ? 429 : 200,
    downStatusCode: error ? 429 : 200,
    durationMs: 465 + 29 * i,
    statusDescription: error ? 'HTTP 429' : undefined,
    attemptCount: i % 4 === 0 ? 2 : 1,
  };
});
// 显式投影工作区响应。新增平台字段不会自动进入个人视图。
function personalUsage(row: UsageRecordOutputDto): WorkspaceUsageRecordOutputDto {
  return {
    id: row.id,
    creationTime: row.creationTime,
    source: row.source,
    apiKeyName: row.apiKeyName,
    sessionId: row.sessionId,
    provider: row.provider,
    providerGroupName: row.providerGroupName,
    downModelId: row.downModelId,
    upModelId: row.upModelId,
    downRequestUrl: row.downRequestUrl,
    downRequestMethod: row.downRequestMethod,
    isStreaming: row.isStreaming,
    downUserAgent: row.downUserAgent,
    downClientIp: row.downClientIp,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cacheReadTokens: row.cacheReadTokens,
    cacheCreationTokens: row.cacheCreationTokens,
    totalTokens: row.totalTokens,
    finalCost: row.finalCost,
    status: row.status,
    durationMs: row.durationMs,
    attemptCount: row.attemptCount,
    upStatusCode: row.upStatusCode,
    downStatusCode: row.downStatusCode,
    statusDescription: row.status === 'failed' ? 'Service temporarily unavailable' : undefined,
  };
}
function detail(req: MockRequest) {
  const row = find(history, req);
  const response = JSON.stringify({ model: row.upModelId, status: row.status });
  const request = JSON.stringify({ model: row.downModelId, stream: row.isStreaming });
  const result = {
    usageRecordId: row.id,
    apiKeyName: row.apiKeyName,
    source: row.source,
    totalTokens: row.totalTokens,
    downRequestUrl: row.downRequestUrl,
    downRequestHeaders: 'Content-Type: application/json',
    downRequestBody: request,
    downResponseBody: response,
    attempts: Array.from({ length: row.attemptCount ?? 1 }, (_, i) => {
      const retry = i + 1 !== (row.attemptCount ?? 1);
      return {
        attemptNumber: i + 1,
        startTime: row.creationTime,
        endTime: new Date(Date.parse(row.creationTime) + (row.durationMs ?? 0)).toISOString(),
        provider: row.provider,
        authMethod: row.authMethod,
        accountTokenName: row.accountTokenName,
        upModelId: row.upModelId,
        upRequestUrl: row.downRequestUrl,
        upStatusCode: retry ? 503 : row.upStatusCode,
        durationMs: row.durationMs,
        status: retry ? 'failed' : row.status,
        upRequestBody: request,
        upResponseBody: retry ? 'HTTP 503' : response,
      };
    }),
  };
  if (!req.url.includes('/workspace/')) return result;
  return {
    usageRecordId: result.usageRecordId,
    totalTokens: result.totalTokens,
    source: result.source ?? 'apiProxy',
    apiKeyName: result.apiKeyName,
    downRequestUrl: result.downRequestUrl,
    downRequestHeaders: result.downRequestHeaders,
    downRequestBody: result.downRequestBody,
    downResponseBody: result.downResponseBody,
    attempts: result.attempts.map((a) => ({
      attemptNumber: a.attemptNumber,
      startTime: a.startTime,
      endTime: a.endTime,
      provider: a.provider!,
      upModelId: a.upModelId,
      upStatusCode: a.upStatusCode,
      durationMs: a.durationMs ?? 0,
      status: a.status,
      statusDescription: a.status === 'failed' ? 'Service temporarily unavailable' : undefined,
    })),
  } satisfies WorkspaceUsageRecordDetailOutputDto;
}
const routes = {
  'GET /api/v1/provider-groups': (req: MockRequest) =>
    page(
      groupData
        .filter(
          (g) =>
            keyword(req, g.name, g.description) &&
            matches(req, 'isPublic', g.isPublic) &&
            (!query(req, 'assignedUserId') ||
              g.assignedUserIds?.includes(query(req, 'assignedUserId'))) &&
            (!query(req, 'provider') ||
              accounts.some(
                (a) => a.provider === query(req, 'provider') && a.providerGroupIds.includes(g.id),
              )),
        )
        .map(groupView),
      req,
    ),
  'GET /api/v1/provider-groups/visible': () =>
    groupData
      .filter((g) => g.isPublic || g.assignedUserIds?.includes(getCurrentUser()?.id ?? ''))
      .map(groupView),
  'GET /api/v1/provider-groups/:id': (req: MockRequest) => groupView(find(groupData, req)),
  'POST /api/v1/provider-groups': (req: MockRequest) => saveGroup(req.body),
  'PUT /api/v1/provider-groups/:id': (req: MockRequest) =>
    saveGroup(req.body, find(groupData, req)),
  'DELETE /api/v1/provider-groups/:id': (req: MockRequest) => remove(groupData, req),
  'GET /api/v1/api-keys': (req: MockRequest) =>
    page(
      keys
        .filter(
          (k) =>
            keyword(req, k.name, k.description) &&
            matches(req, 'isActive', k.isActive) &&
            ((!req.url.includes('/workspace/') && query(req, 'onlyCurrentUser') !== 'true') ||
              k.userId === getCurrentUser()?.id),
        )
        .map(keyView),
      req,
    ),
  'GET /api/v1/api-keys/:id': (req: MockRequest) => keyView(find(keys, req)),
  'POST /api/v1/api-keys': (req: MockRequest) => saveKey(req.body),
  'PUT /api/v1/api-keys/:id': (req: MockRequest) => saveKey(req.body, find(keys, req)),
  'DELETE /api/v1/api-keys/:id': (req: MockRequest) => remove(keys, req),
  'PATCH /api/v1/api-keys/:id/enable': (req: MockRequest) => {
    const key = find(keys, req);
    key.isActive = true;
    if (req.body.expiresAt) key.expiresAt = req.body.expiresAt;
    return new MockResponse({ status: 204 });
  },
  'PATCH /api/v1/api-keys/:id/disable': (req: MockRequest) => {
    find(keys, req).isActive = false;
    return new MockResponse({ status: 204 });
  },
  'GET /api/v1/usage-records': (req: MockRequest) =>
    page(
      history
        .filter(
          (r) =>
            keyword(
              req,
              r.downModelId,
              r.apiKeyName,
              req.url.includes('/workspace/') ? undefined : r.accountTokenName,
            ) &&
            matches(req, 'sessionId', r.sessionId) &&
            matches(req, 'source', r.source) &&
            matches(req, 'provider', r.provider) &&
            matches(req, 'status', r.status) &&
            (req.url.includes('/workspace/') || matches(req, 'authMethod', r.authMethod)) &&
            (!query(req, 'providerGroupId') ||
              groupData.find((g) => g.id === query(req, 'providerGroupId'))?.name ===
                r.providerGroupName) &&
            (!query(req, 'startTime') || r.creationTime >= query(req, 'startTime')) &&
            (!query(req, 'endTime') || r.creationTime < query(req, 'endTime')) &&
            ((!req.url.includes('/workspace/') && query(req, 'onlyCurrentUser') !== 'true') ||
              r.userId === getCurrentUser()?.id),
        )
        .map((row) => (req.url.includes('/workspace/') ? personalUsage(row) : row)),
      req,
    ),
  'GET /api/v1/usage-records/:id/detail': detail,
};

export const RELAY_API = Object.fromEntries(
  Object.entries(routes).map(([key, handler]) => [
    key,
    (req: MockRequest) => {
      const action = key.startsWith('POST')
        ? 'create'
        : key.startsWith('DELETE')
          ? 'delete'
          : key.startsWith('GET')
            ? 'default'
            : 'update';
      if (key.includes('/usage-records')) requirePermission(PERMISSIONS.usage.default);
      else if (!key.endsWith('/visible'))
        requirePermission(
          (key.includes('/api-keys') ? PERMISSIONS.subscriptions : PERMISSIONS.groups)[action],
        );
      if (
        key === 'GET /api/v1/provider-groups' &&
        sessionStorage.getItem('previewListFailure') === 'groups'
      ) {
        sessionStorage.removeItem('previewListFailure');
        throw new MockException(503);
      }
      return handler(req);
    },
  ]),
);

export const WORKSPACE_ROUTES = Object.fromEntries(
  Object.entries(routes)
    .filter(([key]) => !key.includes('/provider-groups'))
    .map(([key, handler]) => [
      key.replace('/api/v1/', '/api/v1/workspace/'),
      (req: MockRequest) => {
        const user = getCurrentUser();
        if (!user) throw new MockException(401);
        if (req.params.id) {
          const owner = key.includes('/api-keys')
            ? find(keys, req).userId
            : find(history, req).userId;
          if (owner !== user.id) throw new MockException(404);
        }
        return handler(req);
      },
    ]),
);
export function myMetrics() {
  if (!getCurrentUser()) throw new MockException(401);
  const own = keys.filter((k) => k.userId === getCurrentUser()?.id);
  return {
    totalSubscriptions: own.length,
    activeSubscriptions: own.filter((k) => k.isActive).length,
    expiringSoon: own.filter(
      (k) =>
        k.expiresAt &&
        Date.parse(k.expiresAt) > now &&
        Date.parse(k.expiresAt) < now + 7 * 86400000,
    ).length,
    totalUsageToday: own.reduce((sum, k) => sum + k.usageToday, 0),
    usageGrowthRate: 4.3,
    topUsageKeys: own.slice(0, 3).map((k) => ({ name: k.name, usage: k.usageToday })),
  };
}
