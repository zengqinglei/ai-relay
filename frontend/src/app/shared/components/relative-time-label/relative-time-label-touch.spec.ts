import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideTransloco, TRANSLOCO_LOADER } from '@jsverse/transloco';
import { HlmPopoverImports } from '@spartan-ng/helm/popover';
import { of } from 'rxjs';

import { formatAppDate } from '../../pipes/app-date-pipe';
import { expectTouchTarget, setCoarsePointer, tapAt } from '../../utils/coarse-pointer.testing';
import { RelativeTimeLabel } from './relative-time-label';

const INSTANT = '2026-03-01T08:00:00Z';

/** 与铃铛面板同样的叠法：弹层里的一行，时间叠在铺满整行的主按钮之上。 */
@Component({
  imports: [HlmPopoverImports, RelativeTimeLabel],
  template: `
    <hlm-popover [state]="panel()" (stateChanged)="panel.set($event)">
      <button type="button" hlmPopoverTrigger>Panel</button>
      <hlm-popover-content *hlmPopoverPortal data-testid="panel">
        <div class="relative flex h-24 items-end">
          <button
            type="button"
            data-testid="row-open"
            class="absolute inset-0"
            (click)="opened = opened + 1"
          >
            Open
          </button>
          <span class="relative">
            <app-relative-time-label [instant]="instant" [now]="now" timeZone="UTC" locale="en" />
          </span>
        </div>
      </hlm-popover-content>
    </hlm-popover>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class Host {
  readonly panel = signal<'open' | 'closed'>('open');
  protected readonly now = Date.parse('2026-03-01T08:05:00Z');
  protected readonly instant = INSTANT;
  opened = 0;
}

describe('RelativeTimeLabel on a touch screen', () => {
  let fixture: ComponentFixture<Host>;
  const full = formatAppDate(INSTANT, 'full', 'UTC', 'en');
  const panel = () => document.querySelector<HTMLElement>('[data-testid="panel"]');
  const trigger = () =>
    panel()!.querySelector<HTMLButtonElement>('[data-testid="relative-time-full"]')!;
  const popover = () =>
    document.querySelector<HTMLElement>('[data-testid="relative-time-full-popover"]');

  beforeEach(async () => {
    await setCoarsePointer(true);
    // shared 不依赖 core：词条为空、文案回落成键名
    TestBed.configureTestingModule({
      providers: [
        provideTransloco({
          config: {
            availableLangs: ['en'],
            defaultLang: 'en',
            missingHandler: { logMissingKey: false },
          },
        }),
        { provide: TRANSLOCO_LOADER, useValue: { getTranslation: () => of({}) } },
      ],
    });
    fixture = TestBed.createComponent(Host);
    fixture.autoDetectChanges();
    await fixture.whenStable();
    await expect.poll(panel).not.toBeNull();
  });

  afterEach(() => setCoarsePointer(false));

  it('shows the full time on tap without opening the row or closing the panel around it', async () => {
    expectTouchTarget(trigger());
    expect(trigger().querySelector('time')?.getAttribute('datetime')).toBe(INSTANT);
    expect(
      document.getElementById(trigger().getAttribute('aria-describedby')!)?.textContent?.trim(),
    ).toBe(full);

    await tapAt(trigger(), 0, 0);
    await expect.poll(() => popover()?.textContent?.trim()).toBe(full);
    expect(fixture.componentInstance.opened).toBe(0);
    expect(fixture.componentInstance.panel()).toBe('open');

    // 点弹层自身不算点在外面；点面板里的别处只收起时间
    await tapAt(popover()!, 0, 0);
    expect(popover()).not.toBeNull();
    await tapAt(panel()!.querySelector('[data-testid="row-open"]')!, 0, 0);
    await expect.poll(popover).toBeNull();
    expect(fixture.componentInstance.panel()).toBe('open');
    expect(fixture.componentInstance.opened).toBe(1);
  });
});
