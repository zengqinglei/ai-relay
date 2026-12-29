import {
  viewChild,
  ElementRef,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import {
  form,
  required,
  email as emailValidator,
  maxLength,
  pattern,
  FormField,
} from '@angular/forms/signals';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideCircleAlert, lucideCircleCheck, lucideImagePlus } from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { firstValueFrom } from 'rxjs';
import { finalize } from 'rxjs/operators';

import { ReauthenticateDialog } from '../../../../core/components/reauthenticate-dialog/reauthenticate-dialog';
import { injectReauthentication } from '../../../../core/components/reauthenticate-dialog/reauthentication';
import { applicationErrorMessage } from '../../../../core/errors/application-http-error';
import { UnsavedChangesService } from '../../../../core/routing/unsaved-changes-service';
import { AuthService } from '../../../../core/services/auth-service';
import { SecurityConfigService } from '../../../../core/services/security-config-service';
import { injectFormSubmission } from '../../../../core/validation/form-submission';
import { OtpCodeInput } from '../../../../shared/components/otp-code-input/otp-code-input';
import { ImeGuard } from '../../../../shared/directives/ime-guard';
import {
  AvatarImageRejected,
  isAvatarImageUrl,
  prepareAvatarImage,
} from '../../../../shared/utils/avatar-image';
import { resendCountdown } from '../../../../shared/utils/resend-countdown';
import { AccountService } from '../../services/account-service';

const PHONE_PATTERN = /^[0-9+\-()\s]{0,20}$/;

/** 表单里可编辑的资料字段。 */
interface ProfileFields {
  username: string;
  email: string;
  displayName: string;
  phoneNumber: string;
}

function sameProfile(a: ProfileFields, b: ProfileFields): boolean {
  return (
    a.username === b.username &&
    a.email === b.email &&
    a.displayName === b.displayName &&
    a.phoneNumber === b.phoneNumber
  );
}

/** 当前这次邮箱验证：发出的验证码对应的挑战，以及还要等多久才能重发。 */
interface EmailChallenge {
  challengeId: string;
  email: string;
}

/**
 * 个人设置 ·「个人资料」面板：头像、用户名、邮箱（含验证）、显示名、手机。
 *
 * - 表单跟着当前用户的资料走：进面板、保存成功后（服务端返回的新值写回当前用户）都按它重填；
 *   「撤销修改」同样回到当前用户的值。只是账号状态变了（如确认身份时刷新当前用户）不重填，未保存的修改不丢。
 * - 头像选完即生效，不跟表单一起保存：它有自己的接口，也不该被"撤销修改"撤回。
 * - 邮箱验证针对的是**已保存**的邮箱；表单里改了还没保存时，先提示保存后再验证。
 */
