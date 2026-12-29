import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { toast } from '@spartan-ng/brain/sonner';
import { Observable, of, Subject, throwError } from 'rxjs';

import { acceptConfirmAction } from '../../../../core/feedback/confirm-action.testing';
import { ConfirmOptions, ConfirmService } from '../../../../core/feedback/confirm-service';
import { provideTranslocoTesting } from '../../../../core/i18n/transloco.testing';
import { AccountPreferencesService } from '../../../../core/services/account-preferences-service';
import { UserSessionOutputDto } from '../../../../shared/dtos/account-security.dto';
import { AccountService } from '../../services/account-service';
import { LoginDevices } from './login-devices';

import type { MockedObject } from 'vitest';

function session(overrides: Partial<UserSessionOutputDto>): UserSessionOutputDto {
  return {
    id: 'current',
    creationTime: '2026-09-18T01:00:00Z',
    lastSeenTime: '2026-09-18T02:00:00Z',
    ipAddress: '127.0.0.1',
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
    isCurrent: true,
    ...overrides,
  };
}

describe('LoginDevices', () => {
  let fixture: ComponentFixture<LoginDevices>;
  let account: Pick<
    MockedObject<AccountService>,
    'getSessions' | 'revokeSession' | 'revokeOtherSessions'
  >;
  let confirmed: boolean;

  async function render(
    sessions: UserSessionOutputDto[] | Observable<UserSessionOutputDto[]>,
  ): Promise<HTMLElement> {
    account.getSessions.mockReturnValue(Array.isArray(sessions) ? of(sessions) : sessions);
    fixture = TestBed.createComponent(LoginDevices);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  beforeEach(() => {
    account = {
      getSessions: vi.fn().mockName('AccountService.getSessions'),
      revokeSession: vi.fn().mockName('AccountService.revokeSession'),
      revokeOtherSessions: vi.fn().mockName('AccountService.revokeOtherSessions'),
    };
    confirmed = true;

    TestBed.configureTestingModule({
      imports: [LoginDevices],
      providers: [
        { provide: AccountService, useValue: account },
        {
          provide: ConfirmService,
          useValue: {
            open: (options: ConfirmOptions) =>
              confirmed ? acceptConfirmAction(options) : Promise.resolve(false),
          },
        },
        {
          provide: AccountPreferencesService,
          useValue: { timeZone: signal<string | undefined>('UTC'), displayLocale: signal('en') },
        },
        ...provideTranslocoTesting(['en']),
      ],
    });
  });

  it('shows a skeleton until the first device snapshot arrives', async () => {
    const response = new Subject<UserSessionOutputDto[]>();
    const host = await render(response);
    expect(host.querySelector('[data-testid="initial-loading"] hlm-skeleton')).not.toBeNull();
    response.next([session({})]);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="initial-loading"]')).toBeNull();
    expect(host.querySelector('[data-testid="session-row"]')).not.toBeNull();
  });

  it('dims while reloading, clears on failure and shows a skeleton while retrying', async () => {
    const host = await render([session({})]);
    const section = host.querySelector('[data-testid="security-sessions"]')!;
    const notify = vi.spyOn(toast, 'error').mockImplementation(() => '');
    const reloading = new Subject<UserSessionOutputDto[]>();
    account.getSessions.mockReturnValue(reloading);
    fixture.componentInstance.reload();
    fixture.detectChanges();
    // 有数据重载：保留并淡化、标忙
    expect(host.querySelector('[data-testid="session-row"]')).not.toBeNull();
    expect(section.classList).toContain('opacity-50');
    expect(section.getAttribute('aria-busy')).toBe('true');

    reloading.error(new Error('offline'));
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="session-row"]')).toBeNull();
    expect(fixture.componentInstance['loadFailed']()).toBe(true);
    expect(section.hasAttribute('aria-busy')).toBe(false);
    expect(notify).not.toHaveBeenCalled();

    // 失败后重试：无数据显示骨架
    const retrying = new Subject<UserSessionOutputDto[]>();
    account.getSessions.mockReturnValue(retrying);
    fixture.componentInstance.reload();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="initial-loading"]')).not.toBeNull();
    expect(section.classList).not.toContain('opacity-50');
    retrying.next([session({})]);
    retrying.complete();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="session-row"]')).not.toBeNull();
  });

  it('marks the current device with no sign-out button; other devices can sign out', async () => {
    const host = await render([
      session({}),
      session({
        id: 'phone',
        isCurrent: false,
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      }),
    ]);

    const rows = host.querySelectorAll('[data-testid="session-row"]');
    expect(rows.length).toBe(2);
    expect(rows[0].querySelector('[data-testid="current-session"]')).not.toBeNull();
    expect(rows[0].querySelector('[data-testid="revoke-session"]')).toBeNull();
    expect(rows[0].textContent).toContain('Chrome 128 · macOS');
    expect(rows[1].querySelector('[data-testid="revoke-session"]')).not.toBeNull();
    expect(rows[1].textContent).toContain('Safari 17 · iOS');
  });

  it('hides "sign out all other devices" when only the current device remains', async () => {
    const host = await render([session({})]);

    expect(host.querySelector('[data-testid="revoke-other-sessions"]')).toBeNull();
  });

  it('revokes and removes a device on confirm, and sends nothing on cancel', async () => {
    account.revokeSession.mockReturnValue(of(undefined));
    const host = await render([session({}), session({ id: 'phone', isCurrent: false })]);

    confirmed = false;
    (host.querySelector('[data-testid="revoke-session"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(account.revokeSession).not.toHaveBeenCalled();

    confirmed = true;
    (host.querySelector('[data-testid="revoke-session"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(account.revokeSession).toHaveBeenCalledTimes(1);

    expect(account.revokeSession).toHaveBeenCalledWith('phone');
    expect(host.querySelectorAll('[data-testid="session-row"]').length).toBe(1);
  });

  it('leaves only the current device after signing out all others', async () => {
    account.revokeOtherSessions.mockReturnValue(of(2));
    const host = await render([
      session({}),
      session({ id: 'a', isCurrent: false }),
      session({ id: 'b', isCurrent: false }),
    ]);

    (host.querySelector('[data-testid="revoke-other-sessions"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(account.revokeOtherSessions).toHaveBeenCalledTimes(1);
    expect(host.querySelectorAll('[data-testid="session-row"]').length).toBe(1);
  });
  it('retains a device and leaves request errors to the confirmation', async () => {
    account.revokeSession.mockReturnValue(throwError(() => new Error('Conflict')));
    const notify = vi.spyOn(toast, 'error').mockImplementation(() => '');
    const host = await render([session({ id: 'phone', isCurrent: false })]);
    host.querySelector<HTMLButtonElement>('[data-testid="revoke-session"]')!.click();
    await fixture.whenStable();
    expect(account.revokeSession).toHaveBeenCalledOnce();
    expect(host.querySelectorAll('[data-testid="session-row"]')).toHaveLength(1);
    expect(notify).not.toHaveBeenCalled();
  });

  it('keeps the trigger unchanged and prevents duplicate confirmations', async () => {
    let answer!: (value: boolean) => void;
    const confirmation = vi
      .spyOn(TestBed.inject(ConfirmService), 'open')
      .mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
    const host = await render([session({ id: 'phone', isCurrent: false })]);
    const button = host.querySelector<HTMLButtonElement>('[data-testid="revoke-session"]')!;
    button.click();
    button.click();
    fixture.detectChanges();
    try {
      expect(confirmation).toHaveBeenCalledOnce();
      expect(button.disabled).toBe(false);
      expect(button.querySelector('hlm-spinner')).toBeNull();
    } finally {
      answer(false);
      await fixture.whenStable();
    }
    await Promise.resolve();
    fixture.detectChanges();
    expect(button.disabled).toBe(false);
  });
});
