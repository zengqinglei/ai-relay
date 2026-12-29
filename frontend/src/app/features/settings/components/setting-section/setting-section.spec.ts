import {
  HttpClient,
  HttpErrorResponse,
  HttpRequest,
  provideHttpClient,
} from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import {
  ApplicationRef,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { TranslocoLoader, TranslocoService } from '@jsverse/transloco';
import { toast } from '@spartan-ng/brain/sonner';
// prettier-ignore
import { EMPTY, firstValueFrom, ignoreElements,
  of,
  Subject, throwError, timer } from 'rxjs';
import { page, userEvent } from 'vitest/browser';

import { ApplicationHttpError } from '../../../../core/errors/application-http-error';
import { ConfirmService } from '../../../../core/feedback/confirm-service';
import { provideTranslocoTesting } from '../../../../core/i18n/transloco.testing';
import { AuthService } from '../../../../core/services/auth-service';
import { LanguageService } from '../../../../core/services/language-service';
import { SessionContextService } from '../../../../core/services/session-context-service';
import { ThemeService } from '../../../../core/services/theme-service';
import { SettingService } from '../../../../core/settings/setting-service';
import { SettingOutputDto } from '../../../../core/settings/setting.dto';
import { SETTINGS_SECTION_HEADING_LEVEL } from '../../../../core/settings/settings-section-heading-level';
import { rejectedField } from '../../../../core/validation/form-submission.testing';
import {
  expectTouchTarget,
  setCoarsePointer,
  tapAt,
} from '../../../../shared/utils/coarse-pointer.testing';
import { focusWithKeyboard } from '../../../../shared/utils/keyboard-focus.testing';
// prettier-ignore
import {
  ACCOUNT_PREFERENCE_SETTINGS,
  ACCOUNT_PREFERENCE_SOURCE,
  AccountPreferenceSetting,
  AccountPreferenceSource,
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
  SettingDependency,
  SettingSectionDeclaration,
  SettingValueLabel,
} from '../../setting-choices';
import { SETTING_WRITE_GUARD, SettingsPageState } from '../../settings-page-state';
import { SettingSection } from './setting-section';
import { EmailTest } from './widgets/email-test/email-test';

/** 日志级别的候选值，与后端定义的 `allowedValues` 一致：下拉的候选项只认后端下发的这一份。 */
const LOG_LEVELS = ['Trace', 'Debug', 'Information', 'Warning', 'Error', 'Critical'];

/**
 * 验取值开放的设置链路（文本框）：刻意用不在声明表里的设置名、不带候选值，
 * 免得它日后登记专用控件时整批变红。
 */
function row(overrides: Partial<SettingOutputDto> = {}): SettingOutputDto {
  return {
    name: 'Display.FreeTextProbe',
    displayName: '自由文本设置',
    group: 'Other',
    groupDisplayName: '其他',
    userValue: null,
    tenantValue: null,
    defaultValue: 'probe-default',
    allowsTenantScope: true,
    allowsUserScope: true,
    allowsHostScope: false,
    minimum: null,
    maximum: null,
    canManage: true,
    ...overrides,
  };
}

/**
 * 用例的公共提供者。{@link SettingsPageState} 一构造就取一次设置，每个用例开头先应答那次 GET。
 * 断言译文的用例传自己的词条加载器，其余用例词条为空、文案回落成键名。
 */
function pageProviders(loader?: TranslocoLoader): unknown[] {
  return [
    provideHttpClient(),
    provideHttpClientTesting(),
    provideRouter([]),
    SettingsPageState,
    // 会话服务各项目不同，共享 spec 不构造它：刷新入口的桩直接取设置，用例照常应答那次 GET
    {
      provide: SessionContextService,
      useFactory: () => {
        const http = inject(HttpClient);
        return {
          refreshSettings: () => firstValueFrom(http.get<SettingOutputDto[]>('/api/v1/settings')),
        };
      },
    },
    { provide: ACCOUNT_PREFERENCE_SOURCE, useClass: PreferenceSourceStub },
    ...provideTranslocoTesting(['en'], loader),
  ];
}

type PreferenceField = AccountPreferenceSetting['field'];
type PreferenceValues = Readonly<Record<PreferenceField, string | null>>;

/**
 * 偏好行的读写来源（{@link ACCOUNT_PREFERENCE_SOURCE}）的桩：共享 spec 不绑定项目的偏好服务。写入默认成功，
 * 按写入值更新覆盖，清除时生效值回落到组织值；用例可以改写 `write` 的结果。
 */
class PreferenceSourceStub implements AccountPreferenceSource {
  readonly preferences = signal<PreferenceValues | null>(null);
  readonly overrides = signal<PreferenceValues | null>(null);
  readonly known = computed(() => this.preferences() !== null);
  /** 本人没有覆盖时的生效值（组织值或代码默认），清除覆盖后回落到它。 */
  organization: Partial<Record<PreferenceField, string | null>> = {};
  readonly write = vi.fn(
    async (
      field: PreferenceField,
      value: string | null,
    ): ReturnType<AccountPreferenceSource['write']> => {
      this.overrides.update((current) => current && { ...current, [field]: value });
      this.preferences.update(
        (current) => current && { ...current, [field]: value ?? this.organization[field] ?? null },
      );
      return { status: 'saved' };
    },
  );
}

const preferenceSource = () => TestBed.inject(ACCOUNT_PREFERENCE_SOURCE) as PreferenceSourceStub;

/**
 * 个人页的账户偏好不取设置快照，而取偏好来源：把用例写成快照行的语言、时区、外观折算成来源里的偏好。
 * 生效值按 个人 → 组织 → 代码默认 回落，与持有方一致。
 */
function seedPreferences(settings: readonly SettingOutputDto[]): void {
  const source = preferenceSource();
  const preferences: Record<string, string | null> = {};
  const overrides: Record<string, string | null> = {};
  for (const { field, name } of STUB_PREFERENCE_ROWS) {
    const setting = settings.find((candidate) => candidate.name === name);
    const organization = setting ? (setting.tenantValue ?? setting.defaultValue) : null;
    source.organization[field] = organization;
    overrides[field] = setting?.userValue ?? null;
    preferences[field] = setting?.userValue ?? organization;
  }
  source.overrides.set(overrides as PreferenceValues);
  source.preferences.set(preferences as PreferenceValues);
}

/*
 * 用例自带的声明表：共享 spec 不依赖项目 `setting-choices.ts` 的内容。每个用例前换成下面这一份、用例后换回；
 * 设置名沿用模板的示例，只是测试数据。
 */
const STUB_VALUE_LABELS: Record<string, SettingValueLabel> = {
  'Display.Theme': 'theme.mode',
};
const STUB_VALUE_DESCRIPTIONS: Record<string, string> = {
  'Logging.MinimumLevel': 'settings.logLevelHints',
};
const STUB_DESCRIPTIONS: Record<string, string> = {
  'Telemetry.Export.Enabled': 'settings.settingHints.telemetryExportEnabled',
  'Telemetry.Export.Endpoint': 'settings.settingHints.telemetryExportEndpoint',
  'Telemetry.Export.Headers': 'settings.settingHints.telemetryExportHeaders',
};
const STUB_CONTROLS: Record<string, SettingControl> = {
  'Display.Language': 'language',
  'Display.TimeZone': 'timeZone',
  'Display.Theme': 'theme',
};
const STUB_PREFERENCE_ROWS = [
  { field: 'language', name: 'Display.Language', allowedValues: ['en', 'zh-CN'] },
  { field: 'timeZone', name: 'Display.TimeZone' },
  { field: 'theme', name: 'Display.Theme', allowedValues: ['light', 'system', 'dark'] },
] as readonly AccountPreferenceSetting[];

/** 换掉一张声明表的全部条目，返回换回去的函数。 */
function swapTable(table: object, entries: object): () => void {
  const target = table as Record<string, unknown>;
  const saved = { ...target };
  const fill = (source: object) => {
    for (const key of Object.keys(target)) delete target[key];
    Object.assign(target, source);
  };
  fill(entries);
  return () => fill(saved);
}

/** 换掉分节声明，返回换回去的函数。 */
function swapSections(sections: readonly SettingSectionDeclaration[]): () => void {
  const target = SETTING_SECTIONS as SettingSectionDeclaration[];
  const saved = [...target];
  target.splice(0, target.length, ...sections);
  return () => void target.splice(0, target.length, ...saved);
}

/** 换掉偏好行，返回换回去的函数。 */
function swapPreferenceRows(rows: readonly AccountPreferenceSetting[]): () => void {
  const target = ACCOUNT_PREFERENCE_SETTINGS as AccountPreferenceSetting[];
  const saved = [...target];
  target.splice(0, target.length, ...rows);
  return () => void target.splice(0, target.length, ...saved);
}

let restoreDeclarations: (() => void)[] = [];

beforeEach(() => {
  restoreDeclarations = [
    swapTable(SETTING_VALUE_LABELS, STUB_VALUE_LABELS),
    swapTable(SETTING_VALUE_DESCRIPTIONS, STUB_VALUE_DESCRIPTIONS),
    swapTable(SETTING_DESCRIPTIONS, STUB_DESCRIPTIONS),
    swapTable(SETTING_CONTROLS, STUB_CONTROLS),
    swapTable(SETTING_DEPENDENCIES, {}),
    // 分节、单位、确认与测试默认不登记：其余用例按平铺的行断言，各自的用例里再换
    swapSections([]),
    swapTable(SETTING_UNITS, {}),
    swapTable(SETTING_CONFIRMATIONS, {}),
    swapTable(SETTING_TESTS, {}),
    swapPreferenceRows(STUB_PREFERENCE_ROWS),
  ];
});

// 后进先出：用例里再换的一层先换回，最后换回项目原表
afterEach(() =>
  restoreDeclarations
    .splice(0)
    .reverse()
    .forEach((restore) => restore()),
);

/** 设置分区的写入：端点由 `SettingService.saveSetting` 按作用域与层级选，见它自己的 spec。 */
const settingWrite = (request: HttpRequest<unknown>): boolean =>
  request.method === 'PUT' && request.url.startsWith('/api/v1/settings/');

/** 该设置在当前面板上渲染出来了：按行上的设置名标记判定，设置名在界面上刻意不显示。 */
function hasRow(host: HTMLElement, name: string): boolean {
  return host.querySelector(`hlm-field[data-setting-name="${name}"]`) !== null;
}

describe('SettingSection', () => {
  let fixture: ComponentFixture<SettingSection>;
  let http: HttpTestingController;

  const input = () =>
    fixture.nativeElement.querySelector(
      '[data-testid="setting-input-Display.FreeTextProbe"]',
    ) as HTMLInputElement;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      imports: [SettingSection],
      providers: [...pageProviders()],
    });
    fixture = TestBed.createComponent(SettingSection);
    http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();

    // 构造时的首次载入
    http.expectOne('/api/v1/settings').flush([row()]);
    await fixture.whenStable();
    fixture.detectChanges();
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
  });

  afterEach(() => {
    try {
      http.verify();
    } finally {
      try {
        fixture.destroy();
      } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    }
  });

  /** 输入并提交：先 `input` 更新草稿，再 `change` 提交，与真人操作顺序一致。 */
  async function typeAndSave(value: string): Promise<void> {
    const field = input();
    field.value = value;
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    field.dispatchEvent(new Event('change'));
    // 写入排进串行队列，请求要等一个微任务才发出——同步 expectOne 会扑空
    await fixture.whenStable();
    fixture.detectChanges();
  }

  /** 推进假时钟越过"保存中"的最短可见时长；用独立的 400 毫秒期望，不从生产常量计算。 */
  async function settleSave(): Promise<void> {
    await vi.advanceTimersByTimeAsync(400);
    await fixture.whenStable();
    fixture.detectChanges();
  }

  /** 完成写入后的 PUT，并把控制权交回微任务队列，让随后的 GET 真正发出。 */
  async function flushSave(): Promise<void> {
    http.expectOne(settingWrite).flush(null);
    await fixture.whenStable();
  }

  // 写入期间那一行要有状态，而输入框**不跟着禁用**：提交发生在失焦或回车时，
  // 光标往往还在框里，禁用会当场把焦点弹走、接着输入的字也丢了。
  it('shows a saving state on that row without freezing the text input', async () => {
    await typeAndSave('UTC');

    const host = fixture.nativeElement as HTMLElement;
    expect(input().disabled).toBe(false);
    expect(host.querySelector('hlm-spinner')).toBeTruthy();

    await flushSave();
    http.expectOne('/api/v1/settings').flush([row({ userValue: 'UTC' })]);
    await vi.advanceTimersByTimeAsync(399);
    fixture.detectChanges();
    expect(host.querySelector('hlm-spinner')).toBeTruthy();
    await vi.advanceTimersByTimeAsync(1);
    await fixture.whenStable();
    fixture.detectChanges();

    // 写完转圈消失，换成一次绿色对勾（用图标判定：hlm-spinner 自己也带 role=status）
    expect(host.querySelector('hlm-spinner')).toBeNull();
    expect(host.querySelector('ng-icon[name="lucideCircleCheck"]')).toBeTruthy();
    await vi.advanceTimersByTimeAsync(1999);
    fixture.detectChanges();
    expect(host.querySelector('ng-icon[name="lucideCircleCheck"]')).toBeTruthy();
    await vi.advanceTimersByTimeAsync(1);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(host.querySelector('ng-icon[name="lucideCircleCheck"]')).toBeNull();
  });

  /**
   * 写入期间本行控件照常可用、焦点留在原处：禁用会把焦点弹到页面上，键盘与读屏用户得从头找回来。
   * 以偏离回落值时出现的“恢复默认”断言。
   */
  it('keeps the row controls enabled and focused while it saves', async () => {
    const restoreButton = () =>
      (fixture.nativeElement as HTMLElement).querySelector(
        '[data-testid="setting-restore-Display.FreeTextProbe"]',
      ) as HTMLButtonElement;
    await typeAndSave('own-value');
    await flushSave();
    http.expectOne('/api/v1/settings').flush([row({ userValue: 'own-value' })]);
    await settleSave();

    restoreButton().focus();
    restoreButton().click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('hlm-spinner')).toBeTruthy();
    expect(input().disabled).toBe(false);

    await flushSave();
    http.expectOne('/api/v1/settings').flush([row()]);
    await settleSave();

    // 恢复后本层没有覆盖值，入口随之消失
    expect(restoreButton()).toBeNull();
    expect(input().disabled).toBe(false);
  });

  // 写入在途时再改一次：两次按序写入，以最后一次为准。前一次刷新的快照不能把控件拨回旧值，
  // 也不能提前报"已保存"——那时最后一次还没写完。
  it('queues a second change on the same row and reports only the latest write', async () => {
    const host = fixture.nativeElement as HTMLElement;
    await typeAndSave('UTC');
    await typeAndSave('Asia/Tokyo');

    const first = http.expectOne(settingWrite);
    expect(first.request.body).toEqual({ name: 'Display.FreeTextProbe', value: 'UTC' });
    first.flush(null);
    await fixture.whenStable();
    http.expectOne('/api/v1/settings').flush([row({ userValue: 'UTC' })]);
    await vi.advanceTimersByTimeAsync(400);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(input().value).toBe('Asia/Tokyo');
    expect(host.querySelector('ng-icon[name="lucideCircleCheck"]')).toBeNull();
    expect(host.querySelector('hlm-spinner')).toBeTruthy();

    const second = http.expectOne(settingWrite);
    expect(second.request.body).toEqual({ name: 'Display.FreeTextProbe', value: 'Asia/Tokyo' });
    second.flush(null);
    await fixture.whenStable();
    http.expectOne('/api/v1/settings').flush([row({ userValue: 'Asia/Tokyo' })]);
    await settleSave();

    expect(input().value).toBe('Asia/Tokyo');
    expect(host.querySelector('ng-icon[name="lucideCircleCheck"]')).toBeTruthy();
  });

  // 前一次写入补足"保存中"的等待期间又提交了一次：等待结束时前一次的结果不能盖住正在保存的这一次
  it('keeps the saving state when an earlier write finishes waiting while a later one is pending', async () => {
    const host = fixture.nativeElement as HTMLElement;
    await typeAndSave('UTC');
    await flushSave();
    http.expectOne('/api/v1/settings').flush([row({ userValue: 'UTC' })]);
    await vi.advanceTimersByTimeAsync(100);

    await typeAndSave('Asia/Tokyo');
    await vi.advanceTimersByTimeAsync(300);
    fixture.detectChanges();

    expect(host.querySelector('hlm-spinner')).toBeTruthy();
    expect(host.querySelector('ng-icon[name="lucideCircleCheck"]')).toBeNull();
    const second = http.expectOne(settingWrite);
    expect(second.request.body).toEqual({ name: 'Display.FreeTextProbe', value: 'Asia/Tokyo' });
    second.flush(null);
    await fixture.whenStable();
    http.expectOne('/api/v1/settings').flush([row({ userValue: 'Asia/Tokyo' })]);
    await settleSave();
    expect(host.querySelector('ng-icon[name="lucideCircleCheck"]')).toBeTruthy();
  });

  it('does not report an earlier failure while a later write of the row is pending', async () => {
    const host = fixture.nativeElement as HTMLElement;
    await typeAndSave('UTC');
    http.expectOne(settingWrite).flush('boom', { status: 500, statusText: 'Server Error' });
    await vi.advanceTimersByTimeAsync(100);

    await typeAndSave('Asia/Tokyo');
    await vi.advanceTimersByTimeAsync(300);
    fixture.detectChanges();

    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('hlm-spinner')).toBeTruthy();
    await flushSave();
    http.expectOne('/api/v1/settings').flush([row({ userValue: 'Asia/Tokyo' })]);
    await settleSave();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(input().value).toBe('Asia/Tokyo');
  });

  // A→B→A：第一笔 A 写完时，草稿里的 A 属于第三笔，不能被当成自己的清掉，否则第二笔的快照把控件拨回 B
  it('keeps the latest value through a write sequence that returns to an earlier value', async () => {
    await typeAndSave('UTC');
    await typeAndSave('Asia/Tokyo');
    await typeAndSave('UTC');

    const writes: string[] = [];
    for (const snapshot of ['UTC', 'Asia/Tokyo']) {
      const put = http.expectOne(settingWrite);
      writes.push(put.request.body.value);
      put.flush(null);
      await fixture.whenStable();
      http.expectOne('/api/v1/settings').flush([row({ userValue: snapshot })]);
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();

      expect(input().value).toBe('UTC');
    }

    const last = http.expectOne(settingWrite);
    writes.push(last.request.body.value);
    last.flush(null);
    await fixture.whenStable();
    http.expectOne('/api/v1/settings').flush([row({ userValue: 'UTC' })]);
    await settleSave();

    expect(writes).toEqual(['UTC', 'Asia/Tokyo', 'UTC']);
    expect(input().value).toBe('UTC');
  });

  // 两次先后成功：前一次"已保存"的清理不能提前清掉后一次的提示，各自停留 2 秒
  it('keeps the latest saved hint for its own duration after an earlier save', async () => {
    const host = fixture.nativeElement as HTMLElement;
    const saved = () => host.querySelector('ng-icon[name="lucideCircleCheck"]');
    await typeAndSave('UTC');
    await flushSave();
    http.expectOne('/api/v1/settings').flush([row({ userValue: 'UTC' })]);
    await settleSave();
    await vi.advanceTimersByTimeAsync(500);

    await typeAndSave('Asia/Tokyo');
    await flushSave();
    http.expectOne('/api/v1/settings').flush([row({ userValue: 'Asia/Tokyo' })]);
    await settleSave();
    // 越过前一次提示的 2 秒（它在 400ms 出现），后一次的提示（900ms 起计）还在
    await vi.advanceTimersByTimeAsync(1150);
    fixture.detectChanges();
    expect(saved()).toBeTruthy();

    await vi.advanceTimersByTimeAsync(900);
    fixture.detectChanges();
    expect(saved()).toBeNull();
  });

  // 回车提交后光标还在输入框里，用户可以接着改；先前那次写入完成时清草稿不能抹掉新输入。
  it('keeps newer input when an earlier save completes', async () => {
    await typeAndSave('UTC');

    // 写入在途，用户接着改（还没提交）
    const field = input();
    field.value = 'Asia/Tokyo';
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    await flushSave();
    http.expectOne('/api/v1/settings').flush([row({ userValue: 'UTC' })]);
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();

    // 新输入必须还在：清草稿只该清掉"本次写入的那个值"
    expect(input().value).toBe('Asia/Tokyo');
  });

  // 草稿输入带空格、服务端存的是裁剪后的值：只有草稿真的被清掉，输入框才会显示
  // 服务端那份。两边都用同一个字符串的话，草稿留着也看不出来，这条用例会静默变绿。
  it('clears the draft only after the refreshed snapshot arrives', async () => {
    await typeAndSave('  UTC  ');

    const put = http.expectOne(settingWrite);
    expect(put.request.body).toEqual({ name: 'Display.FreeTextProbe', value: 'UTC' });
    put.flush(null);
    await fixture.whenStable();

    http.expectOne('/api/v1/settings').flush([row({ userValue: 'UTC' })]);
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();

    // 草稿没清掉的话这里会是带空格的原始输入
    expect(input().value).toBe('UTC');
    expect(input().disabled).toBe(false);
  });

  // 失败就地报在那一行上，不弹 toast：反馈要落在用户刚碰的那个控件下面。
  it('reports a failed save inline on the row', async () => {
    await typeAndSave('UTC');
    http.expectOne(settingWrite).flush('boom', { status: 500, statusText: 'Server Error' });
    await fixture.whenStable();
    await settleSave();

    const alert = (fixture.nativeElement as HTMLElement).querySelector('[role="alert"]');
    expect(alert).toBeTruthy();
    // 红叉之外必须带上原因：只有一个叉，用户既不知道是值不合法还是没权限，也就无从修正
    expect(alert?.querySelector('ng-icon[name="lucideCircleX"]')).toBeTruthy();
    expect(alert?.textContent?.trim().length).toBeGreaterThan(0);
  });

  // PUT 成功、刷新失败：库里已经是新值，界面不能退回旧值。
  it('keeps the typed value when the refresh after a successful save fails', async () => {
    await typeAndSave('UTC');
    await flushSave();
    http.expectOne('/api/v1/settings').flush('boom', { status: 500, statusText: 'Server Error' });
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();

    expect(input().value).toBe('UTC');
    // 写入链路已结束，控件重新可用
    expect(input().disabled).toBe(false);
  });
});

