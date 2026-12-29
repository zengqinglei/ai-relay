// prettier-ignore
import {
  viewChild,
  ElementRef,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  signal,
} from '@angular/core';
// prettier-ignore
import {
  form,
  required,
  email as emailValidator,
  minLength,
  maxLength,
  pattern,
  disabled,
  FormField,
} from '@angular/forms/signals';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideEye, lucideEyeOff, lucideImagePlus } from '@ng-icons/lucide';
import { BrnDialogState } from '@spartan-ng/brain/dialog';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import {
  HlmInputGroup,
  HlmInputGroupInput,
  HlmInputGroupButton,
} from '@spartan-ng/helm/input-group';
import { HlmSelectImports } from '@spartan-ng/helm/select';
import { HlmSeparator } from '@spartan-ng/helm/separator';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { HlmSwitch } from '@spartan-ng/helm/switch';
import { firstValueFrom, Observable } from 'rxjs';

import { DialogClose } from '../../../../../../core/components/dialog-close/dialog-close';
import { injectFormSubmission } from '../../../../../../core/validation/form-submission';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '../../../../../../core/validation/password-rule';
import { DialogLoading } from '../../../../../../shared/components/dialog-loading/dialog-loading';
import { DialogFocus } from '../../../../../../shared/directives/dialog-focus';
import { ImeGuard } from '../../../../../../shared/directives/ime-guard';
import { KeepOpenOnHistory } from '../../../../../../shared/directives/keep-open-on-history';
import {
  AvatarImageRejected,
  isAvatarImageUrl,
  prepareAvatarImage,
} from '../../../../../../shared/utils/avatar-image';
import { RoleBriefDto } from '../../../../dtos/role.dto';
import {
  CreateUserInputDto,
  UpdateUserInputDto,
  UserManagementOutputDto,
} from '../../../../dtos/user-management.dto';

