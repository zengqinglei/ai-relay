import { PagedRequestDto } from '../../../shared/dtos/paged-request.dto';

export const providers = ['OpenAI', 'Claude', 'Gemini', 'Antigravity', 'OpenAICompatible'] as const;
export const authMethods = ['ApiKey', 'OAuth'] as const;
export type Provider = (typeof providers)[number];
export type AuthMethod = (typeof authMethods)[number];
export type AccountStatus = 'Normal' | 'Error' | 'RateLimited' | 'PartiallyRateLimited';
export type RateLimitScope = 'Account' | 'Model';
export type RouteProfile =
  | 'GeminiInternal'
  | 'GeminiBeta'
  | 'OpenAiResponses'
  | 'OpenAiCodex'
  | 'ChatCompletions'
  | 'ClaudeMessages';
export interface LimitedModelStateDto {
  modelKey: string;
  displayName?: string;
  lockedUntil?: string;
  statusDescription?: string;
}
export interface AccountTokenOutputDto {
  id: string;
  name: string;
  provider: Provider;
  authMethod: AuthMethod;
  extraProperties?: Record<string, string>;
  baseUrl?: string;
  description?: string;
  isActive: boolean;
  status: AccountStatus;
  statusDescription?: string;
  rateLimitDurationSeconds?: number;
  lockedUntil?: string;
  rateLimitScope: RateLimitScope;
  limitedModels?: LimitedModelStateDto[];
  limitedModelCount?: number;
  maxConcurrency: number;
  currentConcurrency: number;
  priority: number;
  weight: number;
  providerGroupIds: string[];
  supportedRouteProfiles: RouteProfile[];
  fullToken?: string;
  accessToken?: string;
  refreshToken?: string;
  creationTime: string;
  tokenObtainedTime?: string;
  expiresIn?: number | null;
  usageToday: number;
  usageTotal: number;
  costToday: number;
  costTotal: number;
  tokensToday: number;
  tokensTotal: number;
  successRateToday: number;
  successRateTotal: number;
  modelWhites?: string[];
  modelMapping?: Record<string, string>;
  allowOfficialClientMimic: boolean;
  isCheckStreamHealth: boolean;
}
export interface CreateAccountTokenInputDto {
  name: string;
  provider: Provider;
  authMethod: AuthMethod;
  extraProperties?: Record<string, string>;
  baseUrl?: string;
  description?: string;
  credential?: string;
  authCode?: string;
  sessionId?: string;
  maxConcurrency: number;
  priority: number;
  weight: number;
  providerGroupIds: string[];
  modelWhites?: string[];
  modelMapping?: Record<string, string>;
  rateLimitScope?: RateLimitScope;
  allowOfficialClientMimic?: boolean;
  isCheckStreamHealth?: boolean;
}
export interface UpdateAccountTokenInputDto {
  name?: string;
  extraProperties?: Record<string, string>;
  baseUrl?: string;
  description?: string;
  credential?: string;
  authCode?: string;
  sessionId?: string;
  maxConcurrency?: number;
  priority?: number;
  weight?: number;
  providerGroupIds?: string[];
  modelWhites?: string[];
  modelMapping?: Record<string, string>;
  rateLimitScope?: RateLimitScope;
  allowOfficialClientMimic?: boolean;
  isCheckStreamHealth?: boolean;
}
export interface GetAccountTokenPagedInputDto extends PagedRequestDto {
  keyword?: string;
  provider?: Provider;
  authMethod?: AuthMethod;
  isActive?: boolean;
  providerGroupIds?: string[];
}
