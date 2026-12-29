import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { provideIcons } from '@ng-icons/core';
import { lucideUsers } from '@ng-icons/lucide';

import { ListEmpty } from './list-empty';

@Component({
  imports: [ListEmpty],
  providers: [provideIcons({ lucideUsers })],
  template: `
    <form class="flex h-80 flex-col" (submit)="$event.preventDefault(); submitted = submitted + 1">
      <app-list-empty
        icon="lucideUsers"
        title="No users yet"
        description="Create a new user"
        [filtered]="filtered()"
        [failed]="failed()"
        [error]="error()"
        [searchAllLabel]="searchAllLabel()"
        (retry)="retried = retried + 1"
        (clearFilters)="cleared = cleared + 1"
        (searchAll)="searchedAll = searchedAll + 1"
      >
        <button type="button" data-testid="create">Create user</button>
      </app-list-empty>
    </form>
  `,
})
class Host {
  readonly filtered = signal(false);
  readonly failed = signal(false);
  readonly error = signal<string | null>(null);
  readonly searchAllLabel = signal<string | undefined>(undefined);
  retried = 0;
  cleared = 0;
  searchedAll = 0;
  submitted = 0;
}

// 测试里不加载词条，通用文案显示为键名
const TEXT = {
  noResults: 'common.noResults',
  noResultsHint: 'common.noResultsHint',
  clearFilter: 'common.clearFilter',
  loadFailed: 'common.loadFailed',
  retry: 'common.retry',
};

describe('ListEmpty', () => {
  beforeEach(() =>
    TestBed.configureTestingModule({
      // prettier-ignore
      imports: [
        TranslocoTestingModule.forRoot({
          langs: { en: {} },
          translocoConfig: { availableLangs: ['en'], defaultLang: 'en', missingHandler: { logMissingKey: false } },
        }),
      ],
    }),
  );

  async function render() {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const empty = root.querySelector<HTMLElement>('app-list-empty')!;
    const text = (slot: string) =>
      empty.querySelector(`[data-slot="empty-${slot}"]`)?.textContent?.trim() ?? null;
    const button = (testId: string) =>
      empty.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
    return { fixture, host: fixture.componentInstance, empty, text, button };
  }

  it('shows the domain icon, title, description and projected action when there is no data', async () => {
    const { empty, text, button } = await render();
    expect(empty.getAttribute('data-slot')).toBe('empty');
    // 领域图标由调用方登记，组件内解析得到
    expect(empty.querySelector('ng-icon svg')).not.toBeNull();
    expect(text('title')).toBe('No users yet');
    expect(text('description')).toBe('Create a new user');
    expect(button('create')).not.toBeNull();
    expect(button('list-clear-filters')).toBeNull();
    expect(button('list-retry')).toBeNull();
    expect(empty.querySelector('[role="alert"]')).toBeNull();
  });

  it('hides the action slot when nothing is projected', async () => {
    @Component({
      imports: [ListEmpty],
      providers: [provideIcons({ lucideUsers })],
      template: `<app-list-empty icon="lucideUsers" title="No users yet" />`,
    })
    class Bare {}
    const fixture = TestBed.createComponent(Bare);
    await fixture.whenStable();
    const content = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
      '[data-slot="empty-content"]',
    )!;
    expect(getComputedStyle(content).display).toBe('none');
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('[data-slot="empty-description"]'),
    ).toBeNull();
  });

  it('offers to clear the filters when the filters match nothing', async () => {
    const { fixture, host, empty, text, button } = await render();
    host.filtered.set(true);
    await fixture.whenStable();
    expect(empty.querySelector('ng-icon')?.getAttribute('name')).toBe('lucideSearchX');
    expect(text('title')).toBe(TEXT.noResults);
    expect(text('description')).toBe(TEXT.noResultsHint);
    expect(button('create')).toBeNull();
    const clear = button('list-clear-filters')!;
    expect(clear.textContent?.trim()).toBe(TEXT.clearFilter);
    expect(clear.type).toBe('button');
    clear.click();
    await fixture.whenStable();
    expect(host.cleared).toBe(1);
    expect(host.submitted).toBe(0);
  });

  it('offers to search every status only when the caller names it', async () => {
    const { fixture, host, button } = await render();
    host.filtered.set(true);
    await fixture.whenStable();
    expect(button('list-search-all')).toBeNull();

    host.searchAllLabel.set('Search all users');
    await fixture.whenStable();
    const searchAll = button('list-search-all')!;
    expect(searchAll.textContent?.trim()).toBe('Search all users');
    searchAll.click();
    expect(host.searchedAll).toBe(1);
    expect(host.cleared).toBe(0);
    expect(host.submitted).toBe(0);
    expect(button('list-clear-filters')).not.toBeNull();
  });

  it('puts a load failure ahead of the filtered state and keeps it announced', async () => {
    const { fixture, host, empty, text, button } = await render();
    host.filtered.set(true);
    host.failed.set(true);
    await fixture.whenStable();
    expect(empty.querySelector('ng-icon')?.getAttribute('name')).toBe('lucideCircleAlert');
    expect(empty.querySelector('[role="alert"]')?.textContent?.trim()).toBe(TEXT.loadFailed);
    // 只有布尔失败标志时不出说明
    expect(text('description')).toBeNull();
    expect(button('list-clear-filters')).toBeNull();
    expect(button('create')).toBeNull();
    const retry = button('list-retry')!;
    expect(retry.textContent?.trim()).toBe(TEXT.retry);
    expect(retry.type).toBe('button');
    retry.click();
    await fixture.whenStable();
    expect(host.retried).toBe(1);
    expect(host.cleared).toBe(0);
    expect(host.submitted).toBe(0);
  });

  it('treats a failure reason as a failure and shows it', async () => {
    const { fixture, host, empty, text, button } = await render();
    host.filtered.set(true);
    host.error.set('Network unavailable');
    await fixture.whenStable();
    const alert = empty.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(TEXT.loadFailed);
    expect(alert?.textContent).toContain('Network unavailable');
    expect(text('description')).toBe('Network unavailable');
    expect(button('list-retry')).not.toBeNull();

    host.error.set(null);
    await fixture.whenStable();
    expect(text('title')).toBe(TEXT.noResults);
  });

  it('fills the parent height and centers its content', async () => {
    const { empty } = await render();
    const parent = empty.parentElement!.getBoundingClientRect();
    const box = empty.getBoundingClientRect();
    expect(box.height).toBe(parent.height);
    const header = empty.querySelector('[data-slot="empty-header"]')!.getBoundingClientRect();
    const content = empty.querySelector('[data-slot="empty-content"]')!.getBoundingClientRect();
    // 头部与动作整体在垂直方向居中
    expect(Math.abs(header.top - box.top - (box.bottom - content.bottom))).toBeLessThanOrEqual(1);
    expect(getComputedStyle(empty).paddingTop).toBe('24px');
  });
});