@Component({
  selector: 'app-profile-panel',
  standalone: true,
  // prettier-ignore
  imports: [
    FormField,
    OtpCodeInput,
    ImeGuard,
    NgIcon,
    HlmButton,
    HlmSpinner,
    HlmInput,
    HlmBadge,
    ReauthenticateDialog,
    ...HlmFieldImports,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideCircleAlert, lucideCircleCheck, lucideImagePlus })],
  templateUrl: './profile-panel.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProfilePanel {
  private readonly emailCodeRoot = viewChild.required<ElementRef<HTMLElement>>('emailCodeRoot');
  private readonly profileRoot = viewChild.required<ElementRef<HTMLElement>>('profileRoot');
  private readonly authService = inject(AuthService);
  private readonly accountService = inject(AccountService);
  private readonly securityConfig = inject(SecurityConfigService);
  private readonly transloco = inject(TranslocoService);

  private readonly submitForm = injectFormSubmission();
  readonly saving = computed(() => this.profileForm().submitting());
  /** 换邮箱而会话不够新时，请本人确认身份后重试保存。 */
  protected readonly reauth = injectReauthentication();
  readonly user = computed(() => this.authService.currentUser());

  /** 角色徽章直接展示后端返回的角色名。 */
  readonly roleLabels = computed(() => this.authService.currentUser()?.roles ?? []);

  /** 当前用户里决定表单内容的资料；口令、两步验证等账号状态变化不算变化。 */
  private readonly savedProfile = computed<ProfileFields>(
    () => {
      const user = this.user();
      return {
        username: user?.username ?? '',
        email: user?.email ?? '',
        displayName: user?.displayName ?? '',
        phoneNumber: user?.phoneNumber ?? '',
      };
    },
    { equal: sameProfile },
  );

  /** 正在上传的头像（处理好的 data URL）；上传期间先显示它，完成后换成服务端给的地址。 */
  private readonly pendingAvatar = signal<string | null>(null);
  readonly avatarBusy = signal(false);
  readonly avatarPreview = computed(() => this.pendingAvatar() ?? this.user()?.avatar ?? '');
  readonly hasAvatarImage = computed(() => isAvatarImageUrl(this.avatarPreview()));

  protected readonly formModel = signal<ProfileFields>({
    username: '',
    email: '',
    displayName: '',
    phoneNumber: '',
  });

  /** 都没有时为空串，模板里回落到"访客"文案。 */
  readonly displayName = computed(
    () =>
      this.formModel().displayName.trim() ||
      this.user()?.displayName ||
      this.user()?.username ||
      '',
  );

  /** 表单里的邮箱与已保存的不同：验证只能对已保存的邮箱做。 */
  readonly emailEdited = computed(
    () => this.formModel().email.trim().toLowerCase() !== (this.user()?.email ?? '').toLowerCase(),
  );

  /**
   * 部署能不能发邮箱验证码（验证码摘要密钥是否已配置）。取回之前按"能"处理：
   * 多数部署都配了，先藏起按钮再冒出来反而闪一下；真不能时发送端也会给出明确原因。
   */
  readonly emailVerificationAvailable = computed(
    () => this.securityConfig.config()?.emailVerificationAvailable ?? true,
  );

  readonly emailChallenge = signal<EmailChallenge | null>(null);
  private readonly emailCodeModel = signal({ code: '' });
  readonly emailCodeForm = form(this.emailCodeModel, (path) => {
    required(path.code);
    pattern(path.code, /^\d{6}$/, { error: { kind: 'otpCode' } });
  });
  readonly emailCode = this.emailCodeForm.code().value;
  readonly sendingCode = signal(false);
  readonly confirmingCode = computed(() => this.emailCodeForm().submitting());
  private readonly resendCountdown = resendCountdown();
  /** 距离可以重发还剩几秒；0 表示可以发。 */
  readonly resendSeconds = this.resendCountdown.remaining;
  /** 倒计时针对的地址：服务端按地址限频，换了地址的倒计时不再适用。 */
  private resendEmail: string | null = null;

  readonly profileForm = form(this.formModel, (path) => {
    required(path.username);
    pattern(path.username, /^[a-zA-Z0-9_]{3,64}$/, { error: { kind: 'usernamePattern' } });
    required(path.email);
    emailValidator(path.email);
    maxLength(path.email, 256);
    maxLength(path.displayName, 128);
    maxLength(path.phoneNumber, 20);
    pattern(path.phoneNumber, PHONE_PATTERN, { error: { kind: 'phonePattern' } });
  });

  constructor() {
    // 进入面板时取当前的验证码发送前提
    this.securityConfig.refresh();
    // 当前用户的资料一变（首次取回、保存成功后写回）就按它重填；表单模型不参与追踪，
    // 否则每敲一个字都会触发重填，把输入抹掉。
    effect(() => {
      this.savedProfile();
      untracked(() => this.reset());
    });
    inject(UnsavedChangesService).register(
      () => !this.saving() && !sameProfile(this.formModel(), this.savedProfile()),
    );
  }

  /** 按当前用户回填表单，丢掉未保存的修改。 */
  reset(): void {
    const saved = this.savedProfile();
    this.formModel.set({ ...saved });
    // 已保存的邮箱变了（改邮箱后保存），手里那个挑战是发给旧地址的，作废
    if (this.emailChallenge()?.email !== saved.email) {
      this.emailChallenge.set(null);
      this.emailCode.set('');
    }
    // 重发倒计时同理：服务端按地址限频，新地址可以立即发送；不停掉的话按钮一直禁用，点了也没有反应
    if (this.resendEmail !== null && this.resendEmail !== saved.email) {
      this.stopResendCountdown();
    }
  }

  /** 选完图片即处理并上传：裁成正方形、缩到 256，失败原因就地说清。 */
  async onAvatarSelect(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    // 允许再次选择同一文件时仍触发 change 事件
    input.value = '';
    if (!file) {
      return;
    }

    let dataUrl: string;
    try {
      dataUrl = await prepareAvatarImage(file);
    } catch (error: unknown) {
      const reason = error instanceof AvatarImageRejected ? error.reason : 'decode';
      toast.error(this.transloco.translate('account.profile.avatarRejectedSummary'), {
        description: this.transloco.translate(`account.profile.avatarRejected.${reason}`),
      });
      return;
    }

    this.pendingAvatar.set(dataUrl);
    this.applyAvatar(dataUrl, 'account.profile.avatarUpdated');
  }

  removeAvatar(): void {
    this.applyAvatar(null, 'account.profile.avatarRemoved');
  }

  private applyAvatar(avatar: string | null, successKey: string): void {
    this.avatarBusy.set(true);
    this.accountService
      .setAvatar({ avatar })
      .pipe(
        finalize(() => {
          this.avatarBusy.set(false);
          this.pendingAvatar.set(null);
        }),
      )
      .subscribe({
        next: (user) => {
          this.authService.setCurrentUser(user);
          toast.success(this.transloco.translate(successKey));
        },
        error: (error) => this.showRequestError(error),
      });
  }

  /** 给已保存的邮箱发验证码，并开始重发倒计时。 */
  sendEmailCode(): void {
    const email = this.user()?.email;
    if (!email) {
      return;
    }

    this.sendingCode.set(true);
    this.accountService
      .sendCurrentEmailCode()
      .pipe(finalize(() => this.sendingCode.set(false)))
      .subscribe({
        next: (challenge) => {
          this.emailChallenge.set({ challengeId: challenge.challengeId, email });
          this.emailCode.set('');
          this.startResendCountdown(email, challenge.retryAfterSeconds);
          toast.success(this.transloco.translate('account.profile.codeSent', { email }));
        },
        error: (error) => this.showRequestError(error),
      });
  }

  async confirmEmailCode(): Promise<void> {
    this.emailCode.set(this.emailCode().trim());
    const challenge = this.emailChallenge();
    if (!challenge) return;
    await this.submitForm(this.emailCodeForm, this.emailCodeRoot().nativeElement, async () => {
      const user = await firstValueFrom(
        this.accountService.confirmCurrentEmail({
          challengeId: challenge.challengeId,
          code: this.emailCode(),
        }),
      );

      this.authService.setCurrentUser(user);
      this.emailChallenge.set(null);
      this.emailCode.set('');
      toast.success(this.transloco.translate('account.profile.emailVerifiedSuccess'));
    });
  }

  private startResendCountdown(email: string, seconds: number): void {
    this.resendEmail = email;
    this.resendCountdown.start(seconds);
  }

  private stopResendCountdown(): void {
    this.resendCountdown.stop();
    this.resendEmail = null;
  }

  /**
   * 保存资料。换邮箱而会话不满足近期验证时服务端要求确认身份，弹出对话框，验证通过后重发**这一次提交时的资料**：
   * 等确认期间当前用户可能被刷新、表单可能被重填，重发不再读表单。取消则不保存。
   */
  async onSubmit(): Promise<void> {
    this.formModel.update((value) => ({
      ...value,
      username: value.username.trim(),
      email: value.email.trim(),
      displayName: value.displayName.trim(),
      phoneNumber: value.phoneNumber.trim(),
    }));
    await this.submitForm(this.profileForm, this.profileRoot().nativeElement, async () => {
      const { username, email, displayName, phoneNumber } = this.formModel();
      // 捕获本次资料，确认身份期间刷新用户不能改写待重试的载荷。
      const profile = {
        username,
        email,
        displayName: displayName || undefined,
        phoneNumber: phoneNumber || undefined,
      };
      const user = await firstValueFrom(
        this.reauth.execute(() => this.accountService.updateCurrentUser(profile)),
        { defaultValue: undefined },
      );
      if (!user) return;

      this.authService.setCurrentUser(user);
      // 服务端规整后的资料可能与写回前相同（只改了首尾空白），不会触发重填，这里显式按它重填
      this.reset();
      toast.success(this.transloco.translate('common.success'), {
        description: this.transloco.translate('account.profile.updateSuccess'),
      });
    });
  }

  private showRequestError(error: unknown): void {
    toast.error(this.transloco.translate('common.requestError'), {
      description: applicationErrorMessage(error),
    });
  }
}
