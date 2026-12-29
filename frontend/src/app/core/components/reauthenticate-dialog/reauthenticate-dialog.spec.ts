import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { of } from 'rxjs';

import enMessages from '../../../../../public/i18n/en.json';
import zhCNMessages from '../../../../../public/i18n/zh-CN.json';
import { expectTouchTarget, setCoarsePointer } from '../../../shared/utils/coarse-pointer.testing';
import { provideTranslocoTesting } from '../../i18n/transloco.testing';
import { WebAuthnFailure } from '../../webauthn/webauthn-error';
import { ReauthenticateDialog, ReauthenticationMethod } from './reauthenticate-dialog';
import {
  confirmWithCode,
  confirmWithPassword,
  reauthenticateAlternatives,
  reauthenticateCancelButton,
  reauthenticateClosed,
  reauthenticateCodeReuseHint,
  reauthenticateErrorText,
  reauthenticateMethod,
  switchReauthenticationMethod,
} from './reauthenticate-dialog.testing';

/** 确认身份状态的桩：信号可直接改，动作只记录调用。 */
function fakeReauthentication() {
  const visible = signal(true);
  return {
    visible,
    saving: signal(false),
    loading: signal(false),
    methods: signal<readonly ReauthenticationMethod[]>(['authenticator', 'recoveryCode']),
    maskedEmail: signal<string | null>('a***@example.test'),
    error: signal<string | null>(null),
    codeRejected: signal(false),
    passkeyFailure: signal<WebAuthnFailure | null>(null),
    emailSent: signal(false),
    sendingEmail: signal(false),
    resendRemaining: signal(0),
    sendEmailCode: vi.fn(),
    execute: vi.fn(),
    handleError: vi.fn(),
    confirm: vi.fn(),
    confirmWithPasskey: vi.fn(),
    complete: vi.fn(),
    setVisible: vi.fn((value: boolean) => visible.set(value)),
    signInAgain: vi.fn(),
  };
}

@Component({
  imports: [ReauthenticateDialog],
  template: `
    <app-reauthenticate-dialog
      [reauth]="reauth"
      signInAgainReturnUrl="/workspace/settings/security"
      (dismissed)="dismissed = dismissed + 1"
    />
  `,
})
class HostComponent {
  readonly reauth = fakeReauthentication();
  dismissed = 0;
}

/**
 * 「确认是你本人」：方式由服务端给出（默认在前，其余可换），只交出当前所选的那一种凭证；
 * 被拒的原因就地显示、对话框保持打开；只能重新登录时给出重新登录。
 */
