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
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSelectImports } from '@spartan-ng/helm/select';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { HlmSwitch } from '@spartan-ng/helm/switch';
import { firstValueFrom, Observable } from 'rxjs';

import { DialogClose } from '../../../../../../core/components/dialog-close/dialog-close';
import { injectFormSubmission } from '../../../../../../core/validation/form-submission';
import { DialogFocus } from '../../../../../../shared/directives/dialog-focus';
import { ImeGuard } from '../../../../../../shared/directives/ime-guard';
import { KeepOpenOnHistory } from '../../../../../../shared/directives/keep-open-on-history';
import {
  CreateServiceApiInputDto,
  ServiceApiOutputDto,
  ServiceClientOutputDto,
  UpdateServiceApiInputDto,
} from '../../../../dtos/open-application.dto';

interface ServiceApiFormModel {
  name: string;
  audience: string;
  displayName: string;
  ownerClientId: string;
  exchangeTarget: boolean;
  external: boolean;
  disabled: boolean;
}

type SwitchField = 'exchangeTarget' | 'external' | 'disabled';

/**
 * 服务 API 的新建与编辑：名称与受众只在新建时填写；所属客户端从内部服务里选；停用只在编辑时出现。
 * 格式与唯一性由服务端判定，这里只校验必填与名称不含斜杠。
 */
@Component({
  selector: 'app-service-api-edit-dialog',
  imports: [
    DialogFocus,
    ImeGuard,
    KeepOpenOnHistory,
    DialogClose,
    FormField,
    HlmButton,
    HlmInput,
    HlmSpinner,
    HlmSwitch,
    ...HlmDialogImports,
    ...HlmFieldImports,
    ...HlmSelectImports,
    TranslocoDirective,
  ],
  templateUrl: './service-api-edit-dialog.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ServiceApiEditDialog {
  private readonly formRoot = viewChild.required<ElementRef<HTMLElement>>('formRoot');
  private readonly submitForm = injectFormSubmission();

  readonly visible = model(false);
  /** 编辑的 API；为空时新建。 */
  readonly api = input<ServiceApiOutputDto | null>(null);
  readonly clients = input<ServiceClientOutputDto[]>([]);
  readonly saveAction =
    input.required<
      (dto: CreateServiceApiInputDto | UpdateServiceApiInputDto) => Observable<unknown>
    >();

  readonly isEditMode = computed(() => this.api() !== null);
  readonly saving = computed(() => this.apiForm().submitting());

  protected readonly formModel = signal<ServiceApiFormModel>(this.emptyModel());

  readonly apiForm = form(this.formModel, (path) => {
    required(path.name, { when: () => !this.isEditMode() });
    required(path.audience, { when: () => !this.isEditMode() });
    disabled(path.name, { when: () => this.isEditMode() });
    disabled(path.audience, { when: () => this.isEditMode() });
    required(path.ownerClientId);
    // 名称是更新接口的路由段，不能含斜杠；其余格式由服务端判定
    validate(path.name, (ctx) =>
      !this.isEditMode() && ctx.value().includes('/') ? { kind: 'slashNotAllowed' } : null,
    );
  });

  /** 所属客户端只能是内部服务；存量数据的所属客户端不在其中时仍列出，免得编辑时被悄悄换掉。 */
  readonly ownerOptions = computed(() => {
    const owners = this.clients()
      .filter((client) => client.kind === 'internal')
      .map((client) => client.clientId);
    const current = this.api()?.ownerClientId;
    return current && !owners.includes(current) ? [current, ...owners] : owners;
  });

  constructor() {
    effect(() => {
      const api = this.api();
      if (!this.visible()) return;
      this.apiForm().reset();
      this.formModel.set(
        api
          ? {
              name: api.name,
              audience: api.audience,
              displayName: api.displayName ?? '',
              ownerClientId: api.ownerClientId,
              exchangeTarget: api.exchangeTarget,
              external: api.external,
              disabled: api.disabled,
            }
          : this.emptyModel(),
      );
    });
  }

  // hlm-switch 为 CVA（checked 非 ModelSignal），Signal Forms 的 [formField] 不适配；直接回写模型。
  setSwitch(field: SwitchField, checked: boolean): void {
    this.apiForm().markAsDirty();
    this.formModel.update((model) => ({ ...model, [field]: checked }));
  }

  onDialogStateChange(state: BrnDialogState): void {
    this.visible.set(state === 'open');
  }

  async save(): Promise<void> {
    this.formModel.update((value) => ({
      ...value,
      name: value.name.trim(),
      audience: value.audience.trim(),
    }));
    await this.submitForm(this.apiForm, this.formRoot().nativeElement, async () => {
      const model = this.formModel();
      const common = {
        displayName: model.displayName.trim() || null,
        ownerClientId: model.ownerClientId,
        exchangeTarget: model.exchangeTarget,
        external: model.external,
      };
      const dto: CreateServiceApiInputDto | UpdateServiceApiInputDto = this.isEditMode()
        ? { ...common, disabled: model.disabled }
        : { ...common, name: model.name, audience: model.audience };
      await firstValueFrom(this.saveAction()(dto), { defaultValue: undefined });
    });
  }

  private emptyModel(): ServiceApiFormModel {
    return {
      name: '',
      audience: '',
      displayName: '',
      ownerClientId: '',
      exchangeTarget: false,
      external: false,
      disabled: false,
    };
  }
}
