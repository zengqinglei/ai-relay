import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  model,
  output,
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
      if (!date || !time) return { value: null };
      const value = zonedDateTimeIso(date, time, this.zone());
      return value ? { value } : { value: null, error: { kind: 'nonexistentTime' } };
    },
  });

  focus(options?: FocusOptions): void {
    this.host.nativeElement.querySelector('button')!.focus(options);
  }
}