describe('ReauthenticateDialog', () => {
  let fixture: ComponentFixture<HostComponent>;
  let reauth: ReturnType<typeof fakeReauthentication>;

  function button(testId: string): HTMLButtonElement | null {
    return document.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
  }

  /** 等到渲染后回调（切换方式、被拒后的聚焦都在渲染完成后执行）。 */
  async function settle(): Promise<void> {
    await fixture.whenStable();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await fixture.whenStable();
  }

  beforeEach(async () => {
    TestBed.configureTestingModule({
      imports: [HostComponent],
      // prettier-ignore
      providers: [
        provideZonelessChangeDetection(),
        ...provideTranslocoTesting(['en']),
      ],
    });

    fixture = TestBed.createComponent(HostComponent);
    reauth = fixture.componentInstance.reauth;
    await fixture.whenStable();
  });

  afterEach(async () => {
    reauth.visible.set(false);
    await reauthenticateClosed(fixture);
  });

  // 与登录第二步同一规则：两种以上备选收成「换一种验证方式」，展开列出图标、名称与说明，点选即原地切换并收起
  it('folds two or more alternatives into one entry and switches in place from the list', async () => {
    reauth.methods.set(['passkey', 'authenticator', 'recoveryCode']);
    await settle();

    expect(reauthenticateMethod()).toBe('passkey');
    expect(button('reauthenticate-submit')!.textContent).toMatch(
      /Use passkey|common\.reauthenticate\.usePasskey/,
    );
    expect(button('reauthenticate-switch')).toBeNull();
    expect(button('two-factor-methods')).toBeNull();
    expect(reauthenticateAlternatives()).toEqual([]);

    button('reauthenticate-other-methods')!.click();
    await settle();

    // 列表占住正文（当前方式的输入收起，弹窗高度不跳），含当前方式以便原路返回；主按钮保留占位但先选方式
    expect(button('reauthenticate-other-methods')).toBeNull();
    expect(button('reauthenticate-submit')!.disabled).toBe(true);
    expect(reauthenticateAlternatives()).toEqual(['passkey', 'authenticator', 'recoveryCode']);
    const items = Array.from(
      button('two-factor-methods')!.querySelectorAll<HTMLButtonElement>('button'),
    );
    expect(document.activeElement).toBe(items[0]);
    for (const item of items) {
      expect(item.querySelector('ng-icon')).not.toBeNull();
      expect(item.querySelectorAll('span > span')).toHaveLength(2);
    }

    items[1].click();
    await settle();

    expect(reauthenticateMethod()).toBe('authenticator');
    expect(button('two-factor-methods')).toBeNull();
    expect(document.getElementById('reauthenticate-code')).not.toBeNull();
    expect(button('reauthenticate-submit')!.textContent!.trim()).toMatch(
      /^(Confirm|common\.reauthenticate\.confirm)$/,
    );
    expect(button('reauthenticate-submit')!.disabled).toBe(false);

    // 再展开：验证码输入让位给列表，点当前方式原路返回
    button('reauthenticate-other-methods')!.click();
    await settle();

    expect(document.getElementById('reauthenticate-code')).toBeNull();
    expect(button('reauthenticate-submit')!.disabled).toBe(true);
    expect(reauthenticateAlternatives()).toEqual(['passkey', 'authenticator', 'recoveryCode']);
    await switchReauthenticationMethod(fixture, 'authenticator');
    expect(document.getElementById('reauthenticate-code')).not.toBeNull();
  });

  it('offers a single alternative as a direct link without a list', async () => {
    await settle();

    expect(reauthenticateMethod()).toBe('authenticator');
    expect(reauthenticateAlternatives()).toEqual(['recoveryCode']);
    expect(button('reauthenticate-other-methods')).toBeNull();
    expect(button('reauthenticate-switch')!.textContent).toMatch(
      /Use a recovery code instead|common\.reauthenticate\.use\.recoveryCode/,
    );

    await switchReauthenticationMethod(fixture, 'recoveryCode');

    expect(reauthenticateMethod()).toBe('recoveryCode');
    expect(reauthenticateAlternatives()).toEqual(['authenticator']);
  });

  // 说明讲原因、不重复标题；「重新登录」是页脚左侧的链接按钮（正文少占一行），取消为描边按钮
  it('explains why by default, offers signing in again as a button and cancels with an outline button', async () => {
    await settle();

    expect(document.querySelector('[data-slot="dialog-description"]')!.textContent!.trim()).toMatch(
      /^(This is a sensitive action\. Verify your identity again to continue\.|common\.reauthenticate\.description)$/,
    );
    const signInAgain = button('reauthenticate-sign-in-again-link')!;
    expect(signInAgain.tagName).toBe('BUTTON');
    expect(signInAgain.type).toBe('button');
    expect(signInAgain.closest('[data-slot="dialog-footer"]')).not.toBeNull();
    expect(signInAgain.closest('[data-dialog-body]')).toBeNull();
    expect(button('reauthenticate-switch')!.parentElement!.classList).toContain('mt-auto');
    signInAgain.focus();
    expect(document.activeElement).toBe(signInAgain);
    signInAgain.click();
    expect(reauth.signInAgain).toHaveBeenCalledExactlyOnceWith('/workspace/settings/security');

    expect(reauthenticateCancelButton()!.classList).toContain('bg-background');
  });

  it('hands over the authenticator code once all six digits are entered', async () => {
    await confirmWithCode(fixture, '123456');

    expect(reauth.confirm).toHaveBeenCalledExactlyOnceWith({ code: '123456' });
  });

  it('hands over a trimmed recovery code', async () => {
    await switchReauthenticationMethod(fixture, 'recoveryCode');
    const input = document.getElementById('reauthenticate-recovery-code') as HTMLInputElement;
    input.value = ' abcd-efgh ';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    button('reauthenticate-submit')!.click();
    await fixture.whenStable();

    expect(reauth.confirm).toHaveBeenCalledExactlyOnceWith({ recoveryCode: 'abcd-efgh' });
  });

  it('asks a passkey through the reauthentication state on click', async () => {
    reauth.methods.set(['passkey']);
    await settle();

    button('reauthenticate-submit')!.click();
    await fixture.whenStable();

    expect(reauth.confirmWithPasskey).toHaveBeenCalledOnce();
    expect(reauth.confirm).not.toHaveBeenCalled();
  });

  // 没有第二因子：只给口令，也不给"重新登录"的后路
  it('offers only the password to an account without a second factor', async () => {
    reauth.methods.set(['password']);
    await settle();

    expect(reauthenticateAlternatives()).toEqual([]);
    expect(button('reauthenticate-sign-in-again-link')).toBeNull();

    await confirmWithPassword(fixture, 'secret');

    expect(reauth.confirm).toHaveBeenCalledExactlyOnceWith({ password: 'secret' });
  });

  // 定高只为换方式时标题与按钮不动；只有一种方式时高度随内容，正文下方不留空白
  it('fits a single method to its content and keeps the reserved height only when methods can be switched', async () => {
    // 正文区会撑满定高，量弹窗本身：可换方式时至少 min-h-96（384px）
    const height = () =>
      document.querySelector<HTMLElement>('hlm-dialog-content')!.getBoundingClientRect().height;

    reauth.methods.set(['password']);
    await settle();
    expect(height()).toBeLessThan(384);

    reauth.methods.set(['passkey', 'authenticator']);
    await settle();
    expect(height()).toBeGreaterThanOrEqual(384);
  });

  // 桌面定高 h-96：三种方式的展开列表完整放下，正文不出现滚动
  it('fits three listed methods in the fixed desktop height without scrolling the body', async () => {
    reauth.methods.set(['passkey', 'authenticator', 'recoveryCode']);
    await settle();
    button('reauthenticate-other-methods')!.click();
    await settle();

    const body = document.querySelector<HTMLElement>('hlm-dialog-content [data-dialog-body]')!;
    expect(document.querySelector('hlm-dialog-content')!.getBoundingClientRect().height).toBe(384);
    expect(reauthenticateAlternatives()).toHaveLength(3);
    expect(body.scrollHeight).toBeLessThanOrEqual(body.clientHeight);
  });

  it('keeps a rejected code in the dialog, clears the input and suggests waiting', async () => {
    await confirmWithCode(fixture, '000000');
    reauth.error.set('Wait for the next code.');
    reauth.codeRejected.set(true);
    await settle();

    expect(reauthenticateErrorText()).toBe('Wait for the next code.');
    expect(reauthenticateCodeReuseHint()).not.toBe('');
    expect((document.getElementById('reauthenticate-code') as HTMLInputElement).value).toBe('');
  });

  it('shows that the methods are being read', async () => {
    reauth.loading.set(true);
    await settle();

    expect(reauthenticateMethod()).toBe('loading');
    expect(button('reauthenticate-loading')).not.toBeNull();
    expect(button('reauthenticate-submit')!.disabled).toBe(true);
    expect(button('reauthenticate-sign-in-again-link')).toBeNull();
  });

  it('signs in again to the given return url when nothing can be presented', async () => {
    reauth.methods.set([]);
    await settle();

    expect(reauthenticateMethod()).toBe('signInAgain');
    button('reauthenticate-sign-in-again-submit')!.click();
    await fixture.whenStable();

    expect(reauth.signInAgain).toHaveBeenCalledExactlyOnceWith('/workspace/settings/security');
  });

  // 取消即放弃：交给确认身份状态关闭（挂起的操作随之作废），并告诉调用方
  it('gives up the pending action when cancelled', async () => {
    reauthenticateCancelButton()!.click();
    await settle();

    expect(reauth.setVisible).toHaveBeenCalledWith(false);
    expect(fixture.componentInstance.dismissed).toBe(1);
    expect(await reauthenticateClosed(fixture)).toBe(true);
    expect(reauth.confirm).not.toHaveBeenCalled();
  });

  it('sends an email code when switching to it and hands the code over', async () => {
    reauth.methods.set(['authenticator', 'email']);
    await settle();

    await switchReauthenticationMethod(fixture, 'email');
    expect(reauth.sendEmailCode).toHaveBeenCalledOnce();
    reauth.emailSent.set(true);
    await settle();

    expect(reauthenticateMethod()).toBe('email');
    const input = document.getElementById('reauthenticate-email-code') as HTMLInputElement;
    input.value = '654321';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();

    expect(reauth.confirm).toHaveBeenCalledExactlyOnceWith({ emailCode: '654321' });
  });
});