/** 控件按真实响应形态判定：服务端省掉值为 null 的属性，非数值型设置不带 `minimum` / `maximum`。 */
describe('SettingSection input kinds', () => {
  async function render(settings: SettingOutputDto[]): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      imports: [SettingSection],
      providers: [...pageProviders()],
    });
    const fixture = TestBed.createComponent(SettingSection);
    fixture.detectChanges();
    TestBed.inject(HttpTestingController).expectOne('/api/v1/settings').flush(settings);
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  const inputOf = (host: HTMLElement, name: string) =>
    host.querySelector(`[data-testid="setting-input-${name}"]`) as HTMLInputElement;

  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('renders a text box when the range fields are absent from the response', async () => {
    const text: SettingOutputDto = row({ name: 'Email.SmtpHost' });
    delete text.minimum;
    delete text.maximum;

    const host = await render([text]);

    expect(inputOf(host, 'Email.SmtpHost').type).toBe('text');
    expect(inputOf(host, 'Email.SmtpHost').getAttribute('inputmode')).toBeNull();
  });

  it('renders a number box with bounds when the setting has a range', async () => {
    const host = await render([row({ name: 'Email.SmtpPort', minimum: 1, maximum: 65535 })]);

    expect(inputOf(host, 'Email.SmtpPort').type).toBe('number');
    expect(inputOf(host, 'Email.SmtpPort').getAttribute('max')).toBe('65535');
  });
});

/** 首次加载失败与"没有可配置项"分开表达：说出原因、给重试，重试成功后渲染设置。 */
/** 设置行左右排：长连续文本在内容列内折行，控件留在列表内并按内容块垂直居中。 */
describe('SettingSection row layout', () => {
  const name = 'Display.FreeTextProbe';
  const longLabel =
    'ExternalLogin.Github.ClientSecretWithAVeryLongContinuousIdentifierThatHasNoSpaces';

  afterEach(() => TestBed.inject(HttpTestingController).verify());

  // 名称单行，放不下时省略，悬停或聚焦（截断时名称可聚焦）显示全名；控件留在本行右侧，不被挤出列表
  it('keeps a long name on one line with an ellipsis and the control beside it', async () => {
    TestBed.configureTestingModule({
      imports: [SettingSection],
      providers: [...pageProviders()],
    });
    const fixture = TestBed.createComponent(SettingSection);
    const host = fixture.nativeElement as HTMLElement;
    // 448px 正是输入类控件开始左右排的宽度，左列最窄
    host.style.display = 'block';
    host.style.width = '448px';
    fixture.detectChanges();
    TestBed.inject(HttpTestingController)
      .expectOne('/api/v1/settings')
      .flush([row({ name, displayName: longLabel })]);
    await fixture.whenStable();
    fixture.detectChanges();

    const group = host.querySelector('[data-slot="field-group"]')!.getBoundingClientRect();
    const content = host.querySelector('[data-slot="field-content"]')!.getBoundingClientRect();
    const input = host
      .querySelector(`[data-testid="setting-input-${name}"]`)!
      .getBoundingClientRect();
    const label = host.querySelector<HTMLLabelElement>(`label[for="${name}"]`)!;
    const text = label.querySelector('span')!;

    // 左右排，控件没有被挤出列表
    expect(input.left).toBeGreaterThan(content.right - 0.5);
    expect(input.right).toBeLessThanOrEqual(group.right + 0.5);
    // 单行省略：文字比可见宽度长，名称只占一行，与控件中线对齐
    expect(text.scrollWidth).toBeGreaterThan(text.clientWidth);
    expect(label.getBoundingClientRect().height).toBeLessThan(input.height);
    // 截断时名称可聚焦，悬停与聚焦经 Tooltip 显示全名
    await vi.waitFor(() => expect(label.getAttribute('tabindex')).toBe('0'));
    label.focus();
    await vi.waitFor(() =>
      expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(longLabel),
    );
  });
});

describe('SettingSection load failure', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('shows a skeleton until the first load settles', async () => {
    TestBed.configureTestingModule({
      imports: [SettingSection],
      providers: [...pageProviders()],
    });
    const fixture = TestBed.createComponent(SettingSection);
    fixture.componentRef.setInput('scope', 'system');
    const http = TestBed.inject(HttpTestingController);
    const host = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();

    expect(host.querySelector('app-list-loading [role="status"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="settings-empty"]')).toBeNull();

    http.expectOne('/api/v1/settings').flush([row()]);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(host.querySelector('app-list-loading')).toBeNull();
    expect(hasRow(host, 'Display.FreeTextProbe')).toBe(true);
  });

  it('shows the load failure with retry instead of the empty state, then renders after retry', async () => {
    TestBed.configureTestingModule({
      imports: [SettingSection],
      providers: [...pageProviders()],
    });
    const fixture = TestBed.createComponent(SettingSection);
    const http = TestBed.inject(HttpTestingController);
    const host = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    http
      .expectOne('/api/v1/settings')
      .flush({ detail: 'boom' }, { status: 500, statusText: 'Server Error' });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(host.querySelector('[data-testid="settings-load-error"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="settings-empty"]')).toBeNull();

    host.querySelector<HTMLButtonElement>('[data-testid="settings-load-error"] button')!.click();
    http.expectOne('/api/v1/settings').flush([row()]);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(host.querySelector('[data-testid="settings-load-error"]')).toBeNull();
    expect(hasRow(host, 'Display.FreeTextProbe')).toBe(true);
  });
});

/** 作用域由路由数据经组件输入给出；取错会把私人偏好写成所有人的默认值，因此按渲染出的作用域断言。 */
describe('SettingSection scope', () => {
  async function render(
    settings: SettingOutputDto[],
    inputs: Record<string, unknown> = {},
  ): Promise<ComponentFixture<SettingSection>> {
    TestBed.configureTestingModule({
      imports: [SettingSection],
      providers: [...pageProviders()],
    });
    const fixture = TestBed.createComponent(SettingSection);
    for (const [name, value] of Object.entries(inputs)) {
      fixture.componentRef.setInput(name, value);
    }
    fixture.detectChanges();
    TestBed.inject(HttpTestingController).expectOne('/api/v1/settings').flush(settings);
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  const scoped = [
    row({ name: 'Account.Only', allowsTenantScope: false }),
    row({ name: 'System.Only', allowsUserScope: false }),
  ];

  const panel = (fixture: ComponentFixture<SettingSection>) =>
    fixture.nativeElement.querySelector('[data-testid="settings-panel"]') as HTMLElement;

  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('lists only settings that allow a user override at account scope', async () => {
    const fixture = await render(scoped, { scope: 'account' });

    expect(panel(fixture).dataset['scope']).toBe('account');
    expect(hasRow(panel(fixture), 'Account.Only')).toBe(true);
    expect(hasRow(panel(fixture), 'System.Only')).toBe(false);
  });

  // 进程级设置（日志级别之类）两个层级标记都是 false：只按 allowsTenantScope 过滤
  // 会把它们全漏掉，界面上一项运维设置都看不到，而后端明明下发了。
  it('lists process-level settings at system scope as well', async () => {
    const fixture = await render(
      [
        row({
          name: 'Logging.MinimumLevel',
          allowsTenantScope: false,
          allowsUserScope: false,
          allowsHostScope: true,
        }),
      ],
      { scope: 'system' },
    );

    expect(hasRow(fixture.nativeElement as HTMLElement, 'Logging.MinimumLevel')).toBe(true);
  });

  it('lists only settings that allow a default value at system scope', async () => {
    const fixture = await render(scoped, { scope: 'system' });

    expect(panel(fixture).dataset['scope']).toBe('system');
    expect(hasRow(panel(fixture), 'System.Only')).toBe(true);
    expect(hasRow(panel(fixture), 'Account.Only')).toBe(false);
  });

  // 路由没写 scope 时按账户处理：宁可让人看到自己的偏好，也不要默认打开写全租户的那一页。
  it('falls back to account scope when no scope is declared', async () => {
    const fixture = await render(scoped);

    expect(panel(fixture).dataset['scope']).toBe('account');
  });
});

/** 分组由后端下发的分组标识驱动，前端不另列清单。 */
describe('SettingSection groups', () => {
  const grouped = [
    row({ name: 'Display.TimeZone', group: 'Display', groupDisplayName: '显示' }),
    row({ name: 'Display.Language', group: 'Display', groupDisplayName: '显示' }),
    row({ name: 'Logging.MinimumLevel', group: 'Operations', groupDisplayName: '运维' }),
    row({ name: 'Notify.Probe', group: 'NotificationPreferences', groupDisplayName: '通知' }),
  ];

  async function render(inputs: Record<string, unknown>): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      imports: [SettingSection],
      providers: [...pageProviders()],
    });
    seedPreferences(grouped);
    const fixture = TestBed.createComponent(SettingSection);
    for (const [name, value] of Object.entries(inputs)) {
      fixture.componentRef.setInput(name, value);
    }
    fixture.detectChanges();
    TestBed.inject(HttpTestingController).expectOne('/api/v1/settings').flush(grouped);
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  const sectionsOf = (host: HTMLElement) =>
    [...host.querySelectorAll<HTMLElement>('[data-testid="settings-group-section"]')].map(
      (section) => section.dataset['group'],
    );

  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('renders all groups in backend order with headings when no group is given', async () => {
    const host = await render({});

    expect(sectionsOf(host)).toEqual(['Display', 'Operations', 'NotificationPreferences']);
    // 偏好分组的名称是前端词条（资源服务的设置快照里没有这一组）；单测词条为空，回落成键名
    expect([...host.querySelectorAll('h4')].map((h) => h.textContent?.trim())).toEqual([
      'settings.preferences.group',
      '运维',
      '通知',
    ]);
    // 分组标题下一条实线，组内的节标题行是虚线
    const groupTitle = getComputedStyle(
      host.querySelector('[data-testid="settings-group-section"] > div')!,
    );
    expect([groupTitle.borderBottomStyle, groupTitle.borderBottomWidth]).toEqual(['solid', '1px']);
  });

  // 系统设置的每个面板就是一个分组：URL 里是短横线写法，单组时不重复出分组标题（面板标题已经有了）
  it('renders only the specified group without a group heading', async () => {
    const host = await render({ group: 'notification-preferences' });

    expect(sectionsOf(host)).toEqual(['NotificationPreferences']);
    expect(host.querySelector('h4')).toBeNull();
  });

  // 有专属面板的分组从通用面板里排除，免得同一项设置出现在两个面板上
  it('skips excluded groups', async () => {
    const host = await render({ exclude: ['NotificationPreferences'] });

    expect(sectionsOf(host)).toEqual(['Display', 'Operations']);
  });
});

/**
 * 进程级设置的生效范围：整组都是时由外壳在面板标题旁说明，分区里不再重复；混有其他层级时并入那几行名称旁的信息图标
 * （说明 → 生效范围 → 末行默认），一行只一个图标。
 */
describe('SettingSection host scope hint', () => {
  const hostRow = (name: string, group: string) =>
    row({
      name,
      group,
      groupDisplayName: group,
      allowsTenantScope: false,
      allowsUserScope: false,
      allowsHostScope: true,
    });

  async function render(settings: SettingOutputDto[]): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      imports: [SettingSection],
      providers: [...pageProviders()],
    });
    const fixture = TestBed.createComponent(SettingSection);
    fixture.componentRef.setInput('scope', 'system');
    fixture.detectChanges();
    TestBed.inject(HttpTestingController).expectOne('/api/v1/settings').flush(settings);
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  const sectionOf = (host: HTMLElement, group: string) =>
    host.querySelector<HTMLElement>(
      `[data-testid="settings-group-section"][data-group="${group}"]`,
    )!;
  const hostScopeLine = /^(settings\.hostScope\.hint|One value for the whole system.*)$/;
  const hostScopeHints = (section: HTMLElement) =>
    [...section.querySelectorAll('hlm-field[data-setting-name]')].filter((field) =>
      (
        field.querySelector(`[id="${field.getAttribute('data-setting-name')}-hint"]`)
          ?.textContent ?? ''
      )
        .split('\n')
        .some((line) => hostScopeLine.test(line.trim())),
    ).length;

  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('adds nothing inside the group when every setting in it is process-wide', async () => {
    const host = await render([
      hostRow('Logging.ProbeA', 'Operations'),
      hostRow('Logging.ProbeB', 'Operations'),
      row({ name: 'Display.Probe', group: 'Display', groupDisplayName: 'Display' }),
    ]);

    expect(hostScopeHints(sectionOf(host, 'Operations'))).toBe(0);
    expect(hostScopeHints(sectionOf(host, 'Display'))).toBe(0);
    expect(host.querySelector('[hlmBadge]')).toBeNull();
  });

  it('folds the scope of each process-wide row into its single info icon when the group mixes scopes', async () => {
    const host = await render([
      { ...hostRow('Logging.ProbeA', 'Operations'), defaultValue: 'deploy-a' },
      row({ name: 'Logging.TenantProbe', group: 'Operations', groupDisplayName: 'Operations' }),
      { ...hostRow('Logging.ProbeB', 'Operations'), defaultValue: 'deploy-b' },
    ]);
    const section = sectionOf(host, 'Operations');

    expect(hostScopeHints(section)).toBe(2);
    const probe = section.querySelector<HTMLElement>(
      'hlm-field[data-setting-name="Logging.ProbeA"]',
    )!;
    expect(probe.querySelectorAll('[data-testid="info-hint"]')).toHaveLength(1);
    // 弹层与隐藏描述同一段：生效范围在前，末行是默认值
    probe.querySelector<HTMLElement>('[data-testid="info-hint"]')!.click();
    const popover = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-testid="info-hint-popover"]');
      expect(element).not.toBeNull();
      return element!;
    });
    const lines = (popover.textContent ?? '')
      .trim()
      .split('\n')
      .map((line) => line.trim());
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(hostScopeLine);
    expect(lines[1]).toMatch(/^(settings\.defaultValue|Default: deploy-a)$/);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    const tenant = section.querySelector<HTMLElement>(
      'hlm-field[data-setting-name="Logging.TenantProbe"]',
    )!;
    expect(tenant.querySelectorAll('[data-testid="info-hint"]')).toHaveLength(1);
  });

  // 延迟只在刚改完时有意义：进程级的行保存成功时说明多久在所有服务器生效，其他层级只说已保存
  it('tells when a process-wide change reaches every server, only for process-wide rows', async () => {
    // 本层有偏离默认的值，才有“恢复默认”可点
    const settings = [
      { ...hostRow('Logging.ProbeA', 'Operations'), tenantValue: 'own' },
      row({
        name: 'Logging.TenantProbe',
        group: 'Operations',
        groupDisplayName: 'Operations',
        tenantValue: 'own',
      }),
    ];
    TestBed.configureTestingModule({ imports: [SettingSection], providers: [...pageProviders()] });
    const fixture = TestBed.createComponent(SettingSection);
    const http = TestBed.inject(HttpTestingController);
    fixture.componentRef.setInput('scope', 'system');
    fixture.detectChanges();
    http.expectOne('/api/v1/settings').flush(settings);
    await fixture.whenStable();
    fixture.detectChanges();

    const statusAfterReset = async (name: string) => {
      const host = fixture.nativeElement as HTMLElement;
      const reset = host.querySelector<HTMLButtonElement>(
        `[data-testid="setting-restore-${name}"]`,
      )!;
      const field = reset.closest('hlm-field')!;
      reset.click();
      await fixture.whenStable();
      http.expectOne(settingWrite).flush(null);
      await fixture.whenStable();
      http.expectOne('/api/v1/settings').flush(settings);
      await vi.waitFor(
        () => {
          fixture.detectChanges();
          // 等到成功的末态：保存中（saving / Saving…）不算
          expect(field.querySelector('[role="status"]')?.textContent?.trim()).toMatch(
            /^(settings\.saved|settings\.savedEverywhere|Saved.*)$/,
          );
        },
        { timeout: 3000 },
      );
      return field.querySelector('[role="status"]')!.textContent!.trim();
    };

    // 本地化形态的单测词条为空、文案回落成键名；不含本地化时是英文原文
    const everywhere = /savedEverywhere|every server/;
    expect(await statusAfterReset('Logging.ProbeA')).toMatch(everywhere);
    expect(await statusAfterReset('Logging.TenantProbe')).toMatch(/^(settings\.saved|Saved)$/);
  });
});

/** 开关没有占位符，本层未覆盖时显示继承来的生效值。 */
/**
 * 语言与时区：占位只写正在生效的值，值从哪层来写在标签后面的说明里（个人页继承到的是"跟随组织"，
 * 系统页继承到的是"部署默认"，用设备探测值时是"跟随系统"）。拼进一个占位时固定宽度放不下，
 * 被省略的正是值。系统页不显示管理员自己这台设备的探测值。
 */
/**
 * 只读设置（如系统必达的通知）：布尔为按默认值勾选的禁用开关，其他类型写默认值；不给恢复默认，
 * 信息图标写“此设置无法修改”（登记了说明词条的用词条），不写默认行。
 */
