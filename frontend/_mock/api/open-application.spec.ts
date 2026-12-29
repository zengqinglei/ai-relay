import { HttpHeaders, HttpRequest } from '@angular/common/http';

import {
  CreateOpenApplicationInputDto,
  CreateServiceClientInputDto,
  ImportServiceAccessOutputDto,
  OpenApplicationOutputDto,
  OpenApplicationScopeOutputDto,
  ServiceAccessManifestDto,
  ServiceAccessPreviewOutputDto,
  ServiceApiOutputDto,
  ServiceClientOutputDto,
} from '../../src/app/features/platform/dtos/open-application.dto';
import { MockException } from '../core/models';
import { OPEN_APPLICATIONS, SERVICE_APIS, SERVICE_CLIENTS } from '../data/open-applications';
import { TENANT_SETTING_VALUES } from '../data/settings';
import { expireMockSessionAuthentication, setMockSessionUserId } from '../utils/current-user';
import { OPEN_APPLICATION_API } from './open-application';

type Handler = (req: { body?: unknown; params?: Record<string, string> }) => unknown;

function rejectionOf(run: () => unknown): MockException {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(MockException);
    return error as MockException;
  }
  throw new Error('expected the handler to reject');
}

/**
 * 开放应用 Mock 的失败形态与后端一致：入参校验是 400 字段错误（不带业务码，一次报全），
 * 先于唯一性等业务规则；删除幂等。
 */
