import {
  viewChild,
  ElementRef,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  model,
  output,
  signal,
} from '@angular/core';
import { form, maxLength } from '@angular/forms/signals';
import { TranslocoDirective } from '@jsverse/transloco';
import { provideIcons } from '@ng-icons/core';
import { lucideShieldCheck } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCheckboxImports } from '@spartan-ng/helm/checkbox';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { firstValueFrom, Observable } from 'rxjs';

import { DialogClose } from '../../../../../../core/components/dialog-close/dialog-close';
import { injectFormSubmission } from '../../../../../../core/validation/form-submission';
import { ListEmpty } from '../../../../../../shared/components/list-empty/list-empty';
import { ListLoading } from '../../../../../../shared/components/list-loading/list-loading';
import { DialogFocus } from '../../../../../../shared/directives/dialog-focus';
import { ImeGuard } from '../../../../../../shared/directives/ime-guard';
import { KeepOpenOnHistory } from '../../../../../../shared/directives/keep-open-on-history';
import { RoleBriefDto } from '../../../../dtos/role.dto';

/** 一次最多追加的角色数，与后端 `BatchAssignUserRolesInputDto` 的上限一致。 */
const MAX_ROLES = 20;

/**
 * 给选中的一批用户追加角色：只负责选角色，提交由用户页发起（逐条结果在那里汇总）。只追加不覆盖，
 * 用户已有的角色保持不变。
 */
@Component({
  selector: 'app-batch-roles-dialog',
  // prettier-ignore
  imports: [
    DialogFocus,
    ImeGuard,
    KeepOpenOnHistory,
    DialogClose,
    HlmButton,
    HlmSpinner,
    ListEmpty,
    ListLoading,
    ...HlmDialogImports,
    ...HlmFieldImports,
    ...HlmCheckboxImports,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideShieldCheck })],
  templateUrl: './batch-roles-dialog.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BatchRolesDialog {
  private readonly selectionRoot = viewChild.required<ElementRef<HTMLElement>>('selectionRoot');
  readonly open = model(false);
  readonly userCount = input(0);
  readonly rolesLoading = input(false);
  readonly rolesError = input<string | null>(null);
  readonly reloadRoles = output<void>();
  readonly availableRoles = input<RoleBriefDto[]>([]);
  readonly saveAction = input.required<(ids: string[]) => Observable<unknown>>();
  private readonly submitModel = signal({ roleIds: [] as string[] });
  protected readonly maxRoles = MAX_ROLES;
  readonly selectionForm = form(this.submitModel, (path) => maxLength(path.roleIds, MAX_ROLES));
  readonly selectionInvalid = computed(() => this.selectionForm.roleIds().invalid());
  readonly saving = computed(() => this.selectionForm().submitting());
  private readonly submitForm = injectFormSubmission();
  async onSave(): Promise<void> {
    if (this.rolesLoading() || this.rolesError()) return;
    if (!this.selectedIds().length) return;
    await this.submitForm(this.selectionForm, this.selectionRoot().nativeElement, async () => {
      // 完成而不发值表示本人取消了确认身份：对话框保持打开
      await firstValueFrom(this.saveAction()(this.selectedIds()), { defaultValue: undefined });
    });
  }

  readonly selectedIds = computed(() => this.submitModel().roleIds);

  constructor() {
    // 每次打开都从空白开始：上一批选过的角色不该悄悄带到下一批
    effect(() => {
      if (this.open()) {
        this.selectionForm().reset({ roleIds: [] });
      }
    });
  }

  isSelected(roleId: string): boolean {
    return this.selectedIds().includes(roleId);
  }

  toggle(roleId: string): void {
    const next = new Set(this.selectedIds());
    if (next.has(roleId)) {
      next.delete(roleId);
    } else {
      next.add(roleId);
    }
    this.submitModel.set({ roleIds: [...next] });
  }
}
