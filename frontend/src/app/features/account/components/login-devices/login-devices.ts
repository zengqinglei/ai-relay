import {
  DestroyRef,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideLogOut, lucideMonitor, lucideSmartphone, lucideTablet } from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmItemImports } from '@spartan-ng/helm/item';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { finalize, tap } from 'rxjs';

import { ConfirmService } from '../../../../core/feedback/confirm-service';
import { AccountPreferencesService } from '../../../../core/services/account-preferences-service';
import { StatusBadge } from '../../../../shared/components/status-badge/status-badge';
import { UserSessionOutputDto } from '../../../../shared/dtos/account-security.dto';
import { formatAppDate } from '../../../../shared/pipes/app-date-pipe';
import { DeviceKind, describeUserAgent } from '../../../../shared/utils/user-agent';
import { AccountService } from '../../services/account-service';

const DEVICE_ICONS: Record<DeviceKind, string> = {
  desktop: 'lucideMonitor',
  mobile: 'lucideSmartphone',
  tablet: 'lucideTablet',
};

/** 撤销"其他所有设备"时占用的忙碌标记，与单个会话的 Id 区分开。 */
const OTHERS = 'others';

/**
 * 「账户与安全」面板的一节：本人当前登录着的设备，可以让其中一台或除本机外的全部退出。
 *
 * 撤销对已发出的 Cookie 立即生效（服务端逐请求确认会话还在）。本机不给"退出"按钮——那是退出登录。
 */
@Component({
  selector: 'app-login-devices',
  // prettier-ignore
  imports: [
    StatusBadge,
    NgIcon,
    HlmButton,
    HlmSkeleton,
    ...HlmItemImports,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideLogOut, lucideMonitor, lucideSmartphone, lucideTablet })],
  templateUrl: './login-devices.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LoginDevices {
  private readonly accountService = inject(AccountService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly confirmService = inject(ConfirmService);
  private readonly accountPreferences = inject(AccountPreferencesService);
  private readonly transloco = inject(TranslocoService);

  /** null 表示尚未取回。 */
  protected readonly sessions = signal<UserSessionOutputDto[] | null>(null);
  protected readonly loadFailed = signal(false);
  /** 读取在途：无数据时显示骨架，有数据时淡化并标忙。 */
  protected readonly loading = signal(false);
  protected readonly reloading = computed(() => this.loading() && this.sessions() !== null);
  /** 确认流程防重入标记：会话 Id 或 {@link OTHERS}，不驱动行内加载态。 */
  protected readonly busy = signal<string | null>(null);

  protected readonly hasOthers = computed(() => (this.sessions() ?? []).some((s) => !s.isCurrent));

  /** 文案在模板里经 t 组装，这里只给出设备与时间等数据。 */
  protected readonly rows = computed(() =>
    (this.sessions() ?? []).map((session) => {
      const device = describeUserAgent(session.userAgent);
      const when = (value: string) =>
        formatAppDate(
          value,
          'short',
          this.accountPreferences.timeZone(),
          this.accountPreferences.displayLocale(),
        );

      return {
        id: session.id,
        isCurrent: session.isCurrent,
        icon: DEVICE_ICONS[device.kind],
        device: [device.browser, device.os].filter(Boolean).join(' · '),
        ipAddress: session.ipAddress,
        lastSeen: when(session.lastSeenTime),
        signedInAt: when(session.creationTime),
        impersonatorName: session.impersonatorName,
      };
    }),
  );

  constructor() {
    this.reload();
  }

  /** 重新取回设备列表。改密码会让其他设备退出，面板据此调用。 */
  reload(): void {
    this.loadFailed.set(false);
    this.loading.set(true);
    this.accountService
      .getSessions()
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (sessions) => this.sessions.set(sessions),
        // 失败一律清空，原位显示失败与重试
        error: () => {
          this.sessions.set(null);
          this.loadFailed.set(true);
        },
      });
  }

  protected async revoke(id: string): Promise<void> {
    if (this.busy() !== null) return;
    this.busy.set(id);

    try {
      const confirmed = await this.confirmService.open({
        owner: this.destroyRef,
        action: () => this.accountService.revokeSession(id),
        message: this.transloco.translate('account.sessions.revokeConfirm'),
        confirmText: this.transloco.translate('account.sessions.revoke'),
        variant: 'destructive',
      });
      if (!confirmed) {
        return;
      }

      this.sessions.update((list) => list?.filter((s) => s.id !== id) ?? null);
      toast.success(this.transloco.translate('account.sessions.revoked'));
    } finally {
      this.busy.set(null);
    }
  }

  protected async revokeOthers(): Promise<void> {
    if (this.busy() !== null) return;
    this.busy.set(OTHERS);

    let count = 0;
    try {
      const confirmed = await this.confirmService.open({
        owner: this.destroyRef,
        action: () =>
          this.accountService.revokeOtherSessions().pipe(
            tap((value) => {
              count = value;
            }),
          ),
        message: this.transloco.translate('account.sessions.revokeOthersConfirm'),
        confirmText: this.transloco.translate('account.sessions.revokeOthers'),
        variant: 'destructive',
      });
      if (!confirmed) {
        return;
      }

      this.sessions.update((list) => list?.filter((s) => s.isCurrent) ?? null);
      toast.success(this.transloco.translate('account.sessions.revokedOthers', { count }));
    } finally {
      this.busy.set(null);
    }
  }
}