/**
 * 桌面定高 h-96 放下四种方式的展开列表：用真实文案量（键名充当文案时长短不同，量不出真实高度）。
 * 每项约 46px（细指针下不压到触屏的 44px 以下）。
 */
describe('ReauthenticateDialog method list height', () => {
  it.each(['en', 'zh-CN'])('fits four methods in the fixed height with %s texts', async (lang) => {
    TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [
        provideZonelessChangeDetection(),
        ...provideTranslocoTesting([lang], {
          getTranslation: () => of(lang === 'en' ? enMessages : zhCNMessages),
        }),
      ],
    });
    await new Promise<void>((resolve) =>
      TestBed.inject(TranslocoService).load(lang).subscribe({ complete: resolve }),
    );
    const fixture = TestBed.createComponent(HostComponent);
    const reauth = fixture.componentInstance.reauth;
    const settle = async () => {
      await fixture.whenStable();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      await fixture.whenStable();
    };
    reauth.methods.set(['passkey', 'authenticator', 'email', 'recoveryCode']);
    await settle();
    document
      .querySelector<HTMLButtonElement>('[data-testid="reauthenticate-other-methods"]')!
      .click();
    await settle();

    const items = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="two-factor-methods"] button'),
    );
    expect(items).toHaveLength(4);
    // 真实文案：不是键名
    expect(items[0].textContent).not.toContain('common.');
    for (const item of items) {
      const height = item.getBoundingClientRect().height;
      expect(height).toBeGreaterThanOrEqual(44);
      expect(height).toBeLessThanOrEqual(46);
    }
    expect(document.querySelector('hlm-dialog-content')!.getBoundingClientRect().height).toBe(384);
    // 说明单行、页脚三个按钮不折行（max-w-lg），四项完整放下
    const body = document.querySelector<HTMLElement>('hlm-dialog-content [data-dialog-body]')!;
    expect(body.scrollHeight).toBeLessThanOrEqual(body.clientHeight);

    reauth.visible.set(false);
    await reauthenticateClosed(fixture);
  });
});

