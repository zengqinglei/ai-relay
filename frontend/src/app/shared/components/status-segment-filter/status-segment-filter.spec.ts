import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { userEvent } from 'vitest/browser';

import { StatusSegment, StatusSegmentFilter } from './status-segment-filter';

const LABELS = ['Pending', 'Processing', 'Completed', 'Closed'];

@Component({
  imports: [StatusSegmentFilter],
  template: `
    <div class="flex flex-wrap" [style.width.px]="width()">
      <app-status-segment-filter
        label="Status"
        [options]="options()"
        [allLast]="allLast()"
        [value]="value()"
        (valueChange)="changes.push($event); value.set($event)"
      />
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class Host {
  readonly options = signal<StatusSegment[]>(
    LABELS.map((label) => ({ value: label.toLowerCase(), label })),
  );
  readonly width = signal(900);
  readonly value = signal<string | null>(null);
  readonly allLast = signal(false);
  readonly changes: (string | null)[] = [];
}

describe('StatusSegmentFilter', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [
        TranslocoTestingModule.forRoot({
          langs: { en: {} },
          translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
        }),
      ],
    });
  });

  it('moves segments that do not fit into the menu and brings them back when there is room', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.autoDetectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const all = ['all', ...LABELS.map((label) => label.toLowerCase())];
    const values = () =>
      [...host.querySelectorAll<HTMLElement>('button[data-value]')].map(
        (button) => button.dataset['value'],
      );
    const more = () => host.querySelector<HTMLElement>('[data-testid="segments-more"]');
    await expect.poll(values).toEqual(all);
    expect(more()).toBeNull();

    fixture.componentInstance.width.set(260);
    await expect.poll(more).not.toBeNull();
    const row = host.querySelector<HTMLElement>('app-status-segment-filter')!;
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
    expect(values()).toContain('all');

    onTestFinished(() => document.querySelector('.cdk-overlay-container')?.remove());
    await userEvent.click(more()!);
    const closed = () =>
      document.querySelector<HTMLElement>('hlm-dropdown-menu [data-value="closed"]');
    await expect.poll(closed).not.toBeNull();
    await userEvent.click(closed()!);
    // 选中的一段换到行内
    await expect.poll(values).toContain('closed');
    expect(fixture.componentInstance.value()).toBe('closed');

    fixture.componentInstance.width.set(900);
    await expect.poll(values).toEqual(all);
  });

  /** 末两项固定收起；`inline` 为行内分段，`more` 为末格。 */
  function setupFolded() {
    const fixture = TestBed.createComponent(Host);
    const page = fixture.componentInstance;
    page.options.set([
      { value: 'pending', label: 'Pending' },
      { value: 'processing', label: 'Processing' },
      { value: 'completed', label: 'Completed', more: true },
      { value: 'closed', label: 'Closed and archived by the system', more: true },
    ]);
    fixture.autoDetectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const row = host.querySelector<HTMLElement>('app-status-segment-filter')!;
    return {
      page,
      row,
      more: () => host.querySelector<HTMLElement>('[data-testid="segments-more"]')!,
      inline: () =>
        [...host.querySelectorAll<HTMLElement>('button[data-value]')].map(
          (button) => button.dataset['value'],
        ),
      pressed: () =>
        [...host.querySelectorAll<HTMLElement>('hlm-toggle-group [aria-pressed="true"]')]
          .filter((button) => !button.closest('[inert]'))
          .map((button) => button.textContent!.trim()),
      expectNoOverflow: () => expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth),
    };
  }

  it('keeps rarely used segments in the last cell, which shows the selected one', async () => {
    const { page, row, more, inline, pressed } = setupFolded();
    const menuItem = (value: string) =>
      document.querySelector<HTMLElement>(`hlm-dropdown-menu [data-value="${value}"]`);

    // 宽度足够也收起，末格与前一格相连、等高
    await expect.poll(inline).toEqual(['all', 'pending', 'processing']);
    const last = row.querySelector<HTMLElement>('button[data-value="processing"]')!;
    expect(
      Math.abs(more().getBoundingClientRect().left - last.getBoundingClientRect().right),
    ).toBeLessThan(1);
    expect(more().offsetHeight).toBe(last.offsetHeight);

    onTestFinished(() => document.querySelector('.cdk-overlay-container')?.remove());
    await userEvent.click(more());
    await expect.poll(() => menuItem('completed')).not.toBeNull();
    menuItem('closed')!.click();
    // 末格换成选中状态的文字，行内不多出一格，整组只有它选中
    await expect.poll(pressed).toEqual(['Closed and archived by the system']);
    expect(inline()).toEqual(['all', 'pending', 'processing']);

    // 菜单里它是勾选的，再点一次不算切换
    await expect.poll(() => menuItem('closed')).toBeNull();
    more().click();
    await expect.poll(() => menuItem('closed')?.getAttribute('aria-checked')).toBe('true');
    expect(menuItem('completed')!.getAttribute('aria-checked')).toBe('false');
    menuItem('closed')!.click();
    expect(page.changes).toEqual(['closed']);

    row.querySelector<HTMLElement>('button[data-value="pending"]')!.click();
    await expect.poll(pressed).toEqual(['Pending']);
    expect(more().textContent).not.toContain('Closed');
  });

  it('makes room for the last cell when its text or the row changes', async () => {
    const { page, row, more, inline, expectNoOverflow } = setupFolded();
    await expect.poll(inline).toEqual(['all', 'pending', 'processing']);
    const natural = row.offsetWidth;

    // 刚好放得下「更多」：末格换成更长的状态名后，行内要让出位置
    page.width.set(natural + 4);
    page.value.set('closed');
    await expect.poll(() => more().textContent).toContain('Closed and archived');
    await expect.poll(inline).not.toContain('processing');
    expectNoOverflow();

    // 放不下时，行内的项收进同一个末格，选中的换到行内
    page.width.set(natural - 10);
    page.value.set('processing');
    await expect.poll(inline).toEqual(['all', 'processing']);
    expectNoOverflow();
  });

  it('puts All at the end when the list has a narrower default', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.allLast.set(true);
    fixture.componentInstance.value.set('pending');
    fixture.autoDetectChanges();
    const buttons = () => [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('button[data-value]'),
    ];
    await expect
      .poll(() => buttons().map((button) => button.dataset['value']))
      .toEqual([...LABELS.map((label) => label.toLowerCase()), 'all']);

    buttons().at(-1)!.click();
    expect(fixture.componentInstance.value()).toBeNull();
  });
});
