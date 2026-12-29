import {
  computed,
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
import { HlmTextarea } from '@spartan-ng/helm/textarea';
import { Subscription, switchMap, finalize, catchError, of } from 'rxjs';

import { ChatStreamFailure } from '../../../../../../core/services/chat-stream-service';
import { ModelPicker } from '../../../../../../shared/components/model-picker/model-picker';
import { AccountTokenOutputDto } from '../../../../../../shared/dtos/account-token.dto';
import { inlineImage } from '../../../../../../shared/utils/inline-image';
import { AccountTokenService } from '../../../../services/account-token-service';

@Component({
  selector: 'app-model-test',
  imports: [
    FormField,
    TranslocoDirective,
    HlmButton,
    ...HlmDialogImports,
    ...HlmFieldImports,
    ModelPicker,
    HlmTextarea,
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
  protected readonly available = computed(() =>
    Array.from(new Set(this.options().map((option) => option.value))),
  );
  protected readonly draft = signal({ modelId: '', message: '' });
  protected readonly fields = form(this.draft, (p) => {
    required(p.modelId);
    required(p.message);
  });
  protected readonly running = signal(false);
  protected readonly failed = signal(false);
  protected readonly failureDetail = signal('');
  protected readonly system = signal('');
  protected readonly reasoning = signal('');
  protected readonly images = signal<string[]>([]);
  protected key(event: KeyboardEvent) {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!this.running()) this.send();
    }
  }
  protected readonly text = signal('');
  protected stop() {
    this.active?.unsubscribe();
  }
  protected send() {
    this.failureDetail.set('');
    const { modelId, message } = this.draft();
    if (this.running() || !message.trim() || !modelId.trim()) {
      this.failed.set(true);
      return;
    }
    this.running.set(true);
    this.failed.set(false);
    this.text.set('');
    this.system.set('');
    this.reasoning.set('');
    this.images.set([]);
    this.active = this.service
      .test(this.account().id, { modelId: modelId.trim(), message })
      .pipe(
        takeUntilDestroyed(this.owner),
        finalize(() => this.running.set(false)),
      )
      .subscribe({
        next: (event) => {
          if (event.type === 'System')
            this.system.update((text) => `${text + (event.content ?? '')}\n`);
          else {
            this.text.update((text) => text + (event.content ?? ''));
            this.reasoning.update((text) => text + (event.reasoningContent ?? ''));
            if (event.inlineData)
              this.images.update((items) => [
                ...items,
                ...(event.inlineData ?? []).map(inlineImage).filter(Boolean),
              ]);
          }
        },
        error: (reason: unknown) => {
          if (reason instanceof ChatStreamFailure)
            this.failureDetail.set(reason.event.content ?? '');
          this.failed.set(true);
        },
      });
  }
}