describe('SettingSection read-only settings', () => {
  async function render(settings: SettingOutputDto[], scope: 'system' | 'account') {
    TestBed.configureTestingModule({ imports: [SettingSection], providers: [...pageProviders()] });
    const fixture = TestBed.createComponent(SettingSection);
    fixture.componentRef.setInput('scope', scope);
    fixture.detectChanges();
    TestBed.inject(HttpTestingController).expectOne('/api/v1/settings').flush(settings);
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('shows a locked switch at its default without restore', async () => {
    const host = await render(
      [
        row({
          name: 'Notifications.Probe.InApp',
          group: 'Notifications',
          groupDisplayName: 'Notifications',
          isBoolean: true,
          isReadOnly: true,
          defaultValue: 'true',
          allowsTenantScope: false,
          canManage: false,
        }),
      ],
      'account',
    );
    const field = host.querySelector('hlm-field[data-setting-name="Notifications.Probe.InApp"]')!;
    const toggle = field.querySelector<HTMLButtonElement>('[role="switch"]')!;

    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(toggle.disabled).toBe(true);
    expect(field.querySelector('[data-testid^="setting-restore"]')).toBeNull();
    expect(field.querySelectorAll('[data-testid="info-hint"]')).toHaveLength(1);
    expect(document.getElementById('Notifications.Probe.InApp-hint')?.textContent?.trim()).toMatch(
      /^(settings\.readOnly|This setting can't be changed)$/,
    );
  });

  it('writes the default of a read-only value instead of an input', async () => {
    const host = await render(
      [row({ name: 'Display.LockedProbe', isReadOnly: true, defaultValue: 'fixed' })],
      'system',
    );
    const field = host.querySelector('hlm-field[data-setting-name="Display.LockedProbe"]')!;

    expect(
      field
        .querySelector('[data-testid="setting-readonly-Display.LockedProbe"]')
        ?.textContent?.trim(),
    ).toBe('fixed');
    expect(field.querySelector('input')).toBeNull();
    expect(field.querySelector('[data-testid^="setting-restore"]')).toBeNull();
  });
});

describe('SettingSection display placeholders', () => {
  const timeZone = (overrides: Partial<SettingOutputDto>) =>
    row({
      name: 'Display.TimeZone',
      displayName: 'Time zone',
      group: 'Display',
      groupDisplayName: 'Display',
      defaultValue: null,
      ...overrides,
    });

  afterEach(() => TestBed.inject(HttpTestingController).verify());

  async function render(scope: string, setting: SettingOutputDto) {
    TestBed.configureTestingModule({
      imports: [SettingSection],
      providers: [...pageProviders()],
    });
    seedPreferences([setting]);
    const fixture = TestBed.createComponent(SettingSection);
    fixture.componentRef.setInput('scope', scope);
    fixture.detectChanges();
    TestBed.inject(HttpTestingController).expectOne('/api/v1/settings').flush([setting]);
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  /** 触发器上的文字、悬停提示，以及可聚焦按钮经 aria-describedby 读到的说明。 */
  function readRow(host: HTMLElement) {
    const button = host.querySelector<HTMLButtonElement>('button#Display\\.TimeZone')!;
    const describedBy = (button.getAttribute('aria-describedby') ?? '').split(/\s+/);
    return {
      text: button.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      title: host.querySelector('hlm-combobox-trigger')?.getAttribute('title') ?? null,
      // 同组还有语言等行：来源只取时区这一行的
      source:
        button
          .closest('hlm-field')
          ?.querySelector('[data-testid="setting-source"]')
          ?.textContent?.trim() ?? '',
      description: describedBy
        .map((id) => (id ? document.getElementById(id)?.textContent?.trim() : ''))
        .join(' '),
    };
  }

  const ORGANIZATION = /Follows your organization|settings\.followOrganization/;
  const DEPLOYMENT = /Deployment default|settings\.deploymentDefault/;
  const SYSTEM = /Follows your system|settings\.followSystem/;

  it('shows the inherited organization value and names its source beside the label', async () => {
    const fixture = await render('account', timeZone({ tenantValue: 'Asia/Tokyo' }));
    const view = readRow(fixture.nativeElement);

    expect(view.text).toBe('Asia/Tokyo · UTC+9');
    expect(view.title).toBe('Asia/Tokyo · UTC+9');
    expect(view.source).toMatch(ORGANIZATION);
    // 来源在本行常驻描述里，读屏经控件的 aria-describedby 读到它
    expect(view.description).toMatch(ORGANIZATION);
  });

  it('names the organization when the account inherits the deployment baseline', async () => {
    const fixture = await render('account', timeZone({ defaultValue: 'Asia/Tokyo' }));
    const view = readRow(fixture.nativeElement);

    expect(view.text).toBe('Asia/Tokyo · UTC+9');
    expect(view.source).toMatch(ORGANIZATION);
  });

  it('shows the detected device value on the account page when nothing is set', async () => {
    const fixture = await render('account', timeZone({}));
    const view = readRow(fixture.nativeElement);

    expect(view.text.startsWith(`${Intl.DateTimeFormat().resolvedOptions().timeZone} · UTC`)).toBe(
      true,
    );
    expect(view.source).toMatch(SYSTEM);
  });

  it('names the deployment baseline on the system page', async () => {
    const fixture = await render('system', timeZone({ defaultValue: 'Asia/Tokyo' }));
    const view = readRow(fixture.nativeElement);

    expect(view.text).toBe('Asia/Tokyo · UTC+9');
    expect(view.source).toMatch(DEPLOYMENT);
  });

  it("does not present the admin's own device value as the organization's on the system page", async () => {
    const fixture = await render('system', timeZone({}));
    const view = readRow(fixture.nativeElement);

    // 占位本身就是"跟随系统"，说明里不再重复
    expect(view.text).toMatch(SYSTEM);
    expect(view.source).toBe('');
  });

  // 时区名后接此刻的偏移（巴黎随夏令时在 +1 与 +2 之间变）
  it('shows the zone name with its offset for an own value and drops the inherited source', async () => {
    const fixture = await render(
      'account',
      timeZone({ tenantValue: 'Asia/Tokyo', userValue: 'Europe/Paris' }),
    );
    const view = readRow(fixture.nativeElement);

    expect(view.text).toMatch(/^Europe\/Paris · UTC\+[12]$/);
    expect(view.title).toBe(view.text);
    expect(view.source).toBe('');
  });
});

/**
 * 写入状态与继承来源共用标签后面那一处：写入期间显示状态，状态结束后回到来源；
 * 清掉本层的值后来源重新出现。
 */
describe('SettingSection inherited source and save state', () => {
  afterEach(() => {
    vi.useRealTimers();
    TestBed.inject(HttpTestingController).verify();
  });

  it('replaces the source with the save state and brings it back afterwards', async () => {
    const timeZone = (userValue: string | null) =>
      row({
        name: 'Display.TimeZone',
        group: 'Display',
        defaultValue: null,
        tenantValue: 'Asia/Tokyo',
        userValue,
      });
    TestBed.configureTestingModule({
      imports: [SettingSection],
      providers: [...pageProviders()],
    });
    seedPreferences([timeZone('Europe/Paris')]);
    const fixture = TestBed.createComponent(SettingSection);
    const http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.expectOne('/api/v1/settings').flush([]);
    await fixture.whenStable();
    fixture.detectChanges();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const host = fixture.nativeElement as HTMLElement;
    // 同组还有语言等行：来源只取时区这一行的
    const source = () =>
      host
        .querySelector('button#Display\\.TimeZone')!
        .closest('hlm-field')!
        .querySelector('[data-testid="setting-source"]');

    // 本层有值：不写来源
    expect(source()).toBeNull();

    (host.querySelector('[data-testid="setting-restore-Display.TimeZone"]') as HTMLElement).click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(host.querySelector('hlm-spinner')).toBeTruthy();
    expect(source()).toBeNull();

    // 账户偏好交给偏好来源，清除后生效值回落到组织值，不再重取设置快照
    expect(preferenceSource().write).toHaveBeenCalledWith('timeZone', null);
    await fixture.whenStable();
    await vi.advanceTimersByTimeAsync(400);
    fixture.detectChanges();
    expect(host.querySelector('ng-icon[name="lucideCircleCheck"]')).toBeTruthy();
    expect(source()).toBeNull();

    await vi.advanceTimersByTimeAsync(2000);
    fixture.detectChanges();
    expect(host.querySelector('ng-icon[name="lucideCircleCheck"]')).toBeNull();
    expect(source()?.textContent).toMatch(/Follows your organization|settings\.followOrganization/);
  });
});

/**
 * 长值在设置页的固定宽度（`w-64`）里单行省略，箭头留在控件内，悬停提示给出全文。省略由 `styles.css`
 * 按 data-slot 统一处理（上游选择框的值区是 flex，省略号不生效；组合框的值区没有收缩约束），
 * 所以这组用例量的是全局样式加载后的真实几何。
 */
describe('SettingSection long values', () => {
  const LONG = 'America/Argentina/Rio_Gallegos/With_A_Name_Longer_Than_Any_Zone';

  afterEach(() => TestBed.inject(HttpTestingController).verify());

  async function render(settings: SettingOutputDto[]): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      imports: [SettingSection],
      providers: [...pageProviders()],
    });
    seedPreferences(settings);
    const fixture = TestBed.createComponent(SettingSection);
    fixture.componentRef.setInput('scope', 'account');
    fixture.detectChanges();
    TestBed.inject(HttpTestingController).expectOne('/api/v1/settings').flush(settings);
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  const timeZone = (overrides: Partial<SettingOutputDto>) =>
    row({ name: 'Display.TimeZone', group: 'Display', defaultValue: null, ...overrides });
  const logLevel = (overrides: Partial<SettingOutputDto>) =>
    row({
      name: 'Logging.MinimumLevel',
      group: 'Logging',
      defaultValue: null,
      allowedValues: LOG_LEVELS,
      ...overrides,
    });

  /** 值区单行省略、确实溢出，且右缘不压箭头，箭头在控件内。 */
  function expectTruncatedInside(button: HTMLElement, slot: string) {
    const value = button.querySelector<HTMLElement>(`[data-slot="${slot}"]`)!;
    const icon = button.querySelector('ng-icon')!.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    // 宽列表下控件固定 w-64：没进这一档就测不到缺陷
    expect(box.width).toBeCloseTo(256, 0);
    const style = getComputedStyle(value);
    expect(style.display).toBe('block');
    expect(style.textOverflow).toBe('ellipsis');
    expect(value.scrollWidth).toBeGreaterThan(value.clientWidth);
    expect(value.getBoundingClientRect().right).toBeLessThanOrEqual(icon.left + 0.5);
    expect(icon.right).toBeLessThanOrEqual(box.right + 0.5);
  }

  /** 候选里最长的时区名：设置页固定宽度里放不下，偏移得照样完整可见。 */
  const LONG_ZONE = 'America/Argentina/Rio_Gallegos';

  /** 时区只省略名字：名字溢出且带省略号，偏移完整、不压箭头，箭头在控件内。 */
  function expectZoneNameTruncated(button: HTMLElement) {
    const [name, offset] = Array.from(
      button.querySelectorAll<HTMLElement>('[data-testid="time-zone-value"] > span'),
    );
    const icon = button.querySelector('ng-icon')!.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    expect(box.width).toBeCloseTo(256, 0);
    expect(getComputedStyle(name).textOverflow).toBe('ellipsis');
    expect(name.scrollWidth).toBeGreaterThan(name.clientWidth);
    expect(offset.textContent?.trim()).toMatch(/^· UTC[+-]\d+$/);
    expect(offset.scrollWidth).toBeLessThanOrEqual(offset.clientWidth);
    expect(offset.getBoundingClientRect().right).toBeLessThanOrEqual(icon.left + 0.5);
    expect(icon.right).toBeLessThanOrEqual(box.right + 0.5);
  }

  it('truncates only the name of a long inherited time zone and keeps its offset', async () => {
    const host = await render([timeZone({ tenantValue: LONG_ZONE })]);
    const button = host.querySelector<HTMLElement>('button#Display\\.TimeZone')!;

    expectZoneNameTruncated(button);
    expect(host.querySelector('hlm-combobox-trigger')!.getAttribute('title')).toBe(
      'America/Argentina/Rio_Gallegos · UTC-3',
    );
  });

  it('truncates only the name of a long own time zone and keeps its offset', async () => {
    const host = await render([timeZone({ userValue: LONG_ZONE })]);
    const button = host.querySelector<HTMLElement>('button#Display\\.TimeZone')!;

    expectZoneNameTruncated(button);
  });

  it('truncates a long value inside the select with an ellipsis', async () => {
    const host = await render([logLevel({ userValue: LONG })]);
    const button = host.querySelector<HTMLElement>('button#Logging\\.MinimumLevel')!;

    expectTruncatedInside(button, 'select-value');
    expect(button.closest('hlm-select-trigger')!.getAttribute('title')).toBe(LONG);
  });

  it('truncates a long inherited placeholder inside the select', async () => {
    const host = await render([logLevel({ tenantValue: LONG })]);
    const button = host.querySelector<HTMLElement>('button#Logging\\.MinimumLevel')!;

    expectTruncatedInside(button, 'select-value');
  });

  // 对照：短值不受影响；无值且无占位时值区仍按上游隐藏，没被统一规则改成块级
  it('leaves short values whole and keeps an empty value hidden', async () => {
    const host = await render([
      timeZone({ userValue: 'Asia/Tokyo' }),
      logLevel({ userValue: null, tenantValue: null }),
    ]);
    const zone = host.querySelector<HTMLElement>(
      'button#Display\\.TimeZone [data-testid="time-zone-value"] > span',
    )!;
    const level = host.querySelector<HTMLElement>('button#Logging\\.MinimumLevel')!;

    expect(zone.getBoundingClientRect().width).toBeGreaterThan(0);
    expect(zone.scrollWidth).toBeLessThanOrEqual(zone.clientWidth);
    const empty = level.querySelector<HTMLElement>('hlm-select-value')!;
    expect(empty.hasAttribute('data-hidden')).toBe(true);
    expect(getComputedStyle(empty).display).toBe('none');
  });

  // 触发器上放不下的时区名，展开后在候选列表里能看到全名：城市名换行而不截断
  it('shows every candidate city in full when the list opens', async () => {
    const host = await render([timeZone({})]);
    const trigger = host.querySelector<HTMLElement>('button#Display\\.TimeZone')!;
    await userEvent.click(trigger);
    await expect.poll(() => trigger.getAttribute('aria-expanded')).toBe('true');
    await TestBed.inject(ApplicationRef).whenStable();

    const cities = Array.from(
      document.querySelectorAll<HTMLElement>('[data-slot="combobox-item"] > span:first-child'),
    );
    expect(cities.length).toBeGreaterThan(100);
    const clipped = cities.filter((city) => {
      const width = city.getBoundingClientRect().width;
      return width === 0 || city.scrollWidth > city.clientWidth;
    });
    expect(clipped.map((city) => city.textContent?.trim())).toEqual([]);
  });
});

/** 展开时区列表即定位到当前值：几百项里停在顶部就看不到它。 */
describe('SettingSection time zone list position', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  async function open(setting: Partial<SettingOutputDto>) {
    TestBed.configureTestingModule({
      imports: [SettingSection],
      providers: [...pageProviders()],
    });
    seedPreferences([
      row({ name: 'Display.TimeZone', group: 'Display', defaultValue: null, ...setting }),
    ]);
    const fixture = TestBed.createComponent(SettingSection);
    fixture.componentRef.setInput('scope', 'account');
    fixture.detectChanges();
    TestBed.inject(HttpTestingController)
      .expectOne('/api/v1/settings')
      .flush([row({ name: 'Display.TimeZone', group: 'Display', defaultValue: null, ...setting })]);
    await fixture.whenStable();
    fixture.detectChanges();
    const trigger = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
      'button#Display\\.TimeZone',
    )!;
    await userEvent.click(trigger);
    await expect.poll(() => trigger.getAttribute('aria-expanded')).toBe('true');
    await TestBed.inject(ApplicationRef).whenStable();
    // 定位在展开后的下一帧完成
    await new Promise((resolve) => requestAnimationFrame(resolve));

    const list = document.querySelector<HTMLElement>('[data-slot="combobox-list"]')!;
    const option = list.querySelector<HTMLElement>(
      '[role="option"][data-value="Pacific/Auckland"]',
    )!;
    const listBox = list.getBoundingClientRect();
    const optionBox = option.getBoundingClientRect();
    return {
      // 选中项完整落在列表可视区内，且列表确实滚动过（它排在很后面）
      visible: optionBox.top >= listBox.top - 0.5 && optionBox.bottom <= listBox.bottom + 0.5,
      scrolled: list.scrollTop > 0,
      highlighted: option.hasAttribute('data-highlighted'),
      selected: option.getAttribute('aria-selected'),
    };
  }

  it('scrolls to and highlights the own value', async () => {
    const view = await open({ userValue: 'Pacific/Auckland' });

    expect(view).toEqual({ visible: true, scrolled: true, highlighted: true, selected: 'true' });
  });

  // 继承来的值只是占位：定位并高亮，但不标成已选
  it('scrolls to the inherited value without marking it selected', async () => {
    const view = await open({ tenantValue: 'Pacific/Auckland' });

    expect(view).toEqual({ visible: true, scrolled: true, highlighted: true, selected: 'false' });
  });
});

describe('SettingSection switches', () => {
  const switches = [
    row({ name: 'Probe.DefaultOn', isBoolean: true, defaultValue: 'true' }),
    row({ name: 'Probe.TenantOff', isBoolean: true, defaultValue: 'true', tenantValue: 'false' }),
    row({ name: 'Probe.UserOff', isBoolean: true, defaultValue: 'true', userValue: 'false' }),
  ];

  afterEach(() => TestBed.inject(HttpTestingController).verify());

  async function render(scope: string): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      imports: [SettingSection],
      providers: [...pageProviders()],
    });
    const fixture = TestBed.createComponent(SettingSection);
    fixture.componentRef.setInput('scope', scope);
    fixture.detectChanges();
    TestBed.inject(HttpTestingController).expectOne('/api/v1/settings').flush(switches);
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  async function checkedOf(scope: string): Promise<Record<string, string | null>> {
    const host = await render(scope);
    return Object.fromEntries(
      switches.map((setting) => [
        setting.name,
        host
          .querySelector(`[data-testid="setting-switch-${setting.name}"] [role="switch"]`)
          ?.getAttribute('aria-checked') ?? null,
      ]),
    );
  }

  it('shows the inherited system or code default when the account has no override', async () => {
    expect(await checkedOf('account')).toEqual({
      'Probe.DefaultOn': 'true',
      'Probe.TenantOff': 'false',
      'Probe.UserOff': 'false',
    });
  });

  // 开关没有宽度，标签、开关与恢复按钮排在同一行；恢复按钮只在本层偏离回落值时出现（Probe.UserOff）；
  // 开关不会自动关联所在字段的描述，要显式指向本行的描述
  it('keeps the label, switch and restore on one line and describes the switch by its own row', async () => {
    const host = await render('account');

    for (const setting of switches) {
      const control = host.querySelector<HTMLElement>(
        `[data-testid="setting-switch-${setting.name}"] [role="switch"]`,
      )!;
      const field = control.closest<HTMLElement>('[data-slot="field"]')!;
      const label = field.querySelector<HTMLLabelElement>(`label[for="${setting.name}"]`)!;
      const controls = control.closest('[data-slot="field"] > div')!;
      expect(label.textContent?.trim()).toBe(setting.displayName);
      expect(
        controls.querySelector(`[data-testid="setting-restore-${setting.name}"]`) !== null,
      ).toBe(setting.name === 'Probe.UserOff');

      // 标签与开关在同一水平线上：中线对齐
      const middle = (el: Element) => {
        const box = el.getBoundingClientRect();
        return box.top + box.height / 2;
      };
      expect(Math.abs(middle(label.parentElement!) - middle(control))).toBeLessThan(1);

      const [describedBy] = (control.getAttribute('aria-describedby') ?? '').split(' ');
      const description = host.querySelector(`[id="${describedBy}"]`);
      expect(description?.getAttribute('data-slot')).toBe('field-description');
      expect(description?.closest('[data-slot="field"]')).toBe(field);
    }
  });

  // 开关扩出的命中区不能被裁，也不能与同一行的恢复按钮互相覆盖。宿主留出页面的边距：开关在行的最右端
  it('keeps full touch targets for the switch and its restore button on coarse pointers', async () => {
    await setCoarsePointer(true);
    onTestFinished(() => setCoarsePointer(false));
    const host = await render('account');
    host.style.display = 'block';
    host.style.padding = '0 24px';
    const name = 'Probe.UserOff';
    const control = host.querySelector<HTMLElement>(
      `[data-testid="setting-switch-${name}"] [role="switch"]`,
    )!;

    expectTouchTarget(control);
    expectTouchTarget(host.querySelector(`[data-testid="setting-restore-${name}"]`)!);

    // 点在开关视觉边界之外、扩出的命中区之内：切换的是开关，不是旁边的恢复按钮
    await tapAt(control, -20, 0);
    const write = TestBed.inject(HttpTestingController).expectOne(settingWrite);
    expect(write.request.method).toBe('PUT');
    expect(write.request.body).toEqual({ name, value: 'true' });
  });

  // 拨两下：第一次写完刷新的快照（关）不能把开关拨回去，开关保持最新意图（开），两次按序写入
  it('keeps the latest toggle while an earlier write of the same switch completes', async () => {
    const host = await render('account');
    const http = TestBed.inject(HttpTestingController);
    const name = 'Probe.DefaultOn';
    const control = () =>
      host.querySelector<HTMLElement>(`[data-testid="setting-switch-${name}"] [role="switch"]`)!;
    const withUserValue = (userValue: string) =>
      switches.map((setting) => (setting.name === name ? { ...setting, userValue } : setting));

    control().click();
    await TestBed.inject(ApplicationRef).whenStable();
    control().click();
    await TestBed.inject(ApplicationRef).whenStable();

    const first = http.expectOne(settingWrite);
    expect(first.request.body).toEqual({ name, value: 'false' });
    first.flush(null);
    await TestBed.inject(ApplicationRef).whenStable();
    const refreshFirst = await vi.waitFor(() => http.expectOne('/api/v1/settings'));
    refreshFirst.flush(withUserValue('false'));
    await TestBed.inject(ApplicationRef).whenStable();
    expect(control().getAttribute('aria-checked')).toBe('true');

    // 第二次写入排在第一条链之后，链收尾要过几轮微任务才发出
    const second = await vi.waitFor(() => http.expectOne(settingWrite));
    expect(second.request.body).toEqual({ name, value: 'true' });
    second.flush(null);
    await TestBed.inject(ApplicationRef).whenStable();
    const refreshSecond = await vi.waitFor(() => http.expectOne('/api/v1/settings'));
    refreshSecond.flush(withUserValue('true'));
    await TestBed.inject(ApplicationRef).whenStable();
    expect(control().getAttribute('aria-checked')).toBe('true');
  });

  it('inherits only the code default at system scope', async () => {
    expect(await checkedOf('system')).toEqual({
      'Probe.DefaultOn': 'true',
      'Probe.TenantOff': 'false',
      'Probe.UserOff': 'true',
    });
  });
});
/**
 * `{前缀}.Enabled` 开关下的同前缀设置缩进显示，开关的生效值为假时不渲染。生效值含继承值、清除后的回落
 * 与未保存的草稿；`'false'` 字符串是假。
 */
