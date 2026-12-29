import { RouteProfile } from './account-token.dto';
import { PagedRequestDto } from './paged-request.dto';

/**
 * ApiKey 绑定分组输入 DTO — 维度改为 RouteProfile
 */
export interface ApiKeyBindGroupInputDto {
  priority: number;
  providerGroupId: string;
}

/**
 * ApiKey 绑定分组输出 DTO
 */
export interface ApiKeyBindingOutputDto {
  apiKeyId?: string;
  id?: string;
  priority: number;
  providerGroupId: string;
  providerGroupName: string;
  creationTime: string;
  supportedRouteProfiles: RouteProfile[];
}

/**
 * 创建 ApiKey 输入 DTO
 */
export interface CreateApiKeyInputDto {
  name: string;
  description?: string;
  expiresAt?: string;
  customSecret?: string;
  bindings: ApiKeyBindGroupInputDto[];
}

/**
 * 创建订阅输入 DTO (别名)
 */
export type CreateSubscriptionInputDto = CreateApiKeyInputDto;

/**
 * 更新 ApiKey 输入 DTO
 */
export interface UpdateApiKeyInputDto {
  name?: string;
  description?: string;
  expiresAt?: string;
  bindings: ApiKeyBindGroupInputDto[];
}

/**
 * 更新订阅输入 DTO (别名)
 */
export type UpdateSubscriptionInputDto = UpdateApiKeyInputDto;

/**
 * ApiKey 输出 DTO
 */
export interface ApiKeyOutputDto {
  id: string;
  userId: string;
  username?: string;
  email?: string;
  name: string;
  description?: string;
  secret?: string;
  isActive: boolean;
  expiresAt?: string;
  lastUsedAt?: string;
  usageToday: number;
  usageTotal: number;
  costToday: number;
  costTotal: number;
  tokensToday: number;
  tokensTotal: number;
  creationTime: string;
  bindings: ApiKeyBindingOutputDto[];
}

/**
 * 订阅输出 DTO (别名，用于兼容现有组件)
 */
export type SubscriptionOutputDto = ApiKeyOutputDto;

/**
 * 订阅统计指标 DTO
 */
export interface GetSubscriptionsInputDto extends PagedRequestDto {
  /** 搜索关键字（名称） */
  keyword?: string;

  /** 是否启用：true | false | undefined（全部） */
  isActive?: boolean;

  /** 是否仅显示当前用户 */
  onlyCurrentUser?: boolean;
}
