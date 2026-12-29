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
import { form, FormField, required, maxLength, min } from '@angular/forms/signals';
import { TranslocoDirective } from '@jsverse/transloco';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCheckboxImports } from '@spartan-ng/helm/checkbox';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSelectImports } from '@spartan-ng/helm/select';
import { firstValueFrom, map, catchError, of } from 'rxjs';

import { DialogClose } from '../../../../../../core/components/dialog-close/dialog-close';
import { ProviderGroupService } from '../../../../../../core/services/relay-service';
import { injectFormSubmission } from '../../../../../../core/validation/form-submission';
import { ImeGuard } from '../../../../../../shared/directives/ime-guard';
import { KeepOpenOnHistory } from '../../../../../../shared/directives/keep-open-on-history';
import { ProviderGroupOutputDto } from '../../../../../../shared/dtos/provider-group.dto';
import { UserManagementService } from '../../../../services/user-management-service';
@Component({
  selector: 'app-groups-editor',
  imports: [
    DialogClose,
    FormField,
    TranslocoDirective,
    HlmButton,
    ...HlmCheckboxImports,
    ...HlmDialogImports,
    ...HlmFieldImports,
    HlmInput,
    ...HlmSelectImports,
    ImeGuard,
    KeepOpenOnHistory,
  ],
  templateUrl: './groups-editor.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GroupEditor implements OnInit {
  readonly item = input.required<ProviderGroupOutputDto | null>();
  readonly closed = output<void>();
  readonly saved = output<void>();
  private readonly submitForm = injectFormSubmission();
  private readonly root = viewChild.required<ElementRef<HTMLElement>>('root');
  private readonly service = inject(ProviderGroupService);
  protected readonly users = toSignal(
    inject(UserManagementService)
      .getUsers({ offset: 0, limit: 100 })
      .pipe(
        map((p) => p.items),
        catchError(() => of([])),
      ),
    { initialValue: [] },
  );
  protected labelOf(id: string) {
    return this.users().find((u) => u.id === id)?.username ?? id;
  }
  protected readonly draft = signal({
    name: '',
    description: '',
    assignedUserIds: [] as string[],
    sticky: true,
    hours: 12,
    multiplier: 1,
  });
  protected readonly fields = form(this.draft, (p) => {
    required(p.name);
    maxLength(p.name, 128);
    min(p.hours, 1);
    min(p.multiplier, 0);
  });
  ngOnInit() {
    const row = this.item();
    if (row)
      this.draft.set({
        name: row.name,
        description: row.description ?? '',
        assignedUserIds: row.assignedUserIds ?? [],
        sticky: row.enableStickySession,
        hours: row.stickySessionExpirationHours,
        multiplier: row.rateMultiplier,
      });
    this.fields().reset();
  }

  protected async save() {
    this.draft.update((d) => ({ ...d, name: d.name.trim() }));
    await this.submitForm(this.fields, this.root().nativeElement, async () => {
      const row = this.item();
      const { name, description, assignedUserIds, sticky, hours, multiplier } = this.draft();
      const input = {
        name,
        description,
        assignedUserIds,
        enableStickySession: sticky,
        stickySessionExpirationHours: hours,
        rateMultiplier: multiplier,
      };
      await firstValueFrom(row ? this.service.update(row.id, input) : this.service.create(input));
      this.saved.emit();
      this.closed.emit();
    });
  }
}
