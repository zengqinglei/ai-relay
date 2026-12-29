import { TestBed } from '@angular/core/testing';

import { provideTranslocoTesting } from '../../i18n/transloco.testing';
import { PasswordLengthMeter } from './password-length-meter';

/** 口令长度进度：只反映口令策略的最小长度，不另立复杂度规则，够长即达标。 */
describe('PasswordLengthMeter', () => {
  function render(password: string): HTMLElement {
    // prettier-ignore
    TestBed.configureTestingModule({
      providers: [
        ...provideTranslocoTesting(['en']),
      ],
    });
    const fixture = TestBed.createComponent(PasswordLengthMeter);
    fixture.componentRef.setInput('password', password);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  function filled(host: HTMLElement): number {
    return host.querySelectorAll('span.bg-warning, span.bg-success').length;
  }

  it('fills toward the minimum and says how many characters remain', () => {
    const host = render('abcdef');

    expect(filled(host)).toBe(2);
    expect(host.querySelector('span.bg-success')).toBeNull();
    expect(host.textContent).toContain('common.passwordLength.progress');
  });

  it('turns complete once the minimum length is reached', () => {
    const host = render('abcdefghijkl');

    expect(host.querySelectorAll('span.bg-success')).toHaveLength(4);
    expect(host.textContent).toContain('common.passwordLength.met');
  });

  // 它是输入框的描述，不是播报区：逐字播报会与输入的回显叠在一起
  it('does not announce every keystroke', () => {
    const host = render('abc');

    expect(host.querySelector('[aria-live]')).toBeNull();
    expect(host.querySelector('[role="status"]')).toBeNull();
  });
});
