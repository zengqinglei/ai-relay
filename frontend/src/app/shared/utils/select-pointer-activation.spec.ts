import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HlmSelectImports } from '@spartan-ng/helm/select';
import { userEvent } from 'vitest/browser';

const OPTIONS = Array.from({ length: 60 }, (_, index) => `${index + 1}`);
const CURRENT = '45';

/**
 * 选项只随真实移动的指针激活（helm 定制，见 docs/standards/frontend-spartan.md）：列表按键盘打开、
 * 滚到当前值后，选项移到静止的指针下，浏览器只补发 pointerover/mouseenter，活动项仍是当前值。
 */
@Component({
  selector: 'app-test-host',
  imports: [HlmSelectImports],
  template: `
    <hlm-select [value]="current">
      <hlm-select-trigger aria-label="Number">
        <hlm-select-value />
      </hlm-select-trigger>
      <hlm-select-content *hlmSelectPortal>
        @for (option of options; track option) {
          <hlm-select-item [value]="option">{{ option }}</hlm-select-item>
        }
      </hlm-select-content>
    </hlm-select>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class TestHost {
  protected readonly options = OPTIONS;
  protected readonly current = CURRENT;
}

describe('select pointer activation', () => {
  const text = (element: Element) => element.textContent?.trim() ?? '';
  const option = (value: string) =>
    Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (element) => text(element) === value,
    );

  it('keeps the current value active when the list opens under a resting pointer', async () => {
    const fixture = TestBed.createComponent(TestHost);
    await fixture.whenStable();
    const trigger = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
      '[role="combobox"]',
    )!;
    const activeOption = () => {
      const id = trigger.getAttribute('aria-activedescendant');
      return id ? text(document.getElementById(id) ?? document.body) : null;
    };
    const open = async () => {
      trigger.focus();
      await userEvent.keyboard('{Enter}');
      await expect.poll(activeOption).toBe(CURRENT);
    };
    const above = `${Number(CURRENT) - 2}`;

    // 量出列表滚到当前值后上方第二项的位置，关掉列表，把指针停在那里
    await open();
    const rect = option(above)!.getBoundingClientRect();
    await userEvent.keyboard('{Escape}');
    await expect.poll(() => option(above)).toBeUndefined();
    const spot = document.createElement('div');
    Object.assign(spot.style, {
      position: 'fixed',
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
    document.body.append(spot);
    await userEvent.hover(spot);
    spot.remove();

    // 等指针下的选项收到边界事件后再断言，不靠等待时长
    const entered: string[] = [];
    const record = (event: Event) => {
      const target = (event.target as HTMLElement).closest<HTMLElement>('[role="option"]');
      if (target) entered.push(text(target));
    };
    document.addEventListener('pointerover', record, true);
    try {
      await open();
      await expect.poll(() => entered).toContain(above);
    } finally {
      document.removeEventListener('pointerover', record, true);
    }
    expect(activeOption()).toBe(CURRENT);

    await userEvent.keyboard('{ArrowUp}');
    expect(activeOption()).toBe(`${Number(CURRENT) - 1}`);

    // 指针真实移动时仍按指针激活
    await userEvent.hover(option(`${Number(CURRENT) - 3}`)!);
    expect(activeOption()).toBe(`${Number(CURRENT) - 3}`);
    await userEvent.keyboard('{Escape}');
  });
});
