import {
  viewChild,
  ElementRef,
  computed,
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  model,
  output,
  signal,
} from '@angular/core';
import { form } from '@angular/forms/signals';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { provideIcons } from '@ng-icons/core';
import { lucideShieldCheck } from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCheckboxImports } from '@spartan-ng/helm/checkbox';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { firstValueFrom, map, Observable } from 'rxjs';

import { DialogClose } from '../../../../../../core/components/dialog-close/dialog-close';
import { injectFormSubmission } from '../../../../../../core/validation/form-submission';
import { ListEmpty } from '../../../../../../shared/components/list-empty/list-empty';
import { ListLoading } from '../../../../../../shared/components/list-loading/list-loading';
import { DialogFocus } from '../../../../../../shared/directives/dialog-focus';
import { ImeGuard } from '../../../../../../shared/directives/ime-guard';
import { KeepOpenOnHistory } from '../../../../../../shared/directives/keep-open-on-history';
import { RoleBriefDto } from '../../../../dtos/role.dto';
import { UserManagementOutputDto } from '../../../../dtos/user-management.dto';
import { UserManagementService } from '../../../../services/user-management-service';

/** 写入的包装：收到发出写入的函数，返回包装后的写入；完成而不发值表示本人取消。 */
type WriteGuard = (send: () => Observable<unknown>) => Observable<unknown>;

/** 用户角色分配对话框：与资料编辑分离，只调用 `PUT /api/v1/users/{id}/roles`（要求 `App.Users.ManageRoles`）。 */
@Component({
  selector: 'app-user-roles-dialog',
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
    ...HlmCheckboxImports,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideShieldCheck })],
  templateUrl: './user-roles-dialog.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UserRolesDialog {
  private readonly selectionFormRoot =
    viewChild.required<ElementRef<HTMLElement>>('selectionFormRoot');
  readonly open = model(false);
  readonly user = input<UserManagementOutputDto | null>(null);
  readonly rolesLoading = input(false);
  readonly rolesError = input<string | null>(null);
  readonly reloadRoles = output<void>();
  readonly availableRoles = input<RoleBriefDto[]>([]);
  readonly saved = output<void>();
  /**
   * 写入的包装（页面经它确认身份）：完成而不发值表示本人取消，对话框保持打开、不提示。默认原样发出。
   */
  readonly guard = input<WriteGuard>((send) => send());

  private readonly userService = inject(UserManagementService);
  private readonly transloco = inject(TranslocoService);

  private readonly submitForm = injectFormSubmission();
  private readonly submitModel = signal({});
  readonly selectionForm = form(this.submitModel);
  readonly saving = computed(() => this.selectionForm().submitting());
  readonly selectionDirty = computed(
    () =>
      [...this.selected()].sort().join(',') !==
      (this.user()?.roles ?? [])
        .map((role) => role.id)
        .sort()
        .join(','),
  );
  private readonly selected = signal<ReadonlySet<string>>(new Set<string>());

  constructor() {
    effect(() => {
      const user = this.user();
      if (!this.open() || !user) {
        return;
      }

      this.selected.set(new Set((user.roles ?? []).map((role) => role.id)));
    });
  }

  isSelected(roleId: string): boolean {
    return this.selected().has(roleId);
  }

  toggle(roleId: string): void {
    const next = new Set(this.selected());
    if (next.has(roleId)) {
      next.delete(roleId);
    } else {
      next.add(roleId);
    }
    this.selected.set(next);
  }

  async onSave(): Promise<void> {
    if (this.rolesLoading() || this.rolesError()) return;
    const user = this.user();
    if (!user) {
      return;
    }

    await this.submitForm(this.selectionForm, this.selectionFormRoot().nativeElement, async () => {
      const roleIds = [...this.selected()];
      const sent = await firstValueFrom(
        this.guard()(() => this.userService.replaceUserRoles(user.id, { roleIds })).pipe(
          map(() => true),
        ),
        { defaultValue: false },
      );
      if (!sent) {
        return;
      }

      toast.success(this.transloco.translate('users.rolesDialog.saved'));
      this.saved.emit();
    });
  }
}
