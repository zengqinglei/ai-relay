import en from '../../../../../public/i18n/en.json';
import zh from '../../../../../public/i18n/zh-CN.json';
import { authMethods, providers } from './account-token.dto';

describe('Relay display labels', () => {
  it('covers all providers, authentication methods, limit scopes and route profiles', () => {
    for (const catalog of [en, zh]) {
      for (const key of [
        ...providers,
        ...authMethods,
        'Account',
        'Model',
        'GeminiInternal',
        'GeminiBeta',
        'OpenAiResponses',
        'OpenAiCodex',
        'ChatCompletions',
        'ClaudeMessages',
      ]) {
        expect(Object.hasOwn(catalog.relay.labels, key)).toBe(true);
      }
    }
    expect(zh.relay.labels.ApiKey).toBe('API Key');
    expect(zh.relay.labels.OpenAICompatible).not.toBe('OpenAICompatible');
  });
});
