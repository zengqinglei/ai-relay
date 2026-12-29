import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { HlmTooltip } from '@spartan-ng/helm/tooltip';

import { CopyableId } from './copyable-id';

@Component({
  imports: [CopyableId],
  template: `<app-copyable-id [value]="value()" label="Copy event ID" />`,
})
class Host {
  readonly value = signal('9007199254740993');
}

describe('CopyableId', () => {
  it('shows the full ID and copies it from a labelled icon button that turns into a check', async () => {
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    try {
      const fixture = TestBed.createComponent(Host);
      fixture.detectChanges();
      const host = fixture.nativeElement as HTMLElement;
      expect(host.querySelector('code')?.textContent).toBe('9007199254740993');
      const button = host.querySelector('button') as HTMLButtonElement;
      expect(button.getAttribute('aria-label')).toBe('Copy event ID');
      expect(
        fixture.debugElement.query(By.css('button')).injector.get(HlmTooltip, null),
      ).not.toBeNull();
      const icon = () => button.querySelector('ng-icon')!.innerHTML;
      const copyIcon = icon();
      button.click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(write).toHaveBeenCalledWith('9007199254740993');
      expect(icon()).not.toBe(copyIcon);
      expect(icon()).toContain('M20 6');
    } finally {
      write.mockRestore();
    }
  });
});