/** 触屏下方式列表每项仍是 44px 以上的命中目标，名称与说明两行完整落在按钮内（`hlmBtn` 的触屏定高不能夹住内容）。 */
describe('ReauthenticateDialog method list on a touch screen', () => {
  beforeEach(() => setCoarsePointer(true));
  afterEach(() => setCoarsePointer(false));

  it('keeps every listed method a touch target that holds both lines', async () => {
    TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [
        provideZonelessChangeDetection(),
        ...provideTranslocoTesting(['en'], { getTranslation: () => of(enMessages) }),
      ],
    });
    await new Promise<void>((resolve) =>
      TestBed.inject(TranslocoService).load('en').subscribe({ complete: resolve }),
    );
    const fixture = TestBed.createComponent(HostComponent);
    const reauth = fixture.componentInstance.reauth;
    const settle = async () => {
      await fixture.whenStable();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      await fixture.whenStable();
    };
    reauth.methods.set(['passkey', 'authenticator', 'email', 'recoveryCode']);
    await settle();
    document
      .querySelector<HTMLButtonElement>('[data-testid="reauthenticate-other-methods"]')!
      .click();
    await settle();

    const items = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="two-factor-methods"] button'),
    );
    expect(items).toHaveLength(4);
    for (const item of items) {
      expectTouchTarget(item);
      // 两行内容在按钮的内容区内：定高夹住时会挤进内边距
      const box = item.getBoundingClientRect();
      const style = getComputedStyle(item);
      const inner = (side: 'Top' | 'Bottom') =>
        Number.parseFloat(style[`padding${side}`]) + Number.parseFloat(style[`border${side}Width`]);
      const content = item.querySelector('span')!.getBoundingClientRect();
      expect(content.top).toBeGreaterThanOrEqual(box.top + inner('Top') - 0.01);
      expect(content.bottom).toBeLessThanOrEqual(box.bottom - inner('Bottom') + 0.01);
    }

    reauth.visible.set(false);
    await reauthenticateClosed(fixture);
  });
});
