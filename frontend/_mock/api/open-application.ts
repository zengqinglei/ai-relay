import {
  CreateOpenApplicationInputDto,
  CreateServiceApiInputDto,
  CreateServiceClientInputDto,
  ImportServiceAccessInputDto,
  ImportServiceAccessOutputDto,
  OpenApplicationOutputDto,
  OpenApplicationScopeOutputDto,
  ServiceAccessChangeOutputDto,
  ServiceAccessManifestDto,
  ServiceAccessPreviewOutputDto,
  ServiceAccessSecretOutputDto,
  ServiceApiOutputDto,
  ServiceClientOutputDto,
  UpdateOpenApplicationInputDto,
  UpdateServiceApiInputDto,
  UpdateServiceClientInputDto,
} from '../../src/app/features/platform/dtos/open-application.dto';
import { PERMISSIONS } from '../../src/app/shared/constants/permission.constants';
import { PagedResultDto } from '../../src/app/shared/dtos/paged-result.dto';
import { MockException, MockRequest } from '../core/models';
import { MockSortFields, sortMockRows } from '../core/sorting';
import {
  MockOpenApplication,
  MockServiceClient,
  OPEN_APPLICATIONS,
  SERVICE_APIS,
  SERVICE_CLIENTS,
  STANDARD_SCOPES,
} from '../data/open-applications';
import { ensureMockRecentVerification, getCurrentUser } from '../utils/current-user';
import { requirePermission } from './authorization';

const applications = OPEN_APPLICATIONS;
const TOKEN_EXCHANGE_GRANT = 'gt:urn:ietf:params:oauth:grant-type:token-exchange';

function toOutput(item: MockOpenApplication): OpenApplicationOutputDto {
  const { clientSecret: _clientSecret, ...output } = item;
  return output;
}

function getQueryValue(value: unknown) {
  const normalized = Array.isArray(value) ? value[0] : value;
  return normalized === undefined || normalized === null || normalized === ''
    ? undefined
    : String(normalized);
}

const APPLICATION_SORT_FIELDS: MockSortFields<MockOpenApplication> = {
  clientId: (item) => item.clientId,
  displayName: (item) => item.displayName,
  creationTime: (item) => Date.parse(item.creationTime),
};

function sortApplications(items: MockOpenApplication[], sorting?: unknown) {
  // 内存 LINQ 升序 null 前置；用户和角色的 PostgreSQL 查询 null 后置。
  return sortMockRows(
    items,
    sorting,
    APPLICATION_SORT_FIELDS,
    'creationTime desc',
    'clientId',
    'first',
  );
}

function getOpenApplications(req: MockRequest) {
  requirePermission(PERMISSIONS.openApplications.default);
  const keyword = getQueryValue(req.queryParams['keyword']);
  const applicationType = getQueryValue(req.queryParams['applicationType']);
  const clientType = getQueryValue(req.queryParams['clientType']);
  const offset = getQueryValue(req.queryParams['offset']) ?? '0';
  const limit = getQueryValue(req.queryParams['limit']) ?? '10';
  const sorting = getQueryValue(req.queryParams['sorting']);
  let items = [...applications];

  if (keyword) {
    const value = keyword.trim().toLowerCase();
    items = items.filter(
      (item) =>
        item.clientId.toLowerCase().includes(value) ||
        (item.displayName ?? '').toLowerCase().includes(value),
    );
  }

  if (applicationType) {
    items = items.filter((item) => item.applicationType === applicationType);
  }

  if (clientType) {
    items = items.filter((item) => item.clientType === clientType);
  }

  items = sortApplications(items, sorting);

  const totalCount = items.length;
  const start = +offset;
  const end = start + +limit;

  return {
    totalCount,
    items: items.slice(start, end).map(toOutput),
  } as PagedResultDto<OpenApplicationOutputDto>;
}

/** 机器客户端只能在机器客户端页签维护：应用接口读、改、删、重置都按 403 拒绝。 */
function rejectServiceClient(id: string) {
  if (SERVICE_CLIENTS.some((client) => client.id === id)) {
    throw new MockException(403, {
      code: 'OpenApp:ServiceClientManagedSeparately',
      message: 'Machine clients are managed on the machine clients tab.',
    });
  }
}

