import { HttpHeaders, HttpRequest } from '@angular/common/http';

import {
  WorkspaceUsageRecordDetailOutputDto,
  WorkspaceUsageRecordOutputDto,
} from '../../src/app/shared/dtos/usage.dto';
import { MockRequest } from '../core/models';
import { USERS } from '../data/user';
import { setMockSessionUserId } from '../utils/current-user';
import { accounts } from './account-token';
import { WORKSPACE_ROUTES } from './relay';

const usageFields = new Set([
  'id', 'userId', 'username', 'email', 'creationTime', 'source', 'apiKeyName', 'sessionId',
  'provider', 'providerGroupName', 'downModelId', 'upModelId', 'downRequestUrl',
  'downRequestMethod', 'isStreaming', 'downUserAgent', 'downClientIp', 'inputTokens',
  'outputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'totalTokens', 'finalCost',
  'status', 'durationMs', 'attemptCount', 'upStatusCode', 'downStatusCode', 'statusDescription',
]);
const detailFields = new Set([
  'usageRecordId', 'totalTokens', 'source', 'apiKeyName', 'downRequestUrl',
  'downRequestHeaders', 'downRequestBody', 'downResponseBody', 'attempts',
]);
const attemptFields = new Set([
  'attemptNumber', 'provider', 'upModelId', 'upStatusCode', 'durationMs', 'status',
  'startTime', 'endTime', 'statusDescription',
]);

const path = '/api/v1/workspace/usage-records';
function read(id?: string, queryParams: Record<string, string> = {}): unknown {
  const url = id ? path + '/' + id + '/detail' : path;
  const request: MockRequest = {
    original: new HttpRequest('GET', url),
    url,
    params: { id },
    headers: new HttpHeaders(),
    queryParams,
    body: null,
  };
  return WORKSPACE_ROUTES['GET ' + path + (id ? '/:id/detail' : '')]!(request);
}

describe('Workspace usage projection', () => {
  beforeEach(() => setMockSessionUserId(USERS[0]!.id));
  afterEach(() => setMockSessionUserId(null));

  it('limits the list and each detail attempt to the public fields', () => {
    const result = read() as { items: WorkspaceUsageRecordOutputDto[] };
    expect(result.items.length).toBeGreaterThan(0);
    for (const row of result.items) {
      expect(row.userId).toBe(USERS[0]!.id);
      expect(Object.keys(row).every((key) => usageFields.has(key))).toBe(true);
      const detail = read(row.id) as WorkspaceUsageRecordDetailOutputDto;
      expect(detail.usageRecordId).toBe(row.id);
      expect(Object.keys(detail).every((key) => detailFields.has(key))).toBe(true);
      expect(detail.attempts.length).toBeGreaterThan(0);
      for (const attempt of detail.attempts) {
        expect(Object.keys(attempt).every((key) => attemptFields.has(key))).toBe(true);
      }
    }
  });

  it('does not search upstream names or filter on the authentication method', () => {
    expect(read(undefined, { keyword: accounts[0]!.name })).toMatchObject({ totalCount: 0 });
    expect(read(undefined, { authMethod: 'apiKey' })).toEqual(read());
  });
});
