import { InjectionToken } from '@angular/core';

export const PREVIEW_ACCOUNT = new InjectionToken<{
  usernameOrEmail: string;
  password: string;
  label: Record<string, string>;
}>('PREVIEW_ACCOUNT');
