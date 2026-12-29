import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideArrowRight,
  lucideWorkflow,
  lucideLayers,
  lucideChartLine,
  lucideMessagesSquare,
  lucideShieldCheck,
  lucideKeyRound,
} from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCardImports } from '@spartan-ng/helm/card';

import { LanguageSwitcher } from '../../../../core/components/language-switcher/language-switcher';
import { ThemeModeToggle } from '../../../../core/components/theme-mode-toggle/theme-mode-toggle';
import { AccountPreferencesService } from '../../../../core/services/account-preferences-service';
import { SecurityConfigService } from '../../../../core/services/security-config-service';
import { Logo } from '../../../../shared/components/logo/logo';
import { AppNumber } from '../../../../shared/pipes/app-number-pipe';

/** 公开首页只展示请求示例，不向上游发送请求。 */
@Component({
  selector: 'app-landing',
  standalone: true,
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
  providers: [
    provideIcons({
      lucideArrowRight,
      lucideWorkflow,
      lucideLayers,
      lucideChartLine,
      lucideMessagesSquare,
      lucideShieldCheck,
      lucideKeyRound,
    }),
  ],
  templateUrl: './landing.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Landing {
  protected readonly year = new Date().getFullYear();
  protected readonly displayLocale = inject(AccountPreferencesService).displayLocale;
  /** 关闭自助注册时不给注册入口。 */
  private readonly securityConfig = inject(SecurityConfigService);
  protected readonly registrationOpen = this.securityConfig.registrationOpen;

  constructor() {
    // 进入首页时取当前注册策略，决定是否给出注册入口
    this.securityConfig.refresh();
  }
  private readonly transloco = inject(TranslocoService);
  protected readonly protocols = [
    {
      name: 'OpenAI',
      path: '/v1/chat/completions',
      body: { model: 'gpt-4.1', messages: [{ role: 'user', content: 'Hello' }] },
    },
    { name: 'Responses', path: '/v1/responses', body: { model: 'gpt-4.1', input: 'Hello' } },
    {
      name: 'Claude',
      path: '/v1/messages',
      body: {
        model: 'claude-sonnet-4',
        max_tokens: 256,
        messages: [{ role: 'user', content: 'Hello' }],
      },
    },
    {
      name: 'Gemini',
      path: '/v1beta/models/gemini-2.5-pro:generateContent',
      body: { contents: [{ parts: [{ text: 'Hello' }] }] },
    },
  ];
  protected readonly current = signal(this.protocols[0]!);
  protected readonly example = computed(() => JSON.stringify(this.current().body, null, 2));
  protected readonly features = [
    {
      icon: 'lucideWorkflow',
      title: 'landing.features.routeTitle',
      description: 'landing.features.routeDesc',
    },
    {
      icon: 'lucideLayers',
      title: 'landing.features.groupTitle',
      description: 'landing.features.groupDesc',
    },
    {
      icon: 'lucideChartLine',
      title: 'landing.features.usageTitle',
      description: 'landing.features.usageDesc',
    },
    {
      icon: 'lucideMessagesSquare',
      title: 'landing.features.chatTitle',
      description: 'landing.features.chatDesc',
    },
    {
      icon: 'lucideShieldCheck',
      title: 'landing.features.identityTitle',
      description: 'landing.features.identityDesc',
    },
    {
      icon: 'lucideKeyRound',
      title: 'landing.features.subscriptionTitle',
      description: 'landing.features.subscriptionDesc',
    },
  ];
  protected readonly stats = computed(() => [
    { value: this.features.length, label: 'landing.stats.capabilities' },
    { value: this.transloco.getAvailableLangs().length, label: 'landing.stats.languages' },
  ]);
}