function getOpenApplication(req: MockRequest) {
  requirePermission(PERMISSIONS.openApplications.default);
  const id = req.params['id'];
  rejectServiceClient(id);
  const application = applications.find((item: MockOpenApplication) => item.id === id);
  if (!application) {
    throw new MockException(404, {
      code: 'OpenApp:NotFound',
      message: 'Open application not found',
    });
  }
  return toOutput(application);
}

const CALLBACK_URI_INVALID =
  'Each callback URI must be an absolute URI without whitespace or a fragment.';

/** 与后端回调地址校验同一判据：绝对 URI、不含空白与片段。 */
function isValidCallbackUri(value: string): boolean {
  if (!value?.trim() || /\s/.test(value)) {
    return false;
  }
  try {
    return new URL(value).hash === '';
  } catch {
    return false;
  }
}

// 与后端一致：入参校验先于查找与业务规则（更新不存在的应用时，非法入参仍是 400），失败是 400 字段错误、不带业务码，一次报全
function validateInput(input: CreateOpenApplicationInputDto | UpdateOpenApplicationInputDto) {
  const errors: { field: string; detail: string }[] = [];
  const clientId = 'clientId' in input ? input.clientId.trim() : undefined;
  if (clientId === '') {
    errors.push({ field: 'clientId', detail: 'Client ID is required.' });
  }
  // 与后端 DTO 的必填与允许值同一口径
  const allowedValues = [
    ['applicationType', 'Application type', ['web', 'native', 'service']],
    ['clientType', 'Client type', ['public', 'confidential']],
  ] as const;
  for (const [field, name, allowed] of allowedValues) {
    const value: unknown = input[field];
    if (typeof value !== 'string' || value === '') {
      errors.push({ field, detail: `${name} is required.` });
    } else if (!(allowed as readonly string[]).includes(value)) {
      errors.push({ field, detail: `${name} is not an allowed value.` });
    }
  }
  if (input.showInSwitcher && input.applicationType !== 'web') {
    errors.push({
      field: 'showInSwitcher',
      detail: 'Only web applications can appear in the system switcher.',
    });
  }
  if (input.homeUrl || input.showInSwitcher) {
    let valid = false;
    try {
      const url = new URL(input.homeUrl ?? '');
      valid =
        /^https?:\/\//i.test(input.homeUrl ?? '') &&
        !/\s/.test(input.homeUrl ?? '') &&
        (input.homeUrl?.length ?? 0) <= 2048 &&
        (url.protocol === 'https:' ||
          (url.protocol === 'http:' &&
            (url.hostname === 'localhost' ||
              url.hostname === '[::1]' ||
              /^127(?:\.\d{1,3}){3}$/.test(url.hostname))));
    } catch {
      /* 非绝对 URL 统一返回字段错误。 */
    }
    if (!valid)
      errors.push({
        field: 'homeUrl',
        detail: 'Enter an absolute HTTPS home URL (development allows HTTP loopback).',
      });
  }
  // 会话绑定必须显式给值，缺失或 null 都不行
  if (typeof input.sessionBound !== 'boolean') {
    errors.push({ field: 'sessionBound', detail: 'Session bound is required.' });
  }
  for (const field of ['redirectUris', 'postLogoutRedirectUris'] as const) {
    if (!(input[field] ?? []).every(isValidCallbackUri)) {
      errors.push({ field, detail: CALLBACK_URI_INVALID });
    }
  }
  if (errors.length > 0) {
    throw new MockException(400, { errors });
  }
}

