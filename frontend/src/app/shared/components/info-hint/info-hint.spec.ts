import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';
import { page, userEvent } from 'vitest/browser';

import { expectTouchTarget, setCoarsePointer, tapAt } from '../../utils/coarse-pointer.testing';
import { focusWithKeyboard } from '../../utils/keyboard-focus.testing';
import { parkPointer } from '../../utils/pointer.testing';
import { InfoHint } from './info-hint';

@Component({
  selector: 'app-test-info-hint-host',
  imports: [InfoHint],
  // 上下留白：命中检测只认视口内的点，按钮要能滚到视口中间
  template: `<div class="py-40">
      <h3 class="flex items-center gap-1">Email <app-info-hint text="Applies everywhere" /></h3>
    </div>
    <p data-testid="elsewhere">Elsewhere</p>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class Host {}

// 与设置页面板标题同一结构：图标随宿主行的 items-center 与标题居中
@Component({
  selector: 'app-test-info-hint-title-row',
  imports: [InfoHint],
  template: `<div class="flex items-center gap-1">
    <h3 class="text-base leading-none font-medium">Email</h3>
    <app-info-hint text="Applies everywhere" />
  </div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class TitleRow {}

@Component({
  selector: 'app-test-info-hint-paragraph',
  imports: [InfoHint],
  template: `<p class="w-[40rem]">
    <span data-testid="before">Before</span><app-info-hint text="Hint" /><span data-testid="after"
      >After</span
    >
  </p>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class Paragraph {}

// 弹层打开时页面上还有另一个带 Tooltip 的元素
@Component({
  selector: 'app-test-info-hint-neighbor',
  imports: [InfoHint, HlmTooltipImports],
  template: `<div class="flex gap-8 py-40">
    <app-info-hint text="Applies everywhere" />
    <button type="button" data-testid="neighbor" hlmTooltip="Neighbor tip">Neighbor</button>
  </div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class Neighbor {}

// 贴视口左缘或右缘、上方没有留白的图标，说明是没有断点的长值（地址、客户端标识）
const LONG_HINT = `client${'a1b2c3d4e5'.repeat(12)}`;

@Component({
  selector: 'app-test-info-hint-edge',
  imports: [InfoHint],
  template: `<div
      class="flex"
      [class.justify-end]="end"
      [class.h-svh]="middle"
      [class.items-center]="middle"
    >
      <app-info-hint [text]="text" />
    </div>
    @if (tall) {
      <div class="h-[200vh]"></div>
    }`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class Edge {
  end = false;
  middle = false;
  tall = false;
  readonly text = LONG_HINT;
}

/**
 * 说明对鼠标与键盘走 Tooltip：悬停或聚焦时紧贴图标显示，Escape 收起；点按（含触屏，Tooltip 不响应触摸）打开同文的
 * Popover，再点一次、点别处或 Escape 收起，打开期间不出 Tooltip。触屏目标不小于 44px。
 */
describe('InfoHint', () => {
  async function render(): Promise<HTMLButtonElement> {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    return (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      '[data-testid="info-hint"]',
    )!;
  }

  const tooltip = () => document.querySelector('[role="tooltip"]');
  const popover = () => document.querySelector('[data-testid="info-hint-popover"]');
  // 移到页面别处：不用 unhover，它把指针挪去的位置可能正好落在说明上
  const elsewhere = () => document.querySelector<HTMLElement>('[data-testid="elsewhere"]')!;

  afterEach(async () => {
    await setCoarsePointer(false);
    await userEvent.keyboard('{Escape}');
  });

  // 说明锚定在图标旁（放不下时 Tooltip 自行换边），不落到视口别处。量浮层面板：内容入场动画带位移
  it('shows the hint next to the icon on hover and hides it when the pointer leaves', async () => {
    const button = await render();

    await userEvent.hover(button);
    await vi.waitFor(() => expect(tooltip()?.textContent).toContain('Applies everywhere'));
    const icon = button.getBoundingClientRect();
    const hint = tooltip()!.closest('.cdk-overlay-pane')!.getBoundingClientRect();
    const gap = Math.max(
      hint.left - icon.right,
      icon.left - hint.right,
      hint.top - icon.bottom,
      icon.top - hint.bottom,
    );
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(16);

    await userEvent.hover(elsewhere());
    await vi.waitFor(() => expect(tooltip()).toBeNull());
  });

  it('shows the hint on keyboard focus and hides it on Escape', async () => {
    // 提示须由焦点打开：先停车并确认没有悬停出的提示
    await parkPointer();
    const button = await render();
    expect(tooltip()).toBeNull();

    await focusWithKeyboard(button);
    await vi.waitFor(() => expect(tooltip()?.textContent).toContain('Applies everywhere'));

    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => expect(tooltip()).toBeNull());
  });

  // 按钮带 -my-2 比所在标题行高：量的是它在标题里的命中区不被裁、不被邻项盖住，按钮尺寸本身由 coarse-pointer.spec 的共享代表覆盖
  it('keeps a full 44px hit area inside its heading on coarse pointers', async () => {
    await setCoarsePointer(true);
    const button = await render();

    expectTouchTarget(button);
  });

  it('centers the icon on the row it sits in', async () => {
    const fixture = TestBed.createComponent(TitleRow);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const center = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return rect.top + rect.height / 2;
    };

    expect(center(root.querySelector('svg')!)).toBeCloseTo(center(root.querySelector('h3')!), 0);
  });

  // 嵌在文字里时只占图标宽度，前后文字留在同一行
  it('stays inline inside running text', async () => {
    const fixture = TestBed.createComponent(Paragraph);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const rect = (selector: string) => root.querySelector(selector)!.getBoundingClientRect();

    expect(rect('app-info-hint').width).toBeLessThanOrEqual(44);
    expect(rect('[data-testid="after"]').top).toBe(rect('[data-testid="before"]').top);
  });

  // 鼠标点按：悬停时已出的 Tooltip 收起，换成同文的 Popover；再点一次收起
  it('swaps the tooltip for a popover with the same text on click', async () => {
    const button = await render();

    await userEvent.hover(button);
    await vi.waitFor(() => expect(tooltip()?.textContent).toContain('Applies everywhere'));
    await userEvent.click(button);

    await vi.waitFor(() => expect(popover()?.textContent).toContain('Applies everywhere'));
    await vi.waitFor(() => expect(tooltip()).toBeNull());
    // 打开期间悬停也不再出 Tooltip
    await userEvent.hover(elsewhere());
    await userEvent.hover(button);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(tooltip()).toBeNull();

    await userEvent.click(button);
    await vi.waitFor(() => expect(popover()).toBeNull());
    await parkPointer();
  });

  // 触屏点按打开 Popover（Tooltip 不响应触摸），点别处收起；Escape 同样收起
  it('opens the popover on a touch tap and closes it on an outside tap or Escape', async () => {
    // 上一个用例的物理指针还停在图标的位置：先移开，免得新图标一出现就收到悬停
    await parkPointer();
    await setCoarsePointer(true);
    const button = await render();

    await tapAt(button, 0, 0);
    await vi.waitFor(() => expect(popover()?.textContent).toContain('Applies everywhere'));
    // 点按可能让按钮带上 focus-visible、先弹出 Tooltip；浮层打开后它按收起延迟关闭，不与浮层并存
    await vi.waitFor(() => expect(tooltip()).toBeNull());

    await tapAt(elsewhere(), 0, 0);
    await vi.waitFor(() => expect(popover()).toBeNull());

    await tapAt(button, 0, 0);
    await vi.waitFor(() => expect(popover()).not.toBeNull());
    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => expect(popover()).toBeNull());
  });

  // 鼠标点开的弹层焦点留在图标上（不自动聚焦），Escape 同样要收起并把焦点留在图标（WAI-ARIA 对话框模式）
  it('closes the clicked popover on Escape and keeps focus on the icon', async () => {
    await parkPointer();
    const button = await render();

    // 真实鼠标先悬停出 Tooltip 再点开
    await userEvent.hover(button);
    await vi.waitFor(() => expect(tooltip()).not.toBeNull());
    await userEvent.click(button);
    await vi.waitFor(() => expect(popover()).not.toBeNull());
    await userEvent.keyboard('{Escape}');

    await vi.waitFor(() => expect(popover()).toBeNull());
    expect(document.activeElement).toBe(button);
    await parkPointer();
  });

  // 打开方式与 Tooltip 并存的几种顺序，连续执行不等待：Escape 都收起弹层并把焦点留在图标
  it.each(['hover then click', 'keyboard focus then Enter', 'keyboard focus then Space'])(
    'closes the popover on Escape right after opening it (%s)',
    async (sequence) => {
      await parkPointer();
      const button = await render();

      if (sequence === 'hover then click') {
        await userEvent.hover(button);
        await userEvent.click(button);
      } else {
        await focusWithKeyboard(button);
        await userEvent.keyboard(sequence.endsWith('Enter') ? '{Enter}' : ' ');
      }
      // 弹层确已打开（不等待，保持触发后直接按 Escape 的时序）
      expect(button.getAttribute('aria-expanded')).toBe('true');
      await userEvent.keyboard('{Escape}');

      await vi.waitFor(() => expect(popover()).toBeNull());
      expect(document.activeElement).toBe(button);
      await parkPointer();
    },
  );

  it('closes the popover on Escape while another tooltip is showing', async () => {
    await parkPointer();
    const fixture = TestBed.createComponent(Neighbor);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const button = root.querySelector<HTMLButtonElement>('[data-testid="info-hint"]')!;

    await userEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    await userEvent.hover(root.querySelector<HTMLElement>('[data-testid="neighbor"]')!);
    await vi.waitFor(() => expect(tooltip()?.textContent).toContain('Neighbor tip'));
    expect(popover()).not.toBeNull();
    await userEvent.keyboard('{Escape}');

    await vi.waitFor(() => expect(popover()).toBeNull());
    expect(document.activeElement).toBe(button);
    await parkPointer();
  });

  // 窄视口里图标贴左缘或右缘、上方无留白时，Tooltip 与弹层都在视口内，四边至少留 8px
  it.each([
    [320, false],
    [320, true],
    [360, false],
    [360, true],
  ])(
    'keeps tooltip and popover inside a %ipx viewport (icon at the end: %s)',
    async (width, end) => {
      await parkPointer();
      await page.viewport(width, 640);
      onTestFinished(() => page.viewport(1280, 800));
      const fixture = TestBed.createComponent(Edge);
      fixture.componentInstance.end = end;
      await fixture.whenStable();
      const button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
        '[data-testid="info-hint"]',
      )!;
      // 图标真正贴边：上方没有留白，左或右紧贴视口
      const icon = button.getBoundingClientRect();
      expect(icon.top).toBeLessThan(8);
      expect(end ? width - icon.right : icon.left).toBeLessThan(1);
      const expectInside = (element: Element) => {
        const rect = element.closest('.cdk-overlay-pane')!.getBoundingClientRect();
        expect(rect.left).toBeGreaterThanOrEqual(8);
        expect(rect.top).toBeGreaterThanOrEqual(8);
        expect(rect.right).toBeLessThanOrEqual(window.innerWidth - 8);
        expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight - 8);
      };

      await focusWithKeyboard(button);
      await vi.waitFor(() => expect(tooltip()?.textContent).toContain(LONG_HINT));
      expectInside(tooltip()!);
      button.blur();
      await vi.waitFor(() => expect(tooltip()).toBeNull());

      await userEvent.click(button);
      await vi.waitFor(() => expect(popover()?.textContent).toContain(LONG_HINT));
      expectInside(popover()!);
      await userEvent.keyboard('{Escape}');
      await vi.waitFor(() => expect(popover()).toBeNull());
      await parkPointer();
    },
  );

  // 右缘、垂直居中的图标：长 Tooltip 左右放不下时留在上方或下方并平移回视口，不换到左侧盖住同一行的内容
  it('keeps a long tooltip above or below an icon at the edge, 8px inside the viewport', async () => {
    await parkPointer();
    await page.viewport(320, 640);
    onTestFinished(() => page.viewport(1280, 800));
    const fixture = TestBed.createComponent(Edge);
    Object.assign(fixture.componentInstance, { end: true, middle: true });
    await fixture.whenStable();
    const button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      '[data-testid="info-hint"]',
    )!;
    const icon = button.getBoundingClientRect();
    expect(320 - icon.right).toBeLessThan(1);
    expect(Math.abs(icon.top + icon.height / 2 - 320)).toBeLessThan(2);

    await focusWithKeyboard(button);
    await vi.waitFor(() => expect(tooltip()?.textContent).toContain(LONG_HINT));
    const pane = tooltip()!.closest('.cdk-overlay-pane')!;
    const rect = pane.getBoundingClientRect();
    expect(rect.bottom <= icon.top || rect.top >= icon.bottom).toBe(true);
    expect(rect.left).toBeGreaterThanOrEqual(8);
    expect(rect.top).toBeGreaterThanOrEqual(8);
    expect(rect.right).toBeLessThanOrEqual(window.innerWidth - 8);
    expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight - 8);
    button.blur();
    await vi.waitFor(() => expect(tooltip()).toBeNull());
  });

  // 打开后滚动页面：面板沿用首次的边距修正、随图标移动，图标滚出顶部时面板跟着出去，不被夹在视口里
  it('moves the popover together with the icon when the page scrolls', async () => {
    await parkPointer();
    await page.viewport(320, 640);
    onTestFinished(() => page.viewport(1280, 800));
    const fixture = TestBed.createComponent(Edge);
    Object.assign(fixture.componentInstance, { tall: true });
    await fixture.whenStable();
    onTestFinished(() => window.scrollTo(0, 0));
    const button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      '[data-testid="info-hint"]',
    )!;
    const offset = () => {
      const pane = popover()!.closest('.cdk-overlay-pane')!.getBoundingClientRect();
      const icon = button.getBoundingClientRect();
      return { x: pane.left - icon.left, y: pane.top - icon.top, top: pane.top };
    };

    await userEvent.click(button);
    await vi.waitFor(() => expect(popover()?.textContent).toContain(LONG_HINT));
    const before = offset();
    // 贴左缘的图标让面板经过了修正
    expect(popover()!.closest<HTMLElement>('.cdk-overlay-pane')!.style.translate).not.toBe('');

    window.scrollBy(0, 300);
    await vi.waitFor(() => {
      const after = offset();
      expect(after.x).toBeCloseTo(before.x, 0);
      expect(after.y).toBeCloseTo(before.y, 0);
      expect(after.top).toBeLessThan(0);
    });
    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => expect(popover()).toBeNull());
  });

  it('names the button with the hint for screen readers', async () => {
    const button = await render();

    expect(button.getAttribute('aria-label')).toBe('Applies everywhere');
  });
});
