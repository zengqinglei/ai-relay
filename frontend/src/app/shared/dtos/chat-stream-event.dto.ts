export type ChatStreamEventType = 'Content' | 'Error' | 'System';

export interface ChatStreamEvent {
  type?: ChatStreamEventType;
  /** 聊天仅允许展示 Relay:InvalidRequest 的正文，未知错误与缺失代码均按不可用处理。 */
  code?: string;
  content?: string;
  reasoningContent?: string;
  isComplete?: boolean;
  inlineData?: InlineDataPart[];
}

export interface InlineDataPart {
  mimeType: string;
  data?: string;
  url?: string;
}
