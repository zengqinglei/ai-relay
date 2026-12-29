import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { userEvent } from 'vitest/browser';

import { provideTranslocoTesting } from '../../i18n/transloco.testing';
import { AccountPreferencesService } from '../../services/account-preferences-service';
import { PageTab, PageTabs } from './page-tabs';

const TABS: PageTab[] = [
  { value: 'outbox', label: 'Outbox', count: 1 },
  { value: 'inbox', label: 'Inbox messages', count: 1200 },
  { value: 'rejections', label: 'Rejections', count: 34, hint: 'Awaiting review' },
  { value: 'catalog', label: 'Event catalog' },
];

describe('PageTabs', () => {
  async function render(tabs = TABS, value = 'catalog') {
    TestBed.configureTestingModule({
      providers: [
        ...provideTranslocoTesting(),
        { provide: AccountPreferencesService, useValue: { displayLocale: signal('en') } },
      ],
    });
    const fixture = TestBed.createComponent(PageTabs);
    fixture.componentRef.setInput('tabs', tabs);
    fixture.componentRef.setInput('value', value);
    fixture.componentRef.setInput('label', 'Views');
    fixture.autoDetectChanges();
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    return {
      fixture,
      host,
      shown: () =>
        [...host.querySelectorAll<HTMLElement>('[role="tab"]')].map(
          (tab) => tab.dataset['pageTab'],
        ),
      more: () => host.querySelector<HTMLElement>('[data-testid="page-tabs-more"]'),
    };
  }

  it('collects the tabs that do not fit with their total count and keeps the current one', async () => {
    const { fixture, host, shown, more } = await render();
    host.style.width = '900px';
    await expect.poll(shown).toEqual(['outbox', 'inbox', 'rejections', 'catalog']);
    expect(more()).toBeNull();

    host.style.width = '200px';
    await expect.poll(shown).toEqual(['catalog']);
    expect(host.scrollWidth).toBeLessThanOrEqual(host.clientWidth);
    expect(more()!.querySelector('[data-testid="page-tab-count"]')!.textContent!.trim()).toBe(
      '1,235',
    );

    const changed: string[] = [];
    fixture.componentInstance.valueChange.subscribe((value) => changed.push(value));
    onTestFinished(() => document.querySelector('.cdk-overlay-container')?.remove());
    await userEvent.click(more()!);
    const item = () =>
      document.querySelector<HTMLElement>('hlm-dropdown-menu [data-page-tab="rejections"]');
    await expect.poll(item).not.toBeNull();
    expect(item()!.textContent).toContain('Awaiting review');
    expect(getComputedStyle(item()!.querySelector('span')!).textAlign).toBe('start');
    await userEvent.click(item()!);
    expect(changed).toEqual(['rejections']);
  });

  it('shows zero, loading and failed counts apart', async () => {
    const { host } = await render(
      [
        { value: 'zero', label: 'Zero', count: 0 },
        { value: 'loading', label: 'Loading', count: 'loading' },
        { value: 'failed', label: 'Failed', count: 'failed' },
        { value: 'none', label: 'None' },
      ],
      'zero',
    );
    host.style.width = '900px';
    const badge = (value: string) =>
      host.querySelector(`[role="tab"][data-page-tab="${value}"] [data-testid="page-tab-count"]`);
    await expect.poll(() => badge('failed')?.textContent?.trim()).toBe('—');
    expect(badge('zero')!.textContent!.trim()).toBe('0');
    expect(badge('loading')!.querySelector('hlm-spinner')).not.toBeNull();
    expect(badge('none')).toBeNull();
  });
});
