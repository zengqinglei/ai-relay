import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideIcons } from '@ng-icons/core';
import { lucideUsers } from '@ng-icons/lucide';

import { LayoutService } from '../../services/layout-service';
import { PageHeader } from './page-header';
import { PageHeaderHost, PageHeaderSlot } from './page-header-slot';

@Component({
  selector: 'app-test-panel',
  imports: [PageHeaderSlot],
  template: `<button *appPageHeaderSlot="'action'">Create</button>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class Panel {}

@Component({
  imports: [PageHeader, Panel],
  providers: [PageHeaderHost, provideIcons({ lucideUsers })],
  template: `
    <app-page-header icon="lucideUsers" />
    @if (open()) {
      <app-test-panel />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class Page {
  readonly open = signal(true);
}

describe('PageHeader', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideRouter([])] }));

  it('takes the page name from the layout title', async () => {
    const fixture = TestBed.createComponent(Page);
    TestBed.inject(LayoutService).title.set('Accounts');
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('h2').textContent.trim()).toBe('Accounts');
  });

  it('shows the action of the open panel and drops it when the panel closes', async () => {
    const fixture = TestBed.createComponent(Page);
    await fixture.whenStable();
    const header = fixture.nativeElement.querySelector('app-page-header') as HTMLElement;
    expect(header.querySelector('button')?.textContent).toBe('Create');
    expect(fixture.nativeElement.querySelector('app-test-panel button')).toBeNull();

    fixture.componentInstance.open.set(false);
    await fixture.whenStable();
    expect(header.querySelector('button')).toBeNull();
  });

  it('keeps the action in place when the page provides no header host', async () => {
    const fixture = TestBed.createComponent(Panel);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('button')?.textContent).toBe('Create');
  });
});
