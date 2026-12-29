import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { toObservable, toSignal, takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { form, FormField, required } from '@angular/forms/signals';
import { TranslocoDirective } from '@jsverse/transloco';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { Subscription, switchMap, finalize, catchError, of } from 'rxjs';

import { AccountTokenOutputDto } from '../../../../dtos/account-token.dto';
import { AccountTokenService } from '../../../../services/account-token-service';

@Component({
  selector: 'app-model-test',
  imports: [
    FormField,
    TranslocoDirective,
    HlmButton,
    ...HlmDialogImports,
    ...HlmFieldImports,
    HlmInput,
  ],
  templateUrl: './model-test.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ModelTest {
  readonly account = input.required<AccountTokenOutputDto>();
  readonly closed = output<void>();
  private readonly service = inject(AccountTokenService);
  private readonly owner = inject(DestroyRef);
  private active?: Subscription;
  protected readonly options = toSignal(
    toObservable(this.account).pipe(
      switchMap((row) => this.service.models(row.provider, row.id).pipe(catchError(() => of([])))),
    ),
    { initialValue: [] },
  );
  protected readonly draft = signal({ modelId: '', message: '' });
  protected readonly fields = form(this.draft, (p) => {
    required(p.modelId);
    required(p.message);
  });
  protected readonly running = signal(false);
  protected readonly failed = signal(false);
  protected readonly text = signal('');
  protected stop() {
    this.active?.unsubscribe();
  }
  protected send() {
    const { modelId, message } = this.draft();
    if (this.running() || !message.trim() || !modelId.trim()) {
      this.failed.set(true);
      return;
    }
    this.running.set(true);
    this.failed.set(false);
    this.text.set('');
    this.active = this.service
      .test(this.account().id, { modelId: modelId.trim(), message })
      .pipe(
        takeUntilDestroyed(this.owner),
        finalize(() => this.running.set(false)),
      )
      .subscribe({
        next: (event) =>
          this.text.update(
            (current) => current + (event.reasoningContent ?? '') + (event.content ?? ''),
          ),
        error: () => this.failed.set(true),
      });
  }
}
