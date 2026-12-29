import {
  ElementRef,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { form, maxLength, minLength, required, validate, FormField } from '@angular/forms/signals';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
// prettier-ignore
import {
  lucideEye,
  lucideEyeOff,
  lucideKeyRound,
  lucideLock,
} from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import {
  HlmInputGroup,
  HlmInputGroupInput,
  HlmInputGroupButton,
} from '@spartan-ng/helm/input-group';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { firstValueFrom } from 'rxjs';
import { map } from 'rxjs/operators';

import { PasswordLengthMeter } from '../../../../core/components/password-length-meter/password-length-meter';
import { ReauthenticateDialog } from '../../../../core/components/reauthenticate-dialog/reauthenticate-dialog';
import { injectReauthentication } from '../../../../core/components/reauthenticate-dialog/reauthentication';
import { AuthService } from '../../../../core/services/auth-service';
import { injectFormSubmission } from '../../../../core/validation/form-submission';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '../../../../core/validation/password-rule';
import { AccountService } from '../../services/account-service';
import { ExternalLogins } from '../external-logins/external-logins';
import { LoginDevices } from '../login-devices/login-devices';
import { TwoFactorEmailSettings } from '../two-factor-email-settings/two-factor-email-settings';
import { TwoFactorPasskeySettings } from '../two-factor-passkey-settings/two-factor-passkey-settings';
import { TwoFactorSettings } from '../two-factor-settings/two-factor-settings';

/**
 * 个人设置 ·「账户与安全」面板：修改密码、通行密钥、两步验证、已绑定的外部账号（启用外部登录时）、登录设备。
 * 只经外部登录建立、还没有口令的账号把"修改密码"换成"设置密码"。
 */
@Component({
  selector: 'app-security-panel',
  standalone: true,
  imports: [
    FormField,
    NgIcon,
    LoginDevices,
    TwoFactorPasskeySettings,
    TwoFactorSettings,
    TwoFactorEmailSettings,
    ExternalLogins,
    ReauthenticateDialog,
    HlmButton,
    HlmSpinner,
    PasswordLengthMeter,
    HlmInputGroup,
    HlmInputGroupInput,
    HlmInputGroupButton,
    ...HlmFieldImports,
    TranslocoDirective,
  ],
  // prettier-ignore
  providers: [
    provideIcons({
      lucideEye,
      lucideEyeOff,
      lucideKeyRound,
      lucideLock,
    }),
  ],
  templateUrl: './security-panel.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SecurityPanel {
  private readonly changeFormRoot = viewChild.required<ElementRef<HTMLElement>>('changeFormRoot');
  private readonly setFormRoot = viewChild.required<ElementRef<HTMLElement>>('setFormRoot');
  private readonly accountService = inject(AccountService);
  private readonly authService = inject(AuthService);
  private readonly transloco = inject(TranslocoService);

  protected readonly loginDevices = viewChild(LoginDevices);
  protected readonly passkeys = viewChild(TwoFactorPasskeySettings);
  protected readonly twoFactor = viewChild(TwoFactorSettings);
  protected readonly emailTwoFactor = viewChild(TwoFactorEmailSettings);
  protected readonly externalLogins = viewChild(ExternalLogins);

  /**
   * 账号是否设有本地口令，取自当前用户。只经外部登录建立的账号没有，此时"修改密码"换成"设置密码"；
   * 没有外部登录的形态下所有账号都有口令。
   */
  protected readonly hasPassword = computed(
    () => this.authService.currentUser()?.hasPassword ?? true,
  );

  /** 改口令、设置口令都要求近期验证：会话不满足时确认身份，验证后重发。 */
  protected readonly reauth = injectReauthentication();

  private readonly submitForm = injectFormSubmission();
  readonly saving = computed(() => this.changeForm().submitting() || this.setForm().submitting());

  protected readonly showCurrentPassword = signal(false);

  protected readonly showNewPassword = signal(false);
  protected readonly showConfirmPassword = signal(false);

  private readonly formModel = signal({
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  });

  readonly changeForm = form(this.formModel, (path) => {
    required(path.currentPassword);
    required(path.newPassword);
    minLength(path.newPassword, PASSWORD_MIN_LENGTH);
    maxLength(path.newPassword, PASSWORD_MAX_LENGTH);
    validate(path.newPassword, (ctx) => {
      const newPassword = ctx.value();
      const currentPassword = ctx.valueOf(path.currentPassword);
      return currentPassword && newPassword && currentPassword === newPassword
        ? { kind: 'passwordSameAsCurrent' }
        : null;
    });
    required(path.confirmPassword);
    validate(path.confirmPassword, (ctx) => {
      const confirm = ctx.value();
      const newPassword = ctx.valueOf(path.newPassword);
      return newPassword && confirm && newPassword !== confirm
        ? { kind: 'passwordMismatch' }
        : null;
    });
  });

  private readonly setModel = signal({ newPassword: '', confirmPassword: '' });

  readonly setForm = form(this.setModel, (path) => {
    required(path.newPassword);
    minLength(path.newPassword, PASSWORD_MIN_LENGTH);
    maxLength(path.newPassword, PASSWORD_MAX_LENGTH);
    required(path.confirmPassword);
    validate(path.confirmPassword, (ctx) => {
      const confirm = ctx.value();
      const newPassword = ctx.valueOf(path.newPassword);
      return newPassword && confirm && newPassword !== confirm
        ? { kind: 'passwordMismatch' }
        : null;
    });
  });

  /**
   * 设置第一个口令。服务端要求确认身份时才弹出对话框，验证后重发；刚完成外部登录的会话可以直接设置。
   * 成功后刷新当前用户（区块换回"修改密码"）和外部绑定列表（有了口令，最后一个绑定也能解绑了）。
   */
  async onSetPasswordSubmit(): Promise<void> {
    await this.submitForm(this.setForm, this.setFormRoot().nativeElement, async () => {
      const { newPassword, confirmPassword } = this.setModel();
      const result = await firstValueFrom(
        this.reauth.execute(() =>
          this.accountService.setPassword({ newPassword, confirmPassword }).pipe(map(() => true)),
        ),
        { defaultValue: undefined },
      );
      if (result === undefined) return;
      this.setModel.set({ newPassword: '', confirmPassword: '' });
      this.setForm().reset();
      this.showNewPassword.set(false);
      this.showConfirmPassword.set(false);
      this.authService.loadUser().subscribe({ error: () => undefined });
      this.externalLogins()?.reload();
      // 与改口令一致，服务端已让其他设备退出
      this.loginDevices()?.reload();
      toast.success(this.transloco.translate('common.success'), {
        description: this.transloco.translate('account.setPassword.success'),
      });
    });
  }

  /** 清空表单并收起明文显示：面板不随改密成功销毁，旧密码与新密码不能留在页面上。 */
  private resetForm(): void {
    this.formModel.set({ currentPassword: '', newPassword: '', confirmPassword: '' });
    this.changeForm().reset();
    this.showCurrentPassword.set(false);
    this.showNewPassword.set(false);
    this.showConfirmPassword.set(false);
  }

  async onSubmit(): Promise<void> {
    await this.submitForm(this.changeForm, this.changeFormRoot().nativeElement, async () => {
      const { currentPassword, newPassword, confirmPassword } = this.formModel();
      // 当前口令是改口令本身的输入；会话不满足近期验证时先确认身份，再原样重发。取消则什么也不改
      const changed = await firstValueFrom(
        this.reauth.execute(() =>
          this.accountService
            .changePassword({ currentPassword, newPassword, confirmPassword })
            .pipe(map(() => true)),
        ),
        { defaultValue: false },
      );
      if (!changed) return;
      toast.success(this.transloco.translate('common.success'), {
        description: this.transloco.translate('account.changePassword.updateSuccess'),
      });
      this.resetForm();
      // 服务端已让其他设备退出，列表跟着刷新
      this.loginDevices()?.reload();
    });
  }
}
