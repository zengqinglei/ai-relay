import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { forkJoin, of } from 'rxjs';

import { PagedResultDto } from '../../../shared/dtos/paged-result.dto';
import {
  UsageMetricsOutputDto,
  UsageTrendOutputDto,
  ModelDistributionOutputDto,
  ApiKeyTrendOutputDto,
  AccountTokenMetricsOutputDto,
  SubscriptionMetricsOutputDto,
} from '../../../shared/dtos/relay-metrics.dto';
import { UsageRecordOutputDto } from '../../../shared/dtos/usage.dto';

@Injectable({ providedIn: 'root' })
export class RelayMetricsService {
  private readonly http = inject(HttpClient);

  load(startTime: string, endTime: string, mine = false) {
    const url = mine ? '/api/v1/workspace' : '/api/v1';
    const params = { startTime, endTime };
    return forkJoin({
      usage: this.http.get<UsageMetricsOutputDto>(`${url}/usage/query/metrics`, { params }),
      trend: this.http.get<UsageTrendOutputDto[]>(`${url}/usage/query/trend`, { params }),
      models: this.http.get<ModelDistributionOutputDto[]>(`${url}/usage/query/model-distribution`, {
        params,
      }),
      keys: mine
        ? of([] as ApiKeyTrendOutputDto[])
        : this.http.get<ApiKeyTrendOutputDto[]>(`${url}/usage/query/top-api-keys`, { params }),
      recent: mine
        ? this.http.get<PagedResultDto<UsageRecordOutputDto>>(`${url}/usage-records`, {
            params: { ...params, offset: 0, limit: 8, sorting: 'creationTime desc' },
          })
        : of(null),
      accounts: mine
        ? of(null)
        : this.http.get<AccountTokenMetricsOutputDto>('/api/v1/account-tokens/metrics'),
      subscriptions: this.http.get<SubscriptionMetricsOutputDto>(`${url}/api-keys/metrics`),
    });
  }
}
