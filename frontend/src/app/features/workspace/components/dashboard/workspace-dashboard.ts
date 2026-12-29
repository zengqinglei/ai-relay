import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
// prettier-ignore
import {
  RouterLink,
} from '@angular/router';
// prettier-ignore
import {
  TranslocoDirective,
  translateSignal,
} from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideActivity,
  lucideBell,
  lucideCheck,
  lucideChevronRight,
  lucideCog,
  lucideFileText,
  lucideLayers,
  lucideLock,
  lucideMonitor,
  lucideSearch,
  lucideSlidersHorizontal,
  lucideSmartphone,
  lucideTablet,
  lucideTriangleAlert,
  lucideUser,
} from '@ng-icons/lucide';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCardImports } from '@spartan-ng/helm/card';
import { HlmKbdImports } from '@spartan-ng/helm/kbd';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';
import { interval } from 'rxjs';

import { AccountPreferencesService } from '../../../../core/services/account-preferences-service';
import { AuthService } from '../../../../core/services/auth-service';
import { AuthorizationService } from '../../../../core/services/authorization-service';
import { CommandPaletteService } from '../../../../core/services/command-palette-service';
import { LayoutService } from '../../../../core/services/layout-service';
import { RelativeTimeLabel } from '../../../../shared/components/relative-time-label/relative-time-label';
import { StatusBadge } from '../../../../shared/components/status-badge/status-badge';
import { TruncatedTooltip } from '../../../../shared/directives/truncated-tooltip';
import {
  TwoFactorStatusOutputDto,
  UserSessionOutputDto,
} from '../../../../shared/dtos/account-security.dto';
import { shortcutLabel } from '../../../../shared/utils/shortcut-label';
import { DeviceKind, describeUserAgent } from '../../../../shared/utils/user-agent';
import { resolveDisplayTimeZone } from '../../../../shared/utils/zoned-time';
import { WorkbenchService } from '../../services/workbench-service';

/** 工作台的一个入口：常用动作与快捷入口都用它。`label` 是词条键（不含本地化时是英文原文）。 */
interface WorkbenchLink {
  label: string;
  icon: string;
  route: string;
}

const DEVICE_ICONS: Record<DeviceKind, string> = {
  desktop: 'lucideMonitor',
  mobile: 'lucideSmartphone',
  tablet: 'lucideTablet',
};

/**
 * 用户工作台：问候、命令框与常用动作、继续工作（示例）、快捷入口、最近通知，以及账户安全检查与
 * 登录设备。只读汇总，写操作都跳到个人设置里完成。
 */
