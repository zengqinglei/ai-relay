import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { form, FormField, required } from '@angular/forms/signals';
import { TranslocoDirective } from '@jsverse/transloco';
import { BrnDialogRef, injectBrnDialogContext } from '@spartan-ng/brain/dialog';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';

import { injectFormSubmission } from '../../../../../../core/validation/form-submission';

/** 机密设置弹窗的上下文：标题已按“替换/设置”成文。 */
export interface SecretValueContext {
  heading: string;
}

/**
 * 设置或替换一项机密设置：在弹窗里输入新值，确认后关闭并给出新值，写入由设置分区排队执行。
 * 输入框每次打开都是空的，从不回填已保存的值。
 */
@Component({
  selector: 'app-secret-value-dialog',
  // prettier-ignore
  imports: [
    FormField,
    HlmButton,
    HlmInput,
    ...HlmDialogImports,
    ...HlmFieldImports,
    TranslocoDirective,
  ],
  templateUrl: './secret-value-dialog.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SecretValueDialog {
  protected readonly context = injectBrnDialogContext<SecretValueContext>();
  private readonly dialogRef = inject<BrnDialogRef<string | undefined>>(BrnDialogRef);
  private readonly root = viewChild.required<ElementRef<HTMLElement>>('secretRoot');
  private readonly submitForm = injectFormSubmission();

  private readonly model = signal({ value: '' });
  protected readonly secretForm = form(this.model, (path) => {
    required(path.value);
  });

  protected async save(): Promise<void> {
    await this.submitForm(this.secretForm, this.root().nativeElement, async () => {
      this.dialogRef.close(this.model().value);
    });
  }

  protected cancel(): void {
    this.dialogRef.close(undefined);
  }
}
