import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  input,
  output,
  signal,
  viewChild,
  OnInit,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { form, FormField, required, maxLength, validate } from '@angular/forms/signals';
import { TranslocoDirective } from '@jsverse/transloco';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSelectImports } from '@spartan-ng/helm/select';
import { firstValueFrom, map, catchError, of } from 'rxjs';

import { DialogClose } from '../../../../../../core/components/dialog-close/dialog-close';
import { injectPreviewLabels, PREVIEW_ACCOUNT } from '../../../../../../core/mock/preview-account';
import { AccountPreferencesService } from '../../../../../../core/services/account-preferences-service';
import {
  ProviderGroupService,
  SubscriptionService,
} from '../../../../../../core/services/relay-service';
import { injectFormSubmission } from '../../../../../../core/validation/form-submission';
import { DateTimeField } from '../../../../../../shared/components/date-time-field/date-time-field';
import { ImeGuard } from '../../../../../../shared/directives/ime-guard';
import { KeepOpenOnHistory } from '../../../../../../shared/directives/keep-open-on-history';
import { ApiKeyOutputDto } from '../../../../../../shared/dtos/subscription.dto';
@Component({
  selector: 'app-subscriptions-editor',
  imports: [
    DialogClose,
    FormField,
    TranslocoDirective,
    HlmButton,
    DateTimeField,
    ...HlmDialogImports,
    ...HlmFieldImports,
    HlmInput,
    ...HlmSelectImports,
    ImeGuard,
    KeepOpenOnHistory,
  ],
  templateUrl: './subscriptions-editor.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SubscriptionEditor implements OnInit {
  readonly item = input.required<ApiKeyOutputDto | null>();
  readonly closed = output<void>();
  readonly saved = output<void>();
  private readonly submitForm = injectFormSubmission();
  private readonly root = viewChild.required<ElementRef<HTMLElement>>('root');
  private readonly service = inject(SubscriptionService);
  protected readonly preview = injectPreviewLabels();
  protected readonly demo = !!inject(PREVIEW_ACCOUNT, { optional: true });
  protected readonly preferences = inject(AccountPreferencesService);
  protected readonly groups = toSignal(
    inject(ProviderGroupService)
      .visible()
      .pipe(
        map((rows) => rows.filter((row) => row.id)),
        catchError(() => of([])),
      ),
    { initialValue: [] },
  );
  protected labelOf(id: string) {
    return (
      this.groups().find((g) => g.id === id)?.name ??
      this.item()?.bindings.find((b) => b.providerGroupId === id)?.providerGroupName ??
      id
    );
  }
  protected readonly draft = signal({
    name: '',
    description: '',
    secret: '',
    expiresAt: null as string | null,
    groups: [] as string[],
  });
  protected readonly fields = form(this.draft, (p) => {
    required(p.name);
    maxLength(p.name, 128);
    validate(p.groups, ({ value }) => (value().length ? null : { kind: 'required' }));
  });
  ngOnInit() {
    const row = this.item();
    if (row)
      this.draft.set({
        name: row.name,
        description: row.description ?? '',
        secret: '',
        expiresAt: row.expiresAt ?? null,
        groups: [...row.bindings]
          .sort((a, b) => a.priority - b.priority)
          .map((b) => b.providerGroupId),
      });
    this.fields().reset();
  }

  protected async save() {
    this.draft.update((d) => ({ ...d, name: d.name.trim() }));
    await this.submitForm(this.fields, this.root().nativeElement, async () => {
      const row = this.item();
      const { name, description, groups, expiresAt, secret } = this.draft();
      const bindings = groups.map((providerGroupId, index) => ({
        providerGroupId,
        priority: index + 1,
      }));
      const input = { name, description, expiresAt: expiresAt ?? undefined, bindings };
      await firstValueFrom(
        row
          ? this.service.update(row.id, input)
          : this.service.create({ ...input, ...(secret ? { customSecret: secret } : {}) }),
      );
      this.saved.emit();
      this.closed.emit();
    });
  }
}
