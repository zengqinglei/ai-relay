import { InjectionToken, inject, computed } from '@angular/core';

import { LanguageService } from '../services/language-service';

export const PREVIEW_ACCOUNT = new InjectionToken<{
  usernameOrEmail: string;
  password: string;
  label: Record<
    string,
    {
      login: string;
      preview: string;
      simulate: string;
      granted: string;
      demo: string;
      badge: string;
      badgeTag: string;
    }
  >;
}>('PREVIEW_ACCOUNT');

export function injectPreviewLabels() {
  const preview = inject(PREVIEW_ACCOUNT, { optional: true });
  const language = inject(LanguageService);
  return computed(() => preview?.label[language.activeLang()]);
}
