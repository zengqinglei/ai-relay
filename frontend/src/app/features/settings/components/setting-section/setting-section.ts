import { NgComponentOutlet, NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  signal,
  Type,
} from '@angular/core';
import { FieldTree, form, FormField, validateTree, ValidationError } from '@angular/forms/signals';
import { TranslocoDirective, TranslocoService, translateObjectSignal } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideCircleCheck,
  lucideCircleX,
  lucidePencil,
  lucidePlugZap,
  lucideSend,
  lucideTrash2,
} from '@ng-icons/lucide';
import { BrnSelect } from '@spartan-ng/brain/select';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmComboboxImports } from '@spartan-ng/helm/combobox';
import { HlmDialogService } from '@spartan-ng/helm/dialog';
import { HlmEmptyImports } from '@spartan-ng/helm/empty';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmInputGroupImports } from '@spartan-ng/helm/input-group';
import { HlmSelectImports } from '@spartan-ng/helm/select';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { HlmSwitch, HlmSwitchImports } from '@spartan-ng/helm/switch';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';
import { firstValueFrom, map } from 'rxjs';

import {
  ApplicationHttpError,
  applicationErrorMessage,
} from '../../../../core/errors/application-http-error';
import { mapFormErrors } from '../../../../core/errors/form-errors';
import { ConfirmService } from '../../../../core/feedback/confirm-service';
import { textAt } from '../../../../core/i18n/translation-text';
import { LanguageService } from '../../../../core/services/language-service';
import { ThemeService } from '../../../../core/services/theme-service';
import {
  groupPath,
  groupSettings,
  SettingGroup,
  SettingScope,
  settingsInScope,
} from '../../../../core/settings/setting-groups';
import { SettingService } from '../../../../core/settings/setting-service';
import { SettingOutputDto } from '../../../../core/settings/setting.dto';
import { SETTINGS_SECTION_HEADING_LEVEL } from '../../../../core/settings/settings-section-heading-level';
import { injectFormSubmission } from '../../../../core/validation/form-submission';
import {
  isSubmittedInvalid,
  wasFormSubmitted,
} from '../../../../core/validation/submit-error-state-matcher';
import { InfoHint } from '../../../../shared/components/info-hint/info-hint';
import { ListLoading } from '../../../../shared/components/list-loading/list-loading';
import { ComboboxRevealSelected } from '../../../../shared/directives/combobox-reveal-selected';
import { TruncatedTooltip } from '../../../../shared/directives/truncated-tooltip';
import {
  ACCOUNT_PREFERENCE_GROUP,
  ACCOUNT_PREFERENCE_SETTINGS,
  ACCOUNT_PREFERENCE_SOURCE,
  AccountPreferenceSetting,
  browserTimeZone,
  SETTING_CONFIRMATIONS,
  SETTING_CONTROLS,
  SETTING_DEPENDENCIES,
  SETTING_DESCRIPTIONS,
  SETTING_SECTIONS,
  SETTING_TESTS,
  SETTING_UNITS,
  SETTING_VALUE_DESCRIPTIONS,
  SETTING_VALUE_LABELS,
  SettingControl,
  SettingControlContext,
  SettingCustomControl,
  SettingTest,
  timeZoneGroups,
  timeZoneMatches,
  timeZoneOffsetLabel,
} from '../../setting-choices';
import {
  buildSettingTree,
  sectionRows,
  SETTING_WRITE_GUARD,
  SettingRowNode,
  SettingSectionNodes,
  SettingsPageState,
  shownChildren,
} from '../../settings-page-state';
import {
  EXTERNAL_LOGIN_GROUP,
  ExternalLoginProviders,
  ExternalLoginProviderSettings,
  partitionExternalLoginSettings,
} from './widgets/external-login-providers/external-login-providers';
import {
  SecretValueContext,
  SecretValueDialog,
} from './widgets/secret-value-dialog/secret-value-dialog';
import { SettingSectionHeading } from './widgets/setting-section-heading/setting-section-heading';

/**
 * 单项设置的写入状态。`saved` 在 {@link SAVED_HINT_MS} 后回到常态；
 * `error` 保留到下一次尝试，失败必须一直可见。
 */
interface RowState {
  status: 'saving' | 'saved' | 'error';
  /** 已成文的说明（服务端给出的本地化原因）。 */
  message?: string;
  /** 本地词条键：留在界面上的文案存键，由模板按当前语言取，切换语言后跟着变。 */
  messageKey?: string;
}

/** 偏好字段，取自声明表的偏好行。 */
type PreferenceField = AccountPreferenceSetting['field'];

/** 一个分组的渲染内容：分组本身加上按专属布局拆走之后剩下的普通行。 */
interface GroupView extends SettingGroup {
  /**
   * 按通用网格渲染的行，依赖上级的子项已挂到上级下面（见 {@link buildSettingTree}）。
   * 在专属布局分流之后挂：外部登录的开关与凭据已经分到提供方卡片里，不参与。
   */
  rows: SettingRowNode[];
  /** 账户偏好暂时读不到：分组里不出行，只说明原因（不能显示成"没有覆盖"）。 */
  preferencesUnavailable: boolean;
  /** 整组都是进程级设置：生效范围在分组顶部说一次，不在每行重复。 */
  hostScopeOnce: boolean;
  /**
   * 系统页按声明分节（见 `SETTING_SECTIONS`），剩下的顶层行在最后的「其他」节；为 `null` 时不分节，
   * {@link rows} 照常平铺。个人页不分节。
   */
  sections: SettingSectionNodes[] | null;
  /** 外部登录分组按提供方拆出的节；其他分组为空。 */
  externalLoginProviders: ExternalLoginProviderSettings[];
}

/** 继承来源的文案，由模板按当前语言传入。 */
interface InheritedSourceLabels {
  followSystem: string;
  followOrganization: string;
  deploymentDefault: string;
}

/** "已保存"提示的停留时长：看得见，又不与下一次改动的状态混淆。 */
const SAVED_HINT_MS = 2000;

/**
 * "保存中"的最短可见时长：同机部署下写入几十毫秒就返回，转圈一闪而过，
 * 用户分不清"已保存"是这次点击的结果还是上次的残留。
 */
export const SAVING_MIN_MS = 400;

/**
 * 设置区块：按作用域与分组渲染设置项，逐行即改即存。
 *
 * 账户作用域写当前用户偏好，系统作用域写当前上下文的默认值（需要 App.Settings）。
 * 快照由外壳的 {@link SettingsPageState} 提供，本组件不取数。值为空表示未覆盖，
 * 继承值只作占位符展示，否则"恢复默认"看起来没有效果。
 *
 * 组件里没有具体的设置名：专用控件、候选项文案、说明与依赖都按 `setting-choices.ts` 的声明表分派。
 */