function validateBusinessRules(
  input: CreateOpenApplicationInputDto | UpdateOpenApplicationInputDto,
  id?: string,
) {
  const clientId = 'clientId' in input ? input.clientId.trim() : undefined;
  if (
    clientId &&
    applications.some((item: MockOpenApplication) => item.clientId === clientId && item.id !== id)
  ) {
    throw new MockException(409, {
      code: 'OpenApp:ClientIdTaken',
      message: `Client ID already exists: ${clientId}`,
    });
  }

  // 交互应用不接受机器类型与机器授权，也不能新建以 -service 结尾的 ID（留给内部服务）
  if ((input.applicationType as string) === 'service') {
    throw new MockException(400, {
      code: 'OpenApp:ApplicationTypeUnsupported',
      message: 'Machine clients are managed on the machine clients tab.',
    });
  }
  if (
    input.permissions.some(
      (permission) =>
        permission === 'gt:client_credentials' ||
        permission === TOKEN_EXCHANGE_GRANT ||
        permission.startsWith('aud:'),
    )
  ) {
    throw new MockException(400, {
      code: 'OpenApp:MachinePermissionRejected',
      message: 'Machine grants are configured on machine clients.',
    });
  }
  if (clientId?.endsWith('-service')) {
    throw new MockException(400, {
      code: 'OpenApp:ClientIdReserved',
      message: 'The -service suffix is reserved for internal services.',
    });
  }

  if (input.clientType === 'public' && 'clientSecret' in input && input.clientSecret) {
    throw new MockException(400, { message: 'Public clients cannot configure a client secret' });
  }

  if (
    (input.applicationType === 'native' || input.clientType === 'public') &&
    !input.requirements.includes('ft:pkce')
  ) {
    throw new MockException(400, {
      code: 'OpenApp:PkceRequired',
      message: 'Native/Public clients must enable PKCE',
    });
  }
}

function createOpenApplication(req: MockRequest) {
  requirePermission(PERMISSIONS.openApplications.create);
  const body = req.body as CreateOpenApplicationInputDto;
  validateInput(body);
  validateBusinessRules(body);

  const newApplication: MockOpenApplication = {
    id: body.clientId,
    clientId: body.clientId,
    displayName: body.displayName,
    homeUrl: body.homeUrl,
    showInSwitcher: body.showInSwitcher ?? false,
    applicationType: body.applicationType,
    clientType: body.clientType,
    consentType:body.consentType ?? 'explicit',
    redirectUris: body.redirectUris || [],
    postLogoutRedirectUris: body.postLogoutRedirectUris || [],
    permissions: body.permissions || [],
    requirements: body.requirements || [],
    settings: {},
    properties: { home_uri: body.homeUrl ?? '', show_in_switcher: body.showInSwitcher ?? false },
    hasClientSecret: body.clientType === 'confidential',
    sessionBound: body.sessionBound,
    creationTime: new Date().toISOString(),
    clientSecret:
      body.clientType === 'confidential' ? `mock-secret-${crypto.randomUUID()}` : undefined,
  };

  applications.unshift(newApplication);
  // 创建响应一次性返回明文 Secret（列表/详情仍通过 toOutput 隐藏），供前端弹窗展示。
  return { ...toOutput(newApplication), clientSecret: newApplication.clientSecret };
}

function updateOpenApplication(req: MockRequest) {
  requirePermission(PERMISSIONS.openApplications.update);
  const id = req.params['id'];
  const body = req.body as UpdateOpenApplicationInputDto;
  validateInput(body);
  rejectServiceClient(id);
  const index = applications.findIndex((item: MockOpenApplication) => item.id === id);
  if (index === -1) {
    throw new MockException(404, {
      code: 'OpenApp:NotFound',
      message: 'Open application not found',
    });
  }

  validateBusinessRules(body, id);

  const generatedSecret =
    applications[index].clientType === 'public' && body.clientType === 'confidential'
      ? `mock-secret-${crypto.randomUUID()}`
      : undefined;

  applications[index] = {
    ...applications[index],
    consentType:body.consentType ?? applications[index].consentType,
    properties: {
      ...applications[index].properties,
      home_uri: body.homeUrl ?? '',
      show_in_switcher: body.showInSwitcher ?? false,
    },
    displayName: body.displayName,
    homeUrl: body.homeUrl,
    showInSwitcher: body.showInSwitcher ?? false,
    applicationType: body.applicationType,
    clientType: body.clientType,
    redirectUris: body.redirectUris || [],
    postLogoutRedirectUris: body.postLogoutRedirectUris || [],
    permissions: body.permissions || [],
    requirements: body.requirements || [],
    hasClientSecret:
      body.clientType === 'confidential' &&
      (!!generatedSecret || applications[index].hasClientSecret),
    sessionBound: body.sessionBound,
    clientSecret:
      body.clientType === 'confidential'
        ? (generatedSecret ?? applications[index].clientSecret)
        : undefined,
  };

  return {
    ...toOutput(applications[index]),
    ...(generatedSecret ? { clientSecret: generatedSecret } : {}),
  };
}

