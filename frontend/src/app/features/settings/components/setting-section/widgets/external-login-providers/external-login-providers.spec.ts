import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Observable, of, Subject, throwError } from 'rxjs';

import { provideTranslocoTesting } from '../../../../../../core/i18n/transloco.testing';
import { SettingService } from '../../../../../../core/settings/setting-service';
// prettier-ignore
import {
  ExternalLoginProviderStatusOutputDto,
  ExternalLoginStatusOutputDto,
  SettingOutputDto,
} from '../../../../../../core/settings/setting.dto';
// prettier-ignore
import {
  ExternalLoginProviders,
  ExternalLoginProviderSettings,
  partitionExternalLoginSettings,
} from './external-login-providers';

import type { Mock } from 'vitest';

function setting(name: string): SettingOutputDto {
  return {
    name,
    displayName: name,
    group: 'ExternalLogin',
    groupDisplayName: '外部登录',
    userValue: null,
    tenantValue: null,
    defaultValue: null,
    allowsTenantScope: false,
    allowsUserScope: false,
    allowsHostScope: true,
    // 渠道开关是布尔设置，放在节标题行
    isBoolean: name.endsWith('.Enabled'),
    canManage: true,
  };
}

function provider(
  overrides: Partial<ExternalLoginProviderStatusOutputDto> = {},
): ExternalLoginProviderStatusOutputDto {
  return {
    provider: 'github',
    enabled: false,
    hasClientId: false,
    hasClientSecret: false,
    active: false,
    callbackUrl: 'https://id.example.test/api/v1/auth/external/github/signin',
    ...overrides,
  };
}

const names = (settings: readonly SettingOutputDto[]) => settings.map((item) => item.name);

/** 设置名是跨前后端的字符串契约：按它分卡片，约定外的设置不能静默消失。 */
describe('partitionExternalLoginSettings', () => {
  it('groups by provider in backend order and orders the switch before the credentials', () => {
    const { providers, others } = partitionExternalLoginSettings([
      setting('ExternalLogin.Github.ClientSecret'),
      setting('ExternalLogin.Google.Enabled'),
      setting('ExternalLogin.Github.Scope'),
      setting('ExternalLogin.Github.ClientId'),
      setting('ExternalLogin.Github.Enabled'),
      setting('ExternalLogin.Google.ClientId'),
    ]);

    expect(providers.map((item) => item.provider)).toEqual(['Github', 'Google']);
    // 约定外的字段排在已知字段之后
    expect(names(providers[0].settings)).toEqual([
      'ExternalLogin.Github.Enabled',
      'ExternalLogin.Github.ClientId',
      'ExternalLogin.Github.ClientSecret',
      'ExternalLogin.Github.Scope',
    ]);
    expect(names(providers[1].settings)).toEqual([
      'ExternalLogin.Google.Enabled',
      'ExternalLogin.Google.ClientId',
    ]);
    expect(others).toEqual([]);
  });

  it.each([
    'ExternalLogin.CallbackPath',
    'ExternalLogin.Github.Options.Scope',
    'Other.Github.Enabled',
  ])('keeps %s out of the provider cards', (name) => {
    const { providers, others } = partitionExternalLoginSettings([
      setting('ExternalLogin.Github.Enabled'),
      setting(name),
    ]);

    expect(names(others)).toEqual([name]);
    expect(names(providers.flatMap((item) => item.settings))).toEqual([
      'ExternalLogin.Github.Enabled',
    ]);
  });
});

/**
 * 行模板与一级控件模板由宿主给出（真实页面里是设置区块的行与开关），这里只渲染设置名，验各节放了哪些行、
 * 开关落在标题行；开关是否开着也由宿主判断。
 */
