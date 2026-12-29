import { DOCUMENT } from '@angular/common';
import {
  viewChild,
  ElementRef,
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  Injector,
  output,
  signal,
} from '@angular/core';
import { form, FormField, maxLength, required } from '@angular/forms/signals';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideFingerprint, lucideInfo, lucidePlus, lucideTriangleAlert } from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmAlertImports } from '@spartan-ng/helm/alert';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmItemImports } from '@spartan-ng/helm/item';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { firstValueFrom } from 'rxjs';
import { finalize } from 'rxjs/operators';

import { ReauthenticateDialog } from '../../../../core/components/reauthenticate-dialog/reauthenticate-dialog';
import { API_ERROR_CODES } from '../../../../core/errors/api-error-codes';
import {
  ApplicationHttpError,
  applicationErrorMessage,
} from '../../../../core/errors/application-http-error';
import { ConfirmService } from '../../../../core/feedback/confirm-service';
import { AccountPreferencesService } from '../../../../core/services/account-preferences-service';
import { AuthService } from '../../../../core/services/auth-service';
import { injectFormSubmission } from '../../../../core/validation/form-submission';
import { PASSKEY_NAME_MAX_LENGTH } from '../../../../core/webauthn/passkey-device-name';
import { passkeySupport } from '../../../../core/webauthn/webauthn';
import { StatusBadge } from '../../../../shared/components/status-badge/status-badge';
import { ImeGuard } from '../../../../shared/directives/ime-guard';
import {
  PasskeyOutputDto,
  TwoFactorStatusOutputDto,
} from '../../../../shared/dtos/account-security.dto';
import { AppDate } from '../../../../shared/pipes/app-date-pipe';
import { AccountService } from '../../services/account-service';
import { injectPasskeyRegistration, notifyWebAuthnFailure } from '../../utils/passkey-registration';
import { canChooseDefault } from '../../utils/two-factor-methods';
import { RecoveryCodes } from '../recovery-codes/recovery-codes';

/** 剩余恢复码不多于这个数时提醒重新生成（与身份验证器一节一致）。 */
const RECOVERY_CODES_LOW = 3;
const RENAME_INPUT_ID = 'passkey-rename-input';

/** 添加按钮为什么不可用；可用时为 null。 */
type PasskeyUnavailableReason = 'notConfigured' | 'unsupported' | 'insecureContext';

/**
 * 「账户与安全」面板的一节：本人的通行密钥。列表（名称、登记时间、最近使用、备份状态）、添加、行内改名与删除，
 * 与身份验证器、邮箱验证码各节并列；有别的方式可选时标出"默认"或给"设为默认"。
 *
 * 添加先确认是本人（会话不够新时由服务端要求），再由浏览器创建。确认身份之后本人要再点一次"创建通行密钥"：
 * 浏览器要求创建发生在用户手势里，对话框关掉时那次点击已经用掉了。添加、删除都会让本人其他设备退出，
 * 面板据 {@link sessionsChanged} 刷新设备列表。第一把通行密钥是第一个独立因子时，服务端一并发下恢复码，
 * 在这里一次性展示；只有通行密钥（没有身份验证器）的人在这一节查看与重新生成恢复码，用通行密钥证明。
 *
 * 部署没配依赖方、浏览器不支持或不在安全上下文时添加按钮不可用，并写明原因。
 */
