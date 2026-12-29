import {
  viewChild,
  ElementRef,
  computed,
  effect,
  input,
  ChangeDetectionStrategy,
  Component,
  model,
  signal,
} from '@angular/core';
import { form, maxLength, minLength, required, FormField } from '@angular/forms/signals';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideEye, lucideEyeOff, lucideTriangleAlert } from '@ng-icons/lucide';
import { BrnDialogState } from '@spartan-ng/brain/dialog';
import { HlmAlertImports } from '@spartan-ng/helm/alert';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import {
  HlmInputGroup,
  HlmInputGroupInput,
  HlmInputGroupButton,
} from '@spartan-ng/helm/input-group';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { firstValueFrom, Observable } from 'rxjs';

import { DialogClose } from '../../../../../../core/components/dialog-close/dialog-close';
import { PasswordLengthMeter } from '../../../../../../core/components/password-length-meter/password-length-meter';
import { injectFormSubmission } from '../../../../../../core/validation/form-submission';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '../../../../../../core/validation/password-rule';
import { ImeGuard } from '../../../../../../shared/directives/ime-guard';
import { KeepOpenOnHistory } from '../../../../../../shared/directives/keep-open-on-history';
import { ResetUserPasswordInputDto } from '../../../../dtos/user-management.dto';

@Component({
  selector: 'app-reset-user-password-dialog',
  imports: [
    ImeGuard,
    KeepOpenOnHistory,
    ...HlmAlertImports,
    DialogClose,
    FormField,
    NgIcon,
    HlmButton,
    HlmInputGroup,
    HlmInputGroupInput,
    HlmInputGroupButton,
    HlmSpinner,
    PasswordLengthMeter,
    ...HlmDialogImports,
    ...HlmFieldImports,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideEye, lucideEyeOff, lucideTriangleAlert })],
  templateUrl: './reset-user-password-dialog.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ResetUserPasswordDialog {
  private readonly resetFormRoot = viewChild.required<ElementRef<HTMLElement>>('resetFormRoot');
  private readonly submitForm = injectFormSubmission();
  readonly saving = computed(() => this.resetForm().submitting());
  readonly visible = model(false);
  readonly saveAction = input.required<(dto: ResetUserPasswordInputDto) => Observable<unknown>>();

  protected readonly showPassword = signal(false);

  private readonly formModel = signal({ password: '' });

  readonly resetForm = form(this.formModel, (path) => {
    required(path.password);
    minLength(path.password, PASSWORD_MIN_LENGTH);
    maxLength(path.password, PASSWORD_MAX_LENGTH);
  });

  constructor() {
    effect(() => {
      if (this.visible()) {
        this.resetForm().reset();
        this.formModel.set({ password: '' });
      }
    });
  }

  /** 桥接 hlm-dialog 声明式 state 到对外 visible 契约；关闭时重置表单。 */
  onDialogStateChange(state: BrnDialogState): void {
    const open = state === 'open';
    this.visible.set(open);
    if (!open) {
      this.resetForm().reset();
      this.formModel.set({ password: '' });
      this.showPassword.set(false);
    }
  }

  onHide(): void {
    this.visible.set(false);
  }

  async save(): Promise<void> {
    await this.submitForm(this.resetForm, this.resetFormRoot().nativeElement, async () => {
      await firstValueFrom(this.saveAction()({ password: this.formModel().password }), {
        defaultValue: undefined,
      });
    });
  }
}
