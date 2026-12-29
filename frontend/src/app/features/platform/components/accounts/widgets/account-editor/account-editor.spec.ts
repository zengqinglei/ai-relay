import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Observable, Subject, of, throwError } from 'rxjs';

import { provideTranslocoTesting } from '../../../../../../core/i18n/transloco.testing';
import { ProviderGroupService } from '../../../../../../core/services/relay-service';
import { renderSubmission } from '../../../../../../core/validation/form-submission.testing';
import {
  AccountTokenOutputDto,
  UpdateAccountTokenInputDto,
} from '../../../../../../shared/dtos/account-token.dto';
import { AccountTokenService } from '../../../../services/account-token-service';
import { AccountEditor } from './account-editor';

describe('Account editor without preview providers', () => {
  async function setup() {
    const groups = new Subject<{ id: string; name: string }[]>();
    const sessionId = crypto.randomUUID();
    const code = crypto.randomUUID();
    const authUrl = 'https://example.invalid/authorize';
    const authorize = vi.fn(() => of({ authUrl, sessionId }));
    const update = vi.fn<(id: string, input: UpdateAccountTokenInputDto) => Observable<object>>(
      () => of({}),
    );
    TestBed.configureTestingModule({
      imports: [AccountEditor],
      providers: [
        provideZonelessChangeDetection(),
        ...provideTranslocoTesting(['en']),
        { provide: ProviderGroupService, useValue: { accountGroups: () => groups } },
        { provide: AccountTokenService, useValue: { authorize, models: () => of([]), update } },
      ],
    });
    const fixture = TestBed.createComponent(AccountEditor);
    const account = {
      id: 'one',
      name: 'Atlas',
      authMethod: 'oAuth',
      provider: 'claude',
      providerGroupIds: ['one'],
      priority: 1,
      weight: 1,
      maxConcurrency: 1,
      rateLimitScope: 'account',
      isCheckStreamHealth: true,
      allowOfficialClientMimic: true,
    } as AccountTokenOutputDto;
    fixture.componentRef.setInput('account', account);
    await fixture.whenStable();
    const save = document.querySelector<HTMLButtonElement>('[data-testid="account-save"]')!;
    const start = document.querySelector<HTMLButtonElement>('[data-testid="account-authorize"]')!;
    const ready = async () => {
      groups.next([{ id: 'one', name: 'Production' }]);
      await fixture.whenStable();
    };
    const publish = async (value: string) => {
      const input = document.querySelector<HTMLInputElement>('#auth-code')!;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await fixture.whenStable();
      await renderSubmission(fixture, () => save.click());
    };
    return {
      fixture,
      ready,
      groups,
      authorize,
      save,
      start,
      update,
      publish,
      code,
      sessionId,
      authUrl,
    };
  }
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });
  it('does not submit while group names are pending and preserves the original selection', async () => {
    const { fixture, save, update, ready } = await setup();
    expect(document.querySelector('[data-testid="account-group-loading"]')).not.toBeNull();
    expect(save.disabled).toBe(true);
    const form = save.closest('form')!;
    await renderSubmission(fixture, () => form.requestSubmit());
    expect(update).not.toHaveBeenCalled();
    await ready();
    expect(document.querySelector('#account-groups')?.textContent).toContain('Production');
    await renderSubmission(fixture, () => save.click());
    expect(update.mock.calls[0]?.[1].providerGroupIds).toEqual(['one']);
  });
  it.each(['failed', 'missing'])(
    'keeps bindings locked when group resolution is %s',
    async (state) => {
      const { groups, fixture, save } = await setup();
      if (state === 'failed') groups.error(new Error());
      else groups.next([]);
      await fixture.whenStable();
      expect(save.disabled).toBe(true);
      expect(document.querySelector('#account-groups')).toBeNull();
    },
  );
  it.each(['raw', 'callback'])(
    'opens the provider address and exchanges a %s code with its session',
    async (kind) => {
      const { fixture, ready, start, authorize, update, publish, authUrl, code, sessionId } =
        await setup();
      await ready();
      start.click();
      await fixture.whenStable();
      expect(authorize).toHaveBeenCalledWith('claude', 'one');
      expect(document.querySelector<HTMLAnchorElement>('a[target="_blank"]')?.href).toBe(authUrl);
      expect(document.querySelector('[data-testid="demo-authorized"]')).toBeNull();
      await publish(
        kind === 'raw' ? code : `https://example.invalid/callback?code=${encodeURIComponent(code)}`,
      );
      const sent = update.mock.calls[0]?.[1];
      expect(sent?.authCode === code && sent.sessionId === sessionId).toBe(true);
    },
  );
  it('reports expired links and requests a fresh session', async () => {
    const { fixture, ready, start, save } = await setup();
    await ready();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    start.click();
    await fixture.whenStable();
    vi.advanceTimersByTime(30 * 60 * 1000);
    await fixture.whenStable();
    expect(document.querySelector('[data-testid="authorization-error"]')).not.toBeNull();
    expect(save.disabled).toBe(true);
    start.click();
    await fixture.whenStable();
    expect(save.disabled).toBe(false);
    fixture.destroy();
  });
  it('reports errors loading or exchanging an authorization link', async () => {
    const { fixture, ready, start, authorize, update, publish, code, save } = await setup();
    await ready();
    authorize.mockReturnValueOnce(throwError(() => new Error()));
    start.click();
    await fixture.whenStable();
    expect(document.querySelector('[data-testid="link-error"]')).not.toBeNull();
    start.click();
    await fixture.whenStable();
    update.mockReturnValueOnce(throwError(() => ({ code: 'Relay:InvalidRequest' })));
    await publish(code);
    expect(document.querySelector('a[target="_blank"]')).toBeNull();
    expect(document.querySelector<HTMLInputElement>('#editor-name')?.value).toBe('Atlas');
    expect(update).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-testid="authorization-error"]')).not.toBeNull();
    expect(save.disabled).toBe(true);
  });
});