@Component({
  selector: 'app-workspace-dashboard',
  standalone: true,
  // prettier-ignore
  imports: [
    RouterLink,
    NgIcon,
    HlmBadge,
    HlmButton,
    ...HlmCardImports,
    ...HlmKbdImports,
    ...HlmTooltipImports,
    HlmSkeleton,
    RelativeTimeLabel,
    StatusBadge,
    TruncatedTooltip,
    TranslocoDirective,
  ],
  // prettier-ignore
  providers: [provideIcons({
    lucideActivity, lucideBell, lucideCheck, lucideChevronRight, lucideCog, lucideFileText,
    lucideLayers, lucideLock, lucideMonitor, lucideSearch,
    lucideSlidersHorizontal, lucideSmartphone, lucideTablet, lucideTriangleAlert, lucideUser,
  })],
  templateUrl: './workspace-dashboard.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WorkspaceDashboard {
  readonly layoutService = inject(LayoutService);
  private readonly authService = inject(AuthService);

  private readonly authorization = inject(AuthorizationService);
  private readonly accountPreferences = inject(AccountPreferencesService);
  protected readonly commandPalette = inject(CommandPaletteService);
  protected readonly searchShortcut = shortcutLabel('K');
  protected readonly displayLocale = this.accountPreferences.displayLocale;
  /** 实际生效的展示时区：设置里的时区当前运行时用不了时回落到浏览器时区。 */
  protected readonly timeZone = computed(() =>
    resolveDisplayTimeZone(this.accountPreferences.timeZone()),
  );
  /** 分钟级时钟：问候语与"多久以前"随它更新，组件销毁时停止。 */
  readonly now = signal(Date.now());
  private readonly workbenchService = inject(WorkbenchService);

  readonly userName = computed(() => {
    const user = this.authService.currentUser();
    return user?.displayName || user?.username || '';
  });

  /** 按展示时区取当前小时，决定早上好 / 下午好 / 晚上好。 */
  readonly greetingPart = computed<'morning' | 'afternoon' | 'evening'>(() => {
    const hour = Number(
      new Intl.DateTimeFormat('en-US', {
        hour: 'numeric',
        hourCycle: 'h23',
        timeZone: this.timeZone(),
      }).format(new Date(this.now())),
    );
    return hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening';
  });

  /** null 表示尚未取回。 */
  readonly twoFactor = signal<TwoFactorStatusOutputDto | null>(null);
  readonly twoFactorFailed = signal(false);
  readonly sessions = signal<UserSessionOutputDto[] | null>(null);
  readonly sessionsFailed = signal(false);

  /**
   * 账户安全检查，只评价本项目具备的能力（不含邮件时没有邮箱验证）；两步验证状态未取回时不计入，
   * 避免把「不知道」显示成「未开启」。
   */
  readonly securityChecks = computed(() => {
    const status = this.twoFactor();
    return {
      emailVerified: this.authService.currentUser()?.isEmailVerified === true,
      // 有独立因子（身份验证器或通行密钥）即算开启，与组织"要求两步验证"同一判定
      twoFactorEnabled: status ? status.enabled || status.passkeys.length > 0 : null,
    };
  });

  readonly securityPassed = computed(() => {
    const checks = this.securityChecks();
    return checks.emailVerified && checks.twoFactorEnabled === true;
  });

  /** 完成度圆环：通过的检查项 / 总项（有邮件能力时两项，否则一项）。两步验证未取回时由模板显示加载态。 */
  readonly securityProgress = computed(() => {
    const checks = Object.values(this.securityChecks());
    return { done: checks.filter((passed) => passed === true).length, total: checks.length };
  });

  /** 最近的三个登录设备，当前设备在前。 */
  readonly deviceRows = computed(() =>
    (this.sessions() ?? []).slice(0, 3).map((session) => {
      const device = describeUserAgent(session.userAgent);
      return {
        id: session.id,
        isCurrent: session.isCurrent,
        icon: DEVICE_ICONS[device.kind],
        device: [device.browser, device.os].filter(Boolean).join(' · '),
        lastSeenTime: session.lastSeenTime,
      };
    }),
  );

  /**
   * "继续工作"的示例卡：封面色取图表序列色（类名写全，Tailwind 才扫得到）。下游项目换成自己最近处理的业务对象。
   */
  protected readonly continueExamples = [
    {
      title: 'workspace.dashboard.continue.item1',
      hint: 'workspace.dashboard.continue.item1Hint',
      icon: 'lucideLayers',
      tone: 'from-chart-1/20 text-chart-1',
    },
    {
      title: 'workspace.dashboard.continue.item2',
      hint: 'workspace.dashboard.continue.item2Hint',
      icon: 'lucideFileText',
      tone: 'from-chart-2/20 text-chart-2',
    },
    {
      title: 'workspace.dashboard.continue.item3',
      hint: 'workspace.dashboard.continue.item3Hint',
      icon: 'lucideActivity',
      tone: 'from-chart-4/20 text-chart-4',
    },
  ] as const;

  /** 命令框下方的常用动作，按形态与当前状态出现；去向页面的入口在下方快捷入口里，不重复列。 */
  readonly quickActions = computed<WorkbenchLink[]>(() => {
    const actions: WorkbenchLink[] = [];
    if (this.securityChecks().twoFactorEnabled === false) {
      actions.push({
        label: 'workspace.dashboard.actions.enableTwoFactor',
        icon: 'lucideLock',
        route: '/workspace/settings/security',
      });
    }
    actions.push({
      label: 'workspace.dashboard.actions.devices',
      icon: 'lucideMonitor',
      route: '/workspace/settings/security',
    });
    return actions;
  });

  /** 快捷入口：个人设置的各面板，有平台权限时加上管理平台（示例模块已在"继续工作"里）。 */
  readonly shortcuts = computed<WorkbenchLink[]>(() => {
    const links: WorkbenchLink[] = [
      {
        label: 'workspace.dashboard.shortcuts.profile',
        icon: 'lucideUser',
        route: '/workspace/settings/profile',
      },
      {
        label: 'workspace.dashboard.shortcuts.security',
        icon: 'lucideLock',
        route: '/workspace/settings/security',
      },
      {
        label: 'workspace.dashboard.shortcuts.preferences',
        icon: 'lucideSlidersHorizontal',
        route: '/workspace/settings/preferences',
      },
    ];
    if (this.authorization.canAccessPlatform()) {
      links.push({
        label: this.layoutService.managementAreaKey(),
        icon: 'lucideCog',
        route: '/platform',
      });
    }
    return links;
  });

  constructor() {
    const destroyRef = inject(DestroyRef);
    interval(60_000)
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe(() => this.now.set(Date.now()));
    // 欢迎区自带搜索框，顶栏的同一个入口在这一页收起，避免两个搜索入口上下并列
    this.layoutService.pageHasSearch.set(true);
    destroyRef.onDestroy(() => this.layoutService.pageHasSearch.set(false));
    const title = translateSignal('workspace.dashboard.title', {}, { scope: 'workspace' });
    effect(() => this.layoutService.title.set(title()));
    this.loadTwoFactor();
    this.loadSessions();
  }

  loadTwoFactor(): void {
    this.twoFactorFailed.set(false);
    this.workbenchService.getTwoFactorStatus().subscribe({
      next: (status) => this.twoFactor.set(status),
      error: () => this.twoFactorFailed.set(true),
    });
  }

  loadSessions(): void {
    this.sessionsFailed.set(false);
    this.workbenchService.getSessions().subscribe({
      next: (sessions) => this.sessions.set(sessions),
      error: () => this.sessionsFailed.set(true),
    });
  }
}
