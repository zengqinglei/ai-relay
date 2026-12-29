import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { AccountTokenService } from './account-token-service';

describe('Account authorization URLs', () => {
  it.each([undefined, 'one'])('only binds the target account when editing (%s)', (accountId) => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    const http = TestBed.inject(HttpTestingController);
    TestBed.inject(AccountTokenService).authorize('claude', accountId).subscribe();
    const req = http.expectOne((r) => r.url === '/api/v1/account-tokens/oauth-url');
    expect(req.request.method).toBe('GET');
    expect(req.request.params.get('provider')).toBe('claude');
    expect(req.request.params.get('accountId')).toBe(accountId ?? null);
    req.flush({ authUrl: '', sessionId: crypto.randomUUID() });
    http.verify();
  });
});
