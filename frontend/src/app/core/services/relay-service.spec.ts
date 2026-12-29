import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { SubscriptionService, UsageRecordService, WORKSPACE_API } from './relay-service';

describe('Workspace HTTP scope', () => {
  it.each([true, false])(
    'uses the same resource scope for the list, detail and changes (workspace %s)',
    (mine) => {
      const prefix = mine ? '/api/v1/workspace' : '/api/v1';
      TestBed.configureTestingModule({
        providers: [
          provideHttpClient(),
          provideHttpClientTesting(),
          SubscriptionService,
          UsageRecordService,
          ...(mine ? [{ provide: WORKSPACE_API, useValue: prefix }] : []),
        ],
      });
      const http = TestBed.inject(HttpTestingController);
      const keys = TestBed.inject(SubscriptionService);
      const records = TestBed.inject(UsageRecordService);
      keys.list({ offset: 0, limit: 20 }).subscribe();
      const list = http.expectOne((req) => req.url === `${prefix}/api-keys`);
      expect(list.request.params.has('onlyCurrentUser')).toBe(false);
      list.flush({ items: [], totalCount: 0 });
      keys.get('one').subscribe();
      http.expectOne(`${prefix}/api-keys/one`).flush({});
      keys.toggle('one', false).subscribe();
      http.expectOne({ method: 'PATCH', url: `${prefix}/api-keys/one/disable` }).flush(null);
      keys.metrics().subscribe();
      http.expectOne(`${prefix}/api-keys/metrics`).flush({});
      records.list({ authMethod: 'apiKey' }).subscribe();
      const usage = http.expectOne((req) => req.url === `${prefix}/usage-records`);
      expect(usage.request.params.get('authMethod')).toBe(mine ? null : 'apiKey');
      usage.flush({ items: [], totalCount: 0 });
      records.detail('two').subscribe();
      http.expectOne(`${prefix}/usage-records/two/detail`).flush({});
      http.verify();
    },
  );
});
