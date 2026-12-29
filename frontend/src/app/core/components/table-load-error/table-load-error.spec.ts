import { TestBed } from '@angular/core/testing';

import { provideTranslocoTesting } from '../../i18n/transloco.testing';
import { FullPageNavigationService } from '../../routing/full-page-navigation-service';
import { TableLoadError } from './table-load-error';

describe('TableLoadError', () => {
  it('explains the failure and refreshes the page on request', async () => {
    const reload = vi.fn();
    TestBed.configureTestingModule({
      // prettier-ignore
      providers: [
        { provide: FullPageNavigationService, useValue: { reload } },
        ...provideTranslocoTesting(['en']),
      ],
    });
    const fixture = TestBed.createComponent(TableLoadError);
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;

    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(reload).not.toHaveBeenCalled();
    host.querySelector<HTMLButtonElement>('[data-testid="list-retry"]')!.click();
    expect(reload).toHaveBeenCalledOnce();
  });
});
