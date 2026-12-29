import { inject, InjectionToken, Provider } from '@angular/core';

import {
  injectReauthentication,
  Reauthentication,
} from '../../core/components/reauthenticate-dialog/reauthentication';
import { SETTING_WRITE_GUARD, SettingWriteGuard } from './settings-page-state';

/** 设置写入共用的确认身份状态，由 {@link provideSettingWriteGuard} 创建；外壳注入它，交给模板里的 `app-reauthenticate-dialog`。 */
export const SETTING_REAUTHENTICATION = new InjectionToken<Reauthentication>(
  'SETTING_REAUTHENTICATION',
);

/**
 * 提供设置写入的确认身份包装（{@link SETTING_WRITE_GUARD}）：写入要求近期验证时确认身份后重发，本人取消即不写、
 * 不报错。每个自带 `SettingsPageState` 的外壳都在同一处 `providers` 里加上它，否则取消会被当成写入失败。
 */
export function provideSettingWriteGuard(): Provider[] {
  // prettier-ignore
  return [
    { provide: SETTING_REAUTHENTICATION, useFactory: injectReauthentication },
    {
      provide: SETTING_WRITE_GUARD,
      useFactory: () => {
        const reauth = inject(SETTING_REAUTHENTICATION);
        const guard: SettingWriteGuard = (send) => reauth.execute(send);
        return guard;
      },
    },
  ];
}
