import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { ChatStreamService } from '../../../core/services/chat-stream-service';
import {
  AccountTokenOutputDto,
  CreateAccountTokenInputDto,
  UpdateAccountTokenInputDto,
  GetAccountTokenPagedInputDto,
} from '../../../shared/dtos/account-token.dto';
import { PagedResultDto } from '../../../shared/dtos/paged-result.dto';
import { AccountTokenMetricsOutputDto } from '../../../shared/dtos/relay-metrics.dto';

@Injectable({ providedIn: 'root' })
export class AccountTokenService {
  private readonly stream = inject(ChatStreamService);
  authorize(provider: string, accountId?: string) {
    return this.http.get<{ authUrl: string; sessionId: string }>(`${this.url}/oauth-url`, {
      params: accountId ? { provider, accountId } : { provider },
    });
  }
  models(provider: string, accountId?: string) {
    return this.http.get<{ label: string; value: string; category?: string; vendor?: string }[]>(
      `${this.url}/provider/${encodeURIComponent(provider)}/models`,
      { params: accountId ? { accountId } : {} },
    );
  }
  test(id: string, body: { modelId: string; message: string }) {
    return this.stream.send(`${this.url}/${encodeURIComponent(id)}/model-test`, body);
  }
  private readonly http = inject(HttpClient);
  private readonly url = '/api/v1/account-tokens';
  list(input: GetAccountTokenPagedInputDto) {
    const params = new HttpParams({ fromObject: { ...input } });
    return this.http.get<PagedResultDto<AccountTokenOutputDto>>(this.url, { params });
  }
  metrics() {
    return this.http.get<AccountTokenMetricsOutputDto>(`${this.url}/metrics`);
  }
  get(id: string) {
    return this.http.get<AccountTokenOutputDto>(`${this.url}/${encodeURIComponent(id)}`);
  }
  create(input: CreateAccountTokenInputDto) {
    return this.http.post<AccountTokenOutputDto>(this.url, input);
  }
  update(id: string, input: UpdateAccountTokenInputDto) {
    return this.http.put<AccountTokenOutputDto>(`${this.url}/${encodeURIComponent(id)}`, input);
  }
  reset(id: string) {
    return this.http.post<void>(`${this.url}/${encodeURIComponent(id)}/reset-status`, {});
  }
  remove(id: string) {
    return this.http.delete<void>(`${this.url}/${encodeURIComponent(id)}`);
  }
  toggle(account: AccountTokenOutputDto) {
    return this.http.patch<void>(
      `${this.url}/${encodeURIComponent(account.id)}${account.isActive ? '/disable' : '/enable'}`,
      {},
    );
  }
}