describe('open application mock', () => {
  const create = OPEN_APPLICATION_API['POST /api/v1/open-applications'] as Handler;
  const update = OPEN_APPLICATION_API['PUT /api/v1/open-applications/:id'] as Handler;
  const remove = OPEN_APPLICATION_API['DELETE /api/v1/open-applications/:id'] as Handler;
  let snapshot: typeof OPEN_APPLICATIONS;

  const valid: CreateOpenApplicationInputDto = {
    clientId: 'mock-spec-client',
    displayName: 'Spec client',
    applicationType: 'web',
    clientType: 'confidential',
    redirectUris: ['https://app.example.test/callback'],
    postLogoutRedirectUris: [],
    permissions: [],
    requirements: [],
    sessionBound: false,
  };

  beforeEach(() => {
    snapshot = [...OPEN_APPLICATIONS];
    setMockSessionUserId('user_admin');
  });

  afterEach(() => {
    OPEN_APPLICATIONS.length = 0;
    OPEN_APPLICATIONS.push(...snapshot);
    setMockSessionUserId(null);
  });

  function fieldsOf(error: MockException): string[] {
    return error.error.errors.map((item: { field: string }) => item.field);
  }

  it('offers the standard OIDC scopes and the enabled service APIs', () => {
    const scopes = (OPEN_APPLICATION_API['GET /api/v1/open-applications/scopes'] as Handler)(
      {},
    ) as OpenApplicationScopeOutputDto[];
    expect(scopes.map((scope) => scope.name)).toEqual([
      'openid',
      'profile',
      'email',
      'roles',
      'offline_access',
      'airelay-api',
      'orders.read',
    ]);
  });

  it('keeps machine clients and machine grants out of the application endpoints', () => {
    const machineId = SERVICE_CLIENTS[0].id;
    const get = OPEN_APPLICATION_API['GET /api/v1/open-applications/:id'] as Handler;
    for (const run of [
      () => get({ params: { id: machineId } }),
      () => update({ params: { id: machineId }, body: valid }),
      () => remove({ params: { id: machineId } }),
    ]) {
      const error = rejectionOf(run);
      expect(error.status).toBe(403);
      expect(error.error.code).toBe('OpenApp:ServiceClientManagedSeparately');
    }

    expect(
      rejectionOf(() => create({ body: { ...valid, applicationType: 'service' } })).error.code,
    ).toBe('OpenApp:ApplicationTypeUnsupported');
    for (const permission of [
      'gt:client_credentials',
      'gt:urn:ietf:params:oauth:grant-type:token-exchange',
      'aud:airelay-api',
    ]) {
      expect(
        rejectionOf(() => create({ body: { ...valid, permissions: [permission] } })).error.code,
      ).toBe('OpenApp:MachinePermissionRejected');
    }
    expect(
      rejectionOf(() => create({ body: { ...valid, clientId: 'orders-service' } })).error.code,
    ).toBe('OpenApp:ClientIdReserved');
    expect(OPEN_APPLICATIONS).toEqual(snapshot);
  });

  it('stores switcher properties and rejects invalid home URLs as field errors', () => {
    const created = create({
      body: { ...valid, homeUrl: 'https://orders.test/', showInSwitcher: true },
    }) as OpenApplicationOutputDto;
    expect(created.homeUrl).toBe('https://orders.test/');
    expect(created.showInSwitcher).toBe(true);
    expect(created.properties).toMatchObject({
      home_uri: 'https://orders.test/',
      show_in_switcher: true,
    });
    const hidden = update({
      params: { id: created.id },
      body: { ...valid, homeUrl: '', showInSwitcher: false },
    }) as OpenApplicationOutputDto;
    expect(hidden.showInSwitcher).toBe(false);
    for (const homeUrl of ['', '/relative', 'http://orders.test/']) {
      expect(
        fieldsOf(
          rejectionOf(() =>
            create({ body: { ...valid, clientId: 'invalid', homeUrl, showInSwitcher: true } }),
          ),
        ),
      ).toContain('homeUrl');
    }
  });

  it('returns a conversion secret once, preserves it on unchanged type, and clears it for public clients', () => {
    const publicInput = { ...valid, clientType: 'public', requirements: ['ft:pkce'] };
    const created = create({ body: publicInput }) as OpenApplicationOutputDto;
    const confidentialInput = { ...valid };
    const converted = update({
      params: { id: created.id },
      body: confidentialInput,
    }) as OpenApplicationOutputDto;
    expect(converted.clientSecret).toBeTruthy();
    expect(converted.hasClientSecret).toBe(true);
    const storedSecret = OPEN_APPLICATIONS.find((item) => item.id === created.id)!.clientSecret;
    expect(storedSecret).toBe(converted.clientSecret);
    const unchanged = update({
      params: { id: created.id },
      body: confidentialInput,
    }) as OpenApplicationOutputDto;
    expect(unchanged.clientSecret).toBeUndefined();
    expect(OPEN_APPLICATIONS.find((item) => item.id === created.id)!.clientSecret).toBe(
      storedSecret,
    );
    const madePublic = update({
      params: { id: created.id },
      body: publicInput,
    }) as OpenApplicationOutputDto;
    expect(madePublic.hasClientSecret).toBe(false);
    expect(madePublic.clientSecret).toBeUndefined();
    expect(OPEN_APPLICATIONS.find((item) => item.id === created.id)!.clientSecret).toBeUndefined();
  });

  it('supports multiple sorting keys and rejects private metadata with an empty result', () => {
    const list = OPEN_APPLICATION_API['GET /api/v1/open-applications'];
    const request = {
      original: new HttpRequest('GET', '/api/v1/open-applications'),
      url: '/api/v1/open-applications',
      headers: new HttpHeaders(),
      body: null,
      params: {},
    };
    OPEN_APPLICATIONS.splice(
      0,
      OPEN_APPLICATIONS.length,
      ...OPEN_APPLICATIONS.map((item) => ({ ...item, displayName: 'Same' })),
    );
    const result = list({
      ...request,
      queryParams: { sorting: 'DISPLAYNAME asc, clientId desc', limit: 100 },
    });
    const expected = snapshot
      .map((item) => item.clientId)
      .sort()
      .reverse();
    expect(result.items.map((item) => item.clientId)).toEqual(expected);

    const error = rejectionOf(() =>
      list({
        ...request,
        queryParams: { keyword: 'missing', sorting: 'Application.ClientSecret' },
      }),
    );
    expect(error.status).toBe(400);
    expect(error.error.code).toBeUndefined();
    expect(fieldsOf(error)).toEqual(['sorting']);
  });

  it('reports every missing field at once as 400 field errors without a code', () => {
    const error = rejectionOf(() =>
      create({ body: { ...valid, clientId: '  ', sessionBound: null } }),
    );

    expect(error.status).toBe(400);
    expect(error.error.code).toBeUndefined();
    expect(fieldsOf(error)).toEqual(['clientId', 'sessionBound']);
    expect(OPEN_APPLICATIONS).toEqual(snapshot);
  });

  it('rejects application and client types outside the allowed values as field errors', () => {
    const body = { ...valid, applicationType: 'spa', clientType: 'secret' };

    const created = rejectionOf(() => create({ body }));
    expect(created.status).toBe(400);
    expect(created.error.code).toBeUndefined();
    expect(fieldsOf(created)).toEqual(['applicationType', 'clientType']);
    expect(OPEN_APPLICATIONS).toEqual(snapshot);

    const target = snapshot[0];
    const before = { ...target };
    const updated = rejectionOf(() => update({ params: { id: target.id }, body }));
    expect(updated.status).toBe(400);
    expect(updated.error.code).toBeUndefined();
    expect(fieldsOf(updated)).toEqual(['applicationType', 'clientType']);
    expect(target).toEqual(before);
  });

  it.each([
    ['a relative URI', 'callback'],
    ['whitespace', 'https://app.example.test/call back'],
    ['a fragment', 'https://app.example.test/callback#done'],
  ])('rejects a callback URI with %s as a field error', (_, uri) => {
    const error = rejectionOf(() =>
      create({ body: { ...valid, redirectUris: [uri], postLogoutRedirectUris: [uri] } }),
    );

    expect(error.status).toBe(400);
    expect(fieldsOf(error)).toEqual(['redirectUris', 'postLogoutRedirectUris']);
  });

  it('checks the field errors before the client ID uniqueness', () => {
    const taken = snapshot[0].clientId;

    const invalid = rejectionOf(() =>
      create({ body: { ...valid, clientId: taken, sessionBound: null } }),
    );
    expect(invalid.status).toBe(400);

    const duplicate = rejectionOf(() => create({ body: { ...valid, clientId: taken } }));
    expect(duplicate.status).toBe(409);
    expect(duplicate.error.code).toBe('OpenApp:ClientIdTaken');
  });

  it('checks the field errors before looking up the application on update', () => {
    const body = { ...valid, applicationType: 'spa' };

    const invalid = rejectionOf(() => update({ params: { id: 'app_missing' }, body }));
    expect(invalid.status).toBe(400);
    expect(fieldsOf(invalid)).toEqual(['applicationType']);

    const missing = rejectionOf(() => update({ params: { id: 'app_missing' }, body: valid }));
    expect(missing.status).toBe(404);
    expect(missing.error.code).toBe('OpenApp:NotFound');
  });

  it('deletes idempotently: a missing application succeeds and changes nothing', () => {
    expect(() => remove({ params: { id: 'missing-client' } })).not.toThrow();

    expect(OPEN_APPLICATIONS).toEqual(snapshot);
  });
});

