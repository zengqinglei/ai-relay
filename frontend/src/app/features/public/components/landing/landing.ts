import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
// prettier-ignore
import {
  lucideArrowRight,
  lucideBell,
  lucideBuilding2,
  lucideDatabase,
  lucideIdCard,
  lucideLanguages,
  lucideShieldCheck,
  lucideSunMoon,
  lucideUsers,
} from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCardImports } from '@spartan-ng/helm/card';

import { LanguageSwitcher } from '../../../../core/components/language-switcher/language-switcher';
import { ThemeModeToggle } from '../../../../core/components/theme-mode-toggle/theme-mode-toggle';
import { AccountPreferencesService } from '../../../../core/services/account-preferences-service';
import { SecurityConfigService } from '../../../../core/services/security-config-service';
import { Logo } from '../../../../shared/components/logo/logo';
import { AppNumber } from '../../../../shared/pipes/app-number-pipe';

/** 能力卡：按模板参数裁剪，生成项目里只列真正带上的能力。`title`、`description` 是词条键。 */
interface LandingFeature {
  icon: string;
  title: string;
  description: string;
  /** 卡片下方的示意图；`otp` 那张占约两格宽。 */
  illustration?: 'otp' | 'theme' | 'token';
}

/**
 * 着陆页：导航、首屏（标题、主次操作、产品截图）、技术栈、能力网格与收尾操作带。光晕、同心细环与
 * 渐变字只用于营销页，应用内页面不加装饰。
 */
@Component({
  selector: 'app-landing',
  standalone: true,
  // prettier-ignore
  imports: [
    RouterLink,
    NgIcon,
    HlmButton,
    ...HlmCardImports,
    Logo,
    ThemeModeToggle,
    AppNumber,
    LanguageSwitcher,
    TranslocoDirective,
  ],
  // prettier-ignore
  providers: [provideIcons({
    lucideArrowRight, lucideBell, lucideBuilding2, lucideDatabase, lucideIdCard, lucideLanguages,
    lucideShieldCheck, lucideSunMoon, lucideUsers,
  })],
  templateUrl: './landing.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Landing {
  protected readonly year = new Date().getFullYear();
  protected readonly displayLocale = inject(AccountPreferencesService).displayLocale;
  /** 租户关闭自助注册时不给注册入口。 */
  private readonly securityConfig = inject(SecurityConfigService);
  protected readonly registrationOpen = this.securityConfig.registrationOpen;

  constructor() {
    // 进入首页时取当前注册策略，决定是否给出注册入口
    this.securityConfig.refresh();
  }
  private readonly transloco = inject(TranslocoService);
  /** 验证码示意（身份认证那张卡）：填了三位，光标停在第四格。 */
  protected readonly otpDigits = ['4', '8', '2', '', '', ''];

  protected readonly features: LandingFeature[] = [
    {
      icon: 'lucideShieldCheck',
      title: 'landing.features.authTitle',
      description: 'landing.features.authDesc',
      illustration: 'otp',
    },
    {
      icon: 'lucideUsers',
      title: 'landing.features.rbacTitle',
      description: 'landing.features.rbacDesc',
    },
    {
      icon: 'lucideDatabase',
      title: 'landing.features.auditTitle',
      description: 'landing.features.auditDesc',
    },
    {
      icon: 'lucideIdCard',
      title: 'landing.features.openAppsTitle',
      description: 'landing.features.openAppsDesc',
      illustration: 'token',
    },
    {
      icon: 'lucideLanguages',
      title: 'landing.features.i18nTitle',
      description: 'landing.features.i18nDesc',
      illustration: 'theme',
    },
  ];

  /**
   * 数据条：只放这一页能核实的数字——上面列出的能力个数（随模板参数裁剪），以及运行时可切换的界面语言数。
   * 不写"几分钟跑通""测试覆盖率"这类本页无法核实的宣传数字。
   */
  protected readonly stats = computed(() => [
    { value: this.features.length, label: 'landing.stats.capabilities' },
    { value: this.transloco.getAvailableLangs().length, label: 'landing.stats.languages' },
  ]);
}