function deleteOpenApplication(req: MockRequest) {
  requirePermission(PERMISSIONS.openApplications.delete);
  const id = req.params['id'];
  rejectServiceClient(id);
  const index = applications.findIndex((item: MockOpenApplication) => item.id === id);
  if (index !== -1) {
    applications.splice(index, 1);
  }
}

function resetOpenApplicationSecret(req: MockRequest) {
  requirePermission(PERMISSIONS.openApplications.resetSecret);
  const id = req.params['id'];
  rejectServiceClient(id);
  const application = applications.find((item: MockOpenApplication) => item.id === id);
  if (!application) {
    throw new MockException(404, {
      code: 'OpenApp:NotFound',
      message: 'Open application not found',
    });
  }
  if (application.clientType !== 'confidential') {
    throw new MockException(409, {
      code: 'OpenApp:SecretResetConfidentialOnly',
      message: 'Only confidential clients can reset their secret',
    });
  }

  const clientSecret = `mock_secret_${Math.random().toString(36).slice(2, 14)}`;
  application.clientSecret = clientSecret;
  application.hasClientSecret = true;
  return { clientSecret };
}

/** 交互应用可选的 scope：标准 scope 加未停用的服务 API。 */
function getScopes(): OpenApplicationScopeOutputDto[] {
  requirePermission(PERMISSIONS.openApplications.default);
  return [
    ...STANDARD_SCOPES,
    ...SERVICE_APIS.filter((api) => !api.disabled).map((api) => ({
      name: api.name,
      displayName: api.displayName || api.name,
    })),
  ];
}

// ---- 机器客户端与服务 API：与后端同一套规则的简化版，写操作要求近期认证 ----

const CLIENT_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,99}$/;

/** 机器客户端与服务 API 的写操作始终要求操作者本人近期验证过，不受设置开关影响。 */
function ensureOperatorReauthenticated(): void {
  const operator = getCurrentUser();
  if (operator) {
    ensureMockRecentVerification(operator, true);
  }
}

function toServiceClientOutput(client: MockServiceClient): ServiceClientOutputDto {
  const { clientSecret: _clientSecret, ...output } = client;
  return {
    ...output,
    ownedApis: SERVICE_APIS.filter((api) => api.ownerClientId === client.clientId).map(
      (api) => api.name,
    ),
  };
}

function findServiceClient(id: string): MockServiceClient {
  const client = SERVICE_CLIENTS.find((item) => item.id === id);
  if (!client) {
    throw new MockException(404, {
      code: 'ServiceClient:NotFound',
      message: 'Machine client not found',
    });
  }
  return client;
}

function bad(code: string, message: string): MockException {
  return new MockException(400, { code, message });
}

/**
 * 授权规则：API 必须存在；新增的停用项拒绝（原本就有的保留）；合作方只能勾对外开放的 API、不能交换；
 * 交换目标必须可作交换目标且也在可调用 API 里。
 */
function validateServiceClientGrants(
  input: UpdateServiceClientInputDto,
  partner: boolean,
  existing?: MockServiceClient,
) {
  for (const name of input.scopes) {
    const api = SERVICE_APIS.find((item) => item.name === name);
    if (!api) throw bad('ServiceClient:ScopeUnsupported', `Unknown service API: ${name}`);
    if (api.disabled && !existing?.scopes.includes(name)) {
      throw bad('ServiceApi:Disabled', `Service API ${name} is disabled.`);
    }
    if (partner && !api.external) {
      throw bad(
        'ServiceClient:PartnerScopeNotExternal',
        `External partners can only be granted external APIs: ${name}`,
      );
    }
  }
  if (partner && input.tokenExchange) {
    throw bad(
      'ServiceClient:PartnerExchangeNotAllowed',
      'External partners cannot use token exchange.',
    );
  }
  for (const name of input.tokenExchange ? input.exchangeTargets : []) {
    const api = SERVICE_APIS.find((item) => item.name === name);
    if (!api || !api.exchangeTarget || !input.scopes.includes(name)) {
      throw bad('ServiceClient:ExchangeTargetInvalid', `Invalid exchange target: ${name}`);
    }
    if (api.disabled && !existing?.exchangeTargets.includes(name)) {
      throw bad('ServiceApi:Disabled', `Service API ${name} is disabled.`);
    }
  }
}

