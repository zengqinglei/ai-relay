import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideCircleAlert } from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmAlertImports } from '@spartan-ng/helm/alert';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { lastValueFrom } from 'rxjs';

import { applicationErrorMessage } from '../../../../core/errors/application-http-error';
import { ReturnUrlService } from '../../../../core/routing/return-url-service';
import { AuthService } from '../../../../core/services/auth-service';
import { AuthShell } from '../auth-shell/auth-shell';
import {
  TwoFactorChallenge,
  TwoFactorChallengeApi,
  TwoFactorExit,
  TwoFactorPrompt,
  twoFactorPromptOf,
} from '../two-factor-challenge/two-factor-challenge';

/**
 * 二次验证页（`/auth/step-up?returnUrl=`）：授权请求要求多因素（`acr_values`），而当前会话不是多因素或已超出 `max_age`。
 *
 * 只要第二因子、不要求重新登录：方式与登录第二步相同，复用同一个第二步组件，只是换成二次验证的服务端入口。
 * 通过后服务端已把当前会话升为多因素，整页回到授权请求，由它签发多因素令牌。
 * 开着第二步却此刻用不了时，服务端按登录的原因拒绝，就地说明。
 * 本人选择返回、或账号此刻不能登录时，退出当前会话回到登录页（带着原目标）。
 */
@Component({
  selector: 'app-step-up',
  // prettier-ignore
  imports: [AuthShell,
    ...HlmAlertImports,
    HlmButton,
    HlmSkeleton,
    NgIcon,
    TwoFactorChallenge,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideCircleAlert })],
  templateUrl: './step-up.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StepUp implements OnInit {
  private readonly authService = inject(AuthService);
  private readonly returnUrls = inject(ReturnUrlService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly transloco = inject(TranslocoService);

  /** 验证通过后回到的授权请求。 */
  private readonly returnUrl = this.route.snapshot.queryParamMap.get('returnUrl');

  /** 二次验证的服务端入口。 */
  protected readonly api: TwoFactorChallengeApi = {
    complete: (value) => this.authService.completeStepUp(value),
    beginPasskey: () => this.authService.beginStepUpPasskey(),
    sendEmailCode: () => this.authService.sendStepUpEmailCode(),
  };

  /** 本人此刻能用的方式；读到之前显示占位。 */
  protected readonly prompt = signal<TwoFactorPrompt | null>(null);
  /** 读取失败的原因（按登录的原因拒绝、连不上、服务端故障）；有值时显示说明与重试。 */
  protected readonly loadError = signal<string | null>(null);
  /** 已通过、正在整页离开。 */
  protected readonly finishing = signal(false);

  ngOnInit(): void {
    void this.load();
  }

  /** 读取可用方式；重试与挑战用完后重新开始都走这里。 */
  protected async load(): Promise<void> {
    this.loadError.set(null);
    this.prompt.set(null);
    try {
      this.prompt.set(twoFactorPromptOf(await lastValueFrom(this.authService.getStepUp())));
    } catch (error) {
      this.loadError.set(applicationErrorMessage(error));
    }
  }

  /** 会话已升为多因素：整页回到授权请求；没有可接续的目标时进入应用。 */
  protected async onCompleted(): Promise<void> {
    this.finishing.set(true);
    const result = await this.returnUrls.navigate(this.returnUrl, () =>
      this.router.navigate(['/']),
    );
    if (result !== 'left') {
      this.finishing.set(false);
    }
  }

  protected async onCancelled(exit: TwoFactorExit): Promise<void> {
    if (exit.reason === 'expired') {
      // 这次挑战已到期或次数用完：说明原因，重新开始一次（输错仍计入账号的登录失败次数）
      this.showFailure(exit.message);
      await this.load();
      return;
    }

    if (exit.reason === 'ended') {
      this.showFailure(exit.message);
    }
    // 返回（换账号或重新登录）或账号此刻不能登录：退出当前会话，登录后仍回到同一个授权请求
    this.authService.signInAgain(this.returnUrls.resolve(this.returnUrl) ?? '/');
  }

  private showFailure(description: string): void {
    toast.error(this.transloco.translate('common.requestError'), { description });
  }
}