@Component({
  selector: 'app-two-factor-passkey-settings',
  // prettier-ignore
  imports: [ImeGuard,
    AppDate,
    FormField,
    NgIcon,
    ...HlmAlertImports,
    HlmBadge,
    HlmButton,
    ...HlmFieldImports,
    HlmInput,
    ...HlmItemImports,
    HlmSpinner,
    HlmSkeleton,
    ReauthenticateDialog,
    RecoveryCodes,
    StatusBadge,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideFingerprint, lucideInfo, lucidePlus, lucideTriangleAlert })],
  templateUrl: './two-factor-passkey-settings.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TwoFactorPasskeySettings {
  private readonly renameRoot = viewChild.required<ElementRef<HTMLElement>>('renameRoot');
  private readonly accountService = inject(AccountService);
  private readonly authService = inject(AuthService);
  private readonly confirmService = inject(ConfirmService);
  private readonly accountPreferences = inject(AccountPreferencesService);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly transloco = inject(TranslocoService);

  /** 本人的其他会话被服务端撤销了（添加、删除通行密钥时）。 */
  readonly sessionsChanged = output<void>();
  /** 登录默认方式或可用方式变了（设为默认、添加、删除）：面板据此刷新其他各节。 */
  readonly defaultChanged = output<void>();

  /** 添加的共同流程；它的确认身份状态也给删除用（同一时刻只有一个挂起的操作）。 */
  protected readonly registration = injectPasskeyRegistration({
    text: (key) => this.text(key),
    registered: (result) => {
      this.codes.set(result.recoveryCodes);
      this.afterFactorsChanged();
      toast.success(this.text('account.passkeys.addedToast'));
    },
    failed: (error) => this.showError(error),
    awaitingGesture: () => this.focus('passkey-continue'),
  });
  protected readonly reauth = this.registration.reauth;
  protected readonly displayTimeZone = this.accountPreferences.timeZone;
  protected readonly displayLocale = this.accountPreferences.displayLocale;

  protected readonly status = signal<TwoFactorStatusOutputDto | null>(null);
  protected readonly loadFailed = signal(false);
  /** 读取在途：无数据时显示骨架，有数据时淡化并标忙。 */
  protected readonly loading = signal(false);
  protected readonly reloading = computed(
    () => this.loading() && this.status() !== null && this.codes().length === 0,
  );
  protected readonly busy = signal(false);
  /** 有操作在途（改名、删除、设为默认、重新生成，或添加）：其余操作按钮不可用。 */
  protected readonly working = computed(
    () => this.busy() || this.registration.adding() || this.renameForm().submitting(),
  );
  /** 正在删除的通行密钥 Id：只在那一行显示转圈。 */
  protected readonly removingId = signal<string | null>(null);
  /** 刚发下的恢复码（第一个独立因子，或重新生成）：一次性展示。 */
  protected readonly codes = signal<string[]>([]);

  protected readonly renamingId = signal<string | null>(null);
  private readonly submitForm = injectFormSubmission();
  private readonly renameModel = signal({ name: '' });
  protected readonly renameForm = form(this.renameModel, (path) => {
    required(path.name);
    maxLength(path.name, PASSKEY_NAME_MAX_LENGTH);
  });
  protected readonly renameInputId = RENAME_INPUT_ID;

  protected readonly passkeys = computed(() => this.status()?.passkeys ?? []);
  protected readonly unavailableReason = computed<PasskeyUnavailableReason | null>(() => {
    const status = this.status();
    if (status && !status.passkeysAvailable) {
      return 'notConfigured';
    }
    const support = passkeySupport();
    return support === 'supported' ? null : support;
  });
  /** 能选默认方式时（这种方式能用、还有别的可选）标出"默认"或给"设为默认"。 */
  protected readonly defaultChoice = computed(() => canChooseDefault(this.status(), 'passkey'));
  /** 独立因子只有通行密钥：恢复码在这一节管理，并提示再加一把或身份验证器。 */
  protected readonly onlyPasskeys = computed(() => {
    const status = this.status();
    return !!status && !status.enabled && status.passkeys.length > 0;
  });
  protected readonly recoveryCodesLow = computed(
    () => this.onlyPasskeys() && (this.status()?.recoveryCodesLeft ?? 0) <= RECOVERY_CODES_LOW,
  );
  /** 组织要求两步验证、它又是最后一个独立因子：不能删，按钮不可用并说明。 */
  protected readonly removalBlocked = computed(() => {
    const status = this.status();
    return !!status?.requiredByPolicy && !status.enabled && status.passkeys.length === 1;
  });

  constructor() {
    this.reload();
  }

  /** 重新读取状态；其他各节改了默认方式或启停后由面板调用。 */
  reload(): void {
    this.loadFailed.set(false);
    this.loading.set(true);
    this.accountService
      .getTwoFactorStatus()
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (status) => this.status.set(status),
        // 失败一律清空，原位显示失败与重试
        error: () => {
          this.status.set(null);
          this.loadFailed.set(true);
        },
      });
  }

  protected beginRename(passkey: PasskeyOutputDto): void {
    this.renamingId.set(passkey.id);
    this.renameModel.set({ name: passkey.name });
    this.renameForm().reset();
    this.focus(RENAME_INPUT_ID);
  }

  protected cancelRename(): void {
    this.renamingId.set(null);
  }

  protected async saveRename(passkey: PasskeyOutputDto): Promise<void> {
    if (this.working()) return;
    this.renameModel.update((value) => ({ name: value.name.trim() }));
    await this.submitForm(
      this.renameForm,
      this.renameRoot().nativeElement,
      async () => {
        const name = this.renameModel().name;
        if (name === passkey.name) {
          this.renamingId.set(null);
          return;
        }
        const renamed = await firstValueFrom(this.accountService.renamePasskey(passkey.id, name));

        this.renamingId.set(null);
        this.status.update((status) =>
          status
            ? {
                ...status,
                passkeys: status.passkeys.map((item) => (item.id === renamed.id ? renamed : item)),
              }
            : status,
        );
        toast.success(this.text('account.passkeys.renamedToast'));
      },
      (message, error) => this.showError(error, message),
    );
  }

  /** 删除前先确认；会话不满足近期多因素时服务端要求确认身份，验证后重发。 */
  protected async remove(passkey: PasskeyOutputDto): Promise<void> {
    if (this.working() || this.removalBlocked()) {
      return;
    }
    this.busy.set(true);
    this.removingId.set(passkey.id);
    const confirmed = await this.confirmService.open({
      message: this.text('account.passkeys.removeConfirm', { name: passkey.name }),
      confirmText: this.text('account.passkeys.remove'),
      variant: 'destructive',
    });
    if (!confirmed) {
      this.busy.set(false);
      this.removingId.set(null);
      return;
    }
    this.removeConfirmed(passkey);
  }

  private removeConfirmed(passkey: PasskeyOutputDto): void {
    this.reauth
      .execute(() => this.accountService.removePasskey(passkey.id))
      .pipe(
        finalize(() => {
          this.busy.set(false);
          this.removingId.set(null);
        }),
      )
      .subscribe({
        next: () => {
          this.afterFactorsChanged();
          toast.success(this.text('account.passkeys.removedToast'));
        },
        error: (error) => this.showError(error),
      });
  }

  /** 登录时默认先给通行密钥；不增减方式，不要求确认身份。 */
  protected setAsDefault(): void {
    if (this.working()) {
      return;
    }
    this.busy.set(true);
    this.accountService.setPreferredTwoFactorMethod('passkey').subscribe({
      next: () => {
        this.busy.set(false);
        this.reload();
        this.defaultChanged.emit();
        toast.success(this.text('account.twoFactor.defaultToast'));
      },
      error: (error) => {
        this.busy.set(false);
        this.showError(error);
      },
    });
  }

  /**
   * 只有通行密钥的人重新生成恢复码：旧的一组随即作废，先确认后果；会话不满足近期多因素时确认身份后重发。
   */
  protected async regenerate(): Promise<void> {
    if (this.working()) {
      return;
    }
    this.busy.set(true);
    const confirmed = await this.confirmService.open({
      message: this.text('account.twoFactor.regenerateConfirm'),
      confirmText: this.text('account.twoFactor.confirmRegenerate'),
      variant: 'destructive',
    });
    if (!confirmed) {
      this.busy.set(false);
      return;
    }
    this.reauth
      .execute(() => this.accountService.regenerateRecoveryCodes())
      .pipe(finalize(() => this.busy.set(false)))
      .subscribe({
        next: (result) => {
          this.codes.set(result.recoveryCodes);
          this.reload();
        },
        error: (error) => this.showError(error),
      });
  }

  protected finishCodes(): void {
    this.codes.set([]);
  }

  // 可用方式变了：刷新本节、当前用户（确认身份能用通行密钥、受限会话随之解除）与其他各节
  private afterFactorsChanged(): void {
    this.reload();
    this.authService.loadUser().subscribe({ error: () => undefined });
    this.sessionsChanged.emit();
    this.defaultChanged.emit();
  }

  /**
   * 浏览器这一侧的失败按归类给本地化提示（取消只是中性提示），不显示浏览器原文；服务端的原因原样显示，
   * 部署此刻没配依赖方时顺带刷新，按钮随之不可用。
   */
  private showError(error: unknown, remainingMessage?: string): void {
    if (notifyWebAuthnFailure(error, (key) => this.text(key))) {
      return;
    }
    if (
      error instanceof ApplicationHttpError &&
      error.code === API_ERROR_CODES.passkeyUnavailable
    ) {
      this.reload();
    }
    toast.error(this.text('common.requestError'), {
      description: remainingMessage ?? applicationErrorMessage(error),
    });
  }

  private text(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }

  // 改名输入与"创建通行密钥"按钮在本次变更检测之后才渲染：渲染完成后再聚焦
  private focus(id: string): void {
    afterNextRender(() => this.document.getElementById(id)?.focus(), {
      injector: this.injector,
    });
  }
}