describe('SettingSection switch children', () => {
  const registration = (overrides: Partial<SettingOutputDto> = {}) =>
    row({
      name: 'Registration.Enabled',
      group: 'Registration',
      isBoolean: true,
      defaultValue: 'true',
      allowsUserScope: false,
      ...overrides,
    });
  const registrationRows = (overrides: Partial<SettingOutputDto> = {}) => [
    registration(overrides),
    row({
      name: 'Registration.EnableEmailVerification',
      group: 'Registration',
      isBoolean: true,
      defaultValue: 'false',
      allowsUserScope: false,
    }),
    row({
      name: 'Registration.CaptchaExpiryMinutes',
      group: 'Registration',
      defaultValue: '5',
      minimum: 1,
      maximum: 60,
      allowsUserScope: false,
    }),
  ];
  const children = ['Registration.EnableEmailVerification', 'Registration.CaptchaExpiryMinutes'];

  let fixture: ComponentFixture<SettingSection>;
  let http: HttpTestingController;

  async function render(
    settings: SettingOutputDto[],
    scope = 'system',
    width?: string,
  ): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      imports: [SettingSection],
      // 关闭带下级的开关先确认：这组用例不测确认，桩直接确认
      providers: [
        ...pageProviders(),
        { provide: ConfirmService, useValue: { open: async () => true } },
      ],
    });
    fixture = TestBed.createComponent(SettingSection);
    http = TestBed.inject(HttpTestingController);
    fixture.componentRef.setInput('scope', scope);
    const host = fixture.nativeElement as HTMLElement;
    if (width) {
      host.style.display = 'block';
      host.style.width = width;
    }
    fixture.detectChanges();
    http.expectOne('/api/v1/settings').flush(settings);
    await fixture.whenStable();
    fixture.detectChanges();
    return host;
  }

  /** 渲染出来的设置行，按文档顺序。 */
  function renderedRows(host: HTMLElement): string[] {
    return [...host.querySelectorAll<HTMLElement>('[data-setting-name]')].map(
      (field) => field.dataset['settingName']!,
    );
  }

  function field(host: HTMLElement, name: string): HTMLElement {
    return host.querySelector<HTMLElement>(`[data-setting-name="${name}"]`)!;
  }

  function switchOf(host: HTMLElement, name: string): HTMLElement {
    return host.querySelector<HTMLElement>(
      `[data-testid="setting-switch-${name}"] [role="switch"]`,
    )!;
  }

  afterEach(() => {
    try {
      http.verify();
    } finally {
      try {
        fixture.destroy();
      } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    }
  });

  it('indents the settings of an enabled switch one level under it, in a group named by its label', async () => {
    const host = await render(registrationRows());

    expect(renderedRows(host)).toEqual(['Registration.Enabled', ...children]);
    const group = host.querySelector<HTMLElement>('[data-testid="setting-children"]')!;
    expect(group.dataset['parent']).toBe('Registration.Enabled');
    expect(group.getAttribute('role')).toBe('group');
    const label = document.getElementById(group.getAttribute('aria-labelledby')!)!;
    expect(label.tagName).toBe('LABEL');
    expect(label.textContent?.trim()).toBe(registration().displayName);

    const parentLeft = field(host, 'Registration.Enabled').getBoundingClientRect().left;
    for (const name of children) {
      expect(field(host, name).closest('[data-testid="setting-children"]')).toBe(group);
      expect(field(host, name).getBoundingClientRect().left).toBeGreaterThan(parentLeft + 8);
    }
  });

  // 有效值含继承值：本层未覆盖时看部署基线（代码默认），租户页的覆盖为 'false' 也是关
  it.each([
    { case: 'inherited default off', overrides: { defaultValue: 'false' }, scope: 'system' },
    { case: 'own value off', overrides: { tenantValue: 'false' }, scope: 'system' },
    {
      case: 'organization value off on the account page',
      overrides: { allowsUserScope: true, tenantValue: 'false' },
      scope: 'account',
    },
  ])(
    'does not render the settings of a switch whose effective value is false ($case)',
    async ({ overrides, scope }) => {
      const settings = registrationRows(overrides).map((setting) => ({
        ...setting,
        allowsUserScope: scope === 'account',
      }));
      const host = await render(settings, scope);

      expect(renderedRows(host)).toEqual(['Registration.Enabled']);
      expect(switchOf(host, 'Registration.Enabled').getAttribute('aria-checked')).toBe('false');
      expect(host.querySelector('[data-testid="setting-children"]')).toBeNull();
      // 隐藏的子项不在页面上，键盘也就到不了
      for (const name of children) {
        expect(document.getElementById(name)).toBeNull();
      }
    },
  );

  it('shows the settings as soon as the switch is turned on and hides them again when it is turned off', async () => {
    const host = await render(registrationRows({ defaultValue: 'false' }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

    switchOf(host, 'Registration.Enabled').click();
    await fixture.whenStable();
    fixture.detectChanges();
    // 写入还在途：子项跟着草稿出现，不等保存完成
    expect(renderedRows(host)).toEqual(['Registration.Enabled', ...children]);
    const put = http.expectOne(settingWrite);
    expect(put.request.body).toEqual({ name: 'Registration.Enabled', value: 'true' });
    put.flush(null);
    await fixture.whenStable();
    http
      .expectOne('/api/v1/settings')
      .flush(registrationRows({ defaultValue: 'false', tenantValue: 'true' }));
    await vi.advanceTimersByTimeAsync(400);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(renderedRows(host)).toEqual(['Registration.Enabled', ...children]);
    // 新出现的子项同样关联本行反馈
    expect(document.getElementById(children[1])!.getAttribute('aria-describedby')).toBe(
      `${children[1]}-description ${children[1]}-hint`,
    );
    // 带下级的开关有覆盖时同样给恢复默认（在节标题行，见“一级开关的恢复默认”用例）
    expect(
      host.querySelector('[data-testid="setting-restore-Registration.Enabled"]'),
    ).not.toBeNull();

    // 关掉（确认后）：子项随即收起
    switchOf(host, 'Registration.Enabled').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(renderedRows(host)).toEqual(['Registration.Enabled']);
    const off = http.expectOne(settingWrite);
    expect(off.request.body).toEqual({ name: 'Registration.Enabled', value: 'false' });
    off.flush(null);
    await fixture.whenStable();
    http
      .expectOne('/api/v1/settings')
      .flush(registrationRows({ defaultValue: 'false', tenantValue: 'false' }));
    await vi.advanceTimersByTimeAsync(400);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(renderedRows(host)).toEqual(['Registration.Enabled']);
  });

  it('nests the export address and headers under the telemetry export switch only', async () => {
    const host = (enabled: string) =>
      render([
        row({ name: 'Logging.MinimumLevel', group: 'Operations', defaultValue: 'Information' }),
        row({
          name: 'Logging.RequestLogging',
          group: 'Operations',
          isBoolean: true,
          defaultValue: 'true',
        }),
        row({
          name: 'Telemetry.Export.Enabled',
          group: 'Operations',
          isBoolean: true,
          defaultValue: enabled,
        }),
        row({ name: 'Telemetry.Export.Endpoint', group: 'Operations', defaultValue: null }),
        row({
          name: 'Telemetry.Export.Headers',
          group: 'Operations',
          defaultValue: null,
          isSecret: true,
        }),
      ]);

    const off = await host('false');
    expect(renderedRows(off)).toEqual([
      'Logging.MinimumLevel',
      'Logging.RequestLogging',
      'Telemetry.Export.Enabled',
    ]);
    fixture.destroy();
    TestBed.resetTestingModule();

    const on = await host('true');
    expect(renderedRows(on)).toEqual([
      'Logging.MinimumLevel',
      'Logging.RequestLogging',
      'Telemetry.Export.Enabled',
      'Telemetry.Export.Endpoint',
      'Telemetry.Export.Headers',
    ]);
    const group = on.querySelector<HTMLElement>('[data-testid="setting-children"]')!;
    expect(group.dataset['parent']).toBe('Telemetry.Export.Enabled');
    expect(
      field(on, 'Logging.RequestLogging').closest('[data-testid="setting-children"]'),
    ).toBeNull();
    // 认证头只写：只读值组，没有输入框也没有回显
    expect(
      on.querySelector('[data-testid="setting-secret-Telemetry.Export.Headers"]'),
    ).not.toBeNull();
    expect(field(on, 'Telemetry.Export.Headers').querySelector('input')).toBeNull();
  });

  // 390 宽的手机上面板约 358px：缩进后的子项（输入框落到标签下方）不撑出横向滚动
  it('keeps indented settings inside a narrow panel', async () => {
    const host = await render(
      registrationRows().map((setting) => ({
        ...setting,
        displayName: `${setting.displayName} with a much longer label that has to wrap`,
      })),
      'system',
      '358px',
    );

    const right = host.getBoundingClientRect().right;
    for (const name of children) {
      for (const element of field(host, name).querySelectorAll('input, button, [role="switch"]')) {
        expect(element.getBoundingClientRect().right).toBeLessThanOrEqual(right + 0.5);
      }
    }
    expect(host.scrollWidth).toBeLessThanOrEqual(host.clientWidth);
  });
});

/** 请求日志是开关，日志级别只剩最小级别一项，候选值是 .NET 的 `LogLevel` 名称。 */
describe('SettingSection logging', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  async function render(settings: SettingOutputDto[]): Promise<HTMLElement> {
    TestBed.configureTestingModule({ imports: [SettingSection], providers: [...pageProviders()] });
    const fixture = TestBed.createComponent(SettingSection);
    fixture.componentRef.setInput('scope', 'system');
    fixture.detectChanges();
    TestBed.inject(HttpTestingController).expectOne('/api/v1/settings').flush(settings);
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  /**
   * 名称后信息图标里的说明（日志级别说明或登记的固定说明），同一段文字是关联到控件的隐藏描述。
   * 只取说明那几行：末行“默认：回落值”另有用例断言。
   */
  function hintOf(host: HTMLElement, name: string): string | undefined {
    const field = host.querySelector(`[data-setting-name="${name}"]`);
    if (!field?.querySelector('[data-testid="setting-hint"]')) {
      return undefined;
    }
    const lines = field.querySelector(`[id="${name}-hint"]`)?.textContent?.trim().split('\n') ?? [];
    return lines.filter((line) => !/^(settings\.defaultValue|Default: )/.test(line)).join('\n');
  }

  function expectHint(host: HTMLElement, name: string, key: string): void {
    // 单测装配不加载词条，取到的就是键
    expect(hintOf(host, name)).toBe(key);
  }

  it('renders request logging as a plain switch without a level hint', async () => {
    const host = await render([
      row({
        name: 'Logging.RequestLogging',
        group: 'Operations',
        isBoolean: true,
        defaultValue: 'true',
      }),
    ]);

    expect(
      host
        .querySelector('[data-testid="setting-switch-Logging.RequestLogging"] [role="switch"]')
        ?.getAttribute('aria-checked'),
    ).toBe('true');
    expect(host.querySelector('[data-testid="setting-select-Logging.RequestLogging"]')).toBeNull();
    expect(hintOf(host, 'Logging.RequestLogging')).toBe('');
  });

  it('describes the selected minimum level by its LogLevel name', async () => {
    const host = await render([
      row({
        name: 'Logging.MinimumLevel',
        group: 'Operations',
        defaultValue: 'Information',
        tenantValue: 'Critical',
        allowedValues: LOG_LEVELS,
      }),
    ]);

    expectHint(host, 'Logging.MinimumLevel', 'settings.logLevelHints.Critical');
  });

  // 按值说明对继承来的值同样适用；没有登记按值说明的候选项设置没有说明
  it('describes the inherited minimum level and leaves unregistered choices without a hint', async () => {
    const host = await render([
      row({
        name: 'Logging.MinimumLevel',
        group: 'Operations',
        defaultValue: 'Warning',
        allowedValues: LOG_LEVELS,
      }),
      row({
        name: 'Probe.Mode',
        group: 'Operations',
        defaultValue: 'fast',
        allowedValues: ['fast', 'slow'],
      }),
    ]);

    expectHint(host, 'Logging.MinimumLevel', 'settings.logLevelHints.Warning');
    expect(hintOf(host, 'Probe.Mode')).toBe('');
  });

  // 候选项只认后端下发的 allowedValues：不另抄一份值域，次序也照后端
  it('offers the LogLevel names from Trace to Critical, without None', async () => {
    const host = await render([
      row({
        name: 'Logging.MinimumLevel',
        group: 'Operations',
        defaultValue: 'Information',
        allowedValues: LOG_LEVELS,
      }),
    ]);
    const trigger = host.querySelector<HTMLElement>(
      '[data-testid="setting-select-Logging.MinimumLevel"] button',
    )!;

    await userEvent.click(trigger);
    await expect.poll(() => trigger.getAttribute('aria-expanded')).toBe('true');

    const options = [...document.querySelectorAll('hlm-select-item')].map((item) =>
      item.textContent?.trim(),
    );
    expect(options).toEqual(['Trace', 'Debug', 'Information', 'Warning', 'Error', 'Critical']);
    await userEvent.keyboard('{Escape}');
  });

  // 设置即改即存：点名称不切换开关、不展开下拉，文本框照常聚焦
  it('does not change switches or open selects when their name is clicked', async () => {
    const host = await render([
      row({ name: 'Probe.Flag', group: 'Operations', isBoolean: true, defaultValue: 'false' }),
      row({
        name: 'Probe.Mode',
        group: 'Operations',
        defaultValue: 'fast',
        allowedValues: ['fast', 'slow'],
      }),
      row({ name: 'Probe.Text', group: 'Operations', defaultValue: 'x' }),
    ]);
    const name = (key: string) => host.querySelector<HTMLElement>(`[id="${key}-label"]`)!;

    await userEvent.click(name('Probe.Flag'));
    await userEvent.click(name('Probe.Mode'));
    await TestBed.inject(ApplicationRef).whenStable();

    expect(document.getElementById('Probe.Flag')!.getAttribute('aria-checked')).toBe('false');
    expect(document.getElementById('Probe.Mode')!.getAttribute('aria-expanded')).not.toBe('true');

    await userEvent.click(name('Probe.Text'));
    expect(document.activeElement).toBe(document.getElementById('Probe.Text'));
  });

  it('describes the telemetry export settings behind their info icons', async () => {
    const host = await render([
      row({
        name: 'Telemetry.Export.Enabled',
        group: 'Operations',
        isBoolean: true,
        defaultValue: 'true',
      }),
      row({ name: 'Telemetry.Export.Endpoint', group: 'Operations', defaultValue: null }),
      row({
        name: 'Telemetry.Export.Headers',
        group: 'Operations',
        defaultValue: null,
        isSecret: true,
      }),
    ]);

    expectHint(host, 'Telemetry.Export.Enabled', 'settings.settingHints.telemetryExportEnabled');
    expectHint(host, 'Telemetry.Export.Endpoint', 'settings.settingHints.telemetryExportEndpoint');
    expectHint(host, 'Telemetry.Export.Headers', 'settings.settingHints.telemetryExportHeaders');
  });
});

/**
 * 外部登录按提供方分卡片，卡片里的行与其他分组同一份实现；本组设置保存或恢复默认后重取状态，
 * 其他分组的写入不触发。
 */