/** 机器客户端与服务 API 的 Mock：规则与后端同一口径，写操作在会话不够新时要求确认身份。 */
describe('service client and service API mock', () => {
  const route = (key: string) => OPEN_APPLICATION_API[key as keyof typeof OPEN_APPLICATION_API];
  const createClient = route('POST /api/v1/open-applications/service-clients') as Handler;
  const updateClient = route('PUT /api/v1/open-applications/service-clients/:id') as Handler;
  const deleteClient = route('DELETE /api/v1/open-applications/service-clients/:id') as Handler;
  const resetSecret = route(
    'POST /api/v1/open-applications/service-clients/:id/reset-secret',
  ) as Handler;
  const updateApi = route('PUT /api/v1/open-applications/service-apis/:name') as Handler;
  let clients: typeof SERVICE_CLIENTS;
  let apis: ServiceApiOutputDto[];

  const internal: CreateServiceClientInputDto = {
    clientId: 'spec-sync',
    kind: 'internal',
    scopes: ['orders.read'],
    clientCredentials: true,
    tokenExchange: true,
    exchangeTargets: ['orders.read'],
  };

  beforeEach(() => {
    clients = SERVICE_CLIENTS.map((client) => ({ ...client }));
    apis = SERVICE_APIS.map((api) => ({ ...api }));
    setMockSessionUserId('user_admin');
  });

  afterEach(() => {
    SERVICE_CLIENTS.splice(0, SERVICE_CLIENTS.length, ...clients);
    SERVICE_APIS.splice(0, SERVICE_APIS.length, ...apis);
    setMockSessionUserId(null);
  });

  it('returns the secret only once and derives the owned APIs', () => {
    const created = createClient({ body: internal }) as ServiceClientOutputDto;
    expect(created.clientSecret).toContain('mock-secret-');

    const list = (route('GET /api/v1/open-applications/service-clients') as Handler)(
      {},
    ) as ServiceClientOutputDto[];
    expect(list.find((client) => client.id === created.id)?.clientSecret).toBeUndefined();
    const owner = list.find((client) => client.id === clients[0].id);
    expect(owner?.ownedApis).toEqual(['orders.read', 'legacy.reports']);
  });

  it('limits partners to external APIs without token exchange or the -service suffix', () => {
    const partner = { ...internal, kind: 'partner' as const, tokenExchange: false };
    const internalOnly = SERVICE_APIS.find((api) => api.builtIn)!.name;
    expect(
      rejectionOf(() => createClient({ body: { ...partner, scopes: [internalOnly] } })).error.code,
    ).toBe('ServiceClient:PartnerScopeNotExternal');
    expect(
      rejectionOf(() => createClient({ body: { ...partner, tokenExchange: true } })).error.code,
    ).toBe('ServiceClient:PartnerExchangeNotAllowed');
    expect(
      rejectionOf(() => createClient({ body: { ...partner, clientId: 'acme-service' } })).error
        .code,
    ).toBe('ServiceClient:ClientIdReserved');
    expect(SERVICE_CLIENTS).toEqual(clients);
  });

  it('keeps an already granted disabled API but rejects granting it anew', () => {
    const owner = SERVICE_CLIENTS[0];
    const kept = updateClient({
      params: { id: owner.id },
      body: { ...owner, displayName: 'Renamed' },
    }) as ServiceClientOutputDto;
    expect(kept.scopes).toContain('legacy.reports');
    expect(kept.exchangeTargets).toEqual(['legacy.reports']);

    const partner = SERVICE_CLIENTS[1];
    expect(
      rejectionOf(() =>
        updateClient({
          params: { id: partner.id },
          body: { ...partner, scopes: [...partner.scopes, 'legacy.reports'] },
        }),
      ).error.code,
    ).toBe('ServiceApi:Disabled');
  });

  it('refuses to delete a client that still owns service APIs', () => {
    const error = rejectionOf(() => deleteClient({ params: { id: SERVICE_CLIENTS[0].id } }));
    expect(error.status).toBe(409);
    expect(error.error.code).toBe('ServiceClient:OwnsServiceApi');
  });

  it('refuses to close an API to external partners while a partner still holds it', () => {
    const orders = SERVICE_APIS.find((api) => api.name === 'orders.read')!;
    expect(
      rejectionOf(() =>
        updateApi({ params: { name: orders.name }, body: { ...orders, external: false } }),
      ).error.code,
    ).toBe('ServiceApi:GrantedToPartner');
    const builtIn = SERVICE_APIS.find((api) => api.builtIn)!;
    expect(
      rejectionOf(() => updateApi({ params: { name: builtIn.name }, body: builtIn })).error.code,
    ).toBe('ServiceApi:BuiltInReadOnly');
  });

  it('asks a stale session to confirm before writing', () => {
    expireMockSessionAuthentication();
    const id = SERVICE_CLIENTS[1].id;

    expect(rejectionOf(() => resetSecret({ params: { id }, body: {} })).error.code).toBe(
      'Auth:ReauthenticationRequired',
    );
    expect(rejectionOf(() => deleteClient({ params: { id }, body: {} })).error.code).toBe(
      'Auth:ReauthenticationRequired',
    );
    expect(SERVICE_CLIENTS).toEqual(clients);
  });

  // 机器客户端始终要求近期验证：关掉「敏感操作二次验证」也照样询问
  it('still asks when the step-up switch is off', () => {
    TENANT_SETTING_VALUES.set('host:Security.RecentVerification.Enabled', 'false');
    onTestFinished(() => {
      TENANT_SETTING_VALUES.delete('host:Security.RecentVerification.Enabled');
    });
    expireMockSessionAuthentication();

    expect(
      rejectionOf(() => resetSecret({ params: { id: SERVICE_CLIENTS[1].id }, body: {} })).error
        .code,
    ).toBe('Auth:ReauthenticationRequired');
  });

  // 服务访问清单：导出即无差异；新增与改动分别列为新建、对齐，清单外的保留并列为多出
  it('previews and imports the service access manifest', () => {
    const exportManifest = route('GET /api/v1/open-applications/service-access/export') as Handler;
    const preview = route('POST /api/v1/open-applications/service-access/preview') as Handler;
    const importManifest = route('POST /api/v1/open-applications/service-access/import') as Handler;
    const exported = exportManifest({}) as ServiceAccessManifestDto;
    expect(exported.serviceApis.map((api) => api.name)).toEqual(['legacy.reports', 'orders.read']);
    expect(exported.serviceClients.map((client) => client.clientId)).toEqual([
      'airelay-service',
    ]);
    expect(preview({ body: exported })).toEqual({ created: [], aligned: [], extra: [] });

    const manifest: ServiceAccessManifestDto = {
      ...exported,
      serviceApis: exported.serviceApis
        .filter((api) => api.name === 'orders.read')
        .map((api) => ({ ...api, exchangeTarget: false })),
      serviceClients: [
        ...exported.serviceClients,
        {
          clientId: 'spec-import-service',
          displayName: null,
          scopes: ['orders.read'],
          clientCredentials: true,
          tokenExchange: false,
          exchangeTargets: [],
        },
      ],
    };
    const diff = preview({ body: manifest }) as ServiceAccessPreviewOutputDto;
    expect(diff.created.map((item) => item.name)).toEqual(['spec-import-service']);
    expect(diff.aligned).toEqual([
      {
        kind: 'serviceApi',
        name: 'orders.read',
        changes: [{ field: 'exchangeTarget', current: 'true', desired: 'false' }],
      },
    ]);
    expect(diff.extra.map((item) => item.name)).toEqual(['legacy.reports']);

    const unknown = {
      ...manifest,
      serviceClients: [{ ...manifest.serviceClients[1], scopes: ['missing.api'] }],
    };
    expect(rejectionOf(() => preview({ body: unknown })).error.code).toBe(
      'ServiceClient:ScopeUnsupported',
    );

    const result = importManifest({ body: { manifest } }) as ImportServiceAccessOutputDto;
    expect(result.secrets.map((secret) => secret.clientId)).toEqual(['spec-import-service']);
    expect(SERVICE_CLIENTS.some((client) => client.clientId === 'spec-import-service')).toBe(true);
    expect(SERVICE_APIS.some((api) => api.name === 'legacy.reports')).toBe(true);
    expect(preview({ body: manifest })).toEqual({
      created: [],
      aligned: [],
      extra: [{ kind: 'serviceApi', name: 'legacy.reports', changes: [] }],
    });
  });
});
