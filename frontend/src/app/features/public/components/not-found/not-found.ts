import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideSearchX } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';

/** 404 页面：通配路由原地渲染，地址栏保留用户输入的地址。 */
@Component({
  selector: 'app-not-found',
  standalone: true,
  // prettier-ignore
  imports: [
    RouterLink,
    NgIcon,
    HlmButton,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideSearchX })],
  templateUrl: './not-found.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NotFound {}
