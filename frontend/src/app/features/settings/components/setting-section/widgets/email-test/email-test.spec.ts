import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HlmDialogService } from '@spartan-ng/helm/dialog';
import { firstValueFrom } from 'rxjs';
import { userEvent } from 'vitest/browser';

import { provideTranslocoTesting } from '../../../../../../core/i18n/transloco.testing';
import { AuthService } from '../../../../../../core/services/auth-service';
import { EmailTest, EmailTestTarget } from './email-test';

/**
 * 发送测试邮件前填收件人的弹窗：收件人默认是当前账号的邮箱，确认后给出请求正文，取消不给。
 * 发送、等写入落定与结果提示由设置分区负责，见 `setting-section.spec.ts`。
 */
describe('EmailTest', () => {
  function open(email: string | undefined): Promise<EmailTestTarget | undefined> {
    TestBed.configureTestingModule({
      // prettier-ignore
      providers: [
        { provide: AuthService, useValue: { currentUser: signal(email ? { email } : null) } },
        ...provideTranslocoTesting(['en']),
      ],
    });
    const ref = TestBed.inject(HlmDialogService).open<EmailTestTarget | undefined>(EmailTest);
    return firstValueFrom(ref.closed$, { defaultValue: undefined });
  }

  const recipient = () =>
    vi.waitFor(() => {
      const input = document.querySelector<HTMLInputElement>('[data-testid="email-test-to"]');
      expect(input).not.toBeNull();
      return input!;
    });
  const send = () => document.querySelector<HTMLButtonElement>('[data-testid="email-test-send"]')!;

  it('fills in the current account and gives the recipient back on send', async () => {
    const closed = open('admin@example.test');

    expect((await recipient()).value).toBe('admin@example.test');
    send().click();

    expect(await closed).toEqual({ to: 'admin@example.test' });
  });

  // 回车即发送；首尾空白去掉后再给出
  it('sends on Enter with the trimmed address', async () => {
    const closed = open(undefined);
    const input = await recipient();
    expect(input.value).toBe('');

    await userEvent.fill(input, '  ops@example.test ');
    await userEvent.keyboard('{Enter}');

    expect(await closed).toEqual({ to: 'ops@example.test' });
  });

  // 收件人不合法时留在弹窗里，就地给出原因，不发请求正文
  it('stays open with an error for an invalid address', async () => {
    let settled = false;
    void open(undefined).then(() => (settled = true));
    const input = await recipient();

    await userEvent.fill(input, 'not-an-email');
    send().click();

    await vi.waitFor(() =>
      expect(
        document.querySelector('[data-testid="email-test"] hlm-field-error')?.checkVisibility(),
      ).toBe(true),
    );
    expect(settled).toBe(false);
    await userEvent.keyboard('{Escape}');
  });

  it('gives nothing back when cancelled', async () => {
    const closed = open('admin@example.test');
    await recipient();

    [...document.querySelectorAll<HTMLButtonElement>('[data-testid="email-test"] button')]
      .find((button) => button.type === 'button')!
      .click();

    expect(await closed).toBeUndefined();
  });
});