function applyServiceClient(target: MockServiceClient, input: UpdateServiceClientInputDto) {
  const partner = target.kind === 'partner';
  target.displayName = input.displayName?.trim() || null;
  target.scopes = [...input.scopes];
  target.clientCredentials = input.clientCredentials;
  target.tokenExchange = input.tokenExchange;
  target.exchangeTargets = input.tokenExchange ? [...input.exchangeTargets] : [];
  target.partnerName = partner ? (input.partnerName ?? null) : null;
  target.partnerContact = partner ? (input.partnerContact ?? null) : null;
  target.partnerNote = partner ? (input.partnerNote ?? null) : null;
}

function createServiceClient(req: MockRequest): ServiceClientOutputDto {
  requirePermission(PERMISSIONS.openApplications.serviceAccess);
  const body = req.body as CreateServiceClientInputDto;
  const clientId = body.clientId?.trim() ?? '';
  const partner = body.kind === 'partner';
  if (!CLIENT_ID_PATTERN.test(clientId)) {
    throw bad('ServiceClient:ClientIdInvalid', 'Invalid client ID.');
  }
  if (partner && clientId.endsWith('-service')) {
    throw bad(
      'ServiceClient:ClientIdReserved',
      'The -service suffix is reserved for internal services.',
    );
  }
  if (
    applications.some((item) => item.clientId === clientId) ||
    SERVICE_CLIENTS.some((item) => item.clientId === clientId)
  ) {
    throw new MockException(409, {
      code: 'ServiceClient:ClientIdTaken',
      message: `Client ID already exists: ${clientId}`,
    });
  }
  validateServiceClientGrants(body, partner);
  ensureOperatorReauthenticated();

  const client: MockServiceClient = {
    id: clientId,
    clientId,
    displayName: null,
    kind: partner ? 'partner' : 'internal',
    scopes: [],
    clientCredentials: false,
    tokenExchange: false,
    exchangeTargets: [],
    partnerName: null,
    partnerContact: null,
    partnerNote: null,
    creationTime: new Date().toISOString(),
    clientSecret: `mock-secret-${crypto.randomUUID()}`,
  };
  applyServiceClient(client, body);
  SERVICE_CLIENTS.unshift(client);
  return { ...toServiceClientOutput(client), clientSecret: client.clientSecret };
}

function updateServiceClient(req: MockRequest): ServiceClientOutputDto {
  requirePermission(PERMISSIONS.openApplications.serviceAccess);
  const client = findServiceClient(req.params['id']);
  const body = req.body as UpdateServiceClientInputDto;
  validateServiceClientGrants(body, client.kind === 'partner', client);
  ensureOperatorReauthenticated();
  applyServiceClient(client, body);
  return toServiceClientOutput(client);
}

function resetServiceClientSecret(req: MockRequest) {
  requirePermission(PERMISSIONS.openApplications.serviceAccess);
  const client = findServiceClient(req.params['id']);
  ensureOperatorReauthenticated();
  client.clientSecret = `mock_secret_${Math.random().toString(36).slice(2, 14)}`;
  return { clientSecret: client.clientSecret };
}

function deleteServiceClient(req: MockRequest) {
  requirePermission(PERMISSIONS.openApplications.serviceAccess);
  const client = findServiceClient(req.params['id']);
  const owned = toServiceClientOutput(client).ownedApis;
  if (owned.length > 0) {
    throw new MockException(409, {
      code: 'ServiceClient:OwnsServiceApi',
      message: `The client still owns service APIs: ${owned.join(', ')}`,
    });
  }
  ensureOperatorReauthenticated();
  SERVICE_CLIENTS.splice(SERVICE_CLIENTS.indexOf(client), 1);
}

