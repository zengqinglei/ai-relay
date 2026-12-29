import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  input,
  model,
  signal,
  viewChild,
} from '@angular/core';
import { disabled, form, FormField, required, validate } from '@angular/forms/signals';
import { TranslocoDirective } from '@jsverse/transloco';
import { BrnDialogState } from '@spartan-ng/brain/dialog';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCheckboxImports } from '@spartan-ng/helm/checkbox';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSeparator } from '@spartan-ng/helm/separator';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { HlmSwitch } from '@spartan-ng/helm/switch';
import { HlmTextarea } from '@spartan-ng/helm/textarea';
import { firstValueFrom, Observable } from 'rxjs';

import { DialogClose } from '../../../../../../core/components/dialog-close/dialog-close';
import { injectFormSubmission } from '../../../../../../core/validation/form-submission';
import { StatusBadge } from '../../../../../../shared/components/status-badge/status-badge';
import { DialogFocus } from '../../../../../../shared/directives/dialog-focus';
import { ImeGuard } from '../../../../../../shared/directives/ime-guard';
import { KeepOpenOnHistory } from '../../../../../../shared/directives/keep-open-on-history';
import {
  CreateServiceClientInputDto,
  ServiceApiOutputDto,
  ServiceClientKind,
  ServiceClientOutputDto,
  UpdateServiceClientInputDto,
} from '../../../../dtos/open-application.dto';

interface ServiceClientFormModel {
  clientId: string;
  displayName: string;
  partnerName: string;
  partnerContact: string;
  partnerNote: string;
  scopes: string[];
  clientCredentials: boolean;
  tokenExchange: boolean;
  exchangeTargets: string[];
}

/** 与后端同一格式；`-service` 后缀留给内部服务。 */
const CLIENT_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,99}$/;
const RESERVED_SUFFIX = '-service';

/**
 * 机器客户端的新建与编辑：按「可调用的服务 API」授权，不暴露原始权限串。外部合作方只能勾对外开放的 API，
 * 没有令牌交换区；勾选交换目标时自动勾上对应的 API（交换目标必须也是可调用的 API）。
 * 已停用的 API 只在已授予时出现，可以取消、不能再勾回。
 */
