import {
  DestroyRef,
  computed,
  effect,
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
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { form, FormField, required, maxLength, min, validate } from '@angular/forms/signals';
import { translateSignal, translateObjectSignal, TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideArrowUp, lucideArrowDown, lucideTrash2 } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCheckboxImports } from '@spartan-ng/helm/checkbox';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSelectImports } from '@spartan-ng/helm/select';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';
import { Subscription, timer, startWith, catchError, of, switchMap, firstValueFrom } from 'rxjs';

import { DialogClose } from '../../../../../../core/components/dialog-close/dialog-close';
import { injectPreviewLabels, PREVIEW_ACCOUNT } from '../../../../../../core/mock/preview-account';
import { ProviderGroupService } from '../../../../../../core/services/relay-service';
import { injectFormSubmission } from '../../../../../../core/validation/form-submission';
import { ModelPicker } from '../../../../../../shared/components/model-picker/model-picker';
import { ImeGuard } from '../../../../../../shared/directives/ime-guard';
import { KeepOpenOnHistory } from '../../../../../../shared/directives/keep-open-on-history';
import {
  AccountTokenOutputDto,
  authMethods,
  providers,
  Provider,
  AuthMethod,
  RateLimitScope,
} from '../../../../../../shared/dtos/account-token.dto';
import { AccountTokenService } from '../../../../services/account-token-service';