describe('SettingSection external login', () => {
  const statusUrl = '/api/v1/settings/external-login/status';
  const hostRow = (name: string, group: string, overrides: Partial<SettingOutputDto> = {}) =>
    row({
      name,
      group,
      allowsTenantScope: false,
      allowsUserScope: false,
      allowsHostScope: true,
      ...overrides,
    });

  // 只读用例把 GitHub 开关标为只读
  let readOnlyGithub = false;

  // 本层值都偏离默认值（开关除外），行上才有“恢复默认”可点
  const settings = () => [
    hostRow('ExternalLogin.Github.ClientId', 'ExternalLogin', { tenantValue: 'own-id' }),
    hostRow('ExternalLogin.Google.Enabled', 'ExternalLogin', {
      isBoolean: true,
      defaultValue: 'false',
    }),
    hostRow('ExternalLogin.Github.Enabled', 'ExternalLogin', {
      isBoolean: true,
      defaultValue: 'false',
      tenantValue: 'true',
      ...(readOnlyGithub ? { isReadOnly: true, tenantValue: null } : {}),
    }),
    // 不符合 `ExternalLogin.{提供方}.{字段}` 约定：不进渠道节，归入「其他」，不能从界面上消失
    hostRow('ExternalLogin.CallbackPath', 'ExternalLogin', { tenantValue: 'own-path' }),
    hostRow('Logging.Probe', 'Operations', { tenantValue: 'own' }),
  ];

  let fixture: ComponentFixture<SettingSection>;
  let http: HttpTestingController;

  async function render(scope: string): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      imports: [SettingSection],
      providers: [...pageProviders()],
    });
    fixture = TestBed.createComponent(SettingSection);
    http = TestBed.inject(HttpTestingController);
    fixture.componentRef.setInput('scope', scope);
    fixture.detectChanges();
    http.expectOne('/api/v1/settings').flush(settings());
    await fixture.whenStable();
    fixture.detectChanges();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    return fixture.nativeElement as HTMLElement;
  }

  const card = (host: HTMLElement, provider: string) =>
    host.querySelector<HTMLElement>(
      `[data-testid="external-login-provider"][data-provider="${provider}"]`,
    )!;

  /** 渠道节里渲染了哪些设置行（开关在标题行，不算行）。 */
  function cardRows(host: HTMLElement, provider: string): string[] {
    return [
      ...card(host, provider).querySelectorAll<HTMLElement>('hlm-field[data-setting-name]'),
    ].map((field) => field.dataset['settingName']!);
  }

  /** 点该行的"恢复默认"，应答 PUT 与随后的快照刷新，并走完"保存中"的最短时长，下一次写入才会出队。 */
  async function reset(host: HTMLElement, name: string): Promise<void> {
    host.querySelector<HTMLButtonElement>(`[data-testid="setting-restore-${name}"]`)!.click();
    await fixture.whenStable();
    http.expectOne(settingWrite).flush(null);
    await fixture.whenStable();
    fixture.detectChanges();
    http.expectOne('/api/v1/settings').flush(settings());
    await vi.advanceTimersByTimeAsync(400);
    await fixture.whenStable();
  }

  afterEach(() => {
    try {
      http.verify();
    } finally {
      try {
        fixture.destroy();
      } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    }
  });

  // 每个渠道一节，与其他分组同一套标题行：开关在标题行、以节名为名；约定外的设置在最后的「其他」节
  it('puts each provider in its own section with the switch in the heading and the rest in Other', async () => {
    const host = await render('system');
    http.expectOne(statusUrl).flush({ providers: [] });

    expect(cardRows(host, 'github')).toEqual(['ExternalLogin.Github.ClientId']);
    const heading = card(host, 'github').querySelector('[data-testid="setting-section-heading"]')!;
    const toggle = heading.querySelector<HTMLElement>(
      '[data-testid="setting-switch-ExternalLogin.Github.Enabled"] [role="switch"]',
    )!;
    expect(toggle.getAttribute('aria-labelledby')).toBe('external-login-github');
    expect(document.getElementById('external-login-github')?.textContent?.trim()).toBe('GitHub');

    const other = host.querySelector<HTMLElement>(
      '[data-testid="setting-section"][data-section="other"]',
    )!;
    expect(other.querySelector('[data-setting-name="ExternalLogin.CallbackPath"]')).not.toBeNull();
    expect(other.closest('[data-testid="external-login-provider"]')).toBeNull();
  });

  // 渠道开关有覆盖时，恢复默认同样在标题行开关左侧
  it('offers restore next to an overridden provider switch in the card heading', async () => {
    const host = await render('system');
    http.expectOne(statusUrl).flush({ providers: [] });

    const heading = card(host, 'github').querySelector('[data-testid="setting-section-heading"]')!;
    const restore = heading.querySelector<HTMLElement>(
      '[data-testid="setting-restore-ExternalLogin.Github.Enabled"]',
    )!;
    const toggle = heading.querySelector<HTMLElement>('[role="switch"]')!;
    expect(restore.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(restore.getAttribute('aria-label')).toMatch(
      /^(Reset to default: Off|settings\.restoreTo)$/,
    );
    // 未覆盖的渠道开关不给
    expect(
      host.querySelector('[data-testid="setting-restore-ExternalLogin.Google.Enabled"]'),
    ).toBeNull();
  });

  // 只读的渠道开关与普通节标题同一套说明：图标说明锁定原因，开关的隐藏描述 id 指向存在的元素
  it('explains a read-only provider switch in the card heading', async () => {
    readOnlyGithub = true;
    try {
      const host = await render('system');
      http.expectOne(statusUrl).flush({ providers: [] });

      const heading = card(host, 'github').querySelector(
        '[data-testid="setting-section-heading"]',
      )!;
      const toggle = heading.querySelector<HTMLButtonElement>(
        '[data-testid="setting-switch-ExternalLogin.Github.Enabled"] [role="switch"]',
      )!;
      expect(toggle.disabled).toBe(true);
      expect(heading.querySelectorAll('[data-testid="setting-hint"]')).toHaveLength(1);
      const ids = (toggle.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
      expect(ids).toContain('ExternalLogin.Github.Enabled-hint');
      for (const id of ids) {
        expect(document.getElementById(id)).not.toBeNull();
      }
      expect(
        document.getElementById('ExternalLogin.Github.Enabled-hint')?.textContent?.trim(),
      ).toMatch(/^(settings\.readOnly|This setting can't be changed)$/);
    } finally {
      readOnlyGithub = false;
    }
  });

  // 渠道开关关着：节里只剩标题行，凭据行不渲染（值不变）
  it('shows only the heading of a provider whose switch is off', async () => {
    const host = await render('system');
    http.expectOne(statusUrl).flush({ providers: [] });

    expect(
      card(host, 'google')
        .querySelector(
          '[data-testid="setting-switch-ExternalLogin.Google.Enabled"] [role="switch"]',
        )
        ?.getAttribute('aria-checked'),
    ).toBe('false');
    expect(cardRows(host, 'google')).toEqual([]);
    expect(host.querySelector('[data-testid="setting-children"]')).toBeNull();
  });

  it('shows the saving state on a row inside a provider section', async () => {
    const host = await render('system');
    http.expectOne(statusUrl).flush({ providers: [] });

    card(host, 'github')
      .querySelector<HTMLButtonElement>(
        '[data-testid="setting-restore-ExternalLogin.Github.ClientId"]',
      )!
      .click();
    await fixture.whenStable();
    fixture.detectChanges();

    // 行状态由设置区块持有，模板插在渠道节里照样跟着刷新
    expect(card(host, 'github').querySelector('hlm-field-description hlm-spinner')).not.toBeNull();

    http.expectOne(settingWrite).flush(null);
    await fixture.whenStable();
    http.expectOne('/api/v1/settings').flush(settings());
    await vi.advanceTimersByTimeAsync(400);
    await fixture.whenStable();
    http.expectOne(statusUrl).flush({ providers: [] });
  });

  it('refetches the status after a setting in the group is saved, not after other groups', async () => {
    const host = await render('system');
    expect(host.querySelector('app-external-login-providers')).not.toBeNull();
    http.expectOne(statusUrl).flush({ providers: [] });

    await reset(host, 'Logging.Probe');
    fixture.detectChanges();
    http.expectNone(statusUrl);

    await reset(host, 'ExternalLogin.Github.ClientId');
    fixture.detectChanges();
    http.expectOne(statusUrl).flush({ providers: [] });

    // 约定外的行也属于本组：写入同样触发重取
    await reset(host, 'ExternalLogin.CallbackPath');
    fixture.detectChanges();
    http.expectOne(statusUrl).flush({ providers: [] });
  });

  it('does not mount the provider cards on personal settings', async () => {
    const host = await render('account');

    expect(host.querySelector('app-external-login-providers')).toBeNull();
    http.expectNone(statusUrl);
  });
});

/**
 * 行内文案经模板结构指令的 t 取得。这张表单没有随语言变化的校验信号，
 * 切换语言后能换成新语言只靠结构指令重绘——文案改回组件里的 translate() 调用这里就会红。
 */
describe('SettingSection language', () => {
  it('re-renders row labels when the language changes', async () => {
    TestBed.configureTestingModule({
      imports: [SettingSection],
      // 需要第二种语言可切换；装在公共提供者之后，覆盖其中只有英文的那份配置
      providers: [...pageProviders(), ...provideTranslocoTesting(['en', 'zh-CN'])],
    });
    const fixture = TestBed.createComponent(SettingSection);
    const http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    // 可选语言变多后，语言服务按浏览器语言激活时会让设置再取一次；这里只关心文案
    // 本层有值、偏离回落值：行上有“恢复默认”，可访问名带回落值
    const own = row({ userValue: 'own-value' });
    http.match('/api/v1/settings').forEach((request) => request.flush([own]));
    await fixture.whenStable();
    http.match('/api/v1/settings').forEach((request) => request.flush([own]));
    fixture.detectChanges();

    const transloco = TestBed.inject(TranslocoService);
    transloco.setTranslation(
      { settings: { restore: '恢复默认', restoreTo: '恢复默认：{{value}}' } },
      'zh-CN',
    );
    const restore = () =>
      (fixture.nativeElement as HTMLElement).querySelector(
        '[data-testid="setting-restore-Display.FreeTextProbe"]',
      )!;
    // 切换语言会让页面按新语言重取显示名：应答它，页面才算稳定
    const switchTo = async (lang: string) => {
      transloco.setActiveLang(lang);
      await new Promise((resolve) => setTimeout(resolve));
      http.match('/api/v1/settings').forEach((request) => request.flush([own]));
      await fixture.whenStable();
    };
    await switchTo('en');
    expect(restore().textContent?.trim()).toBe('settings.restore');

    await switchTo('zh-CN');

    expect(restore().textContent?.trim()).toBe('恢复默认');
    expect(restore().getAttribute('aria-label')).toBe('恢复默认：probe-default');
  });
});

/** 外观：账户级的个人设置，与语言、时区同一套行与写入链。 */
describe('SettingSection appearance', () => {
  it('shows the current device appearance when the account has no appearance', async () => {
    TestBed.configureTestingModule({ imports: [SettingSection], providers: [...pageProviders()] });
    const theme = row({
      name: 'Display.Theme',
      group: 'Display',
      groupDisplayName: 'Display',
      defaultValue: null,
      allowsTenantScope: false,
    });
    seedPreferences([theme]);
    TestBed.inject(ThemeService).setMode('dark');
    const fixture = TestBed.createComponent(SettingSection);
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne('/api/v1/settings').flush([theme]);
    await fixture.whenStable();
    const trigger = (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="setting-select-Display.Theme"]',
    );
    // 单测词条为空：缺词条时显示原值
    expect(trigger?.textContent?.trim()).toBe('dark');
    http.verify();
  });

  // 外观是普通的个人设置行：候选项文案取主题词条，未设置时占位写正在生效的"跟随系统"
  it('renders appearance as a personal setting row with translated modes', async () => {
    TestBed.configureTestingModule({ imports: [SettingSection], providers: [...pageProviders()] });
    const theme = row({
      name: 'Display.Theme',
      group: 'Display',
      groupDisplayName: '显示',
      defaultValue: 'system',
      allowsTenantScope: false,
    });
    seedPreferences([theme]);
    const fixture = TestBed.createComponent(SettingSection);
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne('/api/v1/settings').flush([theme]);
    await fixture.whenStable();
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;

    const trigger = host.querySelector<HTMLElement>('[data-testid="setting-select-Display.Theme"]');
    // 单测词条为空、缺词条时显示原值；取主题词条见 SettingSection value labels
    expect(trigger?.textContent?.trim()).toBe('system');

    fixture.componentRef.setInput('scope', 'system');
    fixture.detectChanges();
    expect(hasRow(host, 'Display.Theme')).toBe(false);
    http.verify();
  });
});
/**
 * 依赖子项按上级的未保存输入显隐：收起再展开时子项重新创建，它的字段错误与无效标记要跟着回来。
 * 依赖表在用例里临时登记一条显式依赖。
 */
describe('SettingSection dependent row feedback', () => {
  const dependencies = SETTING_DEPENDENCIES as Record<string, SettingDependency | undefined>;
  let fixture: ComponentFixture<SettingSection>;

  afterEach(() => {
    for (const name of Object.keys(dependencies)) delete dependencies[name];
    fixture.destroy();
    vi.useRealTimers();
  });

  it.each([
    { name: 'Probe.ChildFlag', kind: 'switch', isBoolean: true, defaultValue: 'true' },
    { name: 'Display.TimeZone', kind: 'combobox', defaultValue: 'UTC' },
  ])(
    'keeps a rejected $kind child invalid after its text parent hides and shows it again',
    async ({ kind, ...child }) => {
      dependencies[child.name] = { parent: 'Probe.Mode', shownWhen: (mode) => mode === 'on' };
      TestBed.configureTestingModule({
        imports: [SettingSection],
        providers: [...pageProviders()],
      });
      fixture = TestBed.createComponent(SettingSection);
      fixture.componentRef.setInput('scope', 'system');
      fixture.detectChanges();
      const childRow = row(child);
      TestBed.inject(HttpTestingController)
        .expectOne('/api/v1/settings')
        .flush([row({ name: 'Probe.Mode', defaultValue: null, tenantValue: 'on' }), childRow]);
      await fixture.whenStable();
      fixture.detectChanges();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      vi.spyOn(TestBed.inject(SettingService), 'saveSetting').mockReturnValue(
        throwError(() => rejectedField('value', 'Rejected')),
      );
      const panel = fixture.componentInstance;
      if (kind === 'switch') panel['onToggle'](childRow, 'system', false);
      else panel['onSelect'](childRow, 'system', 'Asia/Tokyo');
      await fixture.whenStable();
      await vi.advanceTimersByTimeAsync(400);
      fixture.detectChanges();
      expect(document.getElementById(child.name)?.getAttribute('aria-invalid')).toBe('true');

      const parent = document.getElementById('Probe.Mode') as HTMLInputElement;
      parent.value = 'off';
      parent.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      await fixture.whenStable();
      expect(document.getElementById(child.name)).toBeNull();
      parent.value = 'on';
      parent.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      await fixture.whenStable();

      const control = document.getElementById(child.name)!;
      expect(control.getAttribute('aria-invalid')).toBe('true');
      expect(control.getAttribute('aria-describedby')?.split(' ')).toEqual([
        `${child.name}-description`,
        `${child.name}-hint`,
        `${child.name}-error`,
      ]);
      expect(document.getElementById(`${child.name}-error`)?.textContent?.trim()).toBe('Rejected');
    },
  );
});

/** 候选项来自后端的 allowedValues，文案按声明表的词条前缀取，缺词条显示原值。 */
describe('SettingSection value labels', () => {
  it('labels backend candidates by the registered prefix and shows a value without an entry as is', async () => {
    const loader: TranslocoLoader = {
      getTranslation: () => of({ theme: { mode: { light: 'Light' } } }),
    };
    TestBed.configureTestingModule({
      imports: [SettingSection],
      providers: [...pageProviders(loader)],
    });
    await firstValueFrom(TestBed.inject(TranslocoService).load('en'));
    const fixture = TestBed.createComponent(SettingSection);
    fixture.componentRef.setInput('scope', 'system');
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne('/api/v1/settings').flush([
      row({
        name: 'Display.Theme',
        group: 'Display',
        defaultValue: null,
        tenantValue: 'light',
        allowedValues: ['light', 'sepia'],
      }),
    ]);
    await fixture.whenStable();
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const trigger = host.querySelector<HTMLElement>(
      '[data-testid="setting-select-Display.Theme"] button',
    )!;

    expect(trigger.textContent?.trim()).toBe('Light');
    await userEvent.click(trigger);
    await expect.poll(() => trigger.getAttribute('aria-expanded')).toBe('true');
    const options = [...document.querySelectorAll('hlm-select-item')].map((item) =>
      item.textContent?.trim(),
    );
    expect(options).toEqual(['Light', 'sepia']);
    await userEvent.keyboard('{Escape}');
    http.verify();
  });
});

/** 控件由声明表与后端元数据分派：登记了专用控件的按种类渲染，其余按候选值、区间、布尔的通用规则。 */
describe('SettingSection control dispatch', () => {
  it('renders candidates as a select, a registered time zone as a searchable list and the rest as text', async () => {
    TestBed.configureTestingModule({ imports: [SettingSection], providers: [...pageProviders()] });
    const fixture = TestBed.createComponent(SettingSection);
    fixture.componentRef.setInput('scope', 'system');
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    http
      .expectOne('/api/v1/settings')
      .flush([
        row({ name: 'Probe.Mode', allowedValues: ['fast', 'slow'] }),
        row({ name: 'Probe.Unbounded', allowedValues: [] }),
        row({ name: 'Display.TimeZone', defaultValue: null }),
        row({ name: 'Probe.Free' }),
      ]);
    await fixture.whenStable();
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const kindOf = (name: string) =>
      ['select', 'combobox', 'input'].find(
        (kind) => host.querySelector(`[data-testid="setting-${kind}-${name}"]`) !== null,
      );

    expect(kindOf('Probe.Mode')).toBe('select');
    expect(kindOf('Probe.Unbounded')).toBe('input');
    expect(kindOf('Display.TimeZone')).toBe('combobox');
    expect(kindOf('Probe.Free')).toBe('input');
    http.verify();
  });
});

/** 只支持一种语言时界面语言无从选择：语言行不出现，同组其余设置照常。 */
describe('SettingSection single language', () => {
  async function render(languages: number): Promise<HTMLElement> {
    TestBed.configureTestingModule({ imports: [SettingSection], providers: [...pageProviders()] });
    const service = TestBed.inject(LanguageService);
    Object.defineProperty(service, 'options', { value: service.options.slice(0, languages) });
    const display = [
      row({ name: 'Display.Language', group: 'Display', groupDisplayName: '显示' }),
      row({ name: 'Display.TimeZone', group: 'Display', groupDisplayName: '显示' }),
    ];
    seedPreferences(display);
    const fixture = TestBed.createComponent(SettingSection);
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne('/api/v1/settings').flush(display);
    await fixture.whenStable();
    fixture.detectChanges();
    http.verify();
    return fixture.nativeElement as HTMLElement;
  }

  it('leaves out the language row with a single language', async () => {
    const host = await render(1);

    expect(hasRow(host, 'Display.Language')).toBe(false);
    expect(hasRow(host, 'Display.TimeZone')).toBe(true);
  });

  it('keeps the language row with more than one language', async () => {
    expect(hasRow(await render(2), 'Display.Language')).toBe(true);
  });
});

/** 个人页的账户偏好行：来源是会话偏好（`/me`），三种部署形态一致；写入经偏好队列。 */
describe('SettingSection account preferences', () => {
  afterEach(() => {
    vi.useRealTimers();
    TestBed.inject(HttpTestingController).verify();
  });

  const timeZone = (overrides: Partial<SettingOutputDto>) =>
    row({ name: 'Display.TimeZone', group: 'Display', defaultValue: null, ...overrides });

  async function render(
    preferences: SettingOutputDto[] | 'unavailable',
    snapshot: SettingOutputDto[],
  ): Promise<ComponentFixture<SettingSection>> {
    TestBed.configureTestingModule({ imports: [SettingSection], providers: [...pageProviders()] });
    if (preferences !== 'unavailable') {
      seedPreferences(preferences);
    }
    const fixture = TestBed.createComponent(SettingSection);
    fixture.detectChanges();
    TestBed.inject(HttpTestingController).expectOne('/api/v1/settings').flush(snapshot);
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  const zoneText = (host: HTMLElement) =>
    host.querySelector('button#Display\\.TimeZone')?.textContent?.replace(/\s+/g, ' ').trim();

  // 资源服务的设置快照里没有这几项：偏好行照样出现
  it('renders the preference rows without any of them in the settings snapshot', async () => {
    const host = (await render([timeZone({ userValue: 'UTC' })], [])).nativeElement as HTMLElement;

    expect(hasRow(host, 'Display.TimeZone')).toBe(true);
    expect(hasRow(host, 'Display.Theme')).toBe(true);
  });

  // 快照里的同名行不是偏好的来源：个人页只认会话偏好
  it('ignores display rows in the settings snapshot on the account page', async () => {
    const fixture = await render(
      [timeZone({ userValue: 'Asia/Tokyo' })],
      [timeZone({ userValue: 'UTC' })],
    );

    expect(zoneText(fixture.nativeElement)).toBe('Asia/Tokyo · UTC+9');
  });

  // 读不到偏好时说明原因，不显示成"没有覆盖"；其他分组照常
  it('says the preferences cannot be read when they are unavailable', async () => {
    const host = (await render('unavailable', [row()])).nativeElement as HTMLElement;

    expect(host.querySelector('[data-testid="preferences-unavailable"]')).not.toBeNull();
    expect(hasRow(host, 'Display.TimeZone')).toBe(false);
    expect(hasRow(host, 'Display.FreeTextProbe')).toBe(true);
  });

  // 资源服务转交失败（依赖故障）：可能已经保存，行上说"未能确认保存"，控件不退回旧值
  it('reports an unconfirmed preference save on its row', async () => {
    const fixture = await render([timeZone({ userValue: 'UTC' })], []);
    const host = fixture.nativeElement as HTMLElement;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    preferenceSource().write.mockResolvedValueOnce({
      status: 'unconfirmed',
      error: new Error('Service Unavailable'),
    });

    (host.querySelector('[data-testid="setting-restore-Display.TimeZone"]') as HTMLElement).click();
    await vi.advanceTimersByTimeAsync(400);
    fixture.detectChanges();

    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(
      /preferences\.saveUnconfirmed|Couldn't confirm the change was saved/,
    );
  });

  // 偏好写入在操作当下就交给来源（它在这一刻记下主体并自带队列），不等本组件的队列轮到：
  // 否则期间主体离开时，排在后面的一项会以下一个人的会话发出
  it('hands each preference write to the source when it is made, not when its turn comes', async () => {
    const fixture = await render(
      [
        timeZone({ userValue: 'UTC' }),
        row({ name: 'Display.Theme', group: 'Display', defaultValue: null, userValue: 'dark' }),
      ],
      [],
    );
    const host = fixture.nativeElement as HTMLElement;
    const write = preferenceSource().write;
    // 第一项一直不落定：第二项照样在点击时交出
    write.mockReturnValueOnce(new Promise(() => undefined));

    (host.querySelector('[data-testid="setting-restore-Display.TimeZone"]') as HTMLElement).click();
    (host.querySelector('[data-testid="setting-restore-Display.Theme"]') as HTMLElement).click();

    expect(write.mock.calls).toEqual([
      ['timeZone', null],
      ['theme', null],
    ]);
  });

  // 写入回来时主体已经离开（discarded）：不是"已保存"，也不报错，保存中退回常态
  it('neither confirms nor fails a preference write discarded after the subject left', async () => {
    const fixture = await render([timeZone({ userValue: 'UTC' })], []);
    const host = fixture.nativeElement as HTMLElement;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

    preferenceSource().write.mockResolvedValue({ status: 'discarded' });
    const reset = host.querySelector<HTMLElement>(
      '[data-testid="setting-restore-Display.TimeZone"]',
    )!;
    const field = reset.closest('hlm-field')!;

    reset.click();
    await vi.advanceTimersByTimeAsync(400);
    fixture.detectChanges();

    expect(field.querySelector('[role="status"]')).toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
});

/** 行级错误必须写到可操作元素，而不是只改变 Field 或包装组件的样式。 */
describe('SettingSection row validation', () => {
  let fixture: ComponentFixture<SettingSection>;
  let http: HttpTestingController;

  afterEach(() => {
    try {
      http.verify();
    } finally {
      fixture.destroy();
      vi.useRealTimers();
    }
  });

  async function render(setting: SettingOutputDto): Promise<HTMLElement> {
    TestBed.configureTestingModule({ imports: [SettingSection], providers: [...pageProviders()] });
    fixture = TestBed.createComponent(SettingSection);
    fixture.componentRef.setInput('scope', 'system');
    http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.expectOne('/api/v1/settings').flush([setting]);
    await fixture.whenStable();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    return fixture.nativeElement as HTMLElement;
  }

  it.each([
    { name: 'Display.FreeTextProbe', kind: 'text' },
    { name: 'Probe.Boolean', kind: 'switch', isBoolean: true, defaultValue: 'true' },
    {
      name: 'Logging.MinimumLevel',
      kind: 'select',
      defaultValue: 'Information',
      allowedValues: LOG_LEVELS,
    },
    { name: 'Display.TimeZone', kind: 'combobox', defaultValue: 'UTC' },
  ])(
    'shows a server field rejection below the $kind control and marks it invalid',
    async ({ kind, ...values }) => {
      const setting = row(values);
      const host = await render(setting);
      // 与 HTTP 拦截器相同的字段拒绝：写入请求体的 `value` 字段
      vi.spyOn(TestBed.inject(SettingService), 'saveSetting').mockReturnValue(
        throwError(() => rejectedField('Value', 'Server rejected the setting value')),
      );
      const panel = fixture.componentInstance;
      if (kind === 'switch') panel['onToggle'](setting, 'system', false);
      else if (kind !== 'text')
        panel['onSelect'](setting, 'system', kind === 'combobox' ? 'Asia/Tokyo' : 'Warning');
      else {
        const field = host.querySelector<HTMLInputElement>('input')!;
        field.value = 'user draft';
        field.dispatchEvent(new Event('input'));
        field.dispatchEvent(new Event('change'));
      }
      await fixture.whenStable();
      await vi.advanceTimersByTimeAsync(400);
      await fixture.whenStable();
      fixture.detectChanges();
      const control = document.getElementById(setting.name)!;
      expect(control.matches('input,button,[role="switch"],[role="combobox"]')).toBe(true);
      expect(control.getAttribute('aria-invalid')).toBe('true');
      // 登记了说明的行另带说明的隐藏描述（`-hint`），这里只看状态与错误
      expect(
        control
          .getAttribute('aria-describedby')
          ?.split(' ')
          .filter((id) => !id.endsWith('-hint')),
      ).toEqual([`${setting.name}-description`, `${setting.name}-error`]);
      const error = document.getElementById(`${setting.name}-error`)!;
      expect(error.tagName).toBe('HLM-FIELD-ERROR');
      expect(error.hasAttribute('hidden')).toBe(false);
      expect(error.textContent?.trim()).toBe('Server rejected the setting value');
      expect(error.closest('hlm-field')).toBe(control.closest('hlm-field'));
      // 原因已挂在字段上：标签旁不再重复报一次
      expect(document.getElementById(`${setting.name}-description`)!.tagName).toBe(
        'HLM-FIELD-DESCRIPTION',
      );
    },
  );

  // 输入类控件的错误接在控件下方；再次编辑时上次的字段错误失效
  it('puts the field rejection under the text box and clears it on the next edit', async () => {
    const host = await render(row());
    vi.spyOn(TestBed.inject(SettingService), 'saveSetting').mockReturnValue(
      throwError(() => rejectedField('value', 'Not accepted')),
    );
    const field = host.querySelector<HTMLInputElement>('input')!;
    field.value = 'draft';
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    await vi.advanceTimersByTimeAsync(400);
    fixture.detectChanges();

    const error = document.getElementById('Display.FreeTextProbe-error')!;
    expect(field.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(field.value).toBe('draft');

    field.value = 'draft 2';
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.getElementById('Display.FreeTextProbe-error')).toBeNull();
    expect(field.hasAttribute('aria-invalid')).toBe(false);
  });

  /** 提交一次文本框的值（input 后 change）。 */
  function submit(field: HTMLInputElement, value: string): void {
    field.value = value;
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new Event('change'));
  }

  /** 输入一个新值但不提交（不触发 change）。 */
  function retype(field: HTMLInputElement, value: string): void {
    field.value = value;
    field.dispatchEvent(new Event('input'));
  }

  function expectNoStaleRejection(field: HTMLInputElement, retyped: string): void {
    expect(field.value).toBe(retyped);
    expect(document.getElementById('Display.FreeTextProbe-error')).toBeNull();
    expect(field.hasAttribute('aria-invalid')).toBe(false);
  }

  // 拒绝已经回来、还在补足"保存中"的最短时长时用户改了输入：旧的拒绝说的不是新值
  it('does not attach a rejection to input typed while the failed save is still showing', async () => {
    const host = await render(row());
    const put = vi
      .spyOn(TestBed.inject(SettingService), 'saveSetting')
      .mockReturnValue(throwError(() => rejectedField('value', 'Not accepted')));
    const field = host.querySelector<HTMLInputElement>('input')!;

    submit(field, 'draft');
    await fixture.whenStable();
    await vi.advanceTimersByTimeAsync(100);
    fixture.detectChanges();
    // 拒绝已经回来，行上仍在显示"保存中"（补足最短时长）
    expect(put).toHaveBeenCalledTimes(1);
    expect(host.querySelector('hlm-spinner')).not.toBeNull();

    retype(field, 'draft 2');
    await vi.advanceTimersByTimeAsync(300);
    fixture.detectChanges();

    expectNoStaleRejection(field, 'draft 2');
  });

  // 新输入在前、拒绝在后：响应晚到同样不能把新值标成无效
  it('does not attach a rejection that arrives after newer input', async () => {
    const host = await render(row());
    const response = new Subject<void>();
    vi.spyOn(TestBed.inject(SettingService), 'saveSetting').mockReturnValue(response);
    const field = host.querySelector<HTMLInputElement>('input')!;

    submit(field, 'draft');
    retype(field, 'draft 2');
    await fixture.whenStable();
    response.error(rejectedField('value', 'Not accepted'));
    await vi.advanceTimersByTimeAsync(400);
    fixture.detectChanges();

    expectNoStaleRejection(field, 'draft 2');
  });

  // 业务错误码没有字段：原因照常报在行内，不挂到控件下方
  it('keeps a rejection without a field inline on the row', async () => {
    await render(row({ name: 'Logging.MinimumLevel', allowedValues: LOG_LEVELS }));
    vi.spyOn(TestBed.inject(SettingService), 'saveSetting').mockReturnValue(
      throwError(() => rejectedField('', 'Not allowed here')),
    );
    const setting = row({ name: 'Logging.MinimumLevel', allowedValues: LOG_LEVELS });
    fixture.componentInstance['onSelect'](setting, 'system', 'Warning');
    await fixture.whenStable();
    await vi.advanceTimersByTimeAsync(400);
    fixture.detectChanges();

    expect(document.getElementById('Logging.MinimumLevel-error')).toBeNull();
    const inline = document.getElementById('Logging.MinimumLevel-description')!;
    expect(inline.tagName).toBe('HLM-FIELD-ERROR');
    expect(inline.textContent).toContain('Not allowed here');
  });

  it('validates numeric drafts only after committing and clears corrections while typing', async () => {
    const host = await render(row({ name: 'Numeric.Probe', minimum: 1, maximum: 10 }));
    const field = host.querySelector<HTMLInputElement>('input')!;
    retype(field, '11');
    await fixture.whenStable();
    expect(field.getAttribute('aria-invalid')).not.toBe('true');
    field.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    retype(field, '5');
    await fixture.whenStable();
    expect(field.getAttribute('aria-invalid')).not.toBe('true');
    retype(field, '12');
    await fixture.whenStable();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    http.expectNone((request) => request.method === 'PUT');
  });

  it('review R1 displays native numeric validation and keeps the draft without an HTTP request', async () => {
    const host = await render(row({ name: 'Numeric.Probe', minimum: 1, maximum: 10 }));
    const field = host.querySelector<HTMLInputElement>('input')!;
    field.value = '11';
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    http.expectNone((req) => req.method === 'PUT');
    expect(field.value).toBe('11');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById('Numeric.Probe-description')!.tagName).toBe('HLM-FIELD-ERROR');
  });
});

/** 自定义控件的探针：显示本层的值与继承值，点一下提交一个 JSON 数组。 */
@Component({
  selector: 'app-probe-control',
  template: `<button
    type="button"
    data-testid="probe-control"
    [id]="context().controlId"
    [attr.aria-invalid]="context().invalid() || null"
    [attr.aria-describedby]="context().describedBy()"
    [attr.data-inherited]="context().inherited()"
    (click)="commit()"
  >
    {{ context().value() }}
  </button>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class ProbeControl {
  readonly context = input.required<SettingControlContext>();

  protected commit(): void {
    this.context().commit(JSON.stringify(['a', 'b']));
  }
}

/** 第二轮扩展点：项目的偏好、写入包装、自定义控件与标题级别都从外面接入，分区本身不改。 */
describe('SettingSection extension points', () => {
  afterEach(() => {
    vi.useRealTimers();
    TestBed.inject(HttpTestingController).verify();
  });

  async function render(
    settings: SettingOutputDto[],
    options: { scope?: 'account' | 'system'; providers?: unknown[] } = {},
  ): Promise<ComponentFixture<SettingSection>> {
    TestBed.configureTestingModule({
      imports: [SettingSection],
      providers: [...pageProviders(), ...(options.providers ?? [])],
    });
    const fixture = TestBed.createComponent(SettingSection);
    fixture.componentRef.setInput('scope', options.scope ?? 'system');
    fixture.detectChanges();
    TestBed.inject(HttpTestingController).expectOne('/api/v1/settings').flush(settings);
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  // 偏好由别的服务持有、用共享偏好面板的项目：账户页不出偏好分组，读不到偏好也不说"暂不可用"，来源不被取用
  it('leaves out the preference group and its source when no preference rows are declared', async () => {
    restoreDeclarations.push(swapPreferenceRows([]));
    const fixture = await render([row()], {
      scope: 'account',
      providers: [
        {
          provide: ACCOUNT_PREFERENCE_SOURCE,
          useFactory: () => {
            throw new Error('the preference source must not be read');
          },
        },
      ],
    });
    const host = fixture.nativeElement as HTMLElement;

    expect(host.querySelector('[data-testid="preferences-unavailable"]')).toBeNull();
    expect(
      [...host.querySelectorAll<HTMLElement>('[data-testid="settings-group-section"]')].map(
        (section) => section.dataset['group'],
      ),
    ).toEqual(['Other']);
    expect(hasRow(host, 'Display.FreeTextProbe')).toBe(true);
  });

  // 外壳包了一层（如确认身份）而本人取消：不是失败，行回到常态，框里退回已保存的值，不留未保存的输入
  it('restores the saved value without an error when the write guard completes without sending', async () => {
    const fixture = await render([row()], {
      providers: [{ provide: SETTING_WRITE_GUARD, useValue: () => EMPTY }],
    });
    const host = fixture.nativeElement as HTMLElement;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const field = host.querySelector<HTMLInputElement>(
      '[data-testid="setting-input-Display.FreeTextProbe"]',
    )!;
    const saved = field.value;

    field.value = 'abandoned';
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new Event('change'));
    await vi.advanceTimersByTimeAsync(400);
    fixture.detectChanges();

    TestBed.inject(HttpTestingController).expectNone(settingWrite);
    expect(field.value).toBe(saved);
    expect(field.value).not.toBe('abandoned');
    expect(host.querySelector('hlm-spinner')).toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('ng-icon[name="lucideCircleCheck"]')).toBeNull();
  });

  // 开关点过就显示了新值：本人取消确认身份时拨回原值，不写入、不重发。包装同步完成（直接返回 EMPTY，
  // 开关来不及重绘）与稍后完成（对话框里点取消）两种时机都要回去
  describe.each([
    ['synchronously', () => EMPTY],
    ['asynchronously', () => timer(0).pipe(ignoreElements())],
  ])('when the write guard cancels %s', (_, cancelled) => {
    it('turns the switch back without writing', async () => {
      const guard = vi.fn(cancelled);
      const name = 'Probe.Switch';
      const fixture = await render([row({ name, isBoolean: true, defaultValue: 'true' })], {
        providers: [{ provide: SETTING_WRITE_GUARD, useValue: guard }],
      });
      const host = fixture.nativeElement as HTMLElement;
      const control = () =>
        host.querySelector<HTMLElement>(`[data-testid="setting-switch-${name}"] [role="switch"]`)!;

      control().click();
      await vi.waitFor(() => expect(guard).toHaveBeenCalledOnce());
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(control().getAttribute('aria-checked')).toBe('true');
      });
      await fixture.whenStable();
      fixture.detectChanges();

      expect(control().getAttribute('aria-checked')).toBe('true');
      TestBed.inject(HttpTestingController).expectNone(settingWrite);
      expect(guard).toHaveBeenCalledOnce();
      expect(host.querySelector('[role="alert"]')).toBeNull();
    });
  });

  // 包装拿到的是发出写入的函数：确认身份后重放，写入照常落定
  it('saves through the write guard once it sends', async () => {
    const guard = vi.fn((send: () => ReturnType<SettingService['saveSetting']>) => send());
    const fixture = await render([row()], {
      providers: [{ provide: SETTING_WRITE_GUARD, useValue: guard }],
    });
    const field = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
      '[data-testid="setting-input-Display.FreeTextProbe"]',
    )!;
    const http = TestBed.inject(HttpTestingController);

    field.value = 'sent';
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new Event('change'));
    const put = await vi.waitFor(() => http.expectOne(settingWrite));
    put.flush(null);
    await vi.waitFor(() =>
      http.expectOne('/api/v1/settings').flush([row({ tenantValue: 'sent' })]),
    );

    expect(guard).toHaveBeenCalledOnce();
    expect(put.request.body).toEqual({ name: 'Display.FreeTextProbe', value: 'sent' });
  });

  // 声明表登记了组件类：分区渲染项目的控件，标签、恢复按钮与写入链照旧
  it('renders a registered control component and saves what it commits', async () => {
    restoreDeclarations.push(swapTable(SETTING_CONTROLS, { 'Probe.Multi': ProbeControl }));
    const fixture = await render([
      row({ name: 'Probe.Multi', defaultValue: '["a"]', tenantValue: null }),
    ]);
    const host = fixture.nativeElement as HTMLElement;
    const control = host.querySelector<HTMLElement>('[data-testid="probe-control"]')!;
    const http = TestBed.inject(HttpTestingController);

    expect(control.id).toBe('Probe.Multi');
    expect(host.querySelector('label[for="Probe.Multi"]')).not.toBeNull();
    expect(control.dataset['inherited']).toBe('["a"]');
    expect(control.getAttribute('aria-describedby')).toBe(
      'Probe.Multi-description Probe.Multi-hint',
    );
    expect(hasRow(host, 'Probe.Multi')).toBe(true);

    control.click();
    const put = await vi.waitFor(() => http.expectOne(settingWrite));
    expect(put.request.body).toEqual({ name: 'Probe.Multi', value: '["a","b"]' });
    put.flush(null);
    await vi.waitFor(() =>
      http
        .expectOne('/api/v1/settings')
        .flush([row({ name: 'Probe.Multi', tenantValue: '["a","b"]' })]),
    );
    await fixture.whenStable();
    fixture.detectChanges();

    expect(host.querySelector('[data-testid="probe-control"]')?.textContent?.trim()).toBe(
      '["a","b"]',
    );
  });

  // 第一次提交在确认身份时被取消，输入还留着：再次提交同一个值是重试，照常写入
  it('retries the same committed value after the write guard cancelled it', async () => {
    restoreDeclarations.push(swapTable(SETTING_CONTROLS, { 'Probe.Multi': ProbeControl }));
    const guard = vi
      .fn((send: () => ReturnType<SettingService['saveSetting']>) => send())
      .mockReturnValueOnce(EMPTY);
    const fixture = await render([row({ name: 'Probe.Multi', defaultValue: null })], {
      providers: [{ provide: SETTING_WRITE_GUARD, useValue: guard }],
    });
    const control = () =>
      (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
        '[data-testid="probe-control"]',
      )!;
    const http = TestBed.inject(HttpTestingController);

    control().click();
    await vi.waitFor(() => expect(guard).toHaveBeenCalledOnce());
    await fixture.whenStable();
    http.expectNone(settingWrite);

    control().click();
    const put = await vi.waitFor(() => http.expectOne(settingWrite));
    expect(put.request.body).toEqual({ name: 'Probe.Multi', value: '["a","b"]' });
    put.flush(null);
    await vi.waitFor(() =>
      http
        .expectOne('/api/v1/settings')
        .flush([row({ name: 'Probe.Multi', tenantValue: '["a","b"]' })]),
    );
  });

  // 外壳的页面标题是 h1 时面板是 h2、分区是 h3：分区输出真实的标题级别
  it('uses the heading level given by the shell for group headings', async () => {
    const groups = [
      row({ name: 'Probe.One', group: 'One', groupDisplayName: 'One' }),
      row({ name: 'Probe.Two', group: 'Two', groupDisplayName: 'Two' }),
    ];
    const host = (
      await render(groups, {
        providers: [{ provide: SETTINGS_SECTION_HEADING_LEVEL, useValue: signal(3) }],
      })
    ).nativeElement as HTMLElement;

    expect([...host.querySelectorAll('h3')].map((h) => h.textContent?.trim())).toEqual([
      'One',
      'Two',
    ]);
    expect(host.querySelector('h4')).toBeNull();
  });

  // 文本设置多是主机名、密钥、标识：关掉拼写检查与自动大写
  it('turns off spell checking and auto capitalization on text inputs', async () => {
    const host = (await render([row()])).nativeElement as HTMLElement;
    const field = host.querySelector('[data-testid="setting-input-Display.FreeTextProbe"]')!;

    expect(field.getAttribute('spellcheck')).toBe('false');
    expect(field.getAttribute('autocapitalize')).toBe('off');
  });
});

/**
 * 测试区：需要测试的配置块在分组下方放一个测试区，结果只用提示给出。行内没有测试按钮、结论与修改信息，
 * 机密行的状态只由占位符给出。测试前先等本组的写入落定。
 */
/**
 * 系统设置的分节（A1、A2）、节标题行上的测试（A7）、机密行（A4）、单位附加块（A5）、恢复默认（A6）、
 * 关键操作确认与名称后的说明（A9）。声明表换成用例自己的一份；确认弹窗换成桩，按用例给出结果。
 */
describe('SettingSection sections, secrets and tests', () => {
  /** 断言到的英文词条，与 `en.json` 一致；不含本地化时同样的句子来自组件的内联英文表。 */
  const texts: TranslocoLoader = {
    getTranslation: () =>
      of({
        common: { ok: 'OK' },
        settings: {
          hintLabel: 'About {{name}}',
          restore: 'Reset to default',
          restoreTo: 'Reset to default: {{value}}',
          defaultValue: 'Default: {{value}}',
          booleanValue: { on: 'On', off: 'Off' },
          units: { attempts: 'attempts', minutes: 'minutes' },
          sections: {
            telemetryExport: { title: 'Telemetry export', category: 'OTLP' },
            logging: { title: 'Logging' },
            other: { title: 'Other' },
            smtp: { title: 'SMTP sending' },
          },
          confirm: {
            offTitle: 'Turn off {{name}}?',
            changeTitle: 'Change {{name}}?',
            off: 'Turn off',
            offMessage:
              'This stops it right away. Settings under it are kept and come back when you turn it on again.',
          },
          confirmations: {
            requireTwoFactor:
              'This changes how everyone signs in: when on, people without two-factor authentication must set it up at their next sign-in; when off, it is no longer required.',
            recentVerificationOff:
              "After turning this off, managing roles, permissions and other people's accounts no longer requires step-up verification. Changing your own sign-in methods and these settings still does.",
          },
          secret: {
            set: 'Set',
            unset: 'Not set',
            setAction: 'Set {{name}}',
            replace: 'Replace {{name}}',
            clearAction: 'Clear {{name}}',
            replaceTitle: 'Replace {{name}}',
            clearTitle: 'Clear {{name}}?',
            clear: 'Clear',
          },
          settingHints: {
            telemetryExportEndpoint:
              'OTLP base address, such as https://otel.example.com:4318. Logs, metrics and traces go to /v1/logs, /v1/metrics and /v1/traces under it, over http/protobuf only.',
          },
          testSaveFirst: "Some settings in this group weren't saved. Fix them, then test again",
          telemetryTest: {
            action: 'Test the telemetry export connection',
            passed: 'Telemetry export works',
            passedDescription: 'The endpoint accepted the export',
            failed: 'Telemetry export test failed',
            failure: {
              notConfigured: 'No export endpoint is set. Enter the OTLP endpoint above first',
              unavailable:
                "Telemetry is turned off for this deployment (OTEL_SDK_DISABLED), so export can't be tested",
              authRejected: 'The endpoint rejected the credentials. Check the OTLP headers',
              unreachable:
                "Couldn't reach the endpoint, or it didn't answer in time. Check the address and the network",
              unexpectedStatus:
                'The endpoint answered with an unexpected status. Check that it is the OTLP base address',
            },
          },
          emailTest: {
            action: 'Send a test email',
            title: 'Send a test email',
            recipient: 'Recipient',
            send: 'Send',
            passed: 'Test email sent',
            passedDescription: 'Delivered to {{to}}. Check the inbox',
          },
        },
      }),
  };
  const operations = (overrides: Partial<SettingOutputDto>) =>
    row({
      group: 'Operations',
      groupDisplayName: 'Operations',
      defaultValue: null,
      allowsTenantScope: false,
      allowsUserScope: false,
      allowsHostScope: true,
      ...overrides,
    });
  const exportSwitch = (tenantValue: string | null, defaultValue = 'false') =>
    operations({
      name: 'Telemetry.Export.Enabled',
      displayName: 'Export telemetry over OTLP',
      isBoolean: true,
      defaultValue,
      tenantValue,
    });
  const endpoint = (overrides: Partial<SettingOutputDto> = {}) =>
    operations({
      name: 'Telemetry.Export.Endpoint',
      displayName: 'OTLP endpoint',
      tenantValue: 'http://collector:4318',
      ...overrides,
    });
  const level = operations({
    name: 'Logging.MinimumLevel',
    displayName: 'Minimum log level',
    defaultValue: 'Information',
  });

  const telemetryTest = {
    setting: 'Telemetry.Export.Endpoint',
    run: (settings: SettingService) => settings.testTelemetryExport(),
    icon: 'lucidePlugZap',
    texts: 'settings.telemetryTest',
    failures: {
      'AppSetting:TelemetryExportNotConfigured': 'settings.telemetryTest.failure.notConfigured',
      'AppSetting:TelemetryExportUnavailable': 'settings.telemetryTest.failure.unavailable',
      'AppSetting:TelemetryExportAuthRejected': 'settings.telemetryTest.failure.authRejected',
      'AppSetting:TelemetryExportUnreachable': 'settings.telemetryTest.failure.unreachable',
      'AppSetting:TelemetryExportUnexpectedStatus':
        'settings.telemetryTest.failure.unexpectedStatus',
    },
  } as const;

  /** 确认弹窗的桩：默认确认，用例可以改成取消。 */
  const confirmOpen = vi.fn(async (): Promise<boolean> => true);

  beforeEach(() => {
    confirmOpen.mockClear();
    confirmOpen.mockImplementation(async () => true);
    vi.spyOn(toast, 'success').mockImplementation(() => '');
    vi.spyOn(toast, 'error').mockImplementation(() => '');
    restoreDeclarations.push(
      swapSections([
        { key: 'logging', members: ['Logging.MinimumLevel'] },
        { key: 'telemetryExport', lead: 'Telemetry.Export.Enabled', category: true },
        { key: 'smtp', members: ['Email.SmtpHost'] },
      ]),
      swapTable(SETTING_TESTS, {
        telemetryExport: telemetryTest,
        smtp: {
          setting: 'Email.SmtpHost',
          run: (settings: SettingService, target: object | null) =>
            settings.sendTestEmail(target as { to: string }),
          icon: 'lucideSend',
          texts: 'settings.emailTest',
          failures: {},
          target: EmailTest,
        },
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    TestBed.inject(HttpTestingController).verify();
  });

  async function render(
    settings: SettingOutputDto[],
    scope: 'system' | 'account' = 'system',
  ): Promise<{
    fixture: ComponentFixture<SettingSection>;
    http: HttpTestingController;
    host: HTMLElement;
  }> {
    TestBed.configureTestingModule({
      imports: [SettingSection],
      // prettier-ignore
      providers: [
        ...pageProviders(texts),
        { provide: ConfirmService, useValue: { open: confirmOpen } },
        { provide: AuthService, useValue: { currentUser: signal({ email: 'admin@example.test' }) } },
      ],
    });
    const fixture = TestBed.createComponent(SettingSection);
    const http = TestBed.inject(HttpTestingController);
    fixture.componentRef.setInput('scope', scope);
    fixture.detectChanges();
    http.expectOne('/api/v1/settings').flush(settings);
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, http, host: fixture.nativeElement as HTMLElement };
  }

  const byTestId = (root: ParentNode, testId: string) =>
    root.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  const section = (host: HTMLElement, key: string) =>
    host.querySelector<HTMLElement>(`[data-testid="setting-section"][data-section="${key}"]`);
  const rowNames = (root: Element) =>
    [...root.querySelectorAll<HTMLElement>('hlm-field[data-setting-name]')].map(
      (field) => field.dataset['settingName'],
    );
  const restoreButton = (host: HTMLElement, name: string) =>
    byTestId(host, `setting-restore-${name}`) as HTMLButtonElement | null;

  /** 后端测试不通过时的响应：422 加原因码，经与拦截器相同的归一化。 */
  const rejected = (code: string) =>
    ApplicationHttpError.from(
      new HttpErrorResponse({
        status: 422,
        error: { code, detail: 'Server-side wording' },
      }),
      { method: 'POST' },
    );

  /** 改一行输入并提交（失焦或回车），写入排进队列。 */
  async function edit(fixture: ComponentFixture<SettingSection>, name: string, value: string) {
    const field = byTestId(fixture.nativeElement, `setting-input-${name}`) as HTMLInputElement;
    field.focus();
    field.value = value;
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new Event('change'));
    await fixture.whenStable();
  }

  // A1、A2：一级开关在标题行，节名是它的可访问名；不属于任何节的顶层设置在最后的「其他」节
  it('puts the switch in the section heading and the leftovers in a last Other section', async () => {
    const { host } = await render([
      level,
      exportSwitch('true'),
      endpoint(),
      operations({ name: 'Logging.Unlisted', displayName: 'Unlisted probe' }),
    ]);

    const sections = [...host.querySelectorAll<HTMLElement>('[data-testid="setting-section"]')];
    expect(sections.map((element) => element.dataset['section'])).toEqual([
      'logging',
      'telemetryExport',
      'other',
    ]);
    expect(rowNames(sections[2])).toEqual(['Logging.Unlisted']);

    const telemetry = sections[1];
    const heading = telemetry.querySelector('h4')!;
    expect(heading.textContent?.trim()).toMatch(/Telemetry export/);
    expect(byTestId(telemetry, 'setting-section-category')?.textContent?.trim()).toBe('OTLP');
    const toggle = telemetry.querySelector<HTMLElement>('button[role="switch"]')!;
    expect(byTestId(telemetry, 'setting-section-heading')!.contains(toggle)).toBe(true);
    expect(toggle.getAttribute('aria-labelledby')).toBe(heading.id);
    expect(telemetry.getAttribute('aria-labelledby')).toBe(heading.id);
    // 节内不再重复一级设置那一行，只有它的下级
    expect(rowNames(telemetry)).toEqual(['Telemetry.Export.Endpoint']);
    // 节标题行下一条虚线（分组标题是实线，见分组标题用例）
    const line = getComputedStyle(byTestId(telemetry, 'setting-section-heading')!);
    expect([line.borderBottomStyle, line.borderBottomWidth]).toEqual(['dashed', '1px']);
  });

  // A2：分组里一个声明的节都没有时不出节标题，行照常平铺；个人页不分节
  it('leaves groups without a declared section and the account page unsectioned', async () => {
    const scattered = await render([
      operations({ name: 'Logging.Unlisted', displayName: 'Unlisted probe' }),
    ]);
    expect(scattered.host.querySelector('[data-testid="setting-section"]')).toBeNull();
    expect(hasRow(scattered.host, 'Logging.Unlisted')).toBe(true);
    TestBed.resetTestingModule();

    const account = await render([row({ name: 'Logging.MinimumLevel' })], 'account');
    expect(account.host.querySelector('[data-testid="setting-section"]')).toBeNull();
    expect(hasRow(account.host, 'Logging.MinimumLevel')).toBe(true);
  });

  // A1：关闭时只剩标题行、下级不渲染、值不变；开启时下级按原值出现
  it('shows only the heading while the switch is off and brings the rows back with their values', async () => {
    const { fixture, http, host } = await render([exportSwitch('false'), endpoint()]);
    const telemetry = section(host, 'telemetryExport')!;
    expect(rowNames(telemetry)).toEqual([]);
    expect(byTestId(telemetry, 'setting-section-heading')).not.toBeNull();

    // 开启不用确认
    telemetry.querySelector<HTMLElement>('button[role="switch"]')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(confirmOpen).not.toHaveBeenCalled();
    expect(rowNames(telemetry)).toEqual(['Telemetry.Export.Endpoint']);
    expect(
      (byTestId(telemetry, 'setting-input-Telemetry.Export.Endpoint') as HTMLInputElement).value,
    ).toBe('http://collector:4318');

    const put = http.expectOne(settingWrite);
    expect(put.request.body).toEqual({ name: 'Telemetry.Export.Enabled', value: 'true' });
    put.flush(null);
    await fixture.whenStable();
    http.expectOne('/api/v1/settings').flush([exportSwitch('true'), endpoint()]);
    await fixture.whenStable();
  });

  // 一级开关的写入状态接在节名后面（与设置行的状态接在名称后面同一位置），不在右端开关旁
  it('shows the section switch state right after the section name', async () => {
    const { fixture, http, host } = await render([exportSwitch('false'), endpoint()]);
    const telemetry = section(host, 'telemetryExport')!;
    telemetry.querySelector<HTMLElement>('button[role="switch"]')!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    const state = byTestId(telemetry, 'setting-lead-state')!;
    expect(state).not.toBeNull();
    const nameColumn = telemetry.querySelector('h4')!.parentElement!;
    expect(nameColumn.contains(state)).toBe(true);
    expect(nameColumn.contains(telemetry.querySelector('button[role="switch"]'))).toBe(false);

    http.expectOne(settingWrite).flush(null);
    await fixture.whenStable();
    http.expectOne('/api/v1/settings').flush([exportSwitch('true'), endpoint()]);
    await fixture.whenStable();
  });

  // 关闭一级开关先确认；取消时开关回到原位、不写入，下级照常显示
  it('asks before turning a section off and puts the switch back when cancelled', async () => {
    confirmOpen.mockImplementation(async () => false);
    const { fixture, host } = await render([exportSwitch('true'), endpoint()]);
    const toggle = () =>
      section(host, 'telemetryExport')!.querySelector<HTMLElement>('button[role="switch"]')!;

    toggle().click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(confirmOpen).toHaveBeenCalledOnce();
    expect(confirmOpen.mock.calls[0]).toEqual([
      expect.objectContaining({
        header: expect.stringMatching(/Turn off Telemetry export\?|settings\.confirm\.offTitle/),
        message: expect.stringMatching(/stops it right away|settings\.confirm\.offMessage/),
      }),
    ]);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(toggle().getAttribute('aria-checked')).toBe('true');
    });
    expect(rowNames(section(host, 'telemetryExport')!)).toEqual(['Telemetry.Export.Endpoint']);
  });

  it('writes the switch off once confirmed and keeps the values under it', async () => {
    const { fixture, http, host } = await render([exportSwitch('true'), endpoint()]);

    section(host, 'telemetryExport')!.querySelector<HTMLElement>('button[role="switch"]')!.click();
    await vi.waitFor(() => expect(confirmOpen).toHaveBeenCalledOnce());
    await fixture.whenStable();
    const put = http.expectOne(settingWrite);
    expect(put.request.body).toEqual({ name: 'Telemetry.Export.Enabled', value: 'false' });
    put.flush(null);
    await fixture.whenStable();
    http.expectOne('/api/v1/settings').flush([exportSwitch('false'), endpoint()]);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(rowNames(section(host, 'telemetryExport')!)).toEqual([]);
  });

  // 一级开关有覆盖时也给恢复默认：在标题行开关左侧，与设置行同样式；恢复后变成关闭，走关闭开关的确认
  it('restores a section switch from the heading after the same confirmation as turning it off', async () => {
    const { fixture, http, host } = await render([exportSwitch('true'), endpoint()]);
    const heading = byTestId(section(host, 'telemetryExport')!, 'setting-section-heading')!;
    const restore = restoreButton(host, 'Telemetry.Export.Enabled')!;
    const toggle = heading.querySelector<HTMLElement>('button[role="switch"]')!;

    expect(heading.contains(restore)).toBe(true);
    expect(restore.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(restore.textContent?.trim()).toMatch(/^(Reset to default|settings\.restore)$/);
    expect(restore.getAttribute('aria-label')).toMatch(
      /^(Reset to default: Off|settings\.restoreTo)$/,
    );

    restore.click();
    await vi.waitFor(() => expect(confirmOpen).toHaveBeenCalledOnce());
    expect(confirmOpen.mock.calls[0]).toEqual([
      expect.objectContaining({
        header: expect.stringMatching(/Turn off Telemetry export\?|settings\.confirm\.offTitle/),
      }),
    ]);
    await fixture.whenStable();
    const put = http.expectOne(settingWrite);
    expect(put.request.body).toEqual({ name: 'Telemetry.Export.Enabled', value: null });
    put.flush(null);
    await fixture.whenStable();
    http.expectOne('/api/v1/settings').flush([exportSwitch(null), endpoint()]);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(restoreButton(host, 'Telemetry.Export.Enabled')).toBeNull();
  });

  it('keeps the section switch overridden when restoring it is cancelled', async () => {
    confirmOpen.mockImplementation(async () => false);
    const { fixture, host } = await render([exportSwitch('true'), endpoint()]);

    restoreButton(host, 'Telemetry.Export.Enabled')!.click();
    await vi.waitFor(() => expect(confirmOpen).toHaveBeenCalledOnce());
    await fixture.whenStable();

    expect(rowNames(section(host, 'telemetryExport')!)).toEqual(['Telemetry.Export.Endpoint']);
  });

  // 登记为关键项的普通行：任何改动都先确认，取消时不写
  it('confirms a registered critical setting before writing it', async () => {
    restoreDeclarations.push(
      swapTable(SETTING_CONFIRMATIONS, {
        'Logging.Critical': { message: 'settings.confirmations.requireTwoFactor' },
      }),
    );
    confirmOpen.mockImplementation(async () => false);
    const critical = operations({
      name: 'Logging.Critical',
      displayName: 'Require two-factor',
      isBoolean: true,
      defaultValue: 'false',
    });
    const { fixture, host } = await render([critical]);
    const toggle = () =>
      host.querySelector<HTMLElement>('[data-testid="setting-switch-Logging.Critical"] button')!;

    toggle().click();
    await fixture.whenStable();

    expect(confirmOpen).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringMatching(
          /how everyone signs in|settings\.confirmations\.requireTwoFactor/,
        ),
      }),
    );
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(toggle().getAttribute('aria-checked')).toBe('false');
    });
  });

  // 关闭敏感操作二次验证：说明以「关闭后」开头，讲清哪些不再验证、哪些仍要验证；按钮写「确认关闭」
  it('explains what turning step-up verification off changes', async () => {
    restoreDeclarations.push(
      swapTable(SETTING_CONFIRMATIONS, {
        'Logging.Critical': {
          when: (value: string) => value !== 'true',
          message: 'settings.confirmations.recentVerificationOff',
        },
      }),
    );
    confirmOpen.mockImplementation(async () => false);
    const setting = operations({
      name: 'Logging.Critical',
      displayName: 'Step-up verification',
      isBoolean: true,
      defaultValue: 'true',
      tenantValue: 'true',
    });
    const { fixture, host } = await render([setting]);

    host
      .querySelector<HTMLElement>('[data-testid="setting-switch-Logging.Critical"] button')!
      .click();
    await fixture.whenStable();

    expect(confirmOpen).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message:
          "After turning this off, managing roles, permissions and other people's accounts no longer requires step-up verification. Changing your own sign-in methods and these settings still does.",
        confirmText: 'Turn off',
      }),
    );
  });

  // A7：测试是节标题行上的描边图标按钮，Tooltip 与可访问名写测什么；进行中换转圈，结果用提示
  it('runs the section test from the heading with a spinner and reports through a toast', async () => {
    const { fixture, http, host } = await render([exportSwitch('true'), endpoint()]);
    const button = () => byTestId(section(host, 'telemetryExport')!, 'setting-section-test')!;
    expect(
      byTestId(section(host, 'telemetryExport')!, 'setting-section-heading')!.contains(button()),
    ).toBe(true);
    expect(button().getAttribute('aria-label')).toMatch(
      /Test the telemetry export connection|settings\.telemetryTest\.action/,
    );
    expect(button().querySelector('ng-icon')).not.toBeNull();

    button().click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(button().querySelector('hlm-spinner')).not.toBeNull();
    expect(button().hasAttribute('disabled')).toBe(false);

    http.expectOne('/api/v1/settings/telemetry/test').flush(null);
    await vi.waitFor(() =>
      expect(toast.success).toHaveBeenCalledExactlyOnceWith('Telemetry export works', {
        description: 'The endpoint accepted the export',
      }),
    );
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(button().querySelector('hlm-spinner')).toBeNull();
    });
  });

  // 被测设置不显示（开关关着）时不出按钮；个人页不测
  it('offers the test only while the tested setting is shown on the system page', async () => {
    const off = await render([exportSwitch('false'), endpoint()]);
    expect(byTestId(off.host, 'setting-section-test')).toBeNull();
    TestBed.resetTestingModule();

    const account = await render([endpoint({ allowsUserScope: true })], 'account');
    expect(byTestId(account.host, 'setting-section-test')).toBeNull();
  });

  // 改完直接点测试：输入框失焦提交的 PUT 与快照刷新先落定，测试才发出，测到的是刚改的值
  it('tests after the pending save of the group', async () => {
    const { fixture, http, host } = await render([exportSwitch('true'), endpoint()]);
    await edit(fixture, 'Telemetry.Export.Endpoint', 'http://new-collector:4318');

    byTestId(host, 'setting-section-test')!.click();
    await fixture.whenStable();
    const put = http.expectOne(settingWrite);
    http.expectNone('/api/v1/settings/telemetry/test');

    put.flush(null);
    await fixture.whenStable();
    http
      .expectOne('/api/v1/settings')
      .flush([exportSwitch('true'), endpoint({ tenantValue: 'http://new-collector:4318' })]);
    await vi.waitFor(() => http.expectOne('/api/v1/settings/telemetry/test').flush(null), {
      timeout: 2000,
    });
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledOnce());
  });

  // 后端以 422 加原因码返回：原因取本地词条而不是服务端文案，提示保留到手动关闭
  it.each([
    [
      'AppSetting:TelemetryExportNotConfigured',
      'No export endpoint is set. Enter the OTLP endpoint above first',
    ],
    [
      'AppSetting:TelemetryExportUnavailable',
      "Telemetry is turned off for this deployment (OTEL_SDK_DISABLED), so export can't be tested",
    ],
    [
      'AppSetting:TelemetryExportAuthRejected',
      'The endpoint rejected the credentials. Check the OTLP headers',
    ],
    [
      'AppSetting:TelemetryExportUnreachable',
      "Couldn't reach the endpoint, or it didn't answer in time. Check the address and the network",
    ],
    [
      'AppSetting:TelemetryExportUnexpectedStatus',
      'The endpoint answered with an unexpected status. Check that it is the OTLP base address',
    ],
  ])('explains %s and keeps the failure until it is closed', async (code, reason) => {
    const { host } = await render([exportSwitch('true'), endpoint()]);
    vi.spyOn(TestBed.inject(SettingService), 'testTelemetryExport').mockReturnValue(
      throwError(() => rejected(code)),
    );

    byTestId(host, 'setting-section-test')!.click();

    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledExactlyOnceWith('Telemetry export test failed', {
        description: reason,
        duration: Number.POSITIVE_INFINITY,
        closeButton: true,
      }),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  // 同组的保存失败了：测到的会是旧配置，不测，提示先修正
  it('does not test while a save in the group has failed', async () => {
    const { fixture, http, host } = await render([exportSwitch('true'), endpoint()]);
    const probe = vi.spyOn(TestBed.inject(SettingService), 'testTelemetryExport');
    await edit(fixture, 'Telemetry.Export.Endpoint', 'http://new-collector:4318');

    byTestId(host, 'setting-section-test')!.click();
    await fixture.whenStable();
    http.expectOne(settingWrite).flush('boom', { status: 500, statusText: 'Server Error' });

    await vi.waitFor(
      () =>
        expect(toast.error).toHaveBeenCalledExactlyOnceWith(
          "Some settings in this group weren't saved. Fix them, then test again",
        ),
      { timeout: 2000 },
    );
    expect(probe).not.toHaveBeenCalled();
  });

  // A7：要填测试对象的先开弹窗，收件人默认是当前账号的邮箱；取消就不测
  it('asks for the recipient first, defaulting to the current account, then sends', async () => {
    const smtpHost = row({
      name: 'Email.SmtpHost',
      group: 'Email',
      defaultValue: 'localhost',
      allowsUserScope: false,
    });
    const { fixture, http, host } = await render([smtpHost]);
    const button = byTestId(section(host, 'smtp')!, 'setting-section-test')!;
    expect(button.querySelector('ng-icon')).not.toBeNull();

    button.click();
    const recipient = await vi.waitFor(() => {
      const input = document.querySelector<HTMLInputElement>('[data-testid="email-test-to"]');
      expect(input).not.toBeNull();
      return input!;
    });
    expect(recipient.value).toBe('admin@example.test');
    http.expectNone('/api/v1/settings/email/test');

    document.querySelector<HTMLButtonElement>('[data-testid="email-test-send"]')!.click();
    await vi.waitFor(() => {
      const send = http.expectOne('/api/v1/settings/email/test');
      expect(send.request.body).toEqual({ to: 'admin@example.test' });
      send.flush(null);
    });
    await vi.waitFor(() =>
      expect(toast.success).toHaveBeenCalledExactlyOnceWith('Test email sent', {
        description: 'Delivered to admin@example.test. Check the inbox',
      }),
    );
    await fixture.whenStable();
  });

  // A4：机密行是只读输入组：有尾号写尾号，否则写已设置或未设置；不渲染输入框
  it.each([
    [{ hasSecretValue: true, secretSuffix: '4f2a' }, '••••••••4f2a', true],
    [{ hasSecretValue: true }, 'Set', true],
    [{ hasSecretValue: false }, 'Not set', false],
  ])('shows a secret as a read-only value (%o)', async (state, text, clearable) => {
    const { host } = await render([
      operations({ name: 'Logging.Secret', displayName: 'API key', isSecret: true, ...state }),
    ]);
    const group = byTestId(host, 'setting-secret-Logging.Secret')!;

    expect(byTestId(group, 'setting-secret-value')!.textContent?.trim()).toMatch(
      new RegExp(`^(${text}|settings\\.secret\\.(set|unset))$`),
    );
    expect(host.querySelector('[data-setting-name="Logging.Secret"] input')).toBeNull();
    expect(group.getAttribute('aria-labelledby')).toBe('Logging.Secret-label');
    expect(
      byTestId(group, 'setting-secret-edit-Logging.Secret')?.getAttribute('aria-label'),
    ).toMatch(
      clearable
        ? /Replace API key|settings\.secret\.replace/
        : /Set API key|settings\.secret\.setAction/,
    );
    expect(byTestId(group, 'setting-secret-clear-Logging.Secret') !== null).toBe(clearable);
    // 机密行不给恢复默认
    expect(restoreButton(host, 'Logging.Secret')).toBeNull();
  });

  // A4：替换在弹窗里输入新值（框从不回填），清除先危险确认，都经写入排队
  it('replaces a secret through a dialog and clears it after a destructive confirmation', async () => {
    const secret = operations({
      name: 'Logging.Secret',
      displayName: 'API key',
      isSecret: true,
      hasSecretValue: true,
      secretSuffix: '4f2a',
    });
    const { fixture, http, host } = await render([secret]);

    byTestId(host, 'setting-secret-edit-Logging.Secret')!.click();
    const input = await vi.waitFor(() => {
      const element = document.querySelector<HTMLInputElement>(
        '[data-testid="secret-value-input"]',
      );
      expect(element).not.toBeNull();
      return element!;
    });
    expect(input.value).toBe('');
    expect(input.type).toBe('password');
    await userEvent.fill(input, 'new-secret-value-9z');
    document.querySelector<HTMLButtonElement>('[data-testid="secret-value-save"]')!.click();
    await vi.waitFor(() => {
      const put = http.expectOne(settingWrite);
      expect(put.request.body).toEqual({ name: 'Logging.Secret', value: 'new-secret-value-9z' });
      put.flush(null);
    });
    await fixture.whenStable();
    http.expectOne('/api/v1/settings').flush([{ ...secret, secretSuffix: 'e-9z' }]);
    await fixture.whenStable();
    fixture.detectChanges();

    byTestId(host, 'setting-secret-clear-Logging.Secret')!.click();
    await vi.waitFor(() =>
      expect(confirmOpen).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' })),
    );
    await vi.waitFor(() => {
      const put = http.expectOne(settingWrite);
      expect(put.request.body).toEqual({ name: 'Logging.Secret', value: null });
      put.flush(null);
    });
    await fixture.whenStable();
    http
      .expectOne('/api/v1/settings')
      .flush([{ ...secret, hasSecretValue: false, secretSuffix: undefined }]);
    await fixture.whenStable();
  });

  // A5：单位是输入框尾部的附加块，各行等宽，读屏经控件的描述读到
  it('shows units as equal-width addons that screen readers get through the description', async () => {
    restoreDeclarations.push(
      swapTable(SETTING_UNITS, {
        'Logging.Attempts': 'settings.units.attempts',
        'Logging.Minutes': 'settings.units.minutes',
      }),
    );
    const numeric = (name: string) =>
      operations({ name, displayName: name, defaultValue: '5', minimum: 0, maximum: 100 });
    const { host } = await render([numeric('Logging.Attempts'), numeric('Logging.Minutes')]);

    const widths = ['Logging.Attempts', 'Logging.Minutes'].map((name) => {
      const group = byTestId(host, `setting-unit-group-${name}`)!;
      const input = byTestId(group, `setting-input-${name}`) as HTMLInputElement;
      const unit = byTestId(group, 'setting-unit')!;
      // 标签仍指向输入框
      expect(input.id).toBe(name);
      expect(host.querySelector(`label[for="${name}"]`)).not.toBeNull();
      const described = (input.getAttribute('aria-describedby') ?? '').split(' ');
      expect(described).toContain(`${name}-unit`);
      expect(document.getElementById(`${name}-unit`)?.textContent?.trim()).toBe(
        unit.textContent?.trim(),
      );
      return unit.getBoundingClientRect().width;
    });
    // 按最长的单位定宽：块不再为长文案留位；单位不折行，放不下即横向溢出
    expect(widths[0]).toBe(80);
    expect(widths[1]).toBe(widths[0]);
    for (const unit of host.querySelectorAll<HTMLElement>('[data-testid="setting-unit"]')) {
      expect(unit.scrollWidth).toBeLessThanOrEqual(unit.clientWidth);
    }
  });

  // A6：本层有覆盖且回落值非空时出现（与回落值相同也给），按钮只写“恢复默认”，可访问名带回落值；点了清除本层
  it('offers to restore the default whenever this layer overrides a non-empty fallback', async () => {
    const probe = (name: string, tenantValue: string | null, defaultValue: string | null) =>
      operations({ name, displayName: name, tenantValue, defaultValue });
    const { fixture, http, host } = await render([
      probe('Logging.Same', '5', '5'),
      probe('Logging.NoFallback', 'x', null),
      probe('Logging.Unset', null, '5'),
      probe('Logging.Departed', '8', '5'),
    ]);

    expect(restoreButton(host, 'Logging.Same')?.textContent?.trim()).toMatch(
      /^(Reset to default|settings\.restore)$/,
    );
    expect(restoreButton(host, 'Logging.Same')?.getAttribute('aria-label')).toMatch(
      /^(Reset to default: 5|settings\.restoreTo)$/,
    );
    expect(restoreButton(host, 'Logging.NoFallback')).toBeNull();
    expect(restoreButton(host, 'Logging.Unset')).toBeNull();
    const restore = restoreButton(host, 'Logging.Departed')!;
    expect(restore.textContent?.trim()).toMatch(/^(Reset to default|settings\.restore)$/);
    // 文字按钮在输入框左侧
    const input = byTestId(host, 'setting-input-Logging.Departed')!;
    expect(restore.getBoundingClientRect().right).toBeLessThanOrEqual(
      input.getBoundingClientRect().left,
    );

    restore.click();
    await fixture.whenStable();
    const put = http.expectOne(settingWrite);
    expect(put.request.body).toEqual({ name: 'Logging.Departed', value: null });
    put.flush(null);
    await fixture.whenStable();
    http.expectOne('/api/v1/settings').flush([]);
    await fixture.whenStable();
  });

  // 连续长值（没有空格与标点可断）在窄视口里：恢复按钮与信息图标的 Tooltip 都限宽折行，
  // 设置区贴着视口左上角时整段仍在视口内，四边至少留 8px
  it.each([320, 360])(
    'keeps both tooltips of a long unbroken fallback inside a %ipx viewport',
    async (width) => {
      await page.viewport(width, 800);
      onTestFinished(() => page.viewport(1280, 800));
      const long = `client${'a1b2c3d4e5'.repeat(12)}`;
      const { host } = await render([
        operations({
          name: 'Logging.ClientId',
          displayName: 'Client',
          tenantValue: 'x',
          defaultValue: long,
        }),
      ]);
      Object.assign(host.style, { position: 'fixed', top: '0', left: '0', width: '100vw' });
      const row = host.querySelector<HTMLElement>('[data-setting-name="Logging.ClientId"]')!;
      const expectTooltipInside = async (trigger: HTMLElement) => {
        await focusWithKeyboard(trigger);
        const tooltip = await vi.waitFor(() => {
          const element = document.querySelector<HTMLElement>('[role="tooltip"]');
          expect(element?.textContent ?? '').toContain(long);
          return element!;
        });
        const rect = tooltip.closest('.cdk-overlay-pane')!.getBoundingClientRect();
        expect(rect.left).toBeGreaterThanOrEqual(8);
        expect(rect.top).toBeGreaterThanOrEqual(8);
        expect(rect.right).toBeLessThanOrEqual(window.innerWidth - 8);
        expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight - 8);
        expect(tooltip.scrollWidth).toBeLessThanOrEqual(tooltip.clientWidth + 1);
        trigger.blur();
        await vi.waitFor(() => expect(document.querySelector('[role="tooltip"]')).toBeNull());
      };

      const restore = [
        byTestId(row, 'setting-restore-inline-Logging.ClientId'),
        byTestId(row, 'setting-restore-Logging.ClientId'),
      ].find((button) => button?.checkVisibility())!;
      expect(restore.textContent?.trim()).toMatch(/^(Reset to default|settings\.restore)$/);
      // 触发器贴近视口上缘：上方放不下，Tooltip 要换边或推入
      expect(restore.getBoundingClientRect().top).toBeLessThan(40);
      await expectTooltipInside(restore);
      await expectTooltipInside(byTestId(row, 'info-hint')!);
    },
  );

  // 回落值可能很长（地址、客户端标识）：按钮只写“恢复默认”、单行，回落值在可访问名里；窄列在名称行右端也不越出本行
  it.each([false, true])(
    'keeps the restore button on one line with the fallback in its name (coarse pointer: %s)',
    async (coarse) => {
      if (coarse) {
        await setCoarsePointer(true);
        onTestFinished(() => setCoarsePointer(false));
      }
      const long = 'https://otel.example.com:4318/v1/traces/with/a/rather/long/path';
      const { fixture, host } = await render([
        operations({
          name: 'Logging.Endpoint',
          displayName: 'Endpoint',
          tenantValue: 'x',
          defaultValue: long,
        }),
      ]);
      /** 按钮文字占几行：数文字节点的行盒，盒子高度证不了折行。 */
      const textLines = (button: HTMLElement) => {
        const range = document.createRange();
        range.selectNodeContents(button);
        return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
      };
      const expectSingleLine = (button: HTMLElement) => {
        expect(button.checkVisibility()).toBe(true);
        expect(button.textContent?.trim()).toMatch(/^(Reset to default|settings\.restore)$/);
        expect(button.getAttribute('aria-label') ?? '').toMatch(
          new RegExp(`^(Reset to default: ${long}|settings\\.restoreTo)$`),
        );
        expect(textLines(button)).toBe(1);
        expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth);
      };
      const row = host.querySelector<HTMLElement>('[data-setting-name="Logging.Endpoint"]')!;
      const wide = byTestId(row, 'setting-restore-Logging.Endpoint')!;
      expectSingleLine(wide);

      host.style.display = 'block';
      host.style.width = '360px';
      fixture.detectChanges();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const inline = byTestId(row, 'setting-restore-inline-Logging.Endpoint')!;
      expect(wide.checkVisibility()).toBe(false);
      expectSingleLine(inline);
      expect(inline.getBoundingClientRect().right).toBeLessThanOrEqual(
        row.getBoundingClientRect().right,
      );
    },
  );

  // 信息图标末行写“默认：回落值”，常在（没有覆盖、没有恢复按钮也给）；无说明只有回落值的行也给图标，
  // 回落值为空的行与机密行不因此出图标
  it('adds the fallback to the info icon and gives one to rows with only a fallback', async () => {
    const { host } = await render([
      exportSwitch('true'),
      endpoint({ defaultValue: 'http://fallback:4318' }),
      operations({ name: 'Logging.Plain', displayName: 'Plain', defaultValue: '5' }),
      operations({ name: 'Logging.Empty', displayName: 'Empty', tenantValue: 'x' }),
      operations({
        name: 'Logging.Secret',
        displayName: 'API key',
        isSecret: true,
        hasSecretValue: true,
        defaultValue: 'hidden',
      }),
    ]);
    const field = (name: string) => host.querySelector(`hlm-field[data-setting-name="${name}"]`)!;
    const defaultLine = /(Default: 5|settings\.defaultValue)$/;

    const plain = field('Logging.Plain');
    expect(plain.querySelectorAll('[data-testid="info-hint"]')).toHaveLength(1);
    expect(restoreButton(host, 'Logging.Plain')).toBeNull();
    expect(document.getElementById('Logging.Plain-hint')?.textContent?.trim()).toMatch(
      /^(Default: 5|settings\.defaultValue)$/,
    );
    const input = byTestId(plain, 'setting-input-Logging.Plain')!;
    expect((input.getAttribute('aria-describedby') ?? '').split(' ')).toContain(
      'Logging.Plain-hint',
    );
    // 点开弹层：说明之外只有默认行
    byTestId(plain, 'info-hint')!.click();
    const popover = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-testid="info-hint-popover"]');
      expect(element).not.toBeNull();
      return element!;
    });
    expect(popover.textContent?.trim()).toMatch(defaultLine);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    // 有说明的行：说明后接默认行
    const withHint = document.getElementById('Telemetry.Export.Endpoint-hint')!.textContent ?? '';
    expect(withHint).toMatch(/(Default: http:\/\/fallback:4318|settings\.defaultValue)$/);

    expect(byTestId(field('Logging.Empty'), 'setting-hint')).toBeNull();
    expect(byTestId(field('Logging.Secret'), 'setting-hint')).toBeNull();
    expect(document.getElementById('Logging.Secret-hint')).toBeNull();
  });

  // 设置行里点开的说明弹层按 Escape 收起，焦点留在图标上（WAI-ARIA）
  it('closes the hint popover of a row on Escape and keeps focus on the icon', async () => {
    const { host } = await render([
      operations({ name: 'Logging.Plain', displayName: 'Plain', defaultValue: '5' }),
    ]);
    const icon = byTestId(host.querySelector('[data-setting-name="Logging.Plain"]')!, 'info-hint')!;
    const popover = () => document.querySelector('[data-testid="info-hint-popover"]');

    await userEvent.click(icon);
    await vi.waitFor(() => expect(popover()).not.toBeNull());
    await userEvent.keyboard('{Escape}');

    await vi.waitFor(() => expect(popover()).toBeNull());
    expect(document.activeElement).toBe(icon);
  });

  // 机密行没有输入框：行描述（写入状态、所在分区给的状态）显式关联到只读组，读屏进组时读到；
  // 组内按钮带 Tooltip，Brain 会改写按钮的 aria-describedby，所以描述不挂在按钮上
  it('describes the secret group by the row description', async () => {
    const { host } = await render([
      operations({
        name: 'Logging.Secret',
        displayName: 'API key',
        isSecret: true,
        hasSecretValue: true,
      }),
    ]);
    const describedBy = (el: Element) => (el.getAttribute('aria-describedby') ?? '').split(' ');

    const group = byTestId(host, 'setting-secret-Logging.Secret')!;
    expect(document.getElementById('Logging.Secret-description')).not.toBeNull();
    expect(group.getAttribute('role')).toBe('group');
    expect(describedBy(group)).toContain('Logging.Secret-description');
    for (const action of ['setting-secret-edit', 'setting-secret-clear']) {
      expect(group.contains(byTestId(host, `${action}-Logging.Secret`))).toBe(true);
    }
  });

  // 恢复与即选即存没有留给本人再提交的输入：被拒后退回已读的值，恢复入口回来，错误照常报在该行
  it('brings back the stored value and the restore entry when restoring is rejected', async () => {
    const { fixture, http, host } = await render([
      operations({
        name: 'Logging.Departed',
        displayName: 'Logging.Departed',
        tenantValue: '8',
        defaultValue: '5',
      }),
    ]);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

    restoreButton(host, 'Logging.Departed')!.click();
    await fixture.whenStable();
    http
      .expectOne(settingWrite)
      .flush({ title: 'Rejected' }, { status: 400, statusText: 'Bad Request' });
    await vi.advanceTimersByTimeAsync(400);
    fixture.detectChanges();

    expect(restoreButton(host, 'Logging.Departed')).not.toBeNull();
    expect((byTestId(host, 'setting-input-Logging.Departed') as HTMLInputElement).value).toBe('8');
    expect(
      host.querySelector('[data-setting-name="Logging.Departed"] hlm-field-error'),
    ).not.toBeNull();
  });

  it('puts a switch back when its write is rejected', async () => {
    const { fixture, http, host } = await render([
      operations({
        name: 'Logging.SwitchProbe',
        displayName: 'Logging.SwitchProbe',
        isBoolean: true,
        tenantValue: 'false',
        defaultValue: 'false',
      }),
    ]);
    const toggle = () =>
      host.querySelector<HTMLElement>(
        '[data-testid="setting-switch-Logging.SwitchProbe"] [role="switch"]',
      )!;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

    toggle().click();
    await fixture.whenStable();
    http
      .expectOne(settingWrite)
      .flush({ title: 'Rejected' }, { status: 400, statusText: 'Bad Request' });
    await vi.advanceTimersByTimeAsync(400);
    fixture.detectChanges();

    expect(toggle().getAttribute('aria-checked')).toBe('false');
  });

  // PUT 已成功、重取快照失败：库里已是新值，开关不能退回旧值
  it('keeps a switch on its saved value when the refresh after the save fails', async () => {
    const { fixture, http, host } = await render([
      operations({
        name: 'Logging.SwitchProbe',
        displayName: 'Logging.SwitchProbe',
        isBoolean: true,
        tenantValue: 'false',
        defaultValue: 'false',
      }),
    ]);
    const toggle = () =>
      host.querySelector<HTMLElement>(
        '[data-testid="setting-switch-Logging.SwitchProbe"] [role="switch"]',
      )!;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

    toggle().click();
    await fixture.whenStable();
    http.expectOne(settingWrite).flush(null);
    await vi.advanceTimersByTimeAsync(0);
    http.expectOne('/api/v1/settings').flush('boom', { status: 500, statusText: 'Server Error' });
    // 越过最短保存态让失败处理走完（行内报错出现）再看开关，否则读到的是失败处理之前的乐观值
    await vi.advanceTimersByTimeAsync(400);
    fixture.detectChanges();
    expect(
      host.querySelector('[data-setting-name="Logging.SwitchProbe"] hlm-field-error'),
    ).not.toBeNull();

    expect(toggle().getAttribute('aria-checked')).toBe('true');
  });

  // 个人页同样只写“恢复默认”，可访问名带组织值，开关写开或关
  it('labels the account restore by the organization value', async () => {
    const account = await render(
      [
        row({ name: 'Logging.Probe', userValue: 'mine', tenantValue: 'theirs' }),
        row({ name: 'Logging.Flag', isBoolean: true, userValue: 'true', tenantValue: 'false' }),
      ],
      'account',
    );
    expect(restoreButton(account.host, 'Logging.Probe')?.getAttribute('aria-label')).toMatch(
      /^(Reset to default: theirs|settings\.restoreTo)$/,
    );
    expect(restoreButton(account.host, 'Logging.Flag')?.getAttribute('aria-label')).toMatch(
      /^(Reset to default: Off|settings\.restoreTo)$/,
    );
  });

  // A9：说明收进名称后的信息图标；同一段文字以隐藏描述关联到控件，读屏不打开也能读到
  it('puts the description behind an info icon and links it to the control', async () => {
    const { host } = await render([exportSwitch('true'), endpoint()]);
    const field = host.querySelector('hlm-field[data-setting-name="Telemetry.Export.Endpoint"]')!;
    const hint = byTestId(field, 'setting-hint')!;
    const text =
      /OTLP base address, such as https:\/\/otel\.example\.com:4318|settings\.settingHints\.telemetryExportEndpoint/;

    expect(byTestId(hint, 'info-hint')!.getAttribute('aria-label')).toMatch(
      /^(About OTLP endpoint|settings\.hintLabel)$/,
    );
    const input = byTestId(field, 'setting-input-Telemetry.Export.Endpoint')!;
    const described = (input.getAttribute('aria-describedby') ?? '').split(' ');
    expect(described).toContain('Telemetry.Export.Endpoint-hint');
    const description = document.getElementById('Telemetry.Export.Endpoint-hint')!;
    expect(description.textContent?.trim()).toMatch(text);
    expect(description.classList).toContain('sr-only');
    // 名称下方不再另起一行说明
    expect(field.querySelector('[data-slot="field-content"] p')).toBeNull();

    // 一级设置的说明跟在节名后面，开关经描述读到它
    const heading = byTestId(section(host, 'telemetryExport')!, 'setting-section-heading')!;
    expect(byTestId(heading, 'setting-hint')).not.toBeNull();
    const toggle = heading.querySelector<HTMLElement>('button[role="switch"]')!;
    expect((toggle.getAttribute('aria-describedby') ?? '').split(' ')).toContain(
      'Telemetry.Export.Enabled-hint',
    );
  });
});
