import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  input,
  output,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideFingerprint, lucideKeyRound, lucideMail, lucideSmartphone } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';

import { TwoFactorMethod } from '../../dtos/auth.dto';

const METHOD_ICONS: Record<TwoFactorMethod, string> = {
  passkey: 'lucideFingerprint',
  authenticator: 'lucideSmartphone',
  email: 'lucideMail',
  recoveryCode: 'lucideKeyRound',
};

/**
 * 「换一种验证方式」展开后的方式列表，登录第二步与确认身份框共用：每项图标、名称加一句说明，按传入顺序
 * （系统顺序，恢复码在最后）。列表出现即聚焦第一项，读屏与键盘不会落回页面顶部。
 */
@Component({
  selector: 'app-two-factor-method-list',
  // prettier-ignore
  imports: [HlmButton,
    NgIcon,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideFingerprint, lucideKeyRound, lucideMail, lucideSmartphone })],
  templateUrl: './two-factor-method-list.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TwoFactorMethodList {
  protected readonly methodIcons = METHOD_ICONS;

  /** 可以换成的方式。 */
  readonly methods = input.required<readonly TwoFactorMethod[]>();
  /** 邮箱验证码一项说明里显示的脱敏邮箱。 */
  readonly maskedEmail = input<string | null | undefined>(null);
  /** 本人选了其中一种。 */
  readonly selected = output<TwoFactorMethod>();

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef);
    afterNextRender(() => host.nativeElement.querySelector('button')?.focus());
  }
}
