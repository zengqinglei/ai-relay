import { NgTemplateOutlet } from '@angular/common';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { provideIcons } from '@ng-icons/core';
import { lucideUsers } from '@ng-icons/lucide';
import { HlmTableImports } from '@spartan-ng/helm/table';
import { page } from 'vitest/browser';

import { setCoarsePointer } from '../../utils/coarse-pointer.testing';
import { ListEmpty } from '../list-empty/list-empty';
import { TableLoading, TableLoadingBody } from './table-loading';

@Component({
  imports: [NgTemplateOutlet, TableLoading, TableLoadingBody],
  template: `
    <app-table-loading
      #state="appTableLoading"
      [loading]="loading()"
      [hasRows]="hasRows()"
      [columns]="columns()"
      [rowHeight]="53"
    >
      <div data-testid="region" [attr.aria-busy]="state.loading()">
        <table>
          <tbody appTableLoadingBody>
            @if (state.initialLoading()) {
              <ng-container [ngTemplateOutlet]="state.skeleton() ?? null" />
            } @else if (hasRows()) {
              <tr>
                <td><button>Existing row</button></td>
              </tr>
            } @else {
              <tr>
                <td>No results</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    </app-table-loading>
    <button data-testid="outside">Outside</button>
  `,
})
class Host {
  readonly loading = signal(true);
  readonly hasRows = signal(false);
  readonly columns = signal(3);
}

/** 与列表表格同构：Spartan 表格、骨架与跨列共享三态占位共用同一个表体。 */
@Component({
  imports: [NgTemplateOutlet, TableLoading, TableLoadingBody, ListEmpty, ...HlmTableImports],
  providers: [provideIcons({ lucideUsers })],
  template: `
    <app-table-loading
      #state="appTableLoading"
      [loading]="mode() === 'loading'"
      [hasRows]="false"
      [columns]="3"
      [rowHeight]="49"
      [compactRowHeight]="57"
    >
      <div hlmTableContainer>
        <table hlmTable>
          <thead hlmTHead>
            <tr hlmTr>
              <th hlmTh>Name</th>
              <th hlmTh>Status</th>
              <th hlmTh>Time</th>
            </tr>
          </thead>
          <tbody hlmTBody appTableLoadingBody>
            @if (state.initialLoading()) {
              <ng-container [ngTemplateOutlet]="state.skeleton() ?? null" />
            } @else {
              <tr hlmTr class="hover:bg-transparent">
                <td hlmTd colspan="3" class="h-(--table-placeholder-height) !p-0 !border-0">
                  <app-list-empty
                    icon="lucideUsers"
                    title="No roles yet"
                    description="Create one to get started"
                    [filtered]="mode() === 'filtered'"
                    [error]="mode() === 'error' ? 'Network unavailable' : null"
                  />
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    </app-table-loading>
  `,
})
class PlaceholderHost {
  readonly mode = signal<'loading' | 'empty' | 'filtered' | 'error'>('loading');
}

describe('TableLoading', () => {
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

  it('renders five skeleton rows with one cell per visible column only on the initial load', async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelectorAll('tbody tr')).toHaveLength(5);
    expect(host.querySelectorAll('tbody td')).toHaveLength(15);
    expect(host.querySelector('tbody tr')?.getBoundingClientRect().height).toBe(53);
    fixture.componentInstance.columns.set(2);
    await fixture.whenStable();
    expect(host.querySelectorAll('tbody td')).toHaveLength(10);
    fixture.componentInstance.loading.set(false);
    await fixture.whenStable();
    expect(host.querySelector('tbody')?.textContent).toContain('No results');
    expect(host.querySelector('[data-testid=region]')?.getAttribute('aria-busy')).toBe('false');
  });

  it('preserves row identity and dimensions, preserves focused actions and announces loading outside the busy region', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.loading.set(false);
    fixture.componentInstance.hasRows.set(true);
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    const row = host.querySelector('tbody tr')!;
    const before = row.getBoundingClientRect().toJSON();
    const action = row.querySelector<HTMLButtonElement>('button')!;
    action.focus();
    expect(document.activeElement).toBe(action);
    fixture.componentInstance.loading.set(true);
    await fixture.whenStable();
    expect(host.querySelector('tbody tr')).toBe(row);
    expect(document.activeElement).toBe(action);
    expect(row.getBoundingClientRect().toJSON()).toEqual(before);
    expect(host.querySelector('tbody')?.hasAttribute('inert')).toBe(false);
    expect(host.querySelector('tbody')?.classList.contains('opacity-50')).toBe(true);
    expect(host.querySelector('[data-testid=region]')?.getAttribute('aria-busy')).toBe('true');
    const status = host.querySelector('[role="status"]')!;
    expect(status.closest('[aria-busy]')).toBeNull();
    const outside = host.querySelector<HTMLButtonElement>('[data-testid="outside"]')!;
    outside.focus();
    action.focus();
    expect(document.activeElement).toBe(action);
    expect(status.textContent?.trim()).toBe('app.startup.loading');
    fixture.componentInstance.loading.set(false);
    await fixture.whenStable();
    expect(host.querySelector('tbody tr')).toBe(row);
    expect(host.querySelector('tbody')?.hasAttribute('inert')).toBe(false);
    expect(status.textContent?.trim()).toBe('');
    action.focus();
    expect(document.activeElement).toBe(action);
  });
  describe('placeholder height', () => {
    afterEach(() => setCoarsePointer(false));

    /** 同一表体依次经历骨架、暂无、筛选无匹配与首次失败，返回各状态下表体的高度。 */
    async function bodyHeights(): Promise<Record<string, number>> {
      const fixture = TestBed.createComponent(PlaceholderHost);
      const heights: Record<string, number> = {};
      for (const mode of ['loading', 'empty', 'filtered', 'error'] as const) {
        fixture.componentInstance.mode.set(mode);
        await fixture.whenStable();
        const body = (fixture.nativeElement as HTMLElement).querySelector('tbody')!;
        heights[mode] = body.getBoundingClientRect().height;
      }
      return heights;
    }

    it('keeps the body height of skeleton, empty and failure on wide fine pointers', async () => {
      // 单元格已给出高度，共享 Empty 用 p-6：失败多原因与重试、筛选无匹配多清除按钮也放得下 5×49px
      expect(await bodyHeights()).toEqual({ loading: 245, empty: 245, filtered: 245, error: 245 });
    });

    it('uses the compact row height on narrow screens', async () => {
      await page.viewport(390, 844);
      onTestFinished(() => page.viewport(1280, 800));
      expect(await bodyHeights()).toEqual({ loading: 285, empty: 285, filtered: 285, error: 285 });
    });

    it('applies the 61px touch row floor to the skeleton and the placeholder alike', async () => {
      await setCoarsePointer(true);
      expect(await bodyHeights()).toEqual({ loading: 305, empty: 305, filtered: 305, error: 305 });
    });
  });
});
