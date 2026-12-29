import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { PagedResultDto } from '../../../shared/dtos/paged-result.dto';
import {
  ProviderGroupOutputDto,
  CreateProviderGroupInputDto,
  UpdateProviderGroupInputDto,
  GetProviderGroupsInputDto,
} from '../dtos/provider-group.dto';
import { SubscriptionMetricsOutputDto } from '../dtos/relay-metrics.dto';
import {
  ApiKeyOutputDto,
  CreateApiKeyInputDto,
  UpdateApiKeyInputDto,
  GetSubscriptionsInputDto,
} from '../dtos/subscription.dto';
import {
  UsageRecordOutputDto,
  UsageRecordDetailOutputDto,
  UsageRecordPagedInputDto,
} from '../dtos/usage.dto';

@Injectable({ providedIn: 'root' })
export class ProviderGroupService {
  private readonly http = inject(HttpClient);
  private readonly url = '/api/v1/provider-groups';
  list(query: GetProviderGroupsInputDto) {
    return this.http.get<PagedResultDto<ProviderGroupOutputDto>>(this.url, {
      params: new HttpParams({ fromObject: { ...query } }),
    });
  }
  visible() {
    return this.http.get<ProviderGroupOutputDto[]>(`${this.url}/visible`);
  }
  create(input: CreateProviderGroupInputDto) {
    return this.http.post<ProviderGroupOutputDto>(this.url, input);
  }
  update(id: string, input: UpdateProviderGroupInputDto) {
    return this.http.put<ProviderGroupOutputDto>(`${this.url}/${encodeURIComponent(id)}`, input);
  }
  remove(id: string) {
    return this.http.delete<void>(`${this.url}/${encodeURIComponent(id)}`);
  }
}

@Injectable({ providedIn: 'root' })
export class SubscriptionService {
  private readonly http = inject(HttpClient);
  private readonly url = '/api/v1/api-keys';
  list(query: GetSubscriptionsInputDto) {
    return this.http.get<PagedResultDto<ApiKeyOutputDto>>(this.url, {
      params: new HttpParams({ fromObject: { ...query } }),
    });
  }
  get(id: string) {
    return this.http.get<ApiKeyOutputDto>(`${this.url}/${encodeURIComponent(id)}`);
  }
  create(input: CreateApiKeyInputDto) {
    return this.http.post<ApiKeyOutputDto>(this.url, input);
  }
  update(id: string, input: UpdateApiKeyInputDto) {
    return this.http.put<ApiKeyOutputDto>(`${this.url}/${encodeURIComponent(id)}`, input);
  }
  remove(id: string) {
    return this.http.delete<void>(`${this.url}/${encodeURIComponent(id)}`);
  }
  toggle(id: string, enable: boolean, expiresAt?: string) {
    return this.http.patch<void>(
      `${this.url}/${encodeURIComponent(id)}${enable ? '/enable' : '/disable'}`,
      enable && expiresAt ? { expiresAt } : {},
    );
  }
  metrics() {
    return this.http.get<SubscriptionMetricsOutputDto>(`${this.url}/metrics`);
  }
}

@Injectable({ providedIn: 'root' })
export class UsageRecordService {
  private readonly http = inject(HttpClient);
  private readonly url = '/api/v1/usage-records';
  list(query: UsageRecordPagedInputDto) {
    return this.http.get<PagedResultDto<UsageRecordOutputDto>>(this.url, {
      params: new HttpParams({ fromObject: { ...query } }),
    });
  }
  detail(id: string) {
    return this.http.get<UsageRecordDetailOutputDto>(
      `${this.url}/${encodeURIComponent(id)}/detail`,
    );
  }
}