@Component({
  selector: 'app-account-editor',
  providers: [provideIcons({ lucideArrowUp, lucideArrowDown, lucideTrash2 })],
  imports: [
    NgIcon,
    ModelPicker,
    HlmSkeleton,
    DialogClose,
    FormField,
    TranslocoDirective,
    HlmButton,
    ...HlmTooltipImports,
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
  protected readonly preview = injectPreviewLabels();
  protected readonly demo = !!inject(PREVIEW_ACCOUNT, { optional: true });
  private readonly enumNames = translateObjectSignal('relay.labels');
  protected readonly display = (value: string) => this.enumNames()[value] ?? '';
  protected readonly providers = providers;
  protected readonly methods = computed(() =>
    this.draft().provider === 'Antigravity'
      ? ['OAuth']
      : this.draft().provider === 'OpenAICompatible'
        ? ['ApiKey']
        : authMethods,
  );
  protected readonly draft = signal({
    name: '',
    baseUrl: '',
    description: '',
    project: '',
    credential: '',
    code: '',
    provider: 'OpenAI' as Provider,
    authMethod: 'ApiKey' as AuthMethod,
    priority: 1,
    weight: 10,
    maxConcurrency: 8,
    groupIds: [] as string[],
    models: [] as string[],
    custom: '',
    mapping: [] as { from: string; to: string }[],
    rateLimitScope: 'Account' as RateLimitScope,
    isCheckStreamHealth: true,
    allowOfficialClientMimic: false,
  });
  private readonly unknownGroup = translateSignal(
    'accounts.unavailableGroup',
    {},
    { scope: 'accounts' },
  );
  private readonly catalog = inject(ProviderGroupService);
  protected readonly reload = signal(0);
  protected readonly groupResult = toSignal(
    toObservable(this.reload).pipe(
      switchMap(() =>
        this.catalog.accountGroups().pipe(
          catchError(() => of(null)),
          startWith(undefined),
        ),
      ),
    ),
  );
  protected readonly groups = computed(() => this.groupResult() ?? []);
  protected readonly missing = computed(() => {
    const groups = this.groupResult();
    return (
      !!groups && !!this.account()?.providerGroupIds.some((id) => !groups.some((g) => g.id === id))
    );
  });
  protected readonly canBind = computed(() => !!this.groupResult() && !this.missing());
  protected groupName(id: string) {
    return this.groups().find((g) => g.id === id)?.name ?? this.unknownGroup();
  }
  private readonly provider = computed(() => this.draft().provider);
  private readonly method = computed(() => this.draft().authMethod);
  private readonly models = toSignal(
    toObservable(this.provider).pipe(
      switchMap((provider) =>
        this.service.models(provider, this.account()?.id).pipe(catchError(() => of([]))),
      ),
    ),
    { initialValue: [] },
  );
  protected readonly available = computed(() =>
    Array.from(new Set([...this.models().map((m) => m.value), ...this.draft().models])),
  );
  protected readonly authorization = signal<{
    provider: Provider;
    authUrl: string;
    sessionId: string;
  } | null>(null);
  protected readonly authorizing = signal(false);
  private readonly owner = inject(DestroyRef);
  private expiry?: Subscription;
  protected readonly expired = signal(false);
  protected readonly exchangeError = signal(false);
  private authorizationRevision = 0;
  protected clearAuthorization() {
    this.authorizationRevision++;
    this.expiry?.unsubscribe();
    this.expired.set(false);
    this.exchangeError.set(false);
    this.authorization.set(null);
    this.draft.update((d) => ({ ...d, code: '' }));
  }
  protected readonly authError = signal(false);
  constructor() {
    effect(() => {
      const group = this.groups().find((item) => item.isDefault);
      if (!this.account() && group)
        this.draft.update((d) => (d.groupIds.length ? d : { ...d, groupIds: [group.id] }));
    });
    effect(() => {
      const provider = this.provider();
      const authMethod = this.method();
      this.clearAuthorization();
      this.authError.set(false);
      if (this.account()) return;
      const allowed =
        provider === 'Antigravity'
          ? 'OAuth'
          : provider === 'OpenAICompatible'
            ? 'ApiKey'
            : authMethod;
      this.draft.update((d) => ({
        ...d,
        authMethod: allowed,
        credential: '',
        code: '',
        allowOfficialClientMimic: allowed === 'OAuth',
      }));
    });
  }
  protected readonly fields = form(this.draft, (p) => {
    required(p.name);
    maxLength(p.name, 128);
    min(p.priority, 0);
    min(p.weight, 1);
    min(p.maxConcurrency, 0);
    validate(p.baseUrl, ({ value }) =>
      this.provider() === 'OpenAICompatible' && !value().trim() ? { kind: 'required' } : null,
    );
    validate(p.groupIds, ({ value }) => (!value().length ? { kind: 'required' } : null));
    validate(p.credential, ({ value }) =>
      !this.demo && !this.account() && this.method() === 'ApiKey' && !value()
        ? { kind: 'required' }
        : null,
    );
    validate(p.code, ({ value }) =>
      this.method() === 'OAuth' &&
      (!this.account() || value().trim()) &&
      (!this.authorization() || (!this.demo && !extractCode(value())))
        ? { kind: 'required' }
        : null,
    );
    validate(p.mapping, ({ value }) => {
      const pairs = value();
      return pairs.some((row) => !row.from.trim() || !row.to.trim()) ||
        new Set(pairs.map((row) => row.from.trim())).size !== pairs.length
        ? { kind: 'modelMapping' }
        : null;
    });
  });
  ngOnInit() {
    const row = this.account();
    if (!row) return;
    this.draft.update((d) => ({
      ...d,
      project: row.extraProperties?.['project_id'] ?? '',
      name: row.name,
      provider: row.provider,
      authMethod: row.authMethod,
      baseUrl: row.baseUrl ?? '',
      description: row.description ?? '',
      priority: row.priority,
      weight: row.weight,
      maxConcurrency: row.maxConcurrency,
      models: row.modelWhites ?? [],
      mapping: Object.entries(row.modelMapping ?? {}).map(([from, to]) => ({ from, to })),
      groupIds: row.providerGroupIds,
      rateLimitScope: row.rateLimitScope,
      isCheckStreamHealth: row.isCheckStreamHealth,
      allowOfficialClientMimic: row.allowOfficialClientMimic,
    }));
    this.fields().reset();
  }
  protected addModel() {
    const model = this.draft().custom.trim();
    if (!model) return;
    this.draft.update((d) => ({
      ...d,
      models: Array.from(new Set([...d.models, model])),
      custom: '',
    }));
  }
  protected addMapping() {
    this.draft.update((d) => ({ ...d, mapping: [...d.mapping, { from: '', to: '' }] }));
  }
  protected moveMapping(index: number, direction: -1 | 1) {
    this.draft.update((d) => {
      const mapping = [...d.mapping];
      const target = index + direction;
      if (!mapping[index] || !mapping[target]) return d;
      [mapping[index], mapping[target]] = [mapping[target], mapping[index]];
      return { ...d, mapping };
    });
  }
  protected removeMapping(index: number) {
    this.draft.update((d) => ({ ...d, mapping: d.mapping.filter((_, i) => i !== index) }));
  }
  protected async authorize() {
    const provider = this.provider();
    this.authorizing.set(true);
    this.authError.set(false);
    this.clearAuthorization();
    const revision = this.authorizationRevision;
    try {
      const data = await firstValueFrom(this.service.authorize(provider, this.account()?.id));
      if (this.owner.destroyed || revision !== this.authorizationRevision) return;
      if (provider !== this.provider() || this.method() !== 'OAuth') return;
      if (!this.demo && (!data.sessionId || new URL(data.authUrl).protocol !== 'https:'))
        throw new Error();
      this.expiry = timer(30 * 60 * 1000)
        .pipe(takeUntilDestroyed(this.owner))
        .subscribe(() => {
          this.clearAuthorization();
          this.expired.set(true);
        });
      this.authorization.set({ ...data, provider });
    } catch {
      if (revision === this.authorizationRevision) this.authError.set(true);
    } finally {
      this.authorizing.set(false);
    }
  }
  protected close() {
    this.clearAuthorization();
    this.closed.emit();
  }
  protected async copyUrl(url: string) {
    await navigator.clipboard.writeText(url);
  }
  protected async save() {
    if (!this.canBind() || this.authorizing() || this.expired() || this.exchangeError()) return;
    this.draft.update((d) => ({ ...d, name: d.name.trim() }));
    await this.submitForm(this.fields, this.root().nativeElement, async () => {
      const row = this.account();
      const {
        provider,
        authMethod,
        models,
        mapping,
        project,
        credential,
        code,
        groupIds,
        custom,
        ...settings
      } = this.draft();
      const extraProperties = { ...row?.extraProperties };
      if (project.trim()) extraProperties['project_id'] = project.trim();
      else delete extraProperties['project_id'];
      const session = this.authorization();
      const authCode = extractCode(code);
      const input = {
        ...settings,
        extraProperties,
        providerGroupIds: groupIds,
        modelWhites: Array.from(new Set([...models, ...(custom.trim() ? [custom.trim()] : [])])),
        modelMapping: Object.fromEntries(mapping.map((m) => [m.from.trim(), m.to.trim()])),
        ...(!this.demo && authMethod === 'ApiKey' && credential ? { credential } : {}),
        ...(authMethod === 'OAuth' && session?.provider === provider && (this.demo || authCode)
          ? { ...(this.demo ? {} : { authCode }), sessionId: session.sessionId }
          : {}),
      };
      try {
        await firstValueFrom(
          row
            ? this.service.update(row.id, input)
            : this.service.create({ ...input, provider, authMethod }),
        );
      } catch (error) {
        if (session && authMethod === 'OAuth' && (this.demo || authCode)) {
          this.clearAuthorization();
          this.exchangeError.set(true);
          return;
        }
        throw error;
      }
      this.clearAuthorization();
      this.saved.emit();
      this.closed.emit();
    });
  }
}

function extractCode(raw: string): string {
  const value = raw.trim();
  if (/^https?:/i.test(value)) {
    try {
      return new URL(value).searchParams.get('code') ?? '';
    } catch {
      return '';
    }
  }
  return value.startsWith('code=') ? (new URLSearchParams(value).get('code') ?? '') : value;
}
