import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  model,
  output,
  signal,
} from '@angular/core';
import { FormValueControl, transformedValue } from '@angular/forms/signals';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideX } from '@ng-icons/lucide';
import { BrnFieldControl, BrnFieldControlDescribedBy } from '@spartan-ng/brain/field';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDatePicker, HlmDatePickerTrigger } from '@spartan-ng/helm/date-picker';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmLabel } from '@spartan-ng/helm/label';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';

import { formatAppDate } from '../../pipes/app-date-pipe';
import {
  isoToZonedDate,
  resolveDisplayTimeZone,
  zonedClockTime,
  zonedDateTimeIso,
} from '../../utils/zoned-time';

interface DateTimeParts {
  date: Date | null;
  time: string;
}

/** 半填的日期或时间只留在控件内，表单接收 UTC 时刻或空值。 */
@Component({
  selector: 'app-date-time-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideIcons({ lucideX })],
  hostDirectives: [BrnFieldControl],
  host: { '(focusout)': 'touch.emit()', class: 'flex flex-col gap-2' },
  imports: [
    BrnFieldControlDescribedBy,
    HlmButton,
    HlmDatePicker,
    HlmDatePickerTrigger,
    HlmInput,
    HlmLabel,
    NgIcon,
    ...HlmTooltipImports,
    TranslocoDirective,
  ],
  templateUrl: './date-time-field.html',
})
export class DateTimeField implements FormValueControl<string | null> {
  private static sequence = 0;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly id = `date-time-${++DateTimeField.sequence}`;
  protected readonly field = inject(BrnFieldControl);
  readonly locale = input<string>();
  protected readonly formatDay = computed(() => {
    const locale = this.locale();
    return (date: Date) => formatAppDate(date, 'date', undefined, locale);
  });
  protected readonly editing = signal(false);
  protected readonly displayTime = computed(() => {
    const time = this.parts().time;
    if (!this.locale() || this.editing() || !validTime(time)) return time;
    return formatAppDate(`2000-01-01T${time}:00Z`, 'time', 'UTC', this.locale());
  });
  readonly label = input.required<string>();
  readonly timeZone = input.required<string | null>();
  readonly value = model<string | null>(null);
  readonly disabled = input(false);
  readonly touch = output<void>();
  private readonly zone = computed(() => resolveDisplayTimeZone(this.timeZone()));
  protected readonly parts = transformedValue<string | null, DateTimeParts>(this.value, {
    format: (iso) => ({
      date: iso ? isoToZonedDate(iso, this.zone()) : null,
      time: iso ? zonedClockTime(iso, this.zone()) : '',
    }),
    parse: ({ date, time }) => {
      if (time && !validTime(time)) return { value: null, error: { kind: 'invalidTime' } };
      if (!date || !time) return { value: null };
      const value = zonedDateTimeIso(date, time, this.zone());
      return value ? { value } : { value: null, error: { kind: 'nonexistentTime' } };
    },
  });

  focus(options?: FocusOptions): void {
    this.host.nativeElement.querySelector('button')!.focus(options);
  }
}

function validTime(input: string) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(input);
}
