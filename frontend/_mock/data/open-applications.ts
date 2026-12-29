import {
  OpenApplicationOutputDto,
  OpenApplicationScopeOutputDto,
  ServiceApiOutputDto,
  ServiceClientOutputDto,
} from '../../src/app/features/platform/dtos/open-application.dto';
import { environment } from '../../src/environments/environment';

export interface MockOpenApplication extends OpenApplicationOutputDto {
  clientSecret?: string;
}

const DESKTOP_SCHEME = 'airelay-desktop';

export const OPEN_APPLICATIONS: MockOpenApplication[] = [
  {
    id: 'airelay-web',
    clientId: 'airelay-web',
    displayName: 'AI Relay Web',
    homeUrl: 'https://app.example.com/',
    showInSwitcher: !environment.preview,
    applicationType: 'web',
    clientType: 'public',
    consentType:'explicit',
    redirectUris: ['http://localhost:4200/auth/callback'],
    postLogoutRedirectUris: ['http://localhost:4200/auth/logout-callback'],
    permissions: [
      'ept:authorization',
      'ept:end_session',
      'ept:token',
      'gt:authorization_code',
      'gt:refresh_token',
      'rst:code',
      'scp:openid',
      'scp:profile',
      'scp:email',
      'scp:roles',
      'scp:offline_access',
    ],
    requirements: ['ft:pkce'],
    settings: {},
    properties: {},
    hasClientSecret: false,
    sessionBound: true,
    creationTime: '2026-05-01T09:00:00Z',
  },
  {
    id: 'airelay-desktop',
    clientId: 'airelay-desktop',
    displayName: 'AI Relay Desktop',
    applicationType: 'native',
    clientType: 'public',
    consentType:'explicit',
    redirectUris: [`${DESKTOP_SCHEME}://oauth/callback`],
    postLogoutRedirectUris: [`${DESKTOP_SCHEME}://oauth/logout-callback`],
    permissions: [
      'ept:authorization',
      'ept:end_session',
      'ept:token',
      'gt:authorization_code',
      'gt:refresh_token',
      'rst:code',
      'scp:openid',
      'scp:profile',
      'scp:email',
      'scp:roles',
      'scp:offline_access',
    ],
    requirements: ['ft:pkce'],
    settings: {},
    properties: {},
    hasClientSecret: false,
    sessionBound: false,
    creationTime: '2026-05-02T10:30:00Z',
  },
];

/** OIDC 标准 scope；交互应用可选的 scope 是它们加上未停用的服务 API。 */
export const STANDARD_SCOPES: OpenApplicationScopeOutputDto[] = [
  { name: 'openid', displayName: 'OpenID' },
  { name: 'profile', displayName: 'Profile' },
  { name: 'email', displayName: 'Email' },
  { name: 'roles', displayName: 'Roles' },
  { name: 'offline_access', displayName: 'Offline access' },
];

/** 服务 API 目录：本服务的内置 API 与两条示例下游 API（其中一条已停用）。 */
export const SERVICE_APIS: ServiceApiOutputDto[] = [
  {
    name: 'airelay-api',
    audience: 'airelay-api',
    displayName: 'API',
    ownerClientId: 'airelay-api',
    exchangeTarget: true,
    external: false,
    disabled: false,
    builtIn: true,
  },
  {
    name: 'orders.read',
    audience: 'https://orders.internal',
    displayName: 'Orders',
    ownerClientId: 'airelay-service',
    exchangeTarget: true,
    external: true,
    disabled: false,
    builtIn: false,
  },
  {
    name: 'legacy.reports',
    audience: 'https://reports.internal',
    displayName: 'Legacy reports',
    ownerClientId: 'airelay-service',
    exchangeTarget: true,
    external: false,
    disabled: true,
    builtIn: false,
  },
];

/** 所属 API 不落在客户端上，输出时按服务 API 的所属客户端算出。 */
export interface MockServiceClient extends Omit<ServiceClientOutputDto, 'ownedApis'> {
  clientSecret?: string;
}

/** 机器客户端：一个内部服务（拥有两条下游 API）与一个外部合作方。 */
export const SERVICE_CLIENTS: MockServiceClient[] = [
  {
    id: 'airelay-service',
    clientId: 'airelay-service',
    displayName: 'AI Relay Service Client',
    kind: 'internal',
    scopes: ['airelay-api', 'legacy.reports'],
    clientCredentials: true,
    tokenExchange: true,
    exchangeTargets: ['legacy.reports'],
    partnerName: null,
    partnerContact: null,
    partnerNote: null,
    creationTime: '2026-05-03T14:15:00Z',
    clientSecret: 'mock-service-secret',
  },
  {
    id: 'acme-partner',
    clientId: 'acme-partner',
    displayName: 'ACME Logistics',
    kind: 'partner',
    scopes: ['orders.read'],
    clientCredentials: true,
    tokenExchange: false,
    exchangeTargets: [],
    partnerName: 'ACME Logistics',
    partnerContact: 'integration@acme.example',
    partnerNote: null,
    creationTime: '2026-05-04T08:00:00Z',
    clientSecret: 'mock-partner-secret',
  },
];