@Component({
  selector: 'app-setting-section',
  imports: [
    ...HlmEmptyImports,
    FormField,
    NgComponentOutlet,
    NgIcon,
    NgTemplateOutlet,
    HlmBadge,
    HlmButton,
    HlmInput,
    HlmSpinner,
    ...HlmComboboxImports,
    ...HlmFieldImports,
    ...HlmInputGroupImports,
    ...HlmSelectImports,
    ...HlmSwitchImports,
    ...HlmTooltipImports,
    TranslocoDirective,
    ComboboxRevealSelected,
    InfoHint,
    ListLoading,
    SettingSectionHeading,
    TruncatedTooltip,
    ExternalLoginProviders,
  ],
  providers: [
    provideIcons({
      lucideCircleCheck,
      lucideCircleX,
      lucidePencil,
      lucidePlugZap,
      lucideSend,
      lucideTrash2,
    }),
  ],
  templateUrl: './setting-section.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SettingSection {
  private readonly settingService = inject(SettingService);
  private readonly pageState = inject(SettingsPageState);
  private readonly writeGuard = inject(SETTING_WRITE_GUARD);
  /** 账户偏好行的来源；声明表里没有偏好行时不取用，也不出偏好分组。 */
  private readonly preferences =
    ACCOUNT_PREFERENCE_SETTINGS.length > 0 ? inject(ACCOUNT_PREFERENCE_SOURCE) : null;
  /** 账户偏好对应的设置名（与后端设置定义同名，控件与占位规则按名字复用）→ 偏好字段。 */
  private readonly preferenceFields: Readonly<Partial<Record<string, PreferenceField>>> =
    Object.fromEntries(
      ACCOUNT_PREFERENCE_SETTINGS.map((preference) => [preference.name, preference.field]),
    );
  /** 多分组时的分区标题级别，由外壳按自己的标题层级给出。 */
  protected readonly headingLevel = inject(SETTINGS_SECTION_HEADING_LEVEL);
  /** 正在测试的节（节键）：按钮换成转圈，重复点击不再外呼。 */
  protected readonly testing = signal<ReadonlySet<string>>(new Set());
  private readonly themeService = inject(ThemeService);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly dialog = inject(HlmDialogService);
  private readonly confirm = inject(ConfirmService);
  private readonly languageService = inject(LanguageService);
  private readonly transloco = inject(TranslocoService);
  /** 账户偏好分组与三行的显示名：整段取成对象，词条到达与语言切换时随之重算。 */
  private readonly preferenceTexts = translateObjectSignal(
    'settings.preferences',
    {},
    { scope: 'settings' },
  );

  /**
   * 作用域由路由数据经输入绑定给出：个人偏好在 `/workspace/settings`，系统默认值在
   * `/platform/settings`。未声明时按账户处理，不默认打开写全租户的页面。
   */
  readonly scope = input<SettingScope>('account');

  /** 只渲染这一个分组（路由参数，URL 写法见 {@link groupPath}）；不给则渲染本作用域的全部分组。 */
  readonly group = input<string | undefined>(undefined);

  /** 不渲染的分组标识：有自己专属面板的分组（如通知偏好）从通用面板里排除。 */
  readonly exclude = input<readonly string[]>([]);

  protected readonly loading = this.pageState.loading;
  protected readonly loadError = this.pageState.loadError;

  /** 错误态里的重试：重取整页共用的快照，外壳的面板导航随之恢复。 */
  protected reload(): void {
    this.pageState.load();
  }

  /** 按行记录写入状态：用户会连续操作多个控件，整页一个状态无法把反馈落到对应行。 */
  private readonly rowState = signal<Record<string, RowState>>({});

  private readonly submitForm = injectFormSubmission();
  /** 写入链的队尾。见 {@link write} 里为什么必须串行。 */
  private writeQueue: Promise<void> = Promise.resolve();
  /** 每行最近一次写入的序号：同一行连续写入时，只有最后一次给出这一行的状态。 */
  private readonly writeGenerations = new Map<string, number>();
  protected readonly settings = this.pageState.settings;
  private readonly labelFns = new Map<string, (value: unknown) => string>();

  /** 外部登录分组的写入成功次数：渠道节据此在保存或恢复默认后重取生效状态。 */
  protected readonly externalLoginRevision = signal(0);

  /** 渠道开关此刻是否开着（含等待确认与未落定的写入）：关着时渠道节只剩标题行。 */
  protected readonly isLeadOn = (setting: SettingOutputDto): boolean =>
    this.isChecked(setting, this.scope());

  /** 分组由后端下发的分组标识驱动，前端不另列清单，否则漏登记的新设置会从界面上静默消失。 */
  protected readonly groups = computed<SettingGroup[]>(() => {
    let settings = settingsInScope(this.settings(), this.scope());
    if (this.scope() === 'account' && this.preferences) {
      // 个人页的账户偏好取会话偏好，不取设置快照：资源服务没有这几项设置，持有方的快照也不是偏好的来源
      settings = [
        ...this.preferenceRows(),
        ...settings.filter((setting) => !(setting.name in this.preferenceFields)),
      ];
    }
    // 只支持一种语言时界面语言无从选择，不出这一行
    settings = settings.filter(
      (setting) =>
        this.controlOf(setting) !== 'language' || this.languageService.options.length > 1,
    );
    const groups = groupSettings(settings);
    // 偏好读不到时分组照常出现，由视图说明原因；设置也没载入成功时让位给载入失败的说明与重试
    if (this.scope() === 'account' && this.preferences?.known() === false && !this.loadError()) {
      groups.unshift({
        key: ACCOUNT_PREFERENCE_GROUP,
        label: this.preferenceText('group'),
        settings: [],
      });
    }
    const only = this.group();
    if (only) {
      return groups.filter((group) => groupPath(group.key) === only);
    }

    const excluded = new Set(this.exclude());
    return groups.filter((group) => !excluded.has(group.key));
  });

  /** 模板按它渲染：每个分组要走通用网格的行、是否统一说明生效范围，以及专属布局拆走的部分。 */
  protected readonly groupViews = computed<GroupView[]>(() =>
    this.groups().map((group): GroupView => {
      // 外部登录按提供方分卡片，开关打开了没生效时管理员要在同一张卡片上看到缺什么；不符合命名约定的
      // 设置留在通用网格里，不能静默消失。依赖只在分流后剩下的普通行上挂：提供方的开关与凭据由卡片自己排列
      const { providers, others } =
        this.scope() === 'system' && group.key === EXTERNAL_LOGIN_GROUP
          ? partitionExternalLoginSettings(group.settings)
          : { providers: [], others: group.settings };

      const rows = buildSettingTree(others, SETTING_DEPENDENCIES);
      return {
        ...group,
        rows,
        sections: this.scope() === 'system' ? sectionRows(rows, SETTING_SECTIONS) : null,
        preferencesUnavailable:
          this.scope() === 'account' &&
          group.key === ACCOUNT_PREFERENCE_GROUP &&
          this.preferences?.known() === false,
        hostScopeOnce: isHostScopeOnly(group.settings),
        externalLoginProviders: providers,
      };
    }),
  );

  /**
   * 带下级的一级设置（树上有子项的行，外部登录各渠道的开关同样算）：关闭或切换前先确认，恢复默认同样先确认。
   */
  private readonly leadNames = computed(() => {
    const names = new Set<string>();
    const walk = (nodes: readonly SettingRowNode[]) =>
      nodes.forEach((node) => {
        if (node.children.length > 0) {
          names.add(node.setting.name);
          walk(node.children);
        }
      });
    for (const view of this.groupViews()) {
      walk(view.rows);
      view.externalLoginProviders.forEach((provider) =>
        walk(buildSettingTree(provider.settings, SETTING_DEPENDENCIES)),
      );
    }
    return names;
  });

  /** 已在分组顶部说过生效范围的分组：其中的行不再各挂一个同样的徽章。 */
  private readonly hostScopeOnceGroups = computed(
    () => new Set(this.groupViews().flatMap((view) => (view.hostScopeOnce ? [view.key] : []))),
  );

  /**
   * 正在编辑或等待写入落定的行（键见 {@link draftKey}）：它们在表单里的值是用户的意图，快照刷新不覆盖；
   * 其余行的值跟随快照。写入落定（快照已刷新）后移出。
   */
  private readonly pending = signal<ReadonlySet<string>>(new Set());

  /**
   * 表单模型：本页每一行在本层的值（未覆盖为空串），键见 {@link draftKey}。由快照派生，正在编辑的行保留输入。
   * 控件显示本层的值而非生效值，否则租户页会显示个人偏好，保存即写成租户默认值。
   */
  private readonly values = linkedSignal<
    { settings: SettingOutputDto[]; scope: SettingScope; pending: ReadonlySet<string> },
    Record<string, string>
  >({
    source: () => ({
      settings: this.groups().flatMap((group) => group.settings),
      scope: this.scope(),
      pending: this.pending(),
    }),
    computation: ({ settings, scope, pending }, previous) => {
      const values: Record<string, string> = {};
      for (const setting of settings) {
        const key = draftKey(setting, scope);
        const kept = pending.has(key) ? previous?.value[key] : undefined;
        values[key] = kept ?? storedValueOf(setting, scope);
      }
      return values;
    },
  });

  /** 服务端按字段拒绝的错误，按行记录（键见 {@link draftKey}）；该行再次编辑或写入时清掉。 */
  private readonly serverErrors = signal<Readonly<Record<string, ValidationError.WithFieldTree[]>>>(
    {},
  );

  /**
   * 设置分区的表单：每行一个字段。输入框经 `[formField]` 绑定；下拉与开关是即改即存的 Helm 控件，
   * 经各自的值事件写回同一个模型（与对话框表单的写法一致）。客户端只有浏览器按服务端区间做的数值校验，
   * 值域以服务端为准，拒绝的字段错误经 `validateTree` 挂到该行字段上。
   */
  protected readonly settingForm = form(this.values, (path) => {
    validateTree(path, () => {
      const values = this.values();
      return Object.entries(this.serverErrors()).flatMap(([key, errors]) =>
        key in values ? errors : [],
      );
    });
  });

  /** 该行的说明是否带生效范围：进程级设置，且所在分组没有在顶部统一说明。 */
  private showsRowHostScope(setting: SettingOutputDto): boolean {
    return setting.allowsHostScope && !this.hostScopeOnceGroups().has(setting.group);
  }

  /** 控件上本层的值：正在编辑的输入，否则为快照里本层的覆盖值（未覆盖为空串）。 */
  protected draftOf(setting: SettingOutputDto, scope: SettingScope): string {
    return this.values()[draftKey(setting, scope)] ?? storedValueOf(setting, scope);
  }

  protected fieldOf(setting: SettingOutputDto, scope: SettingScope): FieldTree<string> {
    return this.settingForm[draftKey(setting, scope)];
  }

  protected fieldErrorOf(setting: SettingOutputDto, scope: SettingScope): string {
    return this.fieldOf(setting, scope)()
      .errors()
      .map((error) => error.message)
      .join('\n');
  }

  protected isInvalid(setting: SettingOutputDto, scope: SettingScope): boolean {
    return (
      this.stateOf(setting, scope)?.status === 'error' ||
      !!this.serverErrors()[draftKey(setting, scope)]?.length ||
      isSubmittedInvalid(this.fieldOf(setting, scope))
    );
  }

  private controlOf(setting: SettingOutputDto): SettingControl | undefined {
    return SETTING_CONTROLS[setting.name];
  }

  /**
   * 时区候选在字段上构造一次：要为四百多个时区构造 `Intl` formatter，结果只取决于运行时环境。
   * 不要改成模板里调用的函数，那会每轮变更检测重跑。
   */
  protected readonly timeZones = timeZoneGroups();

  private readonly timeZoneIndex = new Map(
    this.timeZones.flatMap((group) => group.zones.map((zone) => [zone.value, zone] as const)),
  );

  /** 登记了组件类的设置渲染项目自己的控件（见 {@link SettingCustomControl}）。 */
  protected customControlOf(setting: SettingOutputDto): Type<SettingCustomControl> | undefined {
    const control = this.controlOf(setting);
    return typeof control === 'function' ? control : undefined;
  }

  /** 自定义控件的上下文按行缓存：每轮新建对象会让控件的输入反复变化。快照刷新换了设置对象时重建。 */
  private readonly controlContexts = new Map<
    string,
    { setting: SettingOutputDto; context: SettingControlContext }
  >();

  protected controlContextOf(
    setting: SettingOutputDto,
    scope: SettingScope,
  ): SettingControlContext {
    const key = draftKey(setting, scope);
    const cached = this.controlContexts.get(key);
    if (cached?.setting === setting) {
      return cached.context;
    }

    const context: SettingControlContext = {
      setting,
      value: computed(() => this.draftOf(setting, scope)),
      inherited: computed(() => this.systemOrInheritedValue(setting, scope)),
      invalid: computed(() => this.isInvalid(setting, scope)),
      controlId: setting.name,
      describedBy: computed(() => this.switchDescribedByOf(setting, scope)),
      commit: (value) => {
        // 同值不重复写：正在保存的，或已落定跟随快照的。取消或失败后留在控件里的输入没有保存，
        // 再次提交同一个值是重试，照常写入
        const unchanged = (value ?? '') === this.draftOf(setting, scope);
        const unsaved =
          this.pending().has(key) && this.stateOf(setting, scope)?.status !== 'saving';
        if (!unchanged || unsaved) {
          this.write(setting, value, scope);
        }
      },
    };
    this.controlContexts.set(key, { setting, context });
    return context;
  }

  /** 时区用可搜索的分组下拉：四百多项无搜索难以选择，手挑短清单又会漏掉部署地。 */
  protected isTimeZone(setting: SettingOutputDto): boolean {
    return this.controlOf(setting) === 'timeZone';
  }

  /** combobox 的过滤器拿到的是选项的 value（IANA 名），按它取回选项再做匹配。 */
  protected readonly timeZoneFilter = (value: unknown, search: string): boolean => {
    const option = this.timeZoneIndex.get(String(value ?? ''));
    return option ? timeZoneMatches(option, search) : false;
  };

  /** 选项的文案取 IANA 名：存的就是它，偏移由触发器另行拼接（见 {@link timeZoneTextOf}）。 */
  protected readonly timeZoneToString = (value: unknown): string => String(value ?? '');

  /**
   * 时区在触发器上分两段写：`Asia/Shanghai · UTC+8`。放不下时只省略时区名，偏移始终可见——
   * 确认时区多半看的是偏移。选中值与继承来的占位同一写法；占位是"跟随系统"这类文案时没有偏移。
   */
  protected timeZoneTextOf(
    setting: SettingOutputDto,
    scope: SettingScope,
    labels: InheritedSourceLabels,
  ): { name: string; offset: string } {
    const name = this.displayTextOf(setting, scope, labels);
    return { name, offset: timeZoneOffsetLabel(name) };
  }

  protected stateOf(setting: SettingOutputDto, scope: SettingScope): RowState | undefined {
    return this.rowState()[draftKey(setting, scope)];
  }

  /** 后端给了候选值（`allowedValues`）的设置渲染下拉，其余渲染文本框；返回 undefined 表示没有候选项。 */
  protected choicesOf(setting: SettingOutputDto): readonly string[] | undefined {
    return setting.allowedValues?.length ? setting.allowedValues : undefined;
  }

  protected descriptionIdOf(setting: SettingOutputDto): string {
    return `${setting.name}-description`;
  }

  /**
   * 本行描述与字段错误的 id：自定义控件经 `context.describedBy` 取用；开关与机密行的只读组也显式传入（组内按钮带 Tooltip，Brain 会改写按钮的 aria-describedby，读屏进组时读组描述），
   * 与所在 Field 自动登记的 id 重复时由 Brain 去重。
   */
  protected switchDescribedByOf(setting: SettingOutputDto, scope: SettingScope): string {
    return [
      this.descriptionIdOf(setting),
      this.hintTextOf(setting, scope) ? this.hintIdOf(setting) : '',
      this.fieldErrorOf(setting, scope) ? `${setting.name}-error` : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  /** 一级控件的描述：写入状态（有时）与说明（有时）；都没有时不带。 */
  protected leadDescribedByOf(setting: SettingOutputDto, scope: SettingScope): string | null {
    const ids = [
      this.stateOf(setting, scope) ? this.descriptionIdOf(setting) : '',
      this.hintTextOf(setting, scope) ? this.hintIdOf(setting) : '',
    ].filter(Boolean);
    return ids.length > 0 ? ids.join(' ') : null;
  }

  /** 布尔设置由服务端标注并渲染为开关；前端不另列清单，免得漏登记的项渲染成文本框。 */
  protected isBoolean(setting: SettingOutputDto): boolean {
    return setting.isBoolean === true;
  }

  /**
   * 点名称不改值：开关、下拉与项目控件一点就改，而设置即改即存，名称的点击不转发给控件；
   * `for` 照旧，读屏仍从名称读到控件名。文本框照常聚焦。
   */
  protected onNameClick(setting: SettingOutputDto, event: MouseEvent): void {
    if (
      this.customControlOf(setting) ||
      this.isBoolean(setting) ||
      this.isTimeZone(setting) ||
      this.choicesOf(setting)
    ) {
      event.preventDefault();
    }
  }

  protected inputTypeOf(setting: SettingOutputDto): string {
    return this.isNumeric(setting) ? 'number' : 'text';
  }

  /** 单位与零值含义的词条键（见 `SETTING_UNITS`）；没有登记返回空串。 */
  protected unitKeyOf(setting: SettingOutputDto): string {
    return SETTING_UNITS[setting.name] ?? '';
  }

  /** 名称后信息图标里的文字（见 {@link hintTextOf}），同一段文字以隐藏描述关联到控件。 */
  protected hintIdOf(setting: SettingOutputDto): string {
    return `${setting.name}-hint`;
  }

  /** 单位附加块的读屏描述。 */
  protected unitIdOf(setting: SettingOutputDto): string {
    return `${setting.name}-unit`;
  }

  /**
   * 机密行的只读值：有尾号时写 `••••••••尾号`（服务端解密后截取，只对声明了尾号的机密下发），否则写已设置或未设置。
   */
  protected secretTextOf(
    setting: SettingOutputDto,
    labels: { set: string; unset: string },
  ): string {
    if (!setting.hasSecretValue) {
      return labels.unset;
    }
    return setting.secretSuffix ? `••••••••${setting.secretSuffix}` : labels.set;
  }

  /**
   * 设置或替换机密值：在弹窗里输入新值（每次都是空框），确认后与其他写入一起排队，仍经写入包装（如确认身份）。
   */
  protected async editSecret(setting: SettingOutputDto, scope: SettingScope): Promise<void> {
    const ref = this.dialog.open<string | undefined, SecretValueContext>(SecretValueDialog, {
      context: {
        heading: this.text(
          setting.hasSecretValue ? 'settings.secret.replaceTitle' : 'settings.secret.setTitle',
          { name: setting.displayName },
        ),
      },
      contentClass: 'sm:max-w-md',
    });
    const value = await firstValueFrom(ref.closed$, { defaultValue: undefined });
    if (value) {
      this.write(setting, value, scope);
    }
  }

  /** 清除机密值：危险样式确认后清除本层，读取回落到下一层。 */
  protected async clearSecret(setting: SettingOutputDto, scope: SettingScope): Promise<void> {
    const confirmed = await this.confirm.open({
      header: this.text('settings.secret.clearTitle', { name: setting.displayName }),
      message: this.text('settings.secret.clearMessage'),
      confirmText: this.text('settings.secret.clear'),
      variant: 'destructive',
    });
    if (confirmed) {
      this.write(setting, null, scope);
    }
  }

  /** 带取值区间的设置用数字输入框，并把上下界交给浏览器。 */
  protected isNumeric(setting: SettingOutputDto): boolean {
    // 按"是不是数"判定，不按"是不是 null"：服务端省掉值为 null 的属性，非数值型设置根本不带这两个字段
    return typeof setting.minimum === 'number' && typeof setting.maximum === 'number';
  }

  /**
   * 开关显示生效值（本层未覆盖时取继承值）：开关无法用占位符表达"跟随上层"。开关下的子项也按它决定
   * 显示与否，因此继承来的值、清除后的回落与未保存的草稿都算在内；只有 `'true'` 为真。
   */
  protected isChecked(setting: SettingOutputDto, scope: SettingScope): boolean {
    return (this.draftOf(setting, scope) || this.inheritedOf(setting, scope)) === 'true';
  }

  /**
   * 「跟随系统」时本设备上实际生效的值：语言、时区、外观未设置时，占位符须显示设备生效值，
   * 否则空框看着像没配置。只对个人页有意义——系统页的"跟随系统"指组织里每台设备各自决定，
   * 管理员自己这台设备的探测值不是组织的值，显示出来会误导。
   */
  protected systemDefaultOf(setting: SettingOutputDto, scope: SettingScope): string {
    if (scope !== 'account') {
      return '';
    }

    switch (this.controlOf(setting)) {
      case 'timeZone':
        return browserTimeZone() ?? '';
      case 'theme':
        return this.themeService.mode();
      case 'language':
        return this.languageService.activeLang();
      default:
        return '';
    }
  }

  /**
   * 一个取值的展示文案，按声明表 {@link SETTING_VALUE_LABELS}：函数直接给出文案；词条前缀取 `<前缀>.<值>`，
   * 缺这条词条时显示原值；没有登记的设置显示原值。
   */
  protected labelOf(setting: SettingOutputDto, value: string): string {
    const label = SETTING_VALUE_LABELS[setting.name];
    if (typeof label === 'function') {
      return label(value);
    }
    if (label === undefined || value.length === 0) {
      return value;
    }

    const key = `${label}.${value}`;
    const text = this.text(key);
    return text === key ? value : text;
  }

  private preferenceText(key: 'group' | PreferenceField): string {
    // 词条未到时与模板 t 一致回落成完整键，不出空标题
    return textAt(this.preferenceTexts(), key) ?? `settings.preferences.${key}`;
  }

  private text(key: string, params?: object): string {
    return this.transloco.translate(key, params as Record<string, unknown> | undefined);
  }

  /**
   * 账户偏好的三行，按设置行的形状给出，候选项、时区控件与占位规则与普通设置行共用。没有个人覆盖时
   * 生效值作为继承值（占位）展示，来源写"跟随组织"；生效值也没有时按设备探测值，写"跟随系统"。
   * 偏好未知时为空，分组由 {@link groups} 补上并说明原因。
   */
  private preferenceRows(): SettingOutputDto[] {
    const preferences = this.preferences?.preferences();
    const overrides = this.preferences?.overrides();
    if (!preferences || !overrides) {
      return [];
    }

    const groupLabel = this.preferenceText('group');
    // 行序与候选值见声明表；偏好没有代码默认值，未设置时按设备探测值
    return ACCOUNT_PREFERENCE_SETTINGS.map(({ name, field, allowedValues }): SettingOutputDto => ({
      name,
      displayName: this.preferenceText(field),
      group: ACCOUNT_PREFERENCE_GROUP,
      groupDisplayName: groupLabel,
      userValue: overrides[field],
      tenantValue: overrides[field] === null ? preferences[field] : null,
      defaultValue: null,
      allowsTenantScope: false,
      allowsUserScope: true,
      allowsHostScope: false,
      allowedValues,
      canManage: false,
    }));
  }

  /**
   * 下拉的取名函数按设置名（与界面语言）缓存：每轮新建闭包会让 `itemToString` 输入变化，触发反复重算；
   * 换了语言则要换一个新函数，选中项的文字才会跟着变。
   */
  protected labelFnOf(setting: SettingOutputDto): (value: unknown) => string {
    const key = `${this.languageService.activeLang()}:${setting.name}`;
    let fn = this.labelFns.get(key);
    if (!fn) {
      fn = (value: unknown) => this.labelOf(setting, String(value ?? ''));
      this.labelFns.set(key, fn);
    }

    return fn;
  }

  /**
   * 下拉选中即写入：下拉没有"编辑中"的中间态，再要求点保存只是多一步。
   *
   * @param name 确认弹窗里的名称；一级下拉传节名。
   * @param control 下拉本身：确认时取消要把它拨回原值（它已经显示了新选的值）。
   */
  protected onSelect(
    setting: SettingOutputDto,
    scope: SettingScope,
    value: string | null | undefined,
    name = setting.displayName,
    control?: BrnSelect<string>,
  ): void {
    // 值没变就不写：spartan 的 select 在重新渲染时也会发一次 valueChange。
    const previous = this.draftOf(setting, scope);
    if ((value ?? '') === previous) {
      return;
    }

    void this.confirmAndWrite(setting, value ? value : null, scope, name, () =>
      control?.value.set(previous || null),
    );
  }

  /** 本层未覆盖时以占位符展示继承来的值：账户继承系统默认值，系统继承代码默认值。 */
  protected inheritedOf(setting: SettingOutputDto, scope: SettingScope): string {
    const inherited =
      scope === 'account' ? (setting.tenantValue ?? setting.defaultValue) : setting.defaultValue;
    return inherited ?? '';
  }

  /**
   * 继承值的展示文案（占位符）：只写正在生效的值，有候选项时换成标签，避免同一控件上出现「中文」与
   * `zh-CN` 两种写法。值从哪来由 {@link inheritedSourceOf} 写在标签后面：两者拼在一起时，设置页的
   * 固定宽度放不下，被省略的正是值。没有继承值时看有没有"跟随系统"探测到的值，空占位符会让正在
   * 生效的值看不见；探测不到（系统页不探测管理员本机）时占位就是"跟随系统"。
   *
   * @param labels 来源文案，由模板按当前语言传入。
   */
  protected inheritedLabelOf(
    setting: SettingOutputDto,
    scope: SettingScope,
    labels: InheritedSourceLabels,
  ): string {
    const inherited = this.inheritedOf(setting, scope) || this.systemDefaultOf(setting, scope);
    if (inherited.length > 0) {
      return this.labelOf(setting, inherited);
    }

    return isDeviceDefaulted(setting) ? labels.followSystem : '';
  }

  /**
   * 语言与时区在本层未覆盖时，说清生效值从哪来（个人 → 组织 → 部署基线 → 设备）：个人页继承到的是
   * "跟随组织"（组织值或部署基线），系统页继承到的是"部署默认"，用的是设备探测值时是"跟随系统"。
   * 本层已覆盖、或占位本身已是"跟随系统"时不写。
   *
   * @param labels 来源文案，由模板按当前语言传入。
   */
  protected inheritedSourceOf(
    setting: SettingOutputDto,
    scope: SettingScope,
    labels: InheritedSourceLabels,
  ): string {
    if (!isDeviceDefaulted(setting) || this.draftOf(setting, scope).length > 0) {
      return '';
    }

    if (this.inheritedOf(setting, scope).length > 0) {
      return scope === 'account' ? labels.followOrganization : labels.deploymentDefault;
    }

    return this.systemDefaultOf(setting, scope).length > 0 ? labels.followSystem : '';
  }

  /** 触发器上正在显示的全文：本层的值或继承来的占位。放不下时控件里单行省略，悬停提示给出全文。 */
  protected displayTextOf(
    setting: SettingOutputDto,
    scope: SettingScope,
    labels: InheritedSourceLabels,
  ): string {
    const draft = this.draftOf(setting, scope);
    return draft.length > 0
      ? this.labelOf(setting, draft)
      : this.inheritedLabelOf(setting, scope, labels);
  }

  /** 输入框的值由 `[formField]` 写进表单；这里记下"正在编辑"，快照刷新不覆盖，上次的字段错误随之失效。 */
  protected onInput(setting: SettingOutputDto, scope: SettingScope, event: Event): void {
    const key = draftKey(setting, scope);
    this.markPending(key);
    this.clearServerErrors(key);
    if (wasFormSubmitted(this.fieldOf(setting, scope))) {
      const control = event.target as HTMLInputElement;
      if (!control.validity.valid) {
        this.setRowState(key, { status: 'error', message: control.validationMessage });
      } else if (this.stateOf(setting, scope)?.status === 'error') {
        this.clearRowState(key);
      }
    }
  }

  /** 输入类控件在原生 `change`（失焦或回车）时提交，不按键即写：输入 60 会途经同样合法的 6。 */
  protected onCommit(setting: SettingOutputDto, scope: SettingScope, event: Event): void {
    const control = event.target as HTMLInputElement;
    const raw = control.value;
    const value = raw.trim();
    const valid = control.validity.valid;
    if (!valid) {
      const key = draftKey(setting, scope);
      this.setDraft(key, value);
      this.setRowState(key, { status: 'error', message: control.validationMessage });
    }
    void this.submitForm(this.fieldOf(setting, scope), control.closest('hlm-field')!, async () => {
      if (!valid) return;
      this.write(setting, value.length === 0 ? null : value, scope);
    });
  }

  /**
   * 开关：状态本身就是提交，没有中间态。
   *
   * @param name 确认弹窗里的名称；一级开关传节名。
   * @param control 开关本身：确认时取消要把它拨回原位（点击已经切换了它的状态）。
   */
  protected onToggle(
    setting: SettingOutputDto,
    scope: SettingScope,
    checked: boolean,
    name = setting.displayName,
    control?: HlmSwitch,
  ): void {
    void this.confirmAndWrite(setting, checked ? 'true' : 'false', scope, name, () =>
      control?.checked.set(!checked),
    );
  }

  /**
   * 关键操作先确认再写：关闭一级开关、切换一级下拉，以及 `SETTING_CONFIRMATIONS` 登记的项（一级设置登记后以登记为准）。
   * 取消时控件回到原值（`revert`）、不写入；确认后与普通写入一样排队，失败照常回滚到快照。
   */
  private async confirmAndWrite(
    setting: SettingOutputDto,
    value: string | null,
    scope: SettingScope,
    name: string,
    revert?: () => void,
  ): Promise<void> {
    const message = this.confirmationOf(setting, value, scope);
    if (!message) {
      this.write(setting, value, scope, revert);
      return;
    }

    const turningOff =
      this.isBoolean(setting) && this.effectiveOf(setting, value, scope) !== 'true';
    const confirmed = await this.confirm.open({
      header: this.text(turningOff ? 'settings.confirm.offTitle' : 'settings.confirm.changeTitle', {
        name,
      }),
      message,
      confirmText: this.text(turningOff ? 'settings.confirm.off' : 'common.ok'),
    });
    if (confirmed) {
      this.write(setting, value, scope, revert);
    } else if (revert) {
      // 先把控件被点过的状态渲染出来，再拨回原值：两次之间没有渲染时绑定值看起来没变，控件不会跟着回去
      this.changeDetector.detectChanges();
      revert();
    }
  }

  /** 这次写入要确认时的说明；不用确认返回空串。 */
  private confirmationOf(
    setting: SettingOutputDto,
    value: string | null,
    scope: SettingScope,
  ): string {
    const effective = this.effectiveOf(setting, value, scope);
    const registered = SETTING_CONFIRMATIONS[setting.name];
    if (registered) {
      return (registered.when?.(effective) ?? true) ? this.text(registered.message) : '';
    }
    if (!this.leadNames().has(setting.name)) {
      return '';
    }
    if (this.isBoolean(setting)) {
      return effective === 'true' ? '' : this.text('settings.confirm.offMessage');
    }
    return this.text('settings.confirm.changeMessage');
  }

  /** 写入后生效的值：清除本层时为继承值。 */
  private effectiveOf(
    setting: SettingOutputDto,
    value: string | null,
    scope: SettingScope,
  ): string {
    return value ?? this.inheritedOf(setting, scope);
  }

  /**
   * 标签下方说明的词条键：登记了按值说明（{@link SETTING_VALUE_DESCRIPTIONS}）的按当前取值（本层的值，
   * 没有时为继承值）取 `<前缀>.<值>`，登记了固定说明的取那一句；都没有返回空串。
   */
  protected hintKeyOf(setting: SettingOutputDto, scope: SettingScope): string {
    const prefix = SETTING_VALUE_DESCRIPTIONS[setting.name];
    if (prefix === undefined) {
      return SETTING_DESCRIPTIONS[setting.name] ?? '';
    }

    const effective = this.draftOf(setting, scope) || this.systemOrInheritedValue(setting, scope);
    return effective ? `${prefix}.${effective}` : '';
  }

  /**
   * 当前显示的子项：上级此刻的取值（未保存的输入优先，没有时为继承值）满足各自的条件。
   * 收起只是不渲染（隐藏的控件不进 Tab 顺序），值不清空。
   */
  protected childrenOf(node: SettingRowNode, scope: SettingScope): SettingRowNode[] {
    return shownChildren(
      node,
      this.draftOf(node.setting, scope) || this.inheritedOf(node.setting, scope),
    );
  }

  /** 一节当前显示的行：有一级设置时为它此刻显示的下级，否则为成员。 */
  protected sectionBodyOf(section: SettingSectionNodes, scope: SettingScope): SettingRowNode[] {
    return section.lead ? this.childrenOf(section.lead, scope) : section.rows;
  }

  /** 节标题行上的测试：系统页、登记了测试、且被测设置此刻显示在这一节里（开关关着时不出）。 */
  protected testOf(section: SettingSectionNodes, scope: SettingScope): SettingTest | undefined {
    const test = SETTING_TESTS[section.key];
    if (!test || scope !== 'system') {
      return undefined;
    }

    const shown = (nodes: readonly SettingRowNode[]): boolean =>
      nodes.some(
        (node) =>
          (node.setting.name === test.setting &&
            node.setting.canManage &&
            !node.setting.isReadOnly) ||
          shown(this.childrenOf(node, scope)),
      );
    return shown(this.sectionBodyOf(section, scope)) ? test : undefined;
  }

  /**
   * 回落值的展示文案：清掉本层覆盖后生效的值，为空串表示没有可写的回落值（机密行恒为空）。
   * 语言与时区回落为空时就是跟随系统；个人页的账户偏好读不到组织值，写“跟随组织”（外观没有组织层，写“跟随系统”）。
   */
  protected fallbackTextOf(setting: SettingOutputDto, scope: SettingScope): string {
    if (setting.isSecret) {
      return '';
    }
    if (scope === 'account' && setting.name in this.preferenceFields) {
      return this.text(
        isDeviceDefaulted(setting) ? 'settings.followOrganization' : 'settings.followSystem',
      );
    }

    const fallback = this.inheritedOf(setting, scope);
    if (fallback) {
      return this.valueTextOf(setting, fallback);
    }
    return isDeviceDefaulted(setting) ? this.text('settings.followSystem') : '';
  }

  /**
   * “恢复默认”要回到的值；不提供按钮时为空串。只要本层有覆盖且回落值非空就提供（与本层值相同也给：清掉覆盖后才随下层变化），
   * 机密行不提供。按钮只写“恢复默认”，回落值进 Tooltip 与可访问名。
   */
  protected restoreValueOf(setting: SettingOutputDto, scope: SettingScope): string {
    if (setting.isReadOnly || !this.draftOf(setting, scope)) {
      return '';
    }
    return this.fallbackTextOf(setting, scope);
  }

  /**
   * 名称后信息图标的文字，一行只这一个图标：说明（有时）→ 生效范围（混合分组里的进程级行）→ 末行“默认：回落值”
   * （回落值非空时，常在）；都没有返回空串，不出图标。同一段文字以隐藏描述关联到控件。
   * 只读行的说明没有登记词条时写“此设置无法修改”，值固定，不写默认行。
   */
  protected hintTextOf(setting: SettingOutputDto, scope: SettingScope): string {
    const key = this.hintKeyOf(setting, scope) || (setting.isReadOnly ? 'settings.readOnly' : '');
    const fallback = setting.isReadOnly ? '' : this.fallbackTextOf(setting, scope);
    return [
      key ? this.text(key) : '',
      this.showsRowHostScope(setting) ? this.text('settings.hostScope.hint') : '',
      fallback ? this.text('settings.defaultValue', { value: fallback }) : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  /** 只读行显示的值：生效值恒为默认值，按取值标签格式化。 */
  protected readOnlyTextOf(setting: SettingOutputDto): string {
    return setting.defaultValue ? this.valueTextOf(setting, setting.defaultValue) : '';
  }

  /** 一个取值的展示文案：开关写开或关，其余见 {@link labelOf}。 */
  private valueTextOf(setting: SettingOutputDto, value: string): string {
    return this.isBoolean(setting)
      ? this.text(value === 'true' ? 'settings.booleanValue.on' : 'settings.booleanValue.off')
      : this.labelOf(setting, value);
  }

  /** 本层没设值时实际生效的那个值（继承来的，或跟随系统探测到的）。 */
  protected systemOrInheritedValue(setting: SettingOutputDto, scope: SettingScope): string {
    return this.inheritedOf(setting, scope) || this.systemDefaultOf(setting, scope);
  }

  /**
   * 清除本层级的值，读取回落到下一层；关键项与一级设置（关闭、切换模式）同样先确认。
   *
   * @param name 确认弹窗里的名称；一级控件传节名。
   */
  protected restore(
    setting: SettingOutputDto,
    scope: SettingScope,
    name = setting.displayName,
  ): void {
    void this.confirmAndWrite(setting, null, scope, name);
  }

  /**
   * 写入一项：经 {@link enqueue} 串行执行 PUT → 重取快照 → 全局发布。
   *
   * @param revert 把控件拨回原值：写入包装（如确认身份）被本人取消时调用。
   */
  private write(
    setting: SettingOutputDto,
    value: string | null,
    scope: SettingScope,
    revert?: () => void,
  ): void {
    const key = draftKey(setting, scope);
    // 控件在写入期间照常可用，焦点留在原处：禁用会把焦点弹到页面上，键盘与读屏用户得从头找回来。
    // 再次操作就再排一次写入，以最后一次为准。表单里的值即最新意图：前一次写入刷新的快照不会把控件拨回旧值。
    this.setDraft(key, value ?? '');
    this.clearServerErrors(key);
    // 恢复默认与即选即存的控件（开关、下拉、专用控件）没有留给本人再提交的输入：被拒时退回已读的值，
    // 恢复入口与下级的显隐随之复原。文本框被拒时保留输入，改了再提交；取消一律退回，见下方
    const revertOnFailure = value === null || !this.isTextInput(setting);
    // 写入已被服务端接受：之后重取快照失败时库里已是新值，不能把控件拨回旧值
    let written = false;
    const generation = (this.writeGenerations.get(key) ?? 0) + 1;
    this.writeGenerations.set(key, generation);
    const isLatest = () => this.writeGenerations.get(key) === generation;
    this.setRowState(key, { status: 'saving' });

    // 串行：两条链并发时 GET 响应可能乱序，旧快照会覆盖新快照。
    const startedAt = Date.now();
    const preferenceField = scope === 'account' ? this.preferenceFields[setting.name] : undefined;
    // 账户偏好在操作当下就交给偏好来源：它在这一刻记下主体，并自带串行队列。等本组件的队列轮到再交，
    // 期间主体离开（换人）时，上一个人的意图会以下一个人的会话发出。这里的队列只按序发布结果
    const preferenceWrite =
      preferenceField && this.preferences
        ? this.preferences.write(preferenceField, value)
        : undefined;
    // 结果在轮到时才读：先挂一个处理，免得排队期间的失败被当成未处理
    preferenceWrite?.catch(() => undefined);
    this.enqueue(async () => {
      try {
        if (preferenceWrite) {
          // 账户偏好写 /me/preferences，成功时偏好状态已按响应更新，不必重取设置快照
          const outcome = await preferenceWrite;
          if (outcome.status === 'rejected') {
            throw outcome.error;
          }

          // 主体已经离开：这一项没有发出或没有应用。草稿保留，"保存中"退回常态，不显示已保存
          if (outcome.status === 'discarded') {
            if (isLatest()) {
              this.clearRowState(key);
            }
            return;
          }

          if (outcome.status === 'unconfirmed') {
            // 可能已经保存，不重放；下次重查账户偏好时对齐。草稿保留，界面不退回旧值
            await this.publishRowState(key, generation, startedAt, {
              status: 'error',
              messageKey: 'preferences.saveUnconfirmed',
            });
            return;
          }

          written = true;
          this.dropDraft(key, value, isLatest);
          await this.publishRowState(key, generation, startedAt, { status: 'saved' });
          return;
        }

        // 端点由服务按作用域与设置层级选；外壳可以给写入加一层（如确认身份），不发值就完成表示本人取消
        const sent = await firstValueFrom(
          this.writeGuard(() => this.settingService.saveSetting(setting, scope, value)).pipe(
            map(() => true),
          ),
          { defaultValue: false },
        );
        if (!sent) {
          // 取消不是失败，是本人放弃这次修改：行回到常态，各类控件（含文本框）都退回已读的值，
          // 免得框里留着没保存的值、看起来像已经改好
          if (!isLatest()) {
            return;
          }
          this.clearRowState(key);
          // 控件已经显示了新值：包装可能同步完成（来不及渲染），绑定值看起来没变，控件不会自己回去。
          // 与确认取消相同，先渲染一次再退回，不依赖包装完成的时机
          this.changeDetector.detectChanges();
          this.dropDraft(key, value, isLatest);
          revert?.();
          return;
        }
        written = true;
        // 写入已生效就重取状态，不等快照：快照刷新失败不影响本实例的方案目录已经变了
        if (setting.group === EXTERNAL_LOGIN_GROUP) {
          this.externalLoginRevision.update((revision) => revision + 1);
        }

        // 经页面状态重取：它走会话刷新入口（语言等派生状态随之更新），并与页面的其他读取共用序号
        await this.pageState.refresh();

        // 快照到手后才丢草稿，否则 PUT 成功而 GET 失败时界面会退回旧值
        this.dropDraft(key, value, isLatest);

        await this.publishRowState(key, generation, startedAt, { status: 'saved' });
      } catch (error: unknown) {
        // 失败就地报在该行且不自动消失（toast 会离开该行且易被顶掉）；上一份快照仍有效。
        // 按字段（写入请求的 `value`）拒绝的挂到该行字段上、显示在控件下方，其余原因报在行内
        const fallback = this.transloco.translate('common.requestFailed');
        const { errors, message } = mapFormErrors(
          error,
          this.settingForm,
          { value: this.fieldOf(setting, scope) },
          fallback,
        );
        await this.publishRowState(
          key,
          generation,
          startedAt,
          message === null ? null : { status: 'error', message },
          { errors, value: value ?? '' },
        );
        if (revertOnFailure && !written) {
          this.dropDraft(key, value, isLatest);
        }
      }
    });
  }

  /** 普通文本框（含数字）：输入要本人提交，失败后留在框里再改。 */
  private isTextInput(setting: SettingOutputDto): boolean {
    return (
      !this.isBoolean(setting) &&
      !this.isTimeZone(setting) &&
      !this.choicesOf(setting) &&
      !this.customControlOf(setting)
    );
  }

  /**
   * 测试前让一组的写入落定：先等此前排队的写入（点测试按钮时输入框失焦提交的那次也在其中），测试才用到刚改的值。
   * 组里还有没保存成功或没提交的输入时不测，提示先修正，返回 false。依赖设置都在主设置的分组里。
   */
  private async settle(group: string): Promise<boolean> {
    await new Promise<void>((resolve) => this.enqueue(async () => resolve()));
    const scope = this.scope();
    const unsaved = this.settings().some(
      (row) =>
        row.group === group &&
        (this.pending().has(draftKey(row, scope)) || this.stateOf(row, scope)?.status === 'error'),
    );
    if (unsaved) {
      toast.error(this.text('settings.testSaveFirst'));
      return false;
    }

    return true;
  }

  /**
   * 运行一节的测试（见 `SETTING_TESTS`）：要填测试对象的先开弹窗，取消就不测；测试前让被测设置所在分组的写入落定。
   * 结果只用提示给出：通过的自动消失；不通过的保留到手动关闭（管理员要照着原因去改），原因按错误码取本地词条
   * （不依赖服务端文案），不认识的码与其他失败用归一化后的通用原因。
   */
  protected async runTest(key: string, test: SettingTest): Promise<void> {
    if (this.testing().has(key)) {
      return;
    }

    let body: object | undefined;
    if (test.target) {
      const ref = this.dialog.open<object | undefined>(test.target, {
        contentClass: 'sm:max-w-md',
      });
      body = await firstValueFrom(ref.closed$, { defaultValue: undefined });
      if (!body) {
        return;
      }
    }

    this.testing.update((current) => new Set(current).add(key));
    try {
      const group = this.settings().find((setting) => setting.name === test.setting)?.group;
      if (group !== undefined && !(await this.settle(group))) {
        return;
      }

      await firstValueFrom(test.run(this.settingService, body ?? null));
      toast.success(this.text(`${test.texts}.passed`), {
        description: this.text(`${test.texts}.passedDescription`, body),
      });
    } catch (error: unknown) {
      const code = error instanceof ApplicationHttpError ? error.code : undefined;
      const reason = code ? test.failures[code] : undefined;
      toast.error(this.text(`${test.texts}.failed`), {
        description: reason ? this.text(reason) : applicationErrorMessage(error),
        duration: Number.POSITIVE_INFINITY,
        closeButton: true,
      });
    } finally {
      this.testing.update((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  }

  /** 把一行的值写进表单并记为正在编辑：直到写入落定，快照刷新都不覆盖它。 */
  private setDraft(key: string, value: string): void {
    this.markPending(key);
    this.values.update((values) => ({ ...values, [key]: value }));
  }

  private markPending(key: string): void {
    if (!this.pending().has(key)) {
      this.pending.update((pending) => new Set(pending).add(key));
    }
  }

  private clearServerErrors(key: string): void {
    if (key in this.serverErrors()) {
      this.serverErrors.update((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
    }
  }

  /**
   * 写入落定后该行回到跟随快照（或偏好）。只在最后一次写入、且表单里仍是本次写入的值时回去：
   * 之后又排了写入时值属于那一次（A→B→A 里两个 A 不是同一份意图）；回车提交后用户可以接着改，
   * 尚未提交的新输入也不能被抹掉。
   */
  private dropDraft(key: string, value: string | null, isLatest: () => boolean): void {
    if (!isLatest() || this.values()[key] !== (value ?? '')) {
      return;
    }

    this.pending.update((pending) => {
      const next = new Set(pending);
      next.delete(key);
      return next;
    });
  }

  /** 写入链串行化：前一条失败也要让后一条继续。 */
  private enqueue(task: () => Promise<void>): void {
    this.writeQueue = this.writeQueue.then(task, task);
  }

  private setRowState(key: string, state: RowState): void {
    this.rowState.update((current) => ({ ...current, [key]: state }));
  }

  private clearRowState(key: string): void {
    this.rowState.update((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  /** 把"保存中"补到最短可见时长；已经够久了就立刻返回。 */
  private holdSavingState(startedAt: number): Promise<void> {
    const remaining = SAVING_MIN_MS - (Date.now() - startedAt);
    return remaining <= 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => setTimeout(resolve, remaining));
  }

  /**
   * 发布一次写入的结果：这一行之后又有写入时，本次结果不再代表这一行，状态由最后一次写入给出。
   * 补足"保存中"的最短时长之后再判一次：等待期间又排进来的写入正在保存，旧结果不能盖住它。
   *
   * @param state 行状态；`null` 表示回到常态（失败原因全部挂到了字段上）。
   * @param rejected 服务端按字段拒绝的错误及被拒绝的值。只在表单里仍是这个值时挂到该行字段上：
   *   等待期间用户已经改了输入（尚未提交），旧的拒绝说的不是新值。
   */
  private async publishRowState(
    key: string,
    generation: number,
    startedAt: number,
    state: RowState | null,
    rejected?: { errors: ValidationError.WithFieldTree[]; value: string },
  ): Promise<void> {
    if (this.writeGenerations.get(key) !== generation) {
      return;
    }

    await this.holdSavingState(startedAt);
    if (this.writeGenerations.get(key) !== generation) {
      return;
    }

    if (rejected?.errors.length && this.values()[key] === rejected.value) {
      this.serverErrors.update((current) => ({ ...current, [key]: rejected.errors }));
    }
    if (state === null) {
      this.clearRowState(key);
    } else if (state.status === 'saved') {
      this.markSaved(key, generation);
    } else {
      this.setRowState(key, state);
    }
  }

  /**
   * 成功状态是暂时的：留一小会儿让人看见，然后回到常态。只清本次写入的提示：之后那次写入的提示
   * 按它自己的时长停留。
   */
  private markSaved(key: string, generation: number): void {
    this.setRowState(key, { status: 'saved' });
    setTimeout(() => {
      if (
        this.writeGenerations.get(key) === generation &&
        this.rowState()[key]?.status === 'saved'
      ) {
        this.rowState.update((current) => {
          const next = { ...current };
          delete next[key];
          return next;
        });
      }
    }, SAVED_HINT_MS);
  }
}

/** 组织与部署都没设时由设备决定的设置（语言与时区）：占位文案要说清值从哪层来。 */
function isDeviceDefaulted(setting: SettingOutputDto): boolean {
  const control = SETTING_CONTROLS[setting.name];
  return control === 'language' || control === 'timeZone';
}

/**
 * 表单与行状态的键。同一项设置在两个作用域里各有独立的值：同名共用一份会让个人偏好的未保存输入
 * 出现在系统默认值的输入框里。
 */
function draftKey(setting: SettingOutputDto, scope: SettingScope): string {
  return `${scope}:${setting.name}`;
}

/** 快照里本层的覆盖值，未覆盖为空串。进程级设置存在宿主的租户层那一行上，因此系统页同样读 tenantValue。 */
function storedValueOf(setting: SettingOutputDto, scope: SettingScope): string {
  return (scope === 'account' ? setting.userValue : setting.tenantValue) ?? '';
}

/** 整组都是进程级设置（与每行"全实例生效"徽章同一判据）；空组不算，没有行可说明。 */
function isHostScopeOnly(settings: readonly SettingOutputDto[]): boolean {
  return settings.length > 0 && settings.every((setting) => setting.allowsHostScope);
}
