import en from '../../../../public/i18n/en.json';
import zh from '../../../../public/i18n/zh-CN.json';
import { authMethods, providers } from './account-token.dto';

describe('Relay display labels', () => {
  it('covers all providers, authentication methods, limit scopes and route profiles', () => {
    for (const catalog of [en, zh]) {
      for (const key of [
        ...providers,
        ...authMethods,
        'account',
        'model',
        'geminiInternal',
        'geminiBeta',
        'openAiResponses',
        'openAiCodex',
        'chatCompletions',
        'claudeMessages',
      ]) {
        expect(Object.hasOwn(catalog.relay.labels, key)).toBe(true);
      }
    }
    expect(zh.relay.labels.apiKey).toBe('API Key');
    expect(zh.relay.labels.openAICompatible).not.toBe('openAICompatible');
  });
});