@Component({
  imports: [ExternalLoginProviders],
  template: `
    <ng-template #row let-setting let-status="status">
      <span data-testid="row">{{ setting.name }}</span>
      @if (status) {
        <span
          data-testid="row-status"
          [attr.data-row]="setting.name"
          [attr.data-warning]="status.warning"
          >{{ status.text }}</span
        >
      }
    </ng-template>
    <ng-template #lead let-setting let-labelledBy="labelledBy">
      <span data-testid="lead" [attr.aria-labelledby]="labelledBy">{{ setting.name }}</span>
    </ng-template>
    <ng-template #leadState let-setting>
      <span data-testid="lead-state">{{ setting.name }}</span>
    </ng-template>
    <app-external-login-providers
      [providers]="providers()"
      [rowTemplate]="row"
      [leadTemplate]="lead"
      [leadStateTemplate]="leadState"
      [isOn]="isOn"
      [revision]="revision()"
    />
  `,
})
class TestHost {
  readonly on = signal(true);
  readonly isOn = (): boolean => this.on();
  readonly providers = signal<ExternalLoginProviderSettings[]>(
    partitionExternalLoginSettings([
      setting('ExternalLogin.Github.Enabled'),
      setting('ExternalLogin.Github.ClientId'),
      setting('ExternalLogin.Google.Enabled'),
    ]).providers,
  );
  readonly revision = signal(0);
}

/**
 * 每个提供方一张卡片：标题旁是本实例上的生效状态，开关打开了却没生效时当场说出缺什么；
 * 机密不回显，部署提供的密钥只能靠这里看出来。
 */
