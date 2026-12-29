import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  model,
  output,
  signal,
} from '@angular/core';
import { FormValueControl } from '@angular/forms/signals';
import { TranslocoDirective } from '@jsverse/transloco';
import { HlmComboboxImports } from '@spartan-ng/helm/combobox';

@Component({
  selector: 'app-model-picker',
  imports: [TranslocoDirective, ...HlmComboboxImports],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './model-picker.html',
  host: { class: 'block min-w-0' },
})
export class ModelPicker implements FormValueControl<string> {
  readonly value = model('');
  readonly touch = output<void>();
  readonly disabled = input(false);
  readonly fieldId = input.required<string>();
  readonly options = input.required<readonly string[]>();
  protected readonly search = signal('');
  protected readonly custom = computed(() => {
    const query = this.search().trim();
    return this.options().includes(query) ? '' : query;
  });
  protected choose(value: unknown) {
    if (typeof value === 'string') this.value.set(value);
  }
  protected filter(value: unknown) {
    this.search.set(typeof value === 'string' ? value : '');
  }
}
