import { Component, ElementRef, inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { form, FormField, required } from '@angular/forms/signals';
import { By } from '@angular/platform-browser';
import { HlmDatePicker } from '@spartan-ng/helm/date-picker';
import { HlmFieldImports } from '@spartan-ng/helm/field';

import { DateTimeField } from '../../shared/components/date-time-field/date-time-field';
import { provideTranslocoTesting } from '../i18n/transloco.testing';
import { injectFormSubmission } from './form-submission';

@Component({
  imports: [DateTimeField, FormField, ...HlmFieldImports],
  template: `
    <hlm-field>
      <app-date-time-field
        label="Appointment"
        [locale]="locale()"
        [timeZone]="zone()"
        [formField]="fields.at"
      />
      @for (error of fields.at().errors(); track error.kind) {
        <hlm-field-error [validator]="error.kind">{{ error.kind }}</hlm-field-error>
      }
    </hlm-field>
  `,
})
class Host {
  readonly locale = signal<string | undefined>(undefined);
  readonly zone = signal('America/New_York');
  readonly data = signal<{ at: string | null }>({ at: null });
  readonly fields = form(this.data, (path) => required(path.at));
  private readonly submit = injectFormSubmission();
  private readonly element = inject(ElementRef);
  readonly save = vi.fn(async () => undefined);
  send() {
    return this.submit(this.fields, this.element.nativeElement, this.save);
  }
}

describe('DateTimeField', () => {
  async function setup() {
    TestBed.configureTestingModule({
      // prettier-ignore
      providers: [
        ...provideTranslocoTesting(['en']),
      ],
    });
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const picker = fixture.debugElement
      .query(By.directive(HlmDatePicker))
      .injector.get(HlmDatePicker);
    const time = root.querySelector('input')!;
    const changeTime = async (value: string) => {
      time.value = value;
      time.dispatchEvent(new Event('input'));
      await fixture.whenStable();
    };
    return { fixture, host: fixture.componentInstance, picker, time, changeTime, root };
  }

  it('uses the selected language for the calendar and clock without changing the instant', async () => {
    const { host, root, time, fixture, changeTime } = await setup();
    host.zone.set('UTC');
    host.locale.set('zh-CN');
    host.data.set({ at: '2026-12-30T15:02:00.000Z' });
    await fixture.whenStable();
    expect(root.innerText).toContain('2026-12-30');
    expect(time.value).toBe('15:02');
    host.locale.set('en-US');
    await fixture.whenStable();
    expect(root.innerText).toContain('Dec');
    expect(time.value).toContain('PM');
    expect(host.data().at).toBe('2026-12-30T15:02:00.000Z');
    await changeTime('26:00');
    expect(host.fields.at().invalid()).toBe(true);
  });
  it('waits for submit, converts a complete pair and clears both inputs', async () => {
    const { host, root, time, picker, changeTime, fixture } = await setup();
    const date = root.querySelector('hlm-date-picker-trigger button') as HTMLButtonElement;
    expect(date.labels?.[0].textContent).toContain('Appointment');
    expect(time.getAttribute('aria-label')).toContain('Appointment');
    time.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await changeTime('17:15');
    expect(host.fields.at().touched()).toBe(true);
    expect(host.data().at).toBeNull();
    expect(root.innerText).not.toContain('required');
    expect(await host.send()).toBe(false);
    await fixture.whenStable();
    expect(root.innerText).toContain('required');
    expect(host.save).not.toHaveBeenCalled();
    picker.dateChange.emit(new Date(2026, 6, 10));
    await fixture.whenStable();
    expect(host.data().at).toBe('2026-07-10T21:15:00.000Z');
    expect(root.innerText).not.toContain('required');
    expect(await host.send()).toBe(true);
    expect(host.save).toHaveBeenCalledOnce();
    root.querySelector<HTMLButtonElement>('button[aria-label]')!.click();
    await fixture.whenStable();
    expect(host.data().at).toBeNull();
    expect(time.value).toBe('');
    expect(picker.value()).toBeNull();
  });

  it('rejects a gap and chooses the earlier instant in a fold', async () => {
    const { host, picker, changeTime, root, fixture } = await setup();
    picker.dateChange.emit(new Date(2026, 2, 8));
    await changeTime('02:30');
    expect(await host.send()).toBe(false);
    await fixture.whenStable();
    expect(root.innerText).toContain('nonexistentTime');
    expect(host.save).not.toHaveBeenCalled();
    picker.dateChange.emit(new Date(2026, 10, 1));
    await changeTime('01:30');
    expect(host.data().at).toBe('2026-11-01T05:30:00.000Z');
    expect(host.fields.at().valid()).toBe(true);
  });

  it('round-trips a UTC value across a calendar boundary in the display zone', async () => {
    const { host, picker, time, fixture, changeTime } = await setup();
    host.zone.set('Asia/Kathmandu');
    host.data.set({ at: '2026-04-02T20:15:00.000Z' });
    await fixture.whenStable();
    expect(picker.value()).toEqual(new Date(2026, 3, 3));
    expect(time.value).toBe('02:00');
    await changeTime('02:15');
    expect(host.data().at).toBe('2026-04-02T20:30:00.000Z');
  });
});
