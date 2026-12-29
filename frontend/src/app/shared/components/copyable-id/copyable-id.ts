import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideCheck, lucideCopy } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';

import { injectCopyToClipboard } from '../../utils/clipboard';

/**
 * 抽屉头部元信息行里的可复制标识：等宽的完整 ID（长标识折行、不省略）后跟复制图标按钮，复制成功后
 * 图标短暂换成对勾。按钮名称与 Tooltip 由调用方按所在功能的词条给出（如「复制事件 ID」）。
 *
 * ```html
 * <app-copyable-id [value]="delivery.eventId" [label]="copyEventIdLabel" />
 * ```
 */
@Component({
  selector: 'app-copyable-id',
  imports: [HlmButton, NgIcon, ...HlmTooltipImports],
  providers: [provideIcons({ lucideCheck, lucideCopy })],
  template: `
    <code class="min-w-0 font-mono break-all">{{ value() }}</code>
    <button
      hlmBtn
      variant="ghost"
      size="icon-xs"
      type="button"
      class="shrink-0"
      [attr.aria-label]="label()"
      [hlmTooltip]="label()"
      (click)="clipboard.copy(value())"
    >
      <ng-icon [name]="clipboard.copied() ? 'lucideCheck' : 'lucideCopy'" />
    </button>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex min-w-0 items-center gap-1' },
})
export class CopyableId {
  readonly value = input.required<string>();
  readonly label = input.required<string>();
  protected readonly clipboard = injectCopyToClipboard();
}
