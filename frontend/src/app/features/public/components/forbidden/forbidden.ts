import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideShieldOff } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';

/** 403 页面：已登录但缺少权限，与 401 的登录跳转区分，避免"登录成功又被弹回登录页"的循环。 */
@Component({
  selector: 'app-forbidden',
  standalone: true,
  // prettier-ignore
  imports: [
    RouterLink,
    NgIcon,
    HlmButton,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideShieldOff })],
  templateUrl: './forbidden.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Forbidden {}
