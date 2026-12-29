import { Provider, AuthMethod } from './account-token.dto';
import { PagedRequestDto } from './paged-request.dto';
export type UsageSource = 'ApiProxy' | 'WorkspaceChat' | 'ModelTest';
export interface UsageRecordOutputDto {
  id: string;
  userId: string;
  username?: string;
  email?: string;
  creationTime: string;
  source?: UsageSource;
  apiKeyName?: string;
  sessionId?: string;
  provider?: Provider;
  providerGroupName?: string;
  accountTokenName?: string;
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

export interface UsageRecordAttemptOutputDto {
  attemptNumber: number;
  startTime: string;
  endTime: string;
  provider: Provider;
  authMethod: AuthMethod;
  accountTokenName: string;
  upModelId?: string;
  upUserAgent?: string;
  upRequestUrl?: string;
  upStatusCode?: number;
  durationMs: number;
  status: string;
  statusDescription?: string;
  upRequestHeaders?: string;
  upRequestBody?: string;
  upResponseBody?: string;
}

export interface UsageRecordDetailOutputDto {
  totalTokens: number;
  source: UsageSource;
  apiKeyName?: string;
  usageRecordId: string;
  downRequestUrl?: string;
  downRequestHeaders?: string;
  downRequestBody?: string;
  downResponseBody?: string;
  attempts: UsageRecordAttemptOutputDto[];
}
