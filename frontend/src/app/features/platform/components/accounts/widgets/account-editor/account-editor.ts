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
import { form, FormField, required, maxLength, min, validate } from '@angular/forms/signals';
import { translateObjectSignal, TranslocoDirective } from '@jsverse/transloco';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCheckboxImports } from '@spartan-ng/helm/checkbox';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSelectImports } from '@spartan-ng/helm/select';
import { firstValueFrom } from 'rxjs';

import { DialogClose } from '../../../../../../core/components/dialog-close/dialog-close';
import { PREVIEW_ACCOUNT } from '../../../../../../core/mock/preview-account';
import { injectFormSubmission } from '../../../../../../core/validation/form-submission';
import { ImeGuard } from '../../../../../../shared/directives/ime-guard';
import { KeepOpenOnHistory } from '../../../../../../shared/directives/keep-open-on-history';
import {
  AccountTokenOutputDto,
  authMethods,
  providers,
  Provider,
  AuthMethod,
  RateLimitScope,
} from '../../../../dtos/account-token.dto';
import { AccountTokenService } from '../../../../services/account-token-service';

@Component({
  selector: 'app-account-editor',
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
  templateUrl: './account-editor.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AccountEditor implements OnInit {
  readonly account = input.required<AccountTokenOutputDto | null>();
  readonly closed = output<void>();
  readonly saved = output<void>();
  private readonly service = inject(AccountTokenService);
  private readonly submitForm = injectFormSubmission();
  private readonly root = viewChild.required<ElementRef<HTMLElement>>('root');
  protected readonly demo = !!inject(PREVIEW_ACCOUNT, { optional: true });
  private readonly enumNames = translateObjectSignal('relay.labels');
  protected readonly display = (value: string) => this.enumNames()[value] ?? '';
  protected readonly providers = providers;
  protected readonly methods = authMethods;
  protected readonly draft = signal({
    name: '',
    baseUrl: '',
    description: '',
    project: '',
    credential: '',
    provider: 'OpenAI' as Provider,
    authMethod: 'ApiKey' as AuthMethod,
    priority: 1,
    weight: 10,
    maxConcurrency: 8,
    models: '',
    mapping: '',
    rateLimitScope: 'Account' as RateLimitScope,
    isCheckStreamHealth: true,
    allowOfficialClientMimic: false,
  });
  protected readonly fields = form(this.draft, (p) => {
    required(p.name);
    maxLength(p.name, 128);
    min(p.priority, 0);
    min(p.weight, 1);
    min(p.maxConcurrency, 0);
    validate(p.mapping, ({ value }) =>
      value().trim() &&
      !value()
        .split(',')
        .every(
          (entry) => entry.split('=').length === 2 && entry.split('=').every((part) => part.trim()),
        )
        ? { kind: 'modelMapping' }
        : null,
    );
  });
  ngOnInit() {
    const row = this.account();
    if (!row) return;
    this.draft.set({
      project: row.extraProperties?.['project_id'] ?? '',
      name: row.name,
      provider: row.provider,
      authMethod: row.authMethod,
      credential: '',
      baseUrl: row.baseUrl ?? '',
      description: row.description ?? '',
      priority: row.priority,
      weight: row.weight,
      maxConcurrency: row.maxConcurrency,
      models: row.modelWhites?.join(', ') ?? '',
      mapping: Object.entries(row.modelMapping ?? {})
        .map(([key, value]) => `${key}=${value}`)
        .join(', '),
      rateLimitScope: row.rateLimitScope,
      isCheckStreamHealth: row.isCheckStreamHealth,
      allowOfficialClientMimic: row.allowOfficialClientMimic,
    });
    this.fields().reset();
  }
  protected async save() {
    this.draft.update((d) => ({ ...d, name: d.name.trim() }));
    await this.submitForm(this.fields, this.root().nativeElement, async () => {
      const row = this.account();
      const { provider, authMethod, models, mapping, project, credential, ...settings } =
        this.draft();
      const extraProperties = { ...row?.extraProperties };
      if (project.trim()) extraProperties['project_id'] = project.trim();
      else delete extraProperties['project_id'];
      const input = {
        extraProperties,
        ...settings,
        providerGroupIds: row?.providerGroupIds ?? [],
        modelWhites: models
          .split(',')
          .map((m) => m.trim())
          .filter(Boolean),
        modelMapping: Object.fromEntries(
          mapping
            .split(',')
            .filter((m) => m.trim())
            .map((m) => m.split('=').map((v) => v.trim())),
        ),
        ...(!this.demo && credential ? { credential } : {}),
      };
      await firstValueFrom(
        row
          ? this.service.update(row.id, input)
          : this.service.create({ ...input, provider, authMethod }),
      );
      this.saved.emit();
      this.closed.emit();
    });
  }
}
