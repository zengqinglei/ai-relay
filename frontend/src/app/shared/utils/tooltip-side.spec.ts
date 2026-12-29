import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HlmTooltip } from '@spartan-ng/helm/tooltip';
import { page, userEvent } from 'vitest/browser';

import { parkPointer } from './pointer.testing';

const TIP = 'Collapse the sidebar navigation';

@Component({
  imports: [HlmTooltip],
  template: `
    <div
      class="fixed inset-x-0 flex gap-2"
      [style.top.px]="top()"
      [class.flex-row-reverse]="reverse()"
    >
      <button
        type="button"
        class="size-8 shrink-0"
        aria-label="Toggle"
        data-testid="trigger"
        [hlmTooltip]="tip()"
        [position]="position()"
      ></button>
      <a class="h-8" href="#" data-testid="neighbor">Tenants</a>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class HostComponent {
  readonly tip = signal(TIP);
  readonly position = signal<'top' | 'bottom'>('bottom');
  readonly top = signal(100);
  readonly reverse = signal(false);
}

/** 靠边按钮的提示留在上方或下方，不换到侧面盖住同一行相邻的控件。 */
describe('Tooltip next to the viewport edge', () => {
  beforeEach(async () => {
    await parkPointer();
    await page.viewport(400, 400);
    onTestFinished(async () => {
      await parkPointer();
      await page.viewport(1280, 800);
    });
  });

  const tooltip = () => document.querySelector<HTMLElement>('[role="tooltip"]');

  it.each([
    { edge: 'left', reverse: false, position: 'bottom', top: 100, side: 'bottom' },
    { edge: 'right', reverse: true, position: 'bottom', top: 100, side: 'bottom' },
    { edge: 'top left', reverse: false, position: 'top', top: 0, side: 'bottom' },
  ] as const)(
    'stays $side at the $edge edge, points at the trigger and leaves its neighbor clickable',
    async ({ reverse, position, top, side }) => {
      const fixture = TestBed.createComponent(HostComponent);
      fixture.componentInstance.reverse.set(reverse);
      fixture.componentInstance.position.set(position);
      fixture.componentInstance.top.set(top);
      await fixture.whenStable();
      const host = fixture.nativeElement as HTMLElement;
      const trigger = host.querySelector<HTMLElement>('[data-testid="trigger"]')!;
      const neighbor = host.querySelector<HTMLElement>('[data-testid="neighbor"]')!;

      await userEvent.hover(trigger);
      await expect.poll(() => tooltip()?.textContent?.trim()).toBe(TIP);
      await expect.poll(() => tooltip()!.dataset['side']).toBe(side);

      const button = trigger.getBoundingClientRect();
      const pane = tooltip()!.closest('.cdk-overlay-pane')!.getBoundingClientRect();
      expect(pane.top).toBeGreaterThanOrEqual(button.bottom);
      expect(pane.left).toBeGreaterThanOrEqual(8);
      expect(pane.right).toBeLessThanOrEqual(window.innerWidth - 8);
      const arrow = tooltip()!.querySelector('svg')!.getBoundingClientRect();
      const center = button.left + button.width / 2;
      // 按钮贴边时箭头让开提示的圆角，仍落在按钮的宽度内
      expect(Math.abs(arrow.left + arrow.width / 2 - center)).toBeLessThan(button.width / 2);

      await userEvent.hover(neighbor);
      await expect.poll(() => tooltip()).toBeNull();
    },
  );

  // 比视口还宽的提示在内部折行，两侧都留边距；长串（地址、标识）没有空格也不撑出去
  it.each([
    { content: 'a long sentence', text: `${TIP}. `.repeat(8).trim() },
    { content: 'an unbroken identifier', text: 'settlement'.repeat(12) },
  ])('keeps an 8px margin on both sides for $content', async ({ text }) => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.tip.set(text);
    await fixture.whenStable();

    await userEvent.hover(
      (fixture.nativeElement as HTMLElement).querySelector('[data-testid="trigger"]')!,
    );
    await expect.poll(() => tooltip()?.textContent?.trim()).toBe(text);

    const box = tooltip()!.getBoundingClientRect();
    expect(box.left).toBeGreaterThanOrEqual(8);
    expect(box.right).toBeLessThanOrEqual(window.innerWidth - 8);
    expect(tooltip()!.scrollWidth).toBeLessThanOrEqual(tooltip()!.clientWidth);
  });
});
