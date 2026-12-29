// prettier-ignore
import {
  viewChild,
  ElementRef,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  isDevMode,
  inject,
  input,
  model,
  output,
  signal,
} from '@angular/core';
import { form, required, disabled, validate, FormField } from '@angular/forms/signals';
import { TranslocoDirective, TranslocoService, translateSignal } from '@jsverse/transloco';
import { BrnDialogState } from '@spartan-ng/brain/dialog';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSelectImports } from '@spartan-ng/helm/select';
import { HlmSeparator } from '@spartan-ng/helm/separator';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { HlmSwitch } from '@spartan-ng/helm/switch';
import { firstValueFrom, Observable } from 'rxjs';

import { DialogClose } from '../../../../../../core/components/dialog-close/dialog-close';
import { injectFormSubmission } from '../../../../../../core/validation/form-submission';
import { isSubmittedInvalid } from '../../../../../../core/validation/submit-error-state-matcher';
import { DialogLoading } from '../../../../../../shared/components/dialog-loading/dialog-loading';
import { DialogFocus } from '../../../../../../shared/directives/dialog-focus';
import { ImeGuard } from '../../../../../../shared/directives/ime-guard';
import { KeepOpenOnHistory } from '../../../../../../shared/directives/keep-open-on-history';
import {
  CreateOpenApplicationInputDto,
  OpenApplicationClientType,
  OpenApplicationConsentType,
  OpenApplicationOutputDto,
  OpenApplicationScopeOutputDto,
  OpenApplicationType,
  UpdateOpenApplicationInputDto,
} from '../../../../dtos/open-application.dto';
import { UriListEditor } from '../uri-list-editor/uri-list-editor';

type OpenApplicationTemplate = 'web' | 'desktop';

interface OpenApplicationEditFormModel {
  clientId: string;
  displayName: string;
  homeUrl: string;
  showInSwitcher: boolean;
  applicationType: OpenApplicationType;
  clientType: OpenApplicationClientType;
  consentType: OpenApplicationConsentType | null;
  redirectUris: string[];
  postLogoutRedirectUris: string[];
  permissions: string[];
  requirements: string[];
  /** `null`：登记早于该设置，保存前须明确选择。 */
  sessionBound: boolean | null;
}

const authorizationCodePermissions = [
  'ept:authorization',
  'ept:end_session',
  'ept:token',
  'gt:authorization_code',
  'gt:refresh_token',
  'rst:code',
  'scp:openid',
  'scp:profile',
  'scp:email',
  'scp:roles',
  'scp:offline_access',
];

