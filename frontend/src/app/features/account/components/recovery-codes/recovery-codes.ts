import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideCheck, lucideCopy, lucideDownload, lucideTriangleAlert } from '@ng-icons/lucide';
import { HlmAlertImports } from '@spartan-ng/helm/alert';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCheckboxImports } from '@spartan-ng/helm/checkbox';
import { HlmFieldImports } from '@spartan-ng/helm/field';

import { injectCopyToClipboard } from '../../../../shared/utils/clipboard';
import { saveBlob } from '../../../../shared/utils/download-file';

/**
 * 一次性展示新生成的恢复码，并提供复制与下载。
 *
 * 明文只在这里出现一次，服务端只存摘要；"我已保存"之前不收起，免得人还没抄下就没了。
 * 勾选"已保存到安全的地方"之后才能点"我已保存"：只是提醒，不代表服务端确认过已经保存。
 */
@Component({
  selector: 'app-recovery-codes',
  // prettier-ignore
  imports: [
    NgIcon,
    HlmButton,
    ...HlmAlertImports,
    ...HlmCheckboxImports,
    ...HlmFieldImports,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideCheck, lucideCopy, lucideDownload, lucideTriangleAlert })],
  templateUrl: './recovery-codes.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RecoveryCodes {
  private readonly clipboard = injectCopyToClipboard();

  readonly codes = input.required<string[]>();
  /** 用户确认已经保存。 */
  readonly done = output<void>();

  protected readonly copied = this.clipboard.copied;
  protected readonly acknowledged = signal(false);

  // 剪贴板不可用时仍可手动选中或下载
  protected copy(): void {
    void this.clipboard.copy(this.codes().join('\n'));
  }

  protected download(): void {
    saveBlob(
      new Blob([`${this.codes().join('\n')}\n`], { type: 'text/plain' }),
      'recovery-codes.txt',
    );
  }
}
