import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { page, userEvent } from 'vitest/browser';

import { TruncatedTooltip } from '../../directives/truncated-tooltip';
import { focusWithKeyboard } from '../../utils/keyboard-focus.testing';
import { parkPointer } from '../../utils/pointer.testing';
import { STATUS_TONE_VARIANTS, StatusBadge } from './status-badge';

import type { StatusTone } from './status-badge';

@Component({
  selector: 'app-test-status-badge-host',
  imports: [StatusBadge],
  // 上下留白：命中检测只认视口内的点，按钮要能滚到视口中间
  template: `<div class="py-40">
      <app-status-badge [label]="label()" [tone]="tone()" [reason]="reason()" />
    </div>
    <p data-testid="elsewhere">Elsewhere</p>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class Host {
  readonly label = signal('Failed');
  readonly tone = signal<StatusTone>('destructive');
  readonly reason = signal<string | null>('Connection refused');
}

@Component({
  selector: 'app-test-narrow-status-badge-host',
  imports: [StatusBadge],
  template: `<div class="py-40">
      <div data-testid="cell" class="flex w-24">
        <app-status-badge truncate [label]="label()" tone="warning" [reason]="reason()" />
      </div>
    </div>
    <p data-testid="elsewhere">Elsewhere</p>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class NarrowHost {
  readonly label = signal('Waiting for manual review');
  readonly reason = signal<string | null>(null);
}

/** 窄列截断：单行、不撑破容器，完整文字经提示与可访问名称可得。 */
describe('StatusBadge truncate', () => {
  afterEach(async () => {
    await userEvent.keyboard('{Escape}');
  });

  async function render(reason: string | null, label = 'Waiting for manual review') {
    const fixture = TestBed.createComponent(NarrowHost);
    fixture.componentInstance.reason.set(reason);
    fixture.componentInstance.label.set(label);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const cell = root.querySelector<HTMLElement>('[data-testid="cell"]')!;
    const badge = root.querySelector<HTMLElement>('[data-slot="badge"]')!;
    const text = badge.querySelector<HTMLElement>('span')!;
    return { fixture, root, cell, badge, text };
  }

  const tooltip = () => document.querySelector('[role="tooltip"]');

  it.each([null, 'Rule engine timeout'])(
    'stays on one line inside the cell and offers the full label (%s)',
    async (reason) => {
      const { root, cell, badge, text } = await render(reason);

      expect(badge.getBoundingClientRect().right).toBeLessThanOrEqual(
        cell.getBoundingClientRect().right + 0.5,
      );
      const range = document.createRange();
      range.selectNodeContents(text);
      // 省略号单独成一个矩形，按行顶去重数行
      expect(new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size).toBe(1);
      expect(getComputedStyle(text).textOverflow).toBe('ellipsis');
      expect(text.scrollWidth).toBeGreaterThan(text.clientWidth);
      expect(text.textContent?.trim()).toBe('Waiting for manual review');

      const trigger =
        root.querySelector<HTMLElement>('[data-testid="status-badge-reason"]') ?? badge;
      await vi.waitFor(() => expect(trigger.tabIndex).toBe(0));
      await userEvent.hover(trigger);
      await vi.waitFor(() => expect(tooltip()?.textContent).toContain('Waiting for manual review'));
      if (reason) {
        // 先给完整状态，再给原因
        const content = tooltip()!.textContent!;
        expect(content.indexOf('Waiting for manual review')).toBeLessThan(content.indexOf(reason));
      }
    },
  );

  // 无原因分支：放得下时提示被截断指令禁用、不加 Tab 停靠点（有原因时触发按钮照常可聚焦）
  it('does not offer a tooltip or a tab stop when the label fits', async () => {
    const { fixture, badge, text } = await render(null, 'Idle');
    const tip = fixture.debugElement
      .query(By.directive(TruncatedTooltip))
      .injector.get(TruncatedTooltip);

    expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth);
    await vi.waitFor(() => expect(tip.truncated()).toBe(false));
    expect(badge.hasAttribute('tabindex')).toBe(false);
  });
});

/** 有原因时整枚徽章可聚焦、带 i 图标，悬停或聚焦显示原因，原因并进可访问名称；没有原因时是普通徽章。 */
describe('StatusBadge', () => {
  async function render(reason: string | null = 'Connection refused', label = 'Failed') {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.reason.set(reason);
    fixture.componentInstance.label.set(label);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    return {
      root,
      button: root.querySelector<HTMLButtonElement>('[data-testid="status-badge-reason"]'),
    };
  }

  it.each([
    ['neutral', 'secondary'],
    ['muted', 'outline'],
    ['warning', 'warning'],
    ['destructive', 'destructive'],
  ] as const)('renders the %s tone as the %s badge variant', async (tone, variant) => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.reason.set(null);
    fixture.componentInstance.tone.set(tone);
    await fixture.whenStable();
    const badge = (fixture.nativeElement as HTMLElement).querySelector('[data-slot="badge"]')!;

    expect(badge.getAttribute('data-variant')).toBe(variant);
    expect(STATUS_TONE_VARIANTS[tone]).toBe(variant);
    expect(badge.hasAttribute('appStatusDot')).toBe(true);
  });

  const tooltip = () => document.querySelector('[role="tooltip"]');
  const elsewhere = () => document.querySelector<HTMLElement>('[data-testid="elsewhere"]')!;

  afterEach(async () => {
    await userEvent.keyboard('{Escape}');
  });

  it('renders a plain status badge without a reason', async () => {
    const { root, button } = await render(null);

    expect(button).toBeNull();
    const badge = root.querySelector('[data-slot="badge"]')!;
    expect(badge.textContent?.trim()).toBe('Failed');
    expect(badge.getAttribute('data-variant')).toBe('destructive');
    expect(badge.querySelector('ng-icon')).toBeNull();
  });

  // 原因在可访问名称里而不是 aria-describedby：Brain Tooltip 收起时会删掉宿主的 aria-describedby，
  // 三个时点（悬停前、悬停中、收起后）读屏都要读得到原因
  it('keeps the reason in the accessible name before, during and after the tooltip', async () => {
    const { button } = await render();
    const name = () => button!.textContent?.replace(/\s+/g, ' ').trim();

    expect(button!.querySelector('ng-icon[name="lucideInfo"]')).not.toBeNull();
    expect(button!.querySelector('[data-slot="badge"]')?.textContent?.trim()).toBe('Failed');
    expect(name()).toBe('Failed Connection refused');

    await userEvent.hover(button!);
    await vi.waitFor(() => expect(tooltip()).not.toBeNull());
    expect(name()).toBe('Failed Connection refused');

    await userEvent.hover(elsewhere());
    await vi.waitFor(() => expect(tooltip()).toBeNull());
    expect(name()).toBe('Failed Connection refused');
    expect(button!.getAttribute('aria-describedby')).toBeNull();
  });

  it('shows the reason on hover and hides it when the pointer leaves', async () => {
    const { button } = await render();

    await userEvent.hover(button!);
    await vi.waitFor(() => expect(tooltip()?.textContent).toContain('Connection refused'));

    await userEvent.hover(elsewhere());
    await vi.waitFor(() => expect(tooltip()).toBeNull());
  });

  it('shows the reason on keyboard focus and hides it on Escape', async () => {
    await parkPointer();
    const { button } = await render();
    expect(tooltip()).toBeNull();

    await focusWithKeyboard(button!);
    await vi.waitFor(() => expect(tooltip()?.textContent).toContain('Connection refused'));

    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => expect(tooltip()).toBeNull());
  });

  it.each(['Connection refused', null])(
    'keeps the full status on one line at 390px (%s)',
    async (reason) => {
      await page.viewport(390, 844);
      onTestFinished(() => page.viewport(1280, 800));
      const label = '[Ŕéđéçöđé þéñđîñĝ]';
      const { root } = await render(reason, label);
      const badge = root.querySelector<HTMLElement>('[data-slot="badge"]')!;
      const range = document.createRange();
      range.selectNodeContents(badge.querySelector('span') ?? badge);

      expect(badge.textContent?.trim()).toBe(label);
      expect(range.getClientRects()).toHaveLength(1);
      expect(range.getBoundingClientRect().right).toBeLessThan(badge.getBoundingClientRect().right);
      expect(badge.scrollWidth).toBeLessThanOrEqual(badge.clientWidth);
    },
  );
});
