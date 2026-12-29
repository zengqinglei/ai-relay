import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { form, FormField } from '@angular/forms/signals';
import { TranslocoDirective } from '@jsverse/transloco';
import { userEvent } from 'vitest/browser';

import { provideTranslocoTesting } from '../i18n/transloco.testing';
import { injectFormSubmission } from './form-submission';

@Component({
  selector: 'app-number-field-test',
  // prettier-ignore
  imports: [
    FormField,
    TranslocoDirective,
  ],
  template: `
    <ng-container *transloco="let t">
      <input type="number" aria-label="Amount" [formField]="fields.amount" />
      @for (error of fields.amount().errors(); track error.kind) {
        <p role="alert">{{ error.message ?? t('validation.' + error.kind, error) }}</p>
      }
    </ng-container>
  `,
})
class NumberFieldTest {
  readonly submitForm = injectFormSubmission();
  readonly fields = form(signal<{ amount: number | null }>({ amount: null }));
}

describe('native number input errors', () => {
  // 解析错误带着 FormField 指令实例（内含循环引用），整个错误对象又要当翻译参数
  it('translates the parse error of an incomplete number', async () => {
    TestBed.configureTestingModule({ providers: [...provideTranslocoTesting()] });
    const fixture = TestBed.createComponent(NumberFieldTest);
    fixture.autoDetectChanges();
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;

    await userEvent.type(host.querySelector('input')!, '-');
    await fixture.whenStable();

    expect(fixture.componentInstance.fields.amount().errors()[0].kind).toBe('parse');
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('validation.parse');
  });
});
