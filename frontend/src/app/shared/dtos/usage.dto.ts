import { Provider, AuthMethod } from './account-token.dto';
import { PagedRequestDto } from './paged-request.dto';
export type UsageSource = 'apiProxy' | 'workspaceChat' | 'modelTest';
export interface WorkspaceUsageRecordOutputDto {
  id: string;
  creationTime: string;
  source?: UsageSource;
  apiKeyName?: string;
  sessionId?: string;
  provider?: Provider;
  providerGroupName?: string;
  downModelId?: string;
  upModelId?: string;
  downRequestUrl: string;
  downRequestMethod: string;
  isStreaming: boolean;
  downUserAgent: string;
  totalTokens: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  downClientIp: string;
  finalCost?: number;
  status: string;
  upStatusCode?: number;
  downStatusCode?: number;
  durationMs?: number;
  statusDescription?: string;
  attemptCount: number;
}

export interface UsageRecordOutputDto extends WorkspaceUsageRecordOutputDto {
  userId?: string;
  username?: string;
  email?: string;
  accountTokenName?: string;
  authMethod?: AuthMethod;
}

export interface UsageRecordPagedInputDto extends PagedRequestDto {
  source?: UsageSource;
  onlyCurrentUser?: boolean;
  keyword?: string;
  status?: string;
  sessionId?: string;
  providerGroupId?: string;
  provider?: Provider;
  startTime?: string;
  endTime?: string;
  authMethod?: AuthMethod;
}

export interface WorkspaceUsageRecordAttemptOutputDto {
  attemptNumber: number;
  startTime: string;
  endTime: string;
  provider: Provider;
  upModelId?: string;
  upStatusCode?: number;
  durationMs: number;
  status: string;
  statusDescription?: string;
}

export interface UsageRecordAttemptOutputDto extends WorkspaceUsageRecordAttemptOutputDto {
  authMethod?: AuthMethod;
  accountTokenName?: string;
  upUserAgent?: string;
  upRequestUrl?: string;
  upRequestHeaders?: string;
  upRequestBody?: string;
  upResponseBody?: string;
}

export interface WorkspaceUsageRecordDetailOutputDto {
  totalTokens: number;
  source: UsageSource;
  apiKeyName?: string;
  usageRecordId: string;
  downRequestUrl?: string;
  downRequestHeaders?: string;
  downRequestBody?: string;
  downResponseBody?: string;
  attempts: WorkspaceUsageRecordAttemptOutputDto[];
}

export interface UsageRecordDetailOutputDto extends WorkspaceUsageRecordDetailOutputDto {
  attempts: UsageRecordAttemptOutputDto[];
}
