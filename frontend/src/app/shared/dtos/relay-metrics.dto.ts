export interface UsageMetricsOutputDto {
  totalTokens: number;
  totalRequests: number;
  previousRequests?: number;
  requestsTrend: number;
  currentRps: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCost: number;
  successRequests: number;
  failedRequests: number;
}

export interface UsageTrendOutputDto {
  totalTokens: number;
  time: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
}

export interface ApiKeyTrendOutputDto {
  apiKeyName: string;
  trend: UsageTrendOutputDto[];
  totalRequests: number;
}

export interface ModelDistributionOutputDto {
  model: string;
  requestCount: number;
  totalTokens: number;
  totalCost: number;
  percentage: number;
}

export interface AccountTokenMetricsOutputDto {
  totalAccounts: number;
  activeAccounts: number;
  disabledAccounts: number;
  expiringAccounts: number;
  totalUsageToday: number;
  totalInputTokensToday: number;
  totalOutputTokensToday: number;
  usageGrowthRate: number;
  averageSuccessRate: number;
  successfulRequests24h: number;
  totalRequests24h: number;
  abnormalRequests24h: number;
  rotationWarnings: number;
}

export interface SubscriptionMetricsOutputDto {
  totalSubscriptions: number;
  activeSubscriptions: number;
  expiringSoon: number; // 7天内过期
  totalUsageToday: number;
  usageGrowthRate: number;
  topUsageKeys: { name: string; usage: number; unit?: string }[];
}