function validateServiceApiOwner(ownerClientId: string) {
  const owner = SERVICE_CLIENTS.find((client) => client.clientId === ownerClientId);
  if (!owner) throw bad('ServiceApi:OwnerClientInvalid', 'Owner client not found.');
  if (owner.kind === 'partner') {
    throw bad('ServiceApi:OwnerIsPartner', 'External partners cannot own service APIs.');
  }
}

function createServiceApi(req: MockRequest): ServiceApiOutputDto {
  requirePermission(PERMISSIONS.openApplications.serviceAccess);
  const body = req.body as CreateServiceApiInputDto;
  const name = body.name?.trim() ?? '';
  const audience = body.audience?.trim() ?? '';
  if (!name) throw bad('ServiceApi:NameInvalid', 'Invalid service API name.');
  if (!audience) throw bad('ServiceApi:AudienceInvalid', 'Invalid audience.');
  if (
    SERVICE_APIS.some((api) => api.name === name) ||
    STANDARD_SCOPES.some((s) => s.name === name)
  ) {
    throw new MockException(409, { code: 'ServiceApi:NameTaken', message: `Name taken: ${name}` });
  }
  if (SERVICE_APIS.some((api) => api.audience === audience)) {
    throw new MockException(409, {
      code: 'ServiceApi:AudienceTaken',
      message: `Audience taken: ${audience}`,
    });
  }
  validateServiceApiOwner(body.ownerClientId);
  ensureOperatorReauthenticated();
  const api: ServiceApiOutputDto = {
    name,
    audience,
    displayName: body.displayName?.trim() || null,
    ownerClientId: body.ownerClientId,
    exchangeTarget: body.exchangeTarget,
    external: body.external,
    disabled: false,
    builtIn: false,
  };
  SERVICE_APIS.push(api);
  return api;
}

function updateServiceApi(req: MockRequest): ServiceApiOutputDto {
  requirePermission(PERMISSIONS.openApplications.serviceAccess);
  const api = SERVICE_APIS.find((item) => item.name === decodeURIComponent(req.params['name']));
  if (!api) {
    throw new MockException(404, { code: 'ServiceApi:NotFound', message: 'Service API not found' });
  }
  if (api.builtIn) throw bad('ServiceApi:BuiltInReadOnly', 'The built-in API is read-only.');
  const body = req.body as UpdateServiceApiInputDto;
  if (body.ownerClientId !== api.ownerClientId) validateServiceApiOwner(body.ownerClientId);
  if (
    api.external &&
    !body.external &&
    SERVICE_CLIENTS.some((client) => client.kind === 'partner' && client.scopes.includes(api.name))
  ) {
    throw bad(
      'ServiceApi:GrantedToPartner',
      'Revoke the partner grants before closing this API to external partners.',
    );
  }
  ensureOperatorReauthenticated();
  Object.assign(api, {
    displayName: body.displayName?.trim() || null,
    ownerClientId: body.ownerClientId,
    exchangeTarget: body.exchangeTarget,
    external: body.external,
    disabled: body.disabled,
  });
  return api;
}

// ---- 服务访问清单：按名称 / Client ID 定位，缺的新建、不一致的对齐、多出的只列出不删除 ----

const internalClients = () => SERVICE_CLIENTS.filter((client) => client.kind === 'internal');
const catalogApis = () => SERVICE_APIS.filter((api) => !api.builtIn);
const displayList = (values: string[]) => [...values].sort().join(', ');

function exportServiceAccess(): ServiceAccessManifestDto {
  requirePermission(PERMISSIONS.openApplications.serviceAccess);
  return {
    version: 1,
    serviceApis: catalogApis()
      .map(({ builtIn: _builtIn, ...api }) => api)
      .sort((a, b) => a.name.localeCompare(b.name)),
    serviceClients: internalClients()
      .map((client) => ({
        clientId: client.clientId,
        displayName: client.displayName,
        scopes: [...client.scopes].sort(),
        clientCredentials: client.clientCredentials,
        tokenExchange: client.tokenExchange,
        exchangeTargets: [...client.exchangeTargets].sort(),
      }))
      .sort((a, b) => a.clientId.localeCompare(b.clientId)),
  };
}

function changesOf(
  current: Record<string, string | null>,
  desired: Record<string, string | null>,
): ServiceAccessChangeOutputDto[] {
  return Object.keys(desired)
    .filter((field) => current[field] !== desired[field])
    .map((field) => ({ field, current: current[field], desired: desired[field] }));
}