@Component({
  selector: 'app-service-client-edit-dialog',
  imports: [
    StatusBadge,
    DialogFocus,
    ImeGuard,
    KeepOpenOnHistory,
    DialogClose,
    FormField,
    HlmButton,
    HlmInput,
    HlmSeparator,
    HlmSpinner,
    HlmSwitch,
    HlmTextarea,
    ...HlmCheckboxImports,
    ...HlmDialogImports,
    ...HlmFieldImports,
    TranslocoDirective,
  ],
  templateUrl: './service-client-edit-dialog.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ServiceClientEditDialog {
  private readonly formRoot = viewChild.required<ElementRef<HTMLElement>>('formRoot');
  private readonly submitForm = injectFormSubmission();

  readonly visible = model(false);
  /** 编辑的客户端；为空时新建 `kind` 类别的客户端。 */
  readonly client = input<ServiceClientOutputDto | null>(null);
  readonly kind = input<ServiceClientKind>('internal');
  readonly apis = input<ServiceApiOutputDto[]>([]);
  readonly saveAction =
    input.required<
      (dto: CreateServiceClientInputDto | UpdateServiceClientInputDto) => Observable<unknown>
    >();

  readonly isEditMode = computed(() => this.client() !== null);
  readonly isPartner = computed(() => (this.client()?.kind ?? this.kind()) === 'partner');
  readonly saving = computed(() => this.clientForm().submitting());

  protected readonly formModel = signal<ServiceClientFormModel>(this.emptyModel());

  readonly clientForm = form(this.formModel, (path) => {
    required(path.clientId, { when: () => !this.isEditMode() });
    disabled(path.clientId, { when: () => this.isEditMode() });
    validate(path.clientId, (ctx) => {
      const value = ctx.value();
      if (this.isEditMode() || !value) return null;
      if (!CLIENT_ID_PATTERN.test(value)) return { kind: 'clientIdPattern' };
      return this.isPartner() && value.endsWith(RESERVED_SUFFIX)
        ? { kind: 'clientIdReserved' }
        : null;
    });
  });

  /** 打开时的已授予项：停用的 API 只有原本授予过才列出，保存时原样带回。 */
  private readonly granted = computed(() => {
    const client = this.client();
    return {
      scopes: new Set(client?.scopes ?? []),
      targets: new Set(client?.exchangeTargets ?? []),
    };
  });

  /** 可调用 API 的选项：合作方只看到对外开放的 API。 */
  readonly scopeOptions = computed(() =>
    this.apis().filter(
      (api) =>
        this.granted().scopes.has(api.name) ||
        (!api.disabled && (!this.isPartner() || api.external)),
    ),
  );

  readonly targetOptions = computed(() =>
    this.apis().filter(
      (api) =>
        this.granted().targets.has(api.name) ||
        (!api.disabled && api.exchangeTarget && !this.isPartner()),
    ),
  );

  constructor() {
    // 依赖 visible：每次打开都按当前客户端重填，新建不残留上次输入
    effect(() => {
      const client = this.client();
      if (!this.visible()) return;
      this.clientForm().reset();
      this.formModel.set(
        client
          ? {
              clientId: client.clientId,
              displayName: client.displayName ?? '',
              partnerName: client.partnerName ?? '',
              partnerContact: client.partnerContact ?? '',
              partnerNote: client.partnerNote ?? '',
              scopes: [...client.scopes],
              clientCredentials: client.clientCredentials,
              tokenExchange: client.tokenExchange,
              exchangeTargets: [...client.exchangeTargets],
            }
          : this.emptyModel(),
      );
    });
  }

  /** 停用的 API 可以取消勾选，但取消后不能再勾回（服务端拒绝新增停用项）。 */
  protected lockedOff(api: ServiceApiOutputDto, selected: readonly string[]): boolean {
    return api.disabled && !selected.includes(api.name);
  }

  toggleScope(name: string, checked: boolean): void {
    this.clientForm().markAsDirty();
    this.formModel.update((model) => ({
      ...model,
      scopes: checked
        ? [...model.scopes.filter((scope) => scope !== name), name]
        : model.scopes.filter((scope) => scope !== name),
      // 交换目标必须也是可调用的 API：取消 API 时一并取消目标
      exchangeTargets: checked
        ? model.exchangeTargets
        : model.exchangeTargets.filter((target) => target !== name),
    }));
  }

  toggleTarget(name: string, checked: boolean): void {
    this.clientForm().markAsDirty();
    this.formModel.update((model) => ({
      ...model,
      exchangeTargets: checked
        ? [...model.exchangeTargets.filter((target) => target !== name), name]
        : model.exchangeTargets.filter((target) => target !== name),
      scopes: checked && !model.scopes.includes(name) ? [...model.scopes, name] : model.scopes,
    }));
  }

  // hlm-switch 为 CVA（checked 非 ModelSignal），Signal Forms 的 [formField] 不适配；直接回写模型。
  setClientCredentials(checked: boolean): void {
    this.clientForm().markAsDirty();
    this.formModel.update((model) => ({ ...model, clientCredentials: checked }));
  }

  /** 关闭交换时目标一并清空（服务端同时移除交换授权与全部受众权限）。 */
  setTokenExchange(checked: boolean): void {
    this.clientForm().markAsDirty();
    this.formModel.update((model) => ({
      ...model,
      tokenExchange: checked,
      exchangeTargets: checked ? model.exchangeTargets : [],
    }));
  }

  onDialogStateChange(state: BrnDialogState): void {
    this.visible.set(state === 'open');
  }

  async save(): Promise<void> {
    this.formModel.update((value) => ({ ...value, clientId: value.clientId.trim() }));
    await this.submitForm(this.clientForm, this.formRoot().nativeElement, async () => {
      const model = this.formModel();
      const partner = this.isPartner();
      const tokenExchange = !partner && model.tokenExchange;
      const update: UpdateServiceClientInputDto = {
        displayName: model.displayName.trim() || null,
        scopes: model.scopes,
        clientCredentials: model.clientCredentials,
        tokenExchange,
        exchangeTargets: tokenExchange ? model.exchangeTargets : [],
        partnerName: (partner && model.partnerName.trim()) || null,
        partnerContact: (partner && model.partnerContact.trim()) || null,
        partnerNote: (partner && model.partnerNote.trim()) || null,
      };
      const dto: CreateServiceClientInputDto | UpdateServiceClientInputDto = this.isEditMode()
        ? update
        : { ...update, clientId: model.clientId, kind: partner ? 'partner' : 'internal' };
      await firstValueFrom(this.saveAction()(dto), { defaultValue: undefined });
    });
  }

  private emptyModel(): ServiceClientFormModel {
    return {
      clientId: '',
      displayName: '',
      partnerName: '',
      partnerContact: '',
      partnerNote: '',
      scopes: [],
      clientCredentials: true,
      tokenExchange: false,
      exchangeTargets: [],
    };
  }
}
