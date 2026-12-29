import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideTransloco, TRANSLOCO_LOADER } from '@jsverse/transloco';
import { of } from 'rxjs';
import { userEvent } from 'vitest/browser';

import { formatAppDate } from '../../pipes/app-date-pipe';
import { focusWithKeyboard } from '../../utils/keyboard-focus.testing';
import { parkPointer } from '../../utils/pointer.testing';
import { RelativeTimeLabel } from './relative-time-label';

const INSTANT = '2026-03-01T08:00:00Z';

/** 鼠标与键盘经提示看完整时刻；触屏见 relative-time-label-touch.spec.ts。 */
describe('RelativeTimeLabel', () => {
  let fixture: ComponentFixture<RelativeTimeLabel>;
  const time = () => (fixture.nativeElement as HTMLElement).querySelector('time')!;
  const tooltip = () => document.querySelector('[role="tooltip"]')?.textContent?.trim();

  beforeEach(async () => {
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
    await parkPointer();
    fixture = TestBed.createComponent(RelativeTimeLabel);
    fixture.componentRef.setInput('instant', INSTANT);
    fixture.componentRef.setInput('now', Date.parse('2026-03-01T08:05:00Z'));
    fixture.componentRef.setInput('timeZone', 'UTC');
    fixture.componentRef.setInput('locale', 'en');
    await fixture.whenStable();
  });

  it('shows the full time in a tooltip on hover and on keyboard focus', async () => {
    const full = formatAppDate(INSTANT, 'full', 'UTC', 'en');
    expect(time().getAttribute('datetime')).toBe(INSTANT);
    expect(time().textContent?.trim()).not.toBe(full);

    await userEvent.hover(time());
    await expect.poll(tooltip).toBe(full);
    await parkPointer();
    await expect.poll(tooltip).toBeUndefined();

    await focusWithKeyboard(time());
    await expect.poll(tooltip).toBe(full);
    expect((fixture.nativeElement as HTMLElement).querySelector('button')).toBeNull();
  });
});