function apiFields(api: ServiceAccessManifestDto['serviceApis'][number]) {
  return {
    displayName: api.displayName,
    ownerClientId: api.ownerClientId,
    exchangeTarget: String(api.exchangeTarget),
    external: String(api.external),
    disabled: String(api.disabled),
  };
}

function clientFields(client: ServiceAccessManifestDto['serviceClients'][number]) {
  return {
    displayName: client.displayName,
    scopes: displayList(client.scopes),
    clientCredentials: String(client.clientCredentials),
    tokenExchange: String(client.tokenExchange),
    exchangeTargets: displayList(client.tokenExchange ? client.exchangeTargets : []),
  };
}

/** 整份先校验（简化版）：授权引用的 API 与所属客户端须在目录或清单里，Client ID 不能被其他应用占用。 */
function validateManifest(manifest: ServiceAccessManifestDto) {
  if (
    manifest?.version !== 1 ||
    !Array.isArray(manifest.serviceApis) ||
    !Array.isArray(manifest.serviceClients)
  ) {
    throw bad('ServiceAccess:ManifestInvalid', 'The service access manifest is invalid.');
  }
  const apiNames = new Set([...SERVICE_APIS, ...manifest.serviceApis].map((api) => api.name));
  const clientIds = new Set(manifest.serviceClients.map((client) => client.clientId));
  for (const client of manifest.serviceClients) {
    if (
      applications.some((item) => item.clientId === client.clientId) ||
      SERVICE_CLIENTS.some((item) => item.clientId === client.clientId && item.kind === 'partner')
    ) {
      throw new MockException(409, {
        code: 'ServiceClient:ClientIdTaken',
        message: `Client ID already exists: ${client.clientId}`,
      });
    }
    const unknown = client.scopes.find((name) => !apiNames.has(name));
    if (unknown) throw bad('ServiceClient:ScopeUnsupported', `Unknown service API: ${unknown}`);
    const target = client.exchangeTargets.find((name) => !client.scopes.includes(name));
    if (client.tokenExchange && target) {
      throw bad('ServiceClient:ExchangeTargetInvalid', `Invalid exchange target: ${target}`);
    }
  }
  for (const api of manifest.serviceApis) {
    if (SERVICE_APIS.some((item) => item.name === api.name && item.builtIn)) {
      throw new MockException(409, {
        code: 'ServiceApi:NameTaken',
        message: `Name taken: ${api.name}`,
      });
    }
    if (
      !clientIds.has(api.ownerClientId) &&
      !internalClients().some((client) => client.clientId === api.ownerClientId)
    ) {
      throw bad('ServiceApi:OwnerClientInvalid', 'Owner client not found.');
    }
  }
}

function previewOf(manifest: ServiceAccessManifestDto): ServiceAccessPreviewOutputDto {
  const preview: ServiceAccessPreviewOutputDto = { created: [], aligned: [], extra: [] };
  for (const api of manifest.serviceApis) {
    const existing = catalogApis().find((item) => item.name === api.name);
    const changes = existing ? changesOf(apiFields(existing), apiFields(api)) : [];
    if (!existing) preview.created.push({ kind: 'serviceApi', name: api.name, changes });
    else if (changes.length > 0)
      preview.aligned.push({ kind: 'serviceApi', name: api.name, changes });
  }
  for (const client of manifest.serviceClients) {
    const existing = internalClients().find((item) => item.clientId === client.clientId);
    const changes = existing ? changesOf(clientFields(existing), clientFields(client)) : [];
    if (!existing) preview.created.push({ kind: 'serviceClient', name: client.clientId, changes });
    else if (changes.length > 0) {
      preview.aligned.push({ kind: 'serviceClient', name: client.clientId, changes });
    }
  }
  for (const api of catalogApis()) {
    if (!manifest.serviceApis.some((item) => item.name === api.name)) {
      preview.extra.push({ kind: 'serviceApi', name: api.name, changes: [] });
    }
  }
  for (const client of internalClients()) {
    if (!manifest.serviceClients.some((item) => item.clientId === client.clientId)) {
      preview.extra.push({ kind: 'serviceClient', name: client.clientId, changes: [] });
    }
  }
  return preview;
}