describe('ExternalLoginProviders', () => {
  let fixture: ComponentFixture<TestHost>;
  let getStatus: Mock<() => Observable<ExternalLoginStatusOutputDto>>;
  let writeText: Mock;

  function host(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function cardOf(name: string): HTMLElement {
    const card = host().querySelector<HTMLElement>(
      `[data-testid="external-login-provider"][data-provider="${name}"]`,
    );
    if (!card) throw new Error(`${name} has no card`);
    return card;
  }

  function rowsOf(name: string): string[] {
    return [...cardOf(name).querySelectorAll('[data-testid="row"]')].map(
      (row) => row.textContent?.trim() ?? '',
    );
  }

  function stateOf(name: string): string | null {
    return (
      cardOf(name).querySelector('[data-testid="external-login-state"]')?.textContent?.trim() ??
      null
    );
  }

  function refreshSpinner(): Element | null {
    return host().querySelector('[data-testid="external-login-status-refresh"] hlm-spinner');
  }

  function hintOf(name: string): string | null {
    return (
      cardOf(name).querySelector('[data-testid="external-login-hint"]')?.textContent?.trim() ?? null
    );
  }

  function callbackOf(name: string): string | null {
    return (
      cardOf(name).querySelector('[data-testid="external-login-callback-url"]')?.textContent ?? null
    );
  }

  async function render(
    status: ExternalLoginStatusOutputDto | Observable<ExternalLoginStatusOutputDto>,
  ): Promise<void> {
    getStatus.mockReturnValue(status instanceof Observable ? status : of(status));
    fixture = TestBed.createComponent(TestHost);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function settle(): Promise<void> {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  /** 词条键在本地化形态下原样显示（测试装配不加载词条），不含本地化时是英文表里的句子。 */
  function text(key: string, english: string): string {
    void english;
    return `settings.externalLoginProviders.${key}`;
  }

  beforeEach(() => {
    getStatus = vi.fn().mockName('SettingService.getExternalLoginStatus');
    writeText = vi.fn().mockName('writeText').mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    TestBed.configureTestingModule({
      imports: [TestHost],
      // prettier-ignore
      providers: [
        { provide: SettingService, useValue: { getExternalLoginStatus: getStatus } },
        ...provideTranslocoTesting(['en']),
      ],
    });
  });

  afterEach(() => fixture.destroy());

  function leadOf(name: string): HTMLElement | null {
    return cardOf(name).querySelector<HTMLElement>(
      '[data-testid="setting-section-heading"] [data-testid="lead"]',
    );
  }

  it('renders one section per provider with the switch in its heading and the rest as rows', async () => {
    await render({ providers: [] });

    expect(
      [...host().querySelectorAll<HTMLElement>('[data-testid="external-login-provider"]')].map(
        (card) => card.querySelector('h4')?.textContent?.trim(),
      ),
    ).toEqual(['GitHub', 'Google']);
    expect(leadOf('github')?.textContent?.trim()).toBe('ExternalLogin.Github.Enabled');
    // 开关以节名为名
    expect(leadOf('github')?.getAttribute('aria-labelledby')).toBe(
      cardOf('github').querySelector('h4')?.id,
    );
    expect(rowsOf('github')).toEqual(['ExternalLogin.Github.ClientId']);
    expect(leadOf('google')?.textContent?.trim()).toBe('ExternalLogin.Google.Enabled');
    expect(rowsOf('google')).toEqual([]);
  });

  // 开关的写入状态接在渠道名后面（与设置行的状态接在名称后面同一位置），不在右端控件旁
  it('places the switch state right after the provider name, not beside the switch', async () => {
    await render({ providers: [] });

    const state = cardOf('github').querySelector<HTMLElement>('[data-testid="lead-state"]');
    expect(state?.textContent?.trim()).toBe('ExternalLogin.Github.Enabled');
    const nameColumn = cardOf('github').querySelector('h4')?.parentElement;
    expect(nameColumn?.contains(state!)).toBe(true);
    expect(nameColumn?.contains(leadOf('github')!)).toBe(false);
  });

  // 开关关着：只剩标题行（节名、开关），凭据、行与回调地址都不渲染；关着也没生效，与开关一致，不标状态
  it('leaves only the heading row while the provider switch is off', async () => {
    await render({ providers: [provider({ hasClientSecret: true })] });
    fixture.componentInstance.on.set(false);
    await settle();

    expect(leadOf('github')).not.toBeNull();
    expect(stateOf('github')).toBeNull();
    expect(rowsOf('github')).toEqual([]);
    expect(callbackOf('github')).toBeNull();
    expect(cardOf('github').querySelector('[data-testid="row-status"]')).toBeNull();
  });

  // 新增的提供方前端没登记展示名时退回设置名里的原文，不能显示成空标题
  it('falls back to the setting name segment for an unknown provider', async () => {
    await render({ providers: [] });
    fixture.componentInstance.providers.set(
      partitionExternalLoginSettings([setting('ExternalLogin.Gitee.Enabled')]).providers,
    );
    await settle();

    expect(cardOf('gitee').querySelector('h4')?.textContent?.trim()).toBe('Gitee');
    expect(leadOf('gitee')?.textContent?.trim()).toBe('ExternalLogin.Gitee.Enabled');
  });

  // 首次加载：设置行照常可改，节内不放骨架或裸 spinner（状态多数时候不显示，不预留位置）；加载中只在刷新按钮上
  it('shows the rows without a state while loading', async () => {
    await render(new Subject<ExternalLoginStatusOutputDto>());

    expect(rowsOf('github')).toHaveLength(1);
    expect(refreshSpinner()).not.toBeNull();
    expect(cardOf('github').querySelector('hlm-spinner, [hlmSkeleton]')).toBeNull();
    expect(stateOf('github')).toBeNull();
    expect(cardOf('github').querySelector('[data-testid="row-status"]')).toBeNull();
    expect(host().querySelector('[data-testid="external-login-status-error"]')).toBeNull();
  });

  // 状态读不到不影响改设置：错误在卡片上方报一次，卡片照常渲染设置行
  it('reports a load failure once, keeps the rows, and recovers on retry', async () => {
    await render(throwError(() => new Error('The status service is unavailable.')));

    const errors = host().querySelectorAll('[data-testid="external-login-status-error"]');
    expect(errors).toHaveLength(1);
    expect(errors[0].textContent).toContain('The status service is unavailable.');
    expect(rowsOf('github')).toHaveLength(1);
    expect(leadOf('google')).not.toBeNull();
    expect(stateOf('github')).toBeNull();
    expect(callbackOf('github')).toBeNull();
    expect(cardOf('github').querySelector('[data-testid="row-status"]')).toBeNull();

    getStatus.mockReturnValue(of({ providers: [provider()] }));
    host().querySelector<HTMLButtonElement>('[data-testid="external-login-status-retry"]')!.click();
    await settle();

    expect(host().querySelector('[data-testid="external-login-status-error"]')).toBeNull();
    expect(callbackOf('github')).toBe('https://id.example.test/api/v1/auth/external/github/signin');
  });

  // 重试在途时只有加载态：上一次的失败说明先撤下，不与状态骨架同屏
  it('drops the previous failure as soon as a retry starts', async () => {
    await render(throwError(() => new Error('The status service is unavailable.')));
    expect(host().querySelector('[data-testid="external-login-status-error"]')).not.toBeNull();

    getStatus.mockReturnValue(new Subject<ExternalLoginStatusOutputDto>());
    host().querySelector<HTMLButtonElement>('[data-testid="external-login-status-retry"]')!.click();
    await settle();

    expect(host().querySelector('[data-testid="external-login-status-error"]')).toBeNull();
    expect(refreshSpinner()).not.toBeNull();
  });

  // 关着且没生效：与开关一致，节名后不写状态
  it('shows no state but each callback URL when none is enabled', async () => {
    await render({
      providers: [provider(), provider({ provider: 'google', callbackUrl: 'https://cb/google' })],
    });

    expect(stateOf('github')).toBeNull();
    expect(stateOf('google')).toBeNull();
    expect(hintOf('github')).toBeNull();
    // 回调地址落在自己的节上
    expect(callbackOf('google')).toBe('https://cb/google');
    expect(callbackOf('github')).toBe('https://id.example.test/api/v1/auth/external/github/signin');
  });

  // 缺凭据不在节内另起说明，写在各凭据行名后面（见下方用例）
  it('gives no section hint when enabled but missing credentials', async () => {
    await render({ providers: [provider({ enabled: true, hasClientSecret: true })] });

    expect(stateOf('github')).toBe(text('inactive', 'Not active'));
    expect(hintOf('github')).toBeNull();
  });

  // 凭据齐全仍未生效：本实例还没刷新到，不能说成缺东西
  it('asks to refresh later when enabled and complete but not active yet', async () => {
    await render({
      providers: [provider({ enabled: true, hasClientId: true, hasClientSecret: true })],
    });

    expect(hintOf('github')).toBe(
      text(
        'pending',
        'Enabled and configured, but this instance has not picked it up yet. Refresh in about 30 seconds.',
      ),
    );
  });

  it('asks to refresh later when turned off but still active', async () => {
    await render({ providers: [provider({ active: true })] });

    expect(stateOf('github')).toBe(text('stillActive', 'Still active'));
    expect(hintOf('github')).toBe(
      text(
        'stopping',
        'Turned off, but this instance still offers it. Refresh in about 30 seconds.',
      ),
    );
  });

  // 开着且已生效：与开关一致，不标状态也不说明
  it('shows an active provider without a state or hint', async () => {
    await render({
      providers: [
        provider({ enabled: true, hasClientId: true, hasClientSecret: true, active: true }),
      ],
    });

    expect(stateOf('github')).toBeNull();
    expect(hintOf('github')).toBeNull();
  });

  /** 换成带两项凭据的分区：Client ID 的设置值与机密是否已在设置里填过由参数给出。 */
  async function withCredentials(clientId: string | null, secretSet: boolean): Promise<void> {
    fixture.componentInstance.providers.set(
      partitionExternalLoginSettings([
        setting('ExternalLogin.Github.Enabled'),
        { ...setting('ExternalLogin.Github.ClientId'), tenantValue: clientId },
        {
          ...setting('ExternalLogin.Github.ClientSecret'),
          isSecret: true,
          hasSecretValue: secretSet,
        },
      ]).providers,
    );
    await settle();
  }

  function rowStatusOf(name: string): { text: string; warning: string | null } | null {
    const status = cardOf('github').querySelector<HTMLElement>(
      `[data-testid="row-status"][data-row="ExternalLogin.Github.${name}"]`,
    );
    return status
      ? { text: status.textContent?.trim() ?? '', warning: status.getAttribute('data-warning') }
      : null;
  }

  const missing = { text: text('notConfigured', 'Not configured'), warning: 'true' };
  const deployed = {
    text: text('fromDeployment', 'Provided by deployment configuration'),
    warning: 'false',
  };

  // 机密不回显：密钥来自部署配置时机密行显示"未设置"，行名后写明部署配置已提供，否则会被当成没配
  it.each([
    ['missing', false, null, false, missing],
    ['provided by deployment', true, null, false, deployed],
    ['set here', true, 'client-id', true, null],
  ] as const)(
    'marks each credential row as %s',
    async (_, configured, clientId, secretSet, expected) => {
      await render({
        providers: [
          provider({ enabled: true, hasClientId: configured, hasClientSecret: configured }),
        ],
      });
      await withCredentials(clientId, secretSet);

      expect(rowStatusOf('ClientId')).toEqual(expected);
      expect(rowStatusOf('ClientSecret')).toEqual(expected);
    },
  );

  // 回调地址是只读输入组：单行省略，悬停看全文，复制按钮在框内右侧
  it('shows the callback URL on one line with its full text on hover', async () => {
    const url = 'https://id.example.test/api/v1/auth/external/github/signin';
    await render({ providers: [provider()] });

    const value = cardOf('github').querySelector<HTMLElement>(
      '[data-testid="external-login-callback-url"]',
    )!;
    const group = value.closest<HTMLElement>('[data-slot="input-group"]')!;
    expect(getComputedStyle(value).whiteSpace).toBe('nowrap');
    expect(getComputedStyle(value).textOverflow).toBe('ellipsis');
    expect(group.getAttribute('title')).toBe(url);
    expect(
      group.contains(
        cardOf('github').querySelector('[data-testid="external-login-copy-callback"]'),
      ),
    ).toBe(true);
  });

  it('copies the callback URL of the clicked card', async () => {
    await render({
      providers: [provider(), provider({ provider: 'google', callbackUrl: 'https://cb/google' })],
    });

    cardOf('google')
      .querySelector<HTMLButtonElement>('[data-testid="external-login-copy-callback"]')!
      .click();
    await settle();

    expect(writeText).toHaveBeenCalledExactlyOnceWith('https://cb/google');
    // 「已复制」只落在点过的那一张卡片上
    expect(
      cardOf('google')
        .querySelector('[data-testid="external-login-copy-callback"]')
        ?.getAttribute('aria-label'),
    ).toBe(text('copied', 'Copied'));
    expect(
      cardOf('github')
        .querySelector('[data-testid="external-login-copy-callback"]')
        ?.getAttribute('aria-label'),
    ).toBe(text('copyCallbackUrl', 'Copy callback URL'));
  });

  // 本组设置保存或恢复默认后由设置区块递增 revision：状态跟着改动走，不必手动刷新
  it('fetches once for the group, then refetches on revision change and manual refresh', async () => {
    await render({ providers: [provider()] });
    expect(getStatus).toHaveBeenCalledOnce();

    getStatus.mockReturnValue(of({ providers: [provider({ enabled: true })] }));
    fixture.componentInstance.revision.set(1);
    await settle();

    expect(getStatus).toHaveBeenCalledTimes(2);
    expect(stateOf('github')).toBe(text('inactive', 'Not active'));

    host()
      .querySelector<HTMLButtonElement>('[data-testid="external-login-status-refresh"]')!
      .click();
    await fixture.whenStable();
    expect(getStatus).toHaveBeenCalledTimes(3);
  });

  // 已有状态时刷新失败：保留原内容并提示，不把整块换成错误态
  it('keeps the last status when a refresh fails', async () => {
    await render({ providers: [provider({ enabled: true })] });

    getStatus.mockReturnValue(throwError(() => new Error('offline')));
    host()
      .querySelector<HTMLButtonElement>('[data-testid="external-login-status-refresh"]')!
      .click();
    await settle();

    expect(stateOf('github')).toBe(text('inactive', 'Not active'));
    expect(host().querySelector('[data-testid="external-login-status-error"]')).not.toBeNull();
  });
});
