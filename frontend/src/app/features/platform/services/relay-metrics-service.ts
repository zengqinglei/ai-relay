import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { forkJoin } from 'rxjs';

import {
  UsageMetricsOutputDto,
  UsageTrendOutputDto,
  ModelDistributionOutputDto,
  ApiKeyTrendOutputDto,
  AccountTokenMetricsOutputDto,
  SubscriptionMetricsOutputDto,
} from '../dtos/relay-metrics.dto';

@Injectable({ providedIn: 'root' })
export class RelayMetricsService {
  private readonly http = inject(HttpClient);

  load(startTime: string, endTime: string) {
    const params = { startTime, endTime };
    return forkJoin({
      usage: this.http.get<UsageMetricsOutputDto>('/api/v1/usage/query/metrics', { params }),
      trend: this.http.get<UsageTrendOutputDto[]>('/api/v1/usage/query/trend', { params }),
      models: this.http.get<ModelDistributionOutputDto[]>(
        '/api/v1/usage/query/model-distribution',
        { params },
      ),
      keys: this.http.get<ApiKeyTrendOutputDto[]>('/api/v1/usage/query/top-api-keys', { params }),
      accounts: this.http.get<AccountTokenMetricsOutputDto>('/api/v1/account-tokens/metrics'),
      subscriptions: this.http.get<SubscriptionMetricsOutputDto>('/api/v1/api-keys/metrics'),
    });
  }
}