@Component({
  selector: 'app-open-application-edit-dialog',
  imports: [
    DialogFocus,
    ImeGuard,
    KeepOpenOnHistory,
    DialogClose,
    FormField,
    HlmBadge,
    HlmButton,
    HlmInput,
    HlmSkeleton,
    HlmSpinner,
    HlmSeparator,
    HlmSwitch,
    ...HlmDialogImports,
    ...HlmFieldImports,
    ...HlmSelectImports,
    TranslocoDirective,
    DialogLoading,
    UriListEditor,
  ],
  templateUrl: './open-application-edit-dialog.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OpenApplicationEditDialog {
  private readonly applicationFormRoot =
    viewChild.required<ElementRef<HTMLElement>>('applicationFormRoot');
  private readonly submitForm = injectFormSubmission();
  readonly sessionBoundInvalid = computed(() =>
    isSubmittedInvalid(this.applicationForm.sessionBound),
  );
  readonly saving = computed(() => this.applicationForm().submitting());
  private readonly transloco = inject(TranslocoService);
  readonly visible = model(false);
  readonly scopesLoading = input(false);
  readonly scopesError = input<string | null>(null);
  readonly reloadScopes = output<void>();
  readonly loading = input(false);
  readonly editing = input(false);
  readonly loadError = input<string | null>(null);
  readonly retry = output<void>();
  readonly application = input<OpenApplicationOutputDto | null>(null);
  /** 可授予的 scope，由父页面从服务端取得：服务端能签发哪些 scope（含配置的下游 API）只有它知道。 */
  readonly scopes = input<OpenApplicationScopeOutputDto[]>([]);
  readonly saveAction =
    input.required<
      (dto: CreateOpenApplicationInputDto | UpdateOpenApplicationInputDto) => Observable<unknown>
    >();

  // 标准 scope 用本地译名，其余（服务 API）用服务端给的展示名
  private readonly scopeOptions = computed(() =>
    this.scopes().map((scope) => ({
      label: this.permissionLabels()[`scp:${scope.name}`] ?? scope.displayName,
      value: `scp:${scope.name}`,
      group: 'Scopes',
    })),
  );

  protected readonly formModel = signal<OpenApplicationEditFormModel>(this.createEmptyModel());
  selectedTemplate = signal<OpenApplicationTemplate | null>(null);

  isEditMode = computed(() => this.editing() || !!this.application());
  isTemplateLocked = computed(() => !!this.selectedTemplate() && !this.isEditMode());
  isConfidentialClient = computed(() => this.formModel().clientType === 'confidential');

  readonly applicationForm = form(this.formModel, (path) => {
    required(path.clientId, { when: () => !this.isEditMode() });
    disabled(path.clientId, { when: () => this.isEditMode() });
    validate(path.homeUrl, (ctx) => {
      const value = ctx.value();
      return (!value && !ctx.valueOf(path.showInSwitcher)) || this.validHomeUrl(value)
        ? null
        : { kind: 'uri' };
    });
    // 跨字段：Native / Public 客户端必须启用 PKCE。
    validate(path.requirements, (ctx) => {
      const requirements = ctx.value();
      const applicationType = ctx.valueOf(path.applicationType);
      const clientType = ctx.valueOf(path.clientType);
      return (applicationType === 'native' || clientType === 'public') &&
        !requirements.includes('ft:pkce')
        ? { kind: 'pkceRequired' }
        : null;
    });
    // 会话绑定没有安全的默认值：存量登记未设置时必须由管理员明确选择。
    validate(path.sessionBound, (ctx) => (ctx.value() === null ? { kind: 'required' } : null));
  });

  // 这些文案不经模板直接交给下拉与触发器：取成翻译信号，词条到达与语言切换时随之重算
  private readonly texts = {
    templateWeb: translateSignal('openApp.template.web', {}, { scope: 'openApp' }),
    templateDesktop: translateSignal('openApp.template.desktop', {}, { scope: 'openApp' }),
    appTypeWeb: translateSignal('openApp.appType.web', {}, { scope: 'openApp' }),
    appTypeNative: translateSignal('openApp.appType.native', {}, { scope: 'openApp' }),
    clientTypePublic: translateSignal('openApp.clientType.publicLabel', {}, { scope: 'openApp' }),
    clientTypeConfidential: translateSignal(
      'openApp.clientType.confidentialLabel',
      {},
      { scope: 'openApp' },
    ),
    authorizationEndpoint: translateSignal(
      'openApp.permission.authorizationEndpoint',
      {},
      { scope: 'openApp' },
    ),
    tokenEndpoint: translateSignal('openApp.permission.tokenEndpoint', {}, { scope: 'openApp' }),
    endSessionEndpoint: translateSignal(
      'openApp.permission.endSessionEndpoint',
      {},
      { scope: 'openApp' },
    ),
    authorizationCode: translateSignal(
      'openApp.permission.authorizationCode',
      {},
      { scope: 'openApp' },
    ),
    authorizationCodeFlow: translateSignal(
      'openApp.permission.authorizationCodeFlow',
      {},
      { scope: 'openApp' },
    ),
    refreshToken: translateSignal('openApp.permission.refreshToken', {}, { scope: 'openApp' }),
    codeResponse: translateSignal('openApp.permission.codeResponse', {}, { scope: 'openApp' }),
    scopeOpenid: translateSignal('openApp.permission.scopeOpenid', {}, { scope: 'openApp' }),
    scopeProfile: translateSignal('openApp.permission.scopeProfile', {}, { scope: 'openApp' }),
    scopeEmail: translateSignal('openApp.permission.scopeEmail', {}, { scope: 'openApp' }),
    scopeRoles: translateSignal('openApp.permission.scopeRoles', {}, { scope: 'openApp' }),
    scopeOfflineAccess: translateSignal(
      'openApp.permission.scopeOfflineAccess',
      {},
      { scope: 'openApp' },
    ),
    forcePkce: translateSignal('openApp.requirement.forcePkce', {}, { scope: 'openApp' }),
  };

  readonly templateOptions = computed(() => [
    { label: this.texts.templateWeb(), value: 'web' as const },
    { label: this.texts.templateDesktop(), value: 'desktop' as const },
  ]);

  readonly consentTypes:OpenApplicationConsentType[]=['explicit','external','implicit','systematic'];
  readonly consentLabel=(value:string)=>this.transloco.translate('openApp.consent.'+value);
  changeConsent(consentType:OpenApplicationConsentType|null|undefined){
    if(!consentType) return;
    this.formModel.update(model=>({...model,consentType}));
    this.applicationForm().markAsDirty();
  }

  readonly applicationTypeOptions = computed(() => [
    { label: this.texts.appTypeWeb(), value: 'web' as const },
    { label: this.texts.appTypeNative(), value: 'native' as const },
  ]);

  readonly clientTypeOptions = computed(() => [
    { label: this.texts.clientTypePublic(), value: 'public' as const },
    { label: this.texts.clientTypeConfidential(), value: 'confidential' as const },
  ]);

  readonly permissionOptions = computed(() => [
    { label: this.texts.authorizationEndpoint(), value: 'ept:authorization', group: 'Endpoints' },
    { label: this.texts.tokenEndpoint(), value: 'ept:token', group: 'Endpoints' },
    { label: this.texts.endSessionEndpoint(), value: 'ept:end_session', group: 'Endpoints' },
    { label: this.texts.authorizationCode(), value: 'gt:authorization_code', group: 'Grant Types' },
    { label: this.texts.refreshToken(), value: 'gt:refresh_token', group: 'Grant Types' },
    { label: this.texts.codeResponse(), value: 'rst:code', group: 'Response Types' },
    ...this.scopeOptions(),
  ]);

  readonly requirementOptions = computed(() => [
    { label: this.texts.forcePkce(), value: 'ft:pkce' },
  ]);

  readonly permissionLabels = computed<Record<string, string>>(() => ({
    'ept:authorization': this.texts.authorizationEndpoint(),
    'ept:token': this.texts.tokenEndpoint(),
    'ept:end_session': this.texts.endSessionEndpoint(),
    'gt:authorization_code': this.texts.authorizationCodeFlow(),
    'gt:refresh_token': this.texts.refreshToken(),
    'rst:code': this.texts.codeResponse(),
    'scp:openid': this.texts.scopeOpenid(),
    'scp:profile': this.texts.scopeProfile(),
    'scp:email': this.texts.scopeEmail(),
    'scp:roles': this.texts.scopeRoles(),
    'scp:offline_access': this.texts.scopeOfflineAccess(),
  }));

  readonly applicationTypeLabels = computed<Record<string, string>>(() => ({
    web: this.texts.appTypeWeb(),
    native: this.texts.appTypeNative(),
  }));

  readonly clientTypeLabels = computed<Record<string, string>>(() => ({
    public: this.texts.clientTypePublic(),
    confidential: this.texts.clientTypeConfidential(),
  }));

  readonly availablePermissions = computed(() => {
    const options = this.permissionOptions();
    // 已停用或已移除的服务 API 不在可选目录里，但仍可能授予过存量应用：仍被选中的才出现在编辑列表里，
    // 保存时原样带回（服务端保留原有的停用项）。
    const retiredScopes = this.formModel().permissions.filter(
      (permission) =>
        permission.startsWith('scp:') && !options.some((option) => option.value === permission),
    );
    return [
      ...options,
      ...retiredScopes.map((value) => ({
        label: value.slice('scp:'.length),
        value,
        group: 'Scopes',
      })),
    ];
  });

  /**
   * Select 触发器上的文本：不传 `itemToString` 会显示原始值（如 `native`）。写成箭头函数属性，
   * 传给 input 的引用须稳定。
   */
  readonly applicationTypeToLabel = (value: string): string =>
    this.applicationTypeLabels()[value] ?? value;

  readonly clientTypeToLabel = (value: string): string => this.clientTypeLabels()[value] ?? value;

  readonly templateToLabel = (value: string): string =>
    this.templateOptions().find((option) => option.value === value)?.label ?? value;

  constructor() {
    // 同时依赖 visible 与 application：每次对话框打开都重置表单，避免新建模式残留上次输入
    // （application 信号从 null 到 null 不变化时 effect 不会重跑，需借 visible 触发）
    effect(() => {
      const application = this.application();
      if (!this.visible()) {
        return;
      }
      if (application) {
        this.applicationForm().reset();
        this.formModel.set({
          clientId: application.clientId,
          displayName: application.displayName ?? '',
          homeUrl: application.homeUrl ?? '',
          showInSwitcher: application.showInSwitcher ?? false,
          applicationType: application.applicationType,
          clientType: application.clientType,
          consentType: application.consentType ?? null,
          redirectUris: [...application.redirectUris],
          postLogoutRedirectUris: [...application.postLogoutRedirectUris],
          permissions: [...application.permissions],
          requirements: [...application.requirements],
          // 编辑不重置：沿用已登记的值，未设置的保持未设置
          sessionBound: application.sessionBound,
        });
      } else {
        this.applicationForm().reset();
        this.formModel.set(this.createEmptyModel());
      }
    });
  }

  createEmptyModel(): OpenApplicationEditFormModel {
    return {
      clientId: '',
      displayName: '',
      homeUrl: '',
      showInSwitcher: false,
      applicationType: 'web',
      clientType: 'public',
      consentType: 'explicit',
      redirectUris: [],
      postLogoutRedirectUris: [],
      permissions: [...authorizationCodePermissions],
      requirements: ['ft:pkce'],
      // 新建默认是浏览器应用，随登录会话收敛
      sessionBound: true,
    };
  }

  applyTemplate(template: OpenApplicationTemplate | null | undefined) {
    this.applicationForm().markAsDirty();
    if (!template) {
      this.selectedTemplate.set(null);
      return;
    }
    this.selectedTemplate.set(template);
    if (template === 'desktop') {
      this.formModel.update((model) => ({
        ...model,
        clientId: model.clientId || 'my-desktop-app',
        displayName:
          model.displayName || this.transloco.translate('openApp.template.desktopDisplayName'),
        applicationType: 'native',
        showInSwitcher: false,
        clientType: 'public',
        redirectUris: ['my-desktop-app://oauth/callback'],
        postLogoutRedirectUris: ['my-desktop-app://oauth/logout-callback'],
        permissions: [...authorizationCodePermissions],
        requirements: ['ft:pkce'],
        // 桌面端持有自己的刷新令牌离线续期，不跟随浏览器登录会话
        sessionBound: false,
      }));
      return;
    }

    this.formModel.update((model) => ({
      ...model,
      applicationType: 'web',
      clientType: 'public',
      permissions: [...authorizationCodePermissions],
      requirements: ['ft:pkce'],
      sessionBound: true,
    }));
  }

  private validHomeUrl(value: string): boolean {
    if (!/^https?:\/\//i.test(value) || value.length > 2048 || /\s/.test(value)) return false;
    try {
      const url = new URL(value);
      return (
        url.protocol === 'https:' ||
        (isDevMode() &&
          url.protocol === 'http:' &&
          (url.hostname === 'localhost' ||
            url.hostname === '[::1]' ||
            /^127(?:\.\d{1,3}){3}$/.test(url.hostname)))
      );
    } catch {
      return false;
    }
  }

  /** 建议值只补空列表；管理员登记或修改过的回调始终保留。 */
  suggestCallbacks(): void {
    const model = this.formModel();
    if (model.applicationType !== 'web' || !this.validHomeUrl(model.homeUrl)) return;
    const home = new URL(model.homeUrl);
    home.search = '';
    home.hash = '';
    const base = home.href.replace(/\/$/, '');
    this.formModel.update((value) => ({
      ...value,
      redirectUris: value.redirectUris.length ? value.redirectUris : [`${base}/api/v1/auth/signin`],
      postLogoutRedirectUris: value.postLogoutRedirectUris.length
        ? value.postLogoutRedirectUris
        : [`${base}/api/v1/auth/signout`],
    }));
  }

  setShowInSwitcher(checked: boolean): void {
    this.applicationForm().markAsDirty();
    this.formModel.update((value) => ({ ...value, showInSwitcher: checked }));
    this.applicationForm.homeUrl().markAsTouched();
  }

  // hlm-switch 为 CVA（checked 非 ModelSignal），Signal Forms 的 [formField] 不适配；
  // 直接以 [checked]/(checkedChange) 回写模型信号。
  setSessionBound(checked: boolean): void {
    this.applicationForm().markAsDirty();
    this.formModel.update((model) => ({ ...model, sessionBound: checked }));
    this.applicationForm.sessionBound().markAsTouched();
  }

  onApplicationTypeChange(value: OpenApplicationType | null | undefined) {
    this.applicationForm().markAsDirty();
    if (!value) {
      return;
    }
    this.formModel.update((model) => ({
      ...model,
      applicationType: value,
      showInSwitcher: value === 'web' && model.showInSwitcher,
    }));
  }

  onClientTypeSelect(clientType: OpenApplicationClientType | null | undefined) {
    this.applicationForm().markAsDirty();
    if (!clientType) {
      return;
    }
    this.formModel.update((model) => ({
      ...model,
      clientType,
      requirements:
        clientType === 'public'
          ? this.ensurePkce(model.requirements)
          : model.requirements.filter((r) => r !== 'ft:pkce'),
    }));
  }

  addRedirectUri(uri: string) {
    this.applicationForm().markAsDirty();
    this.formModel.update((model) => ({
      ...model,
      redirectUris: model.redirectUris.includes(uri)
        ? model.redirectUris
        : [...model.redirectUris, uri],
    }));
  }

  addPostLogoutRedirectUri(uri: string) {
    this.applicationForm().markAsDirty();
    this.formModel.update((model) => ({
      ...model,
      postLogoutRedirectUris: model.postLogoutRedirectUris.includes(uri)
        ? model.postLogoutRedirectUris
        : [...model.postLogoutRedirectUris, uri],
    }));
  }

  removeRedirectUri(uri: string) {
    this.applicationForm().markAsDirty();
    this.formModel.update((model) => ({
      ...model,
      redirectUris: model.redirectUris.filter((item) => item !== uri),
    }));
  }

  removePostLogoutRedirectUri(uri: string) {
    this.applicationForm().markAsDirty();
    this.formModel.update((model) => ({
      ...model,
      postLogoutRedirectUris: model.postLogoutRedirectUris.filter((item) => item !== uri),
    }));
  }

  /** 桥接 hlm-dialog 声明式 state 到对外 visible 契约。 */
  onDialogStateChange(state: BrnDialogState): void {
    this.visible.set(state === 'open');
    if (state === 'closed') {
      this.onHide();
    }
  }

  onHide() {
    this.visible.set(false);
    this.formModel.set(this.createEmptyModel());
    this.selectedTemplate.set(null);
  }

  async save(): Promise<void> {
    if (this.loading() || this.loadError() || this.scopesLoading() || this.scopesError()) return;
    this.formModel.update((value) => ({
      ...value,
      clientId: value.clientId.trim(),
      displayName: value.displayName.trim(),
    }));
    await this.submitForm(
      this.applicationForm,
      this.applicationFormRoot().nativeElement,
      async () => {
        const model = this.formModel();
        // 校验已保证有值
        const sessionBound = model.sessionBound === true;
        if (this.isEditMode()) {
          await firstValueFrom(
            this.saveAction()({
              displayName: model.displayName,
              homeUrl: model.homeUrl,
              showInSwitcher: model.applicationType === 'web' && model.showInSwitcher,
              applicationType: model.applicationType,
              clientType: model.clientType,
              ...(model.consentType ? {consentType:model.consentType} : {}),
              redirectUris: model.redirectUris,
              postLogoutRedirectUris: model.postLogoutRedirectUris,
              permissions: model.permissions,
              requirements: model.requirements,
              sessionBound,
            }),
            { defaultValue: undefined },
          );
          return;
        }

        await firstValueFrom(
          this.saveAction()({
            clientId: model.clientId.trim(),
            displayName: model.displayName,
            homeUrl: model.homeUrl,
            showInSwitcher: model.applicationType === 'web' && model.showInSwitcher,
            applicationType: model.applicationType,
            clientType: model.clientType,
              ...(model.consentType ? {consentType:model.consentType} : {}),
            redirectUris: model.redirectUris,
            postLogoutRedirectUris: model.postLogoutRedirectUris,
            permissions: model.permissions,
            requirements: model.requirements,
            sessionBound,
          }),
          { defaultValue: undefined },
        );
      },
    );
  }

  private ensurePkce(requirements: string[]) {
    return requirements.includes('ft:pkce') ? requirements : [...requirements, 'ft:pkce'];
  }
}