function previewServiceAccess(req: MockRequest): ServiceAccessPreviewOutputDto {
  requirePermission(PERMISSIONS.openApplications.serviceAccess);
  const manifest = req.body as ServiceAccessManifestDto;
  validateManifest(manifest);
  return previewOf(manifest);
}

function importServiceAccess(req: MockRequest): ImportServiceAccessOutputDto {
  requirePermission(PERMISSIONS.openApplications.serviceAccess);
  const body = req.body as ImportServiceAccessInputDto;
  validateManifest(body.manifest);
  ensureOperatorReauthenticated();
  const preview = previewOf(body.manifest);
  const secrets: ServiceAccessSecretOutputDto[] = [];
  for (const input of body.manifest.serviceClients) {
    let client = SERVICE_CLIENTS.find((item) => item.clientId === input.clientId);
    if (!client) {
      const secret = input.secret ?? `mock-secret-${crypto.randomUUID()}`;
      client = {
        id: input.clientId,
        clientId: input.clientId,
        displayName: null,
        kind: 'internal',
        scopes: [],
        clientCredentials: false,
        tokenExchange: false,
        exchangeTargets: [],
        partnerName: null,
        partnerContact: null,
        partnerNote: null,
        creationTime: new Date().toISOString(),
        clientSecret: secret,
      };
      SERVICE_CLIENTS.unshift(client);
      secrets.push({ clientId: client.clientId, clientSecret: secret });
    }
    applyServiceClient(client, input);
  }
  for (const input of body.manifest.serviceApis) {
    const api = SERVICE_APIS.find((item) => item.name === input.name);
    if (api) Object.assign(api, input);
    else SERVICE_APIS.push({ ...input, builtIn: false });
  }
  return { preview, secrets };
}

export const OPEN_APPLICATION_API = {
  'GET /api/v1/open-applications': (req: MockRequest) => getOpenApplications(req),
  'GET /api/v1/open-applications/scopes': () => getScopes(),
  'GET /api/v1/open-applications/service-clients': () => {
    requirePermission(PERMISSIONS.openApplications.serviceAccess);
    return SERVICE_CLIENTS.map(toServiceClientOutput);
  },
  'GET /api/v1/open-applications/service-clients/:id': (req: MockRequest) => {
    requirePermission(PERMISSIONS.openApplications.serviceAccess);
    return toServiceClientOutput(findServiceClient(req.params['id']));
  },
  'POST /api/v1/open-applications/service-clients': (req: MockRequest) => createServiceClient(req),
  'PUT /api/v1/open-applications/service-clients/:id': (req: MockRequest) =>
    updateServiceClient(req),
  'POST /api/v1/open-applications/service-clients/:id/reset-secret': (req: MockRequest) =>
    resetServiceClientSecret(req),
  'DELETE /api/v1/open-applications/service-clients/:id': (req: MockRequest) =>
    deleteServiceClient(req),
  'GET /api/v1/open-applications/service-apis': () => {
    requirePermission(PERMISSIONS.openApplications.serviceAccess);
    return SERVICE_APIS;
  },
  'POST /api/v1/open-applications/service-apis': (req: MockRequest) => createServiceApi(req),
  'PUT /api/v1/open-applications/service-apis/:name': (req: MockRequest) => updateServiceApi(req),
  'GET /api/v1/open-applications/service-access/export': () => exportServiceAccess(),
  'POST /api/v1/open-applications/service-access/preview': (req: MockRequest) =>
    previewServiceAccess(req),
  'POST /api/v1/open-applications/service-access/import': (req: MockRequest) =>
    importServiceAccess(req),
  'GET /api/v1/open-applications/:id': (req: MockRequest) => getOpenApplication(req),
  'POST /api/v1/open-applications': (req: MockRequest) => createOpenApplication(req),
  'PUT /api/v1/open-applications/:id': (req: MockRequest) => updateOpenApplication(req),
  'DELETE /api/v1/open-applications/:id': (req: MockRequest) => deleteOpenApplication(req),
  'POST /api/v1/open-applications/:id/reset-secret': (req: MockRequest) =>
    resetOpenApplicationSecret(req),
};
