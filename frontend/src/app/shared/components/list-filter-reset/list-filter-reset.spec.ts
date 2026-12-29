import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';

import { ToolbarFit } from '../../directives/toolbar-fit';
import { ListFilterReset } from './list-filter-reset';

@Component({
  imports: [ListFilterReset, ToolbarFit],
  template: `
    <div class="flex gap-2" appToolbarFit>
      <div class="flex gap-2" data-toolbar-left><span class="inline-block w-40">left</span></div>
      <app-list-filter-reset [active]="true" (resetFilters)="resets.set(resets() + 1)">
        @if (withRange()) {
          <ng-template #dateRange><input id="range" /></ng-template>
        }
      </app-list-filter-reset>
    </div>
  `,
})
class Host {
  readonly withRange = signal(false);
  readonly resets = signal(0);
}

/** 没有日期区间可收的工具栏收起时，重置只留图标、一次点击即生效，不多出一个只装着「重置」的筛选面板。 */
describe('ListFilterReset', () => {
  let fixture: ComponentFixture<Host>;
  const element = () => fixture.nativeElement as HTMLElement;
  const query = (id: string) => element().querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      // prettier-ignore
      imports: [
        Host,
        TranslocoTestingModule.forRoot({
          langs: { en: { common: { resetFilters: 'Reset', filters: 'Filters' } } },
          translocoConfig: { availableLangs: ['en'], defaultLang: 'en', missingHandler: { logMissingKey: false } },
          preloadLangs: true,
        }),
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(Host);
    element().style.display = 'block';
    element().style.width = '200px';
    fixture.detectChanges();
    await expect
      .poll(() => element().querySelector<HTMLElement>('[appToolbarFit]')?.dataset['toolbarFit'])
      .toBe('collapsed');
  });

  it('keeps reset as a named icon button when there is nothing else to collapse', async () => {
    expect(query('open-filters')).toBeNull();
    const reset = query('reset-filters')!;
    expect(reset.ariaLabel).toBe('Reset');
    expect(Math.abs(reset.offsetWidth - reset.offsetHeight)).toBeLessThan(2);
    reset.click();
    expect(fixture.componentInstance.resets()).toBe(1);
  });

  it('moves into the filter sheet once there is a date range', async () => {
    fixture.componentInstance.withRange.set(true);
    fixture.detectChanges();
    await expect.poll(() => query('open-filters')).not.toBeNull();
    expect(query('reset-filters')).toBeNull();
  });
});
