import { PERMISSIONS } from '../../src/app/shared/constants/permission.constants';
import { MockException, MockRequest } from '../core/models';
import { getCurrentUser } from '../utils/current-user';
import { requirePermission } from './authorization';
import { myMetrics } from './relay';

function report({ queryParams, url }: MockRequest) {
  const mine = url.includes('/workspace/');
  if (!getCurrentUser()) throw new MockException(401);
  if (!mine) requirePermission(PERMISSIONS.dashboard.default);
  const start = Date.parse(String(queryParams['startTime'] ?? '')) || Date.now() - 7 * 86400000;
  const end = Date.parse(String(queryParams['endTime'] ?? '')) || Date.now();
  const step = end - start <= 86400000 ? 3600000 : end - start <= 604800000 ? 21600000 : 86400000;
  const empty = mine && !myMetrics().totalSubscriptions;
  const trend = Array.from({ length: Math.min(366, Math.ceil((end - start) / step)) }, (_, i) => {
    const time = new Date(start + i * step).toISOString();
    const requests = empty
      ? 0
      : Math.round(
          ((560 + 187 * Math.sin(i * 0.73) + 83 * Math.sin(i * 2.1) + 9 * i) * step) /
            (mine ? 14400000 : 3600000),
        );
    const inputTokens = requests * (390 + ((i * 87) % 240));
    const outputTokens = requests * (117 + ((i * 23) % 88));
    const totalTokens = inputTokens + outputTokens + Math.round(inputTokens * 0.02);
    return { time, requests, inputTokens, outputTokens, totalTokens };
  });
  const totalRequests = trend.reduce((n, row) => n + row.requests, 0);
  const totalInputTokens = trend.reduce((n, row) => n + row.inputTokens, 0);
  const totalOutputTokens = trend.reduce((n, row) => n + row.outputTokens, 0);
  const totalCost = totalInputTokens * 0.000012 + totalOutputTokens * 0.000045;
  const failedRequests = Math.floor(totalRequests * 0.006);
  const usage = {
    totalRequests,
    totalTokens: trend.reduce((n, row) => n + row.totalTokens, 0),
    totalInputTokens,
    totalOutputTokens,
    totalCost,
    previousRequests: empty ? 0 : Math.round(totalRequests / 1.143),
    requestsTrend: empty ? 0 : 14.3,
    currentRps: empty ? 0 : 2.74,
    successRequests: totalRequests - failedRequests,
    failedRequests,
  };
  const models = [
    'GPT-4.1',
    'Claude Sonnet 4',
    'Gemini 2.5 Pro',
    'DeepSeek V3',
    'GPT-4.1 mini',
  ].map((model, i) => {
    const percentage = [36, 27, 19, 11, 7][i]!;
    return {
      model,
      percentage,
      requestCount: Math.round((totalRequests * percentage) / 100),
      totalCost: (totalCost * percentage) / 100,
      totalTokens: Math.round((usage.totalTokens * percentage) / 100),
    };
  });
  const keys = ['Atlas', 'Studio', 'Beacon', 'Orbit'].map((apiKeyName, k) => {
    const points = trend.map((row, i) => {
      const weight = [0.33, 0.26, 0.16, 0.09][k]! + Math.sin(i * 1.31 + k * 1.7) * 0.05;
      return {
        time: row.time,
        totalTokens: Math.round(row.totalTokens * weight),
        requests: Math.round(row.requests * weight),
        inputTokens: Math.round(row.inputTokens * weight),
        outputTokens: Math.round(row.outputTokens * weight),
      };
    });
    return { apiKeyName, trend: points, totalRequests: points.reduce((n, p) => n + p.requests, 0) };
  });
  return { usage, trend: empty ? [] : trend, models: empty ? [] : models, keys };
}

export const RELAY_METRICS_API = {
  'GET /api/v1/workspace/usage/query/metrics': (req: MockRequest) => report(req).usage,
  'GET /api/v1/workspace/usage/query/trend': (req: MockRequest) => report(req).trend,
  'GET /api/v1/workspace/usage/query/model-distribution': (req: MockRequest) => report(req).models,
  'GET /api/v1/workspace/api-keys/metrics': myMetrics,
  'GET /api/v1/usage/query/metrics': (req: MockRequest) => report(req).usage,
  'GET /api/v1/usage/query/trend': (req: MockRequest) => report(req).trend,
  'GET /api/v1/usage/query/top-api-keys': (req: MockRequest) => report(req).keys,
  'GET /api/v1/usage/query/model-distribution': (req: MockRequest) => report(req).models,
  'GET /api/v1/account-tokens/metrics': () => ({
    totalAccounts: 24,
    activeAccounts: 20,
    disabledAccounts: 4,
    expiringAccounts: 2,
    totalUsageToday: 18324,
    totalInputTokensToday: 7423129,
    totalOutputTokensToday: 3248970,
    usageGrowthRate: 6.2,
    averageSuccessRate: 99.4,
    successfulRequests24h: 18214,
    totalRequests24h: 18324,
    abnormalRequests24h: 110,
    rotationWarnings: 1,
  }),
  'GET /api/v1/api-keys/metrics': () => ({
    totalSubscriptions: 32,
    activeSubscriptions: 28,
    expiringSoon: 3,
    totalUsageToday: 18324,
    usageGrowthRate: 6.2,
    topUsageKeys: [{ name: 'Atlas', usage: 5612 }],
  }),
};
