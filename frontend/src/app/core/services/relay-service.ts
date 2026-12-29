import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable, InjectionToken } from '@angular/core';
import { expand, EMPTY, reduce, map } from 'rxjs';

import { PERMISSIONS } from '../../shared/constants/permission.constants';
import { PagedResultDto } from '../../shared/dtos/paged-result.dto';
import {
  ProviderGroupOutputDto,
  CreateProviderGroupInputDto,
  UpdateProviderGroupInputDto,
  GetProviderGroupsInputDto,
} from '../../shared/dtos/provider-group.dto';
import { SubscriptionMetricsOutputDto } from '../../shared/dtos/relay-metrics.dto';
import {
  ApiKeyOutputDto,
  CreateApiKeyInputDto,
  UpdateApiKeyInputDto,
  GetSubscriptionsInputDto,
} from '../../shared/dtos/subscription.dto';
import {
  UsageRecordOutputDto,
  UsageRecordDetailOutputDto,
  UsageRecordPagedInputDto,
} from '../../shared/dtos/usage.dto';
import { AuthorizationService } from './authorization-service';

@Injectable({ providedIn: 'root' })
export class ProviderGroupService {
  private readonly http = inject(HttpClient);
  private readonly url = '/api/v1/provider-groups';
  list(query: GetProviderGroupsInputDto) {
    return this.http.get<PagedResultDto<ProviderGroupOutputDto>>(this.url, {
      params: new HttpParams({ fromObject: { ...query } }),
    });
  }
  private readonly auth = inject(AuthorizationService);
  // Private groups may be managed without being available for personal subscriptions.
  accountGroups() {
    if (!this.auth.has(PERMISSIONS.groups.default)) return this.visible();
    const next = (offset: number) =>
      this.list({ offset, limit: 100 }).pipe(map((page) => ({ ...page, offset })));
    return next(0).pipe(
      expand((page) => {
        const offset = page.offset + page.items.length;
        return page.items.length && offset < page.totalCount ? next(offset) : EMPTY;
      }),
      reduce((groups, page) => groups.concat(page.items), [] as ProviderGroupOutputDto[]),
    );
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

export const WORKSPACE_API = new InjectionToken<string>('Workspace API');
@Injectable({ providedIn: 'root' })
export class SubscriptionService {
  private readonly http = inject(HttpClient);
  private readonly url = `${inject(WORKSPACE_API, { optional: true }) ?? '/api/v1'}/api-keys`;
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
  private readonly workspace = inject(WORKSPACE_API, { optional: true });
  private readonly url = `${this.workspace ?? '/api/v1'}/usage-records`;
  list(query: UsageRecordPagedInputDto) {
    const params = new HttpParams({ fromObject: { ...query } });
    return this.http.get<PagedResultDto<UsageRecordOutputDto>>(this.url, {
      params: this.workspace ? params.delete('authMethod') : params,
    });
  }
  detail(id: string) {
    return this.http.get<UsageRecordDetailOutputDto>(
      `${this.url}/${encodeURIComponent(id)}/detail`,
    );
  }
}