@Component({
  selector: 'app-user-edit-dialog',
  standalone: true,
  imports: [
    DialogFocus,
    ImeGuard,
    KeepOpenOnHistory,
    DialogClose,
    FormField,
    NgIcon,
    HlmButton,
    HlmSkeleton,
    HlmSpinner,
    HlmInput,
    HlmInputGroup,
    HlmInputGroupInput,
    HlmInputGroupButton,
    HlmSwitch,
    HlmSeparator,
    ...HlmDialogImports,
    ...HlmFieldImports,
    ...HlmSelectImports,
    TranslocoDirective,
    DialogLoading,
  ],
  providers: [
    provideIcons({
      lucideImagePlus,
      lucideEye,
      lucideEyeOff,
    }),
  ],
  templateUrl: './user-edit-dialog.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UserEditDialog {
  private readonly userFormRoot = viewChild.required<ElementRef<HTMLElement>>('userFormRoot');
  private readonly submitForm = injectFormSubmission();
  readonly saving = computed(() => this.userForm().submitting());
  readonly visible = model(false);
  readonly loading = input(false);
  readonly editing = input(false);
  readonly loadError = input<string | null>(null);
  readonly retry = output<void>();
  readonly user = input<UserManagementOutputDto | null>(null);
  readonly saveAction =
    input.required<(dto: CreateUserInputDto | UpdateUserInputDto) => Observable<unknown>>();
  private readonly transloco = inject(TranslocoService);
  private readonly avatarMessages = () => ({
    sizeSummary: this.transloco.translate('users.editDialog.avatarTooLargeSummary'),
    sizeDetail: this.transloco.translate('users.editDialog.avatarTooLargeDetail'),
    typeSummary: this.transloco.translate('users.editDialog.avatarBadTypeSummary'),
    typeDetail: this.transloco.translate('users.editDialog.avatarBadTypeDetail'),
    decodeDetail: this.transloco.translate('users.editDialog.avatarDecodeFailed'),
  });

  readonly avatarPreview = signal('');

  protected readonly formModel = signal({
    username: '',
    email: '',
    displayName: '',
    avatar: '',
    password: '',
    isActive: true,
    isEmailVerified: false,
    roleIds: [] as string[],
  });

  /** 空串表示两者都没填，模板显示"未命名用户"。 */
  readonly displayName = computed(
    () => this.formModel().displayName.trim() || this.formModel().username.trim(),
  );
  readonly userForm = form(this.formModel, (path) => {
    required(path.username);
    // 长度与字符集共用一句提示，合成一条规则：分开校验会把同一句话报出几遍
    pattern(path.username, /^[a-zA-Z0-9_]{3,64}$/, { error: { kind: 'usernamePattern' } });
    disabled(path.username, { when: () => this.isEditMode() });
    required(path.email);
    // 标识在提交入口先规范化，校验值与发给后端的值保持一致。
    emailValidator(path.email);
    maxLength(path.email, 256);
    maxLength(path.displayName, 128);
    // 初始密码仅在新建模式校验（编辑模式无密码字段）。
    required(path.password, { when: () => !this.isEditMode() });
    minLength(path.password, PASSWORD_MIN_LENGTH, { when: () => !this.isEditMode() });
    maxLength(path.password, PASSWORD_MAX_LENGTH, { when: () => !this.isEditMode() });
  });
  readonly rolesLoading = input(false);
  readonly rolesError = input<string | null>(null);
  readonly reloadRoles = output<void>();
  /**
   * 角色选项由父级从角色 API 注入，按 Id 提交、按显示名回显。
   * 仅在「新建 + 持有角色分配权限」时展示：编辑态的角色变更走独立的角色分配入口，
   * 因此只持有 Users.Update 的主体在这里看不到也提交不了角色。
   */
  readonly availableRoles = input<RoleBriefDto[]>([]);
  readonly canAssignRoles = input(false);

  readonly roleOptions = computed(() =>
    this.availableRoles().map((role) => ({ label: role.displayName, value: role.id })),
  );

  readonly showRoleField = computed(() => !this.isEditMode() && this.canAssignRoles());

  // 角色 Id → 显示名，用于 hlm-select-multiple 触发器回显。
  readonly roleLabel = (value: string): string =>
    this.roleOptions().find((option) => option.value === value)?.label ?? value;

  constructor() {
    // 同时依赖 visible 与 user：每次对话框打开都重置表单，避免新建模式残留上次输入
    // （user 信号从 null 到 null 不变化时 effect 不会重跑，需借 visible 触发）
    effect(() => {
      const user = this.user();
      if (!this.visible()) {
        return;
      }
      const avatar = user?.avatar ?? '';
      this.userForm().reset();
      this.formModel.set({
        username: user?.username ?? '',
        email: user?.email ?? '',
        displayName: user?.displayName ?? '',
        avatar,
        password: '',
        isActive: user?.isActive ?? true,
        isEmailVerified: user?.isEmailVerified ?? false,
        roleIds: user ? (user.roles ?? []).map((role) => role.id) : [],
      });
      this.avatarPreview.set(avatar);
    });
  }

  isEditMode() {
    return this.editing() || !!this.user();
  }

  hasAvatarImage() {
    return isAvatarImageUrl(this.avatarPreview());
  }

  /**
   * 选完图片先在浏览器里裁成正方形、缩到 256 再放进表单：服务端对头像有体积上限，
   * 不处理就提交原图多半会被拒（与个人资料面板共用同一处理）。
   */
  async onAvatarSelect(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    // 允许再次选择同一文件时仍触发 change 事件
    input.value = '';
    if (!file) {
      return;
    }

    try {
      const result = await prepareAvatarImage(file);
      this.formModel.update((m) => ({ ...m, avatar: result }));
      this.avatarPreview.set(result);
      this.userForm().markAsDirty();
    } catch (error: unknown) {
      const messages = this.avatarMessages();
      const reason = error instanceof AvatarImageRejected ? error.reason : 'decode';
      if (reason === 'type') {
        toast.error(messages.typeSummary, { description: messages.typeDetail });
      } else if (reason === 'size') {
        toast.error(messages.sizeSummary, { description: messages.sizeDetail });
      } else {
        toast.error(messages.typeSummary, { description: messages.decodeDetail });
      }
    }
  }

  // hlm-switch 为 CVA（checked 非 ModelSignal），Signal Forms 的 [formField] 不适配；
  // 直接以 [checked]/(checkedChange) 双向绑定回写模型信号。
  setActive(checked: boolean): void {
    this.userForm().markAsDirty();
    this.formModel.update((m) => ({ ...m, isActive: checked }));
  }
  setEmailVerified(checked: boolean): void {
    this.userForm().markAsDirty();
    this.formModel.update((m) => ({ ...m, isEmailVerified: checked }));
  }

  /** 桥接 hlm-dialog 声明式 state 到对外 visible 契约。 */
  onDialogStateChange(state: BrnDialogState): void {
    this.visible.set(state === 'open');
  }

  onHide() {
    this.visible.set(false);
  }

  async save(): Promise<void> {
    if (
      this.loading() ||
      this.loadError() ||
      (this.showRoleField() && (this.rolesLoading() || this.rolesError()))
    )
      return;
    this.formModel.update((value) => ({
      ...value,
      username: value.username.trim(),
      email: value.email.trim(),
      displayName: value.displayName.trim(),
      avatar: value.avatar.trim(),
    }));
    await this.submitForm(this.userForm, this.userFormRoot().nativeElement, async () => {
      const model = this.formModel();
      if (this.isEditMode()) {
        await firstValueFrom(
          this.saveAction()({
            email: model.email,
            displayName: model.displayName.trim() || undefined,
            avatar: model.avatar.trim() || undefined,
            isEmailVerified: model.isEmailVerified,
          }),
          { defaultValue: undefined },
        );
        return;
      }

      await firstValueFrom(
        this.saveAction()({
          username: model.username.trim(),
          email: model.email,
          displayName: model.displayName.trim() || undefined,
          avatar: model.avatar.trim() || undefined,
          password: model.password,
          isActive: model.isActive,
          isEmailVerified: model.isEmailVerified,
          roleIds: this.canAssignRoles() ? model.roleIds : [],
        }),
        { defaultValue: undefined },
      );
    });
  }
  protected readonly showPassword = signal(false);
}
