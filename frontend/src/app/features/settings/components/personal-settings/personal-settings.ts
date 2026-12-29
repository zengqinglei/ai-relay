// prettier-ignore
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
} from '@angular/core';
import { TranslocoDirective, translateObjectSignal, translateSignal } from '@jsverse/transloco';
import { provideIcons } from '@ng-icons/core';
// prettier-ignore
import {
  lucideShieldCheck,
  lucideUserRound,
  lucideSlidersHorizontal,
  lucideUserCog,
} from '@ng-icons/lucide';

import { ReauthenticateDialog } from '../../../../core/components/reauthenticate-dialog/reauthenticate-dialog';
import { LayoutService } from '../../../../core/services/layout-service';
// prettier-ignore
import { provideSettingWriteGuard,
  SETTING_REAUTHENTICATION,
} from '../../setting-write-guard';
// prettier-ignore
import { SettingsPageState,
} from '../../settings-page-state';
import { SettingsPanelLink, SettingsShell } from '../../widgets/settings-shell/settings-shell';

/**
 * 个人设置：所有登录用户（含管理人员）同一处，管理平台不另放。面板固定：个人资料与账户安全是专门表单，
 * 「通知」是通知偏好分组，「偏好」收纳其余允许用户覆盖的设置分组（新增用户级设置自动出现）。
 */
@Component({
  selector: 'app-personal-settings',
  // prettier-ignore
  providers: [
    SettingsPageState,
    ...provideSettingWriteGuard(),
    provideIcons({
      lucideShieldCheck,
      lucideUserRound,
      lucideSlidersHorizontal,
      lucideUserCog,
    }),
  ],
  // prettier-ignore
  imports: [
    ReauthenticateDialog,
    SettingsShell,
    TranslocoDirective,
  ],
  templateUrl: './personal-settings.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PersonalSettings {
  private readonly layoutService = inject(LayoutService);
  /** 偏好与通知面板的设置写入经此确认身份（见 {@link provideSettingWriteGuard}）。 */
  protected readonly reauth = inject(SETTING_REAUTHENTICATION);
  /** 各面板的标题与说明：整段取成对象，词条到达与语言切换时随之重算；未到达前是空对象。 */
  private readonly panelTexts = translateObjectSignal('settings.panels', {}, { scope: 'settings' });
  private readonly title = translateSignal('settings.personal.title', {}, { scope: 'settings' });

  protected readonly panels = computed<SettingsPanelLink[]>(() => {
    const texts = this.panelTexts();
    const panel = (path: string, icon: string): SettingsPanelLink => ({
      path,
      icon,
      label: texts[path]?.title ?? '',
      description: texts[path]?.description ?? '',
    });
    // 不含本地身份时只剩一项，prettier 会要求折成一行：固定书写形态
    // prettier-ignore
    return [
      panel('profile', 'lucideUserRound'),
      panel('security', 'lucideShieldCheck'),
      panel('preferences', 'lucideSlidersHorizontal'),
    ];
  });

  constructor() {
    // 面包屑末级文案由页面自行设置，与其他页保持同一约定。
    effect(() => this.layoutService.title.set(this.title()));
  }
}
