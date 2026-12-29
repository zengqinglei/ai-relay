import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { expectTouchTarget, setCoarsePointer, tapAt } from '../../utils/coarse-pointer.testing';
import { StatusBadge } from './status-badge';

@Component({
  selector: 'app-test-touch-status-badge-host',
  imports: [StatusBadge],
  template: `<div class="py-40">
      <app-status-badge label="Failed" tone="destructive" reason="Connection refused" />
    </div>
    <button type="button">Elsewhere</button>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class Host {}

@Component({
  selector: 'app-test-touch-narrow-status-badge-host',
  imports: [StatusBadge],
  template: `<div class="py-40">
    <div data-testid="cell" class="flex w-24">
      <app-status-badge
        truncate
        label="Waiting for manual review"
        tone="warning"
        reason="Rule engine timeout after several retries"
      />
    </div>
  </div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class NarrowHost {}

describe('StatusBadge on a touch screen', () => {
  afterEach(async () => {
    await setCoarsePointer(false);
  });

  it('opens beside the badge and closes on another tap or an outside tap', async () => {
    await setCoarsePointer(true);
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const trigger = root.querySelector<HTMLButtonElement>('[data-testid="status-badge-reason"]')!;
    const outside = root.querySelector<HTMLButtonElement>(':scope > button')!;
    const panel = () => document.querySelector<HTMLElement>('[data-slot="popover-content"]');
    const openDetails = vi.fn();
    root.addEventListener('click', openDetails);

    expectTouchTarget(trigger);
    const tapBadge = () => tapAt(trigger, 0, 0);
    await tapBadge();
    await expect.poll(() => panel()?.textContent?.trim()).toBe('Connection refused');
    const anchor = trigger.getBoundingClientRect();
    const popover = panel()!.getBoundingClientRect();
    expect(Math.abs(popover.left - anchor.left)).toBeLessThan(12);
    expect(popover.top - anchor.bottom).toBeLessThan(12);
    expect(popover.top).toBeGreaterThanOrEqual(anchor.bottom);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(
      document.getElementById(trigger.getAttribute('aria-describedby')!)?.textContent?.trim(),
    ).toBe('Connection refused');

    await tapBadge();
    await expect.poll(panel).toBeNull();
    await tapBadge();
    await expect.poll(panel).not.toBeNull();
    expect(openDetails).not.toHaveBeenCalled();
    await tapAt(outside, 0, 0);
    await expect.poll(panel).toBeNull();
  });

  // 窄列截断：宿主、弹层包装与按钮都不越过单元格，文字省略，命中仍够 44px；点按先给完整状态再给原因
  it('stays inside a narrow cell and shows the full status before the reason', async () => {
    await setCoarsePointer(true);
    const fixture = TestBed.createComponent(NarrowHost);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const cell = root.querySelector<HTMLElement>('[data-testid="cell"]')!.getBoundingClientRect();
    const trigger = root.querySelector<HTMLButtonElement>('[data-testid="status-badge-reason"]')!;
    const layers = [
      root.querySelector<HTMLElement>('app-status-badge')!,
      root.querySelector<HTMLElement>('hlm-popover')!,
      trigger,
    ];
    const text = trigger.querySelector<HTMLElement>('[data-slot="badge"] > span')!;

    for (const layer of layers) {
      expect(layer.getBoundingClientRect().right).toBeLessThanOrEqual(cell.right + 0.5);
    }
    const range = document.createRange();
    range.selectNodeContents(text);
    // 省略号单独成一个矩形，按行顶去重数行
    expect(new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size).toBe(1);
    expect(getComputedStyle(text).textOverflow).toBe('ellipsis');
    expect(text.scrollWidth).toBeGreaterThan(text.clientWidth);
    expectTouchTarget(trigger);

    await tapAt(trigger, 0, 0);
    const panel = () => document.querySelector<HTMLElement>('[data-slot="popover-content"]');
    await expect.poll(() => panel()?.textContent).toContain('Rule engine timeout');
    const content = panel()!.textContent!;
    expect(content).toContain('Waiting for manual review');
    expect(content.indexOf('Waiting for manual review')).toBeLessThan(
      content.indexOf('Rule engine timeout'),
    );
    await tapAt(trigger, 0, 0);
    await expect.poll(panel).toBeNull();
  });
});
