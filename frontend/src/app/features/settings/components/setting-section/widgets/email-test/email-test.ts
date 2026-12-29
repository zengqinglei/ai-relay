import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { email, form, FormField, required } from '@angular/forms/signals';
import { TranslocoDirective } from '@jsverse/transloco';
import { BrnDialogRef } from '@spartan-ng/brain/dialog';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';

import { AuthService } from '../../../../../../core/services/auth-service';
import { injectFormSubmission } from '../../../../../../core/validation/form-submission';

/** 测试邮件的请求正文，也是通过提示的参数（`{{to}}`）。 */
export interface EmailTestTarget {
  to: string;
}

/**
 * 发送测试邮件前填收件人的弹窗（`SETTING_TESTS` 里邮件测试的 `target`）：收件人默认是当前账号的邮箱——
 * 最常见的用法就是“发一封给我看看收不收得到”。确认后关闭并给出请求正文，发送、等写入落定与结果提示由设置分区负责。
 */
@Component({
  selector: 'app-email-test',
  // prettier-ignore
  imports: [
    FormField,
    HlmButton,
    HlmInput,
    ...HlmDialogImports,
    ...HlmFieldImports,
    TranslocoDirective,
  ],
  templateUrl: './email-test.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EmailTest {
  private readonly dialogRef = inject<BrnDialogRef<EmailTestTarget | undefined>>(BrnDialogRef);
  private readonly root = viewChild.required<ElementRef<HTMLElement>>('emailTestRoot');
  private readonly submitForm = injectFormSubmission();

  private readonly model = signal({ to: inject(AuthService).currentUser()?.email ?? '' });
  protected readonly emailForm = form(this.model, (path) => {
    required(path.to);
    email(path.to);
  });

  protected async send(): Promise<void> {
    this.model.update((value) => ({ to: value.to.trim() }));
    await this.submitForm(this.emailForm, this.root().nativeElement, async () => {
      this.dialogRef.close({ to: this.model().to });
    });
  }

  protected cancel(): void {
    this.dialogRef.close(undefined);
  }
}
