import { BidiModule } from '@angular/cdk/bidi';
import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HlmTabsImports } from '@spartan-ng/helm/tabs';

import { TabsScroll } from './tabs-scroll';

@Component({
  imports: [BidiModule, ...HlmTabsImports, TabsScroll],
  template: `
    <div [style.width.px]="width()" [dir]="dir()">
      <hlm-tabs [tab]="tab()">
        <hlm-tabs-list appTabsScroll class="w-full" aria-label="views">
          @for (name of names; track name) {
            <button [hlmTabsTrigger]="name">{{ name }}</button>
          }
        </hlm-tabs-list>
      </hlm-tabs>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class Host {
  readonly names = ['Applications', 'Machine clients', 'Service APIs', 'Subscriptions'];
  readonly width = signal(240);
  readonly dir = signal<'ltr' | 'rtl'>('ltr');
  readonly tab = signal('Applications');
}

describe('TabsScroll', () => {
  async function render(options: { width?: number; tab?: string; dir?: 'ltr' | 'rtl' } = {}) {
    const fixture = TestBed.createComponent(Host);
    const host = fixture.componentInstance;
    host.width.set(options.width ?? 240);
    host.dir.set(options.dir ?? 'ltr');
    host.tab.set(options.tab ?? 'Applications');
    await fixture.whenStable();
    const list = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
      'hlm-tabs-list',
    )!;
    return { fixture, host, list, triggers: [...list.querySelectorAll<HTMLElement>('button')] };
  }

  function expectRevealed(list: HTMLElement, trigger: HTMLElement) {
    const outer = list.getBoundingClientRect();
    const inner = trigger.getBoundingClientRect();
    expect(inner.left).toBeGreaterThanOrEqual(outer.left);
    expect(inner.right).toBeLessThanOrEqual(outer.right);
  }

  it('shares the full row equally when the labels fit', async () => {
    const { list, triggers } = await render({ width: 800 });
    expect(list.getBoundingClientRect().width).toBe(800);
    expect(list.scrollWidth).toBe(list.clientWidth);
    const widths = triggers.map((trigger) => trigger.getBoundingClientRect().width);
    for (const width of widths) expect(width).toBeCloseTo(widths[0], 0);
  });

  it('keeps labels whole on one line and starts from the first tab when they do not fit', async () => {
    const { list, triggers } = await render();
    expect(list.getBoundingClientRect().width).toBe(240);
    expect(list.scrollWidth).toBeGreaterThan(list.clientWidth);
    for (const trigger of triggers) {
      expect(trigger.scrollWidth).toBeLessThanOrEqual(trigger.clientWidth);
    }
    // 居中排布溢出时会把首项推到滚不到的位置
    expectRevealed(list, triggers[0]);
  });

  it.each(['ltr', 'rtl'] as const)(
    'reveals the selected tab on open and after a change in %s',
    async (dir) => {
      const { fixture, host, list, triggers } = await render({ tab: 'Subscriptions', dir });
      expect(getComputedStyle(list).direction).toBe(dir);
      expectRevealed(list, triggers[3]);
      host.tab.set('Applications');
      await fixture.whenStable();
      expectRevealed(list, triggers[0]);
    },
  );
});
