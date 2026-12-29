import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideLink } from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmItemImports } from '@spartan-ng/helm/item';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { finalize } from 'rxjs/operators';

import { ReauthenticateDialog } from '../../../../core/components/reauthenticate-dialog/reauthenticate-dialog';
import { injectReauthentication } from '../../../../core/components/reauthenticate-dialog/reauthentication';
import { applicationErrorMessage } from '../../../../core/errors/application-http-error';
import { ConfirmService } from '../../../../core/feedback/confirm-service';
import { FullPageNavigationService } from '../../../../core/routing/full-page-navigation-service';
import { AccountPreferencesService } from '../../../../core/services/account-preferences-service';
import { formatAppDate } from '../../../../shared/pipes/app-date-pipe';
import { ExternalLoginsOutputDto } from '../../dtos/account.dto';
import { AccountService } from '../../services/account-service';

const PROVIDER_LABELS: Record<string, string> = { github: 'GitHub', google: 'Google' };

/**
 * 「账户与安全」面板的一节：已绑定的外部账号，可绑定或解绑。绑定走完整外部授权；没有密码时
 * 服务端拒绝解绑最后一个。解绑会少一种登录方式，会话不够新时服务端要求先确认身份。
 * 部署没有可用的外部登录时整节不出现。
 */
@Component({
  selector: 'app-external-logins',
  // prettier-ignore
  imports: [
    NgIcon,
    HlmButton,
    HlmSpinner,
    HlmSkeleton,
    ReauthenticateDialog,
    ...HlmItemImports,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideLink })],
  templateUrl: './external-logins.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // 区块直接参与账户与安全面板的纵向间距；整块不渲染时不留空位
  host: { class: 'contents' },
})
export class ExternalLogins {
  private readonly accountService = inject(AccountService);
  private readonly fullPage = inject(FullPageNavigationService);
  private readonly confirmService = inject(ConfirmService);
  private readonly accountPreferences = inject(AccountPreferencesService);
  private readonly transloco = inject(TranslocoService);

  protected readonly data = signal<ExternalLoginsOutputDto | null>(null);
  protected readonly loadFailed = signal(false);
  /** 读取在途：无数据时显示骨架，有数据时淡化并标忙。 */
  protected readonly loading = signal(false);
  protected readonly reloading = computed(() => this.loading() && this.data() !== null);
  protected readonly busy = signal<string | null>(null);
  /** 解绑而会话不够新：确认身份后带上凭证重试。 */
  protected readonly reauth = injectReauthentication();

  /** 成功取到的目录为空：部署没有可用的外部登录。加载中与加载失败不算，失败要能看到并重试。 */
  protected readonly isEmpty = computed(
    () => !this.loadFailed() && this.data()?.providers.length === 0,
  );

  protected readonly rows = computed(() => {
    const data = this.data();
    if (!data) {
      return [];
    }

    const linkedCount = data.providers.filter((p) => p.link).length;
    return data.providers.map((p) => ({
      provider: p.provider,
      label: PROVIDER_LABELS[p.provider] ?? p.provider,
      link: p.link ?? null,
      // 文案在模板里经 t 组装，这里只给出绑定的账号名与时间
      linkedName: p.link ? (p.link.providerAccountLabel ?? p.link.providerEmail ?? '') : '',
      linkedAt: p.link
        ? formatAppDate(
            p.link.creationTime,
            'date',
            this.accountPreferences.timeZone(),
            this.accountPreferences.displayLocale(),
          )
        : '',
      // 没有密码时最后一个绑定就是唯一的登录方式
      canUnlink: !!p.link && (data.hasPassword || linkedCount > 1),
    }));
  });

  constructor() {
    this.reload();
  }

  /** 重新取绑定情况；设置口令之后由所在面板调用（有了口令，最后一个绑定也能解绑）。 */
  reload(): void {
    this.loadFailed.set(false);
    this.loading.set(true);
    this.accountService
      .getExternalLogins()
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (data) => this.data.set(data),
        // 失败一律清空，原位显示失败与重试
        error: () => {
          this.data.set(null);
          this.loadFailed.set(true);
        },
      });
  }

  protected link(provider: string): void {
    this.busy.set(provider);
    try {
      this.fullPage.assign(this.accountService.getExternalLinkUrl(provider));
    } catch (error) {
      this.busy.set(null);
      this.showError(error);
    }
  }

  protected async unlink(provider: string, id: string): Promise<void> {
    if (this.busy() !== null) return;
    this.busy.set(provider);
    let submitted = false;
    try {
      const providerLabel = PROVIDER_LABELS[provider] ?? provider;
      const confirmed = await this.confirmService.open({
        message: this.transloco.translate('account.externalLogins.unlinkConfirm', {
          provider: providerLabel,
        }),
        confirmText: this.transloco.translate('account.externalLogins.unlink'),
        variant: 'destructive',
      });
      if (!confirmed) {
        return;
      }

      this.unlinkConfirmed(provider, id);
      submitted = true;
    } finally {
      if (!submitted) this.busy.set(null);
    }
  }

  /** 解绑；服务端要求确认身份时弹出对话框，验证后重发，取消则不解绑。 */
  private unlinkConfirmed(provider: string, id: string): void {
    this.busy.set(provider);
    this.reauth
      .execute(() => this.accountService.unlinkExternalLogin(id))
      .pipe(finalize(() => this.busy.set(null)))
      .subscribe({
        next: () => {
          toast.success(this.transloco.translate('account.externalLogins.unlinked'));
          this.reload();
        },
        error: (error) => this.showError(error),
      });
  }

  private showError(error: unknown): void {
    toast.error(this.transloco.translate('common.requestError'), {
      description: applicationErrorMessage(error),
    });
  }
}
