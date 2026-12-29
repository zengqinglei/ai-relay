import {
  ChatSessionOutputDto,
  ChatMessageOutputDto,
  ChatMessageRole,
} from '../../src/app/features/workspace/dtos/chat-session.dto';
import { MockRequest, MockException, MockResponse } from '../core/models';
import { PreviewStream } from '../core/preview-stream';
import { getCurrentUser } from '../utils/current-user';

const models = ['gpt-4.1', 'claude-sonnet-4', 'gemini-2.5-pro'];
const sessions = new Map<string, ChatSessionOutputDto[]>();
const histories = new Map<string, ChatMessageOutputDto[]>();
function mine() {
  const id = getCurrentUser()?.id;
  if (!id) throw new MockException(401);
  if (!sessions.has(id)) {
    const examples = ['Release notes', 'Model comparison', 'Service health'].map((title, i) => {
      const sessionId = crypto.randomUUID();
      const row = {
        id: sessionId,
        title,
        modelId: models[i]!,
        creationTime: new Date(Date.now() - 86400000 * (i + 1)).toISOString(),
        messageCount: 0,
      };
      histories.set(sessionId, []);
      append(
        row,
        'user',
        [
          'Summarize the new release.',
          'Compare the available models.',
          'How are our services doing?',
        ][i]!,
      );
      append(
        row,
        'assistant',
        [
          '**AI Relay**\n\n- Usage trends\n- Account groups\n- Streaming chat',
          'Choose a model from the list above.',
          'All three regions are available.',
        ][i]!,
      );
      return row;
    });
    sessions.set(id, examples);
  }
  return sessions.get(id)!;
}
function append(row: ChatSessionOutputDto, role: ChatMessageRole, content: string) {
  const creationTime = new Date().toISOString();
  histories
    .get(row.id)!
    .push({ id: crypto.randomUUID(), sessionId: row.id, content, role, creationTime });
  row.lastMessageTime = creationTime;
  row.messageCount++;
  row.lastMessagePreview = content.slice(0, 64);
}
function current(req: MockRequest) {
  const row = mine().find((s) => s.id === req.params.id);
  if (!row) throw new MockException(404);
  return row;
}
export const CHAT_API = {
  'GET /api/v1/chat-sessions': () => mine().map((s) => ({ ...s })),
  'GET /api/v1/chat-sessions/model-options': ({ queryParams: q }: MockRequest) =>
    models
      .filter((_, i) => !q['providerGroupId'] || i !== 2)
      .map((value) => ({ label: value, value, category: 'Chat' })),
  'POST /api/v1/chat-sessions': ({ body }: MockRequest) => {
    const { title, modelId, providerGroupId } = body;
    const row = {
      id: crypto.randomUUID(),
      title,
      modelId,
      providerGroupId,
      creationTime: new Date().toISOString(),
      messageCount: 0,
    };
    mine().unshift(row);
    histories.set(row.id, []);
    return { ...row };
  },
  'GET /api/v1/chat-sessions/:id': (req: MockRequest) => ({ ...current(req) }),
  'PUT /api/v1/chat-sessions/:id': (req: MockRequest) => {
    const row = current(req);
    row.title = req.body.title ?? row.title;
    row.modelId = req.body.modelId ?? row.modelId;
    row.providerGroupId = req.body.useAutoProviderGroup
      ? undefined
      : (req.body.providerGroupId ?? row.providerGroupId);
    return { ...row };
  },
  'DELETE /api/v1/chat-sessions/:id': (req: MockRequest) => {
    const row = current(req);
    mine().splice(mine().indexOf(row), 1);
    histories.delete(row.id);
    return new MockResponse({ status: 204 });
  },
  'GET /api/v1/chat-sessions/:id/messages': (req: MockRequest) => {
    const messages = histories.get(current(req).id)!;
    const cursor = String(req.queryParams['cursorMessageId'] ?? '');
    const end = cursor ? messages.findIndex((m) => m.id === cursor) : messages.length;
    return {
      items: messages.slice(Math.max(0, end - Number(req.queryParams['limit'] ?? 30)), end),
      totalCount: Math.max(0, end),
    };
  },
  'POST /api/v1/chat-sessions/:id/messages': (req: MockRequest) => {
    const row = current(req);
    append(row, 'user', req.body.content);
    const message = histories.get(row.id)?.at(-1);
    if (message) message.attachments = req.body.attachments;
    mine().splice(mine().indexOf(row), 1);
    mine().unshift(row);
    const scenario = sessionStorage.getItem('previewStream');
    sessionStorage.removeItem('previewStream');
    const parts =
      scenario === 'long'
        ? Array.from(
            { length: 20 },
            (_, i) => `\n\n${`Streaming ${i + 1} · ${row.modelId}\n\n`.repeat(5)}`,
          )
        : [
            '**',
            row.modelId,
            '**',
            '\n\n',
            'Preview',
            ' · ',
            'Streaming',
            ...(scenario === 'error' || scenario === 'disconnect' || scenario === 'invalid'
              ? []
              : [' · ', 'OK']),
          ];
    return new PreviewStream(
      parts,
      () => append(row, 'assistant', parts.join('')),
      scenario === 'error' || scenario === 'disconnect' || scenario === 'invalid'
        ? scenario
        : undefined,
    );
  },
};
