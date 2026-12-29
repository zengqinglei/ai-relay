import { ComponentFixture, TestBed } from '@angular/core/testing';
import { page, userEvent } from 'vitest/browser';

import { expectTouchTarget, setCoarsePointer } from '../../utils/coarse-pointer.testing';
import { FacetedFilter, FacetedFilterOption } from './faceted-filter';

describe('FacetedFilter', () => {
  const OPTIONS: FacetedFilterOption[] = [
    { value: 'admin', label: 'Administrator' },
    { value: 'member', label: 'Member' },
    { value: 'guest', label: 'Guest' },
  ];

  beforeEach(() => TestBed.configureTestingModule({ imports: [FacetedFilter] }));

  function createFilter(inputs: Record<string, unknown>): ComponentFixture<FacetedFilter> {
    const fixture = TestBed.createComponent(FacetedFilter);
    fixture.componentRef.setInput('label', 'Role');
    fixture.componentRef.setInput('options', OPTIONS);
    for (const [key, value] of Object.entries(inputs)) {
      fixture.componentRef.setInput(key, value);
    }
    fixture.detectChanges();
    fixture.componentInstance.state.set('open');
    fixture.detectChanges();
    return fixture;
  }

  const listbox = () => document.querySelector<HTMLElement>('[role="listbox"]');
  const search = () => document.querySelector<HTMLInputElement>('input[role="combobox"]');
  const optionEls = () => Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
  const optionBy = (label: string) => optionEls().find((o) => o.textContent?.includes(label));

  function press(
    fixture: ComponentFixture<FacetedFilter>,
    key: string,
    init: KeyboardEventInit = {},
  ): void {
    search()!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }));
    fixture.detectChanges();
  }

  afterEach(() => {
    document.querySelectorAll('.cdk-overlay-container').forEach((el) => (el.innerHTML = ''));
  });

  it.each([
    { value: 'missing', label: 'missing' },
    { value: false, label: 'false' },
  ])('keeps an absent selected value visible and clearable: $label', async ({ value, label }) => {
    const fixture = createFilter({ value });
    expect(fixture.componentInstance.hasSelection()).toBe(true);
    expect(fixture.nativeElement.textContent).toContain(label);
    const cleared = vi.fn();
    fixture.componentInstance.valueChange.subscribe(cleared);
    await page.getByRole('button', { name: 'Clear filter', exact: true }).click();
    expect(cleared).toHaveBeenCalledWith(null);
  });

  it('treats an empty value as nothing selected: no badge, no clear command', () => {
    const single = createFilter({ value: '' });
    expect(single.componentInstance.hasSelection()).toBe(false);
    expect(single.nativeElement.querySelector('[hlmBadge]')).toBeNull();
    expect(page.getByRole('button', { name: 'Clear filter', exact: true }).query()).toBeNull();

    const multiple = createFilter({ multiple: true, values: [''] });
    expect(multiple.componentInstance.hasSelection()).toBe(false);
    expect(multiple.nativeElement.querySelector('[hlmBadge]')).toBeNull();
  });

  it('keeps absent multiple values visible and clears them together', () => {
    const fixture = createFilter({ multiple: true, values: ['missing'] });
    expect(fixture.componentInstance.selectedOptions()).toEqual([
      { value: 'missing', label: 'missing' },
    ]);
    expect(fixture.componentInstance.hasSelection()).toBe(true);
    const cleared = vi.fn();
    fixture.componentInstance.valuesChange.subscribe(cleared);
    fixture.componentInstance.clear();
    expect(cleared).toHaveBeenCalledWith([]);
  });

  it('preserves option labels for stringified non-string multiple values', () => {
    const option: FacetedFilterOption = { value: false, label: 'Disabled' };
    const fixture = createFilter({ multiple: true, values: ['false'], options: [option] });
    expect(fixture.componentInstance.selectedOptions()).toEqual([option]);
    expect(fixture.nativeElement.textContent).toContain('Disabled');
    expect(optionBy('Disabled')?.getAttribute('aria-selected')).toBe('true');
  });

  it('gives the clear command a visible keyboard focus outside the listbox', async () => {
    createFilter({ value: 'admin' });
    const clear = page.getByRole('button', { name: 'Clear filter', exact: true });
    await page.getByRole('combobox').click();
    await userEvent.tab();
    await expect.element(clear).toHaveFocus();
    const element = clear.element() as HTMLElement;
    expect(listbox()!.contains(element)).toBe(false);
    expect(getComputedStyle(element).boxShadow).not.toBe('none');
  });

  it('declares a multi-selectable listbox owned by the search combobox', () => {
    const fixture = createFilter({ multiple: true, values: [] });

    expect(listbox()?.getAttribute('aria-multiselectable')).toBe('true');
    expect(search()?.getAttribute('aria-controls')).toBe(listbox()?.id);
    expect(listbox()?.id).toBeTruthy();
    // 输入会过滤候选集：必须声明 list 型自动补全（autocomplete="off" 只管浏览器表单填充）。
    expect(search()?.getAttribute('aria-autocomplete')).toBe('list');
    // 触发器打开的是 popover（dialog）：先确认元素存在，再精确断言语义与其受控元素一致。
    const trigger = document.querySelector<HTMLElement>('button[hlmpopovertrigger]');
    expect(trigger, 'popover trigger must render').not.toBeNull();
    expect(trigger!.getAttribute('aria-haspopup')).toBe('dialog');
    const controlledId = trigger!.getAttribute('aria-controls');
    expect(controlledId, 'trigger must reference the overlay').toBeTruthy();
    expect(document.getElementById(controlledId!)?.getAttribute('role')).toBe('dialog');

    fixture.componentRef.setInput('multiple', false);
    fixture.detectChanges();
    expect(listbox()?.getAttribute('aria-multiselectable')).toBeNull();
  });

  it('names the overlay dialog after the filter label', () => {
    const fixture = createFilter({ multiple: true, values: [] });

    // Brain 把 role="dialog" 设在 CDK overlay pane 上（不是内容元素），共享指令负责为其命名。
    const pane = document.querySelector('.cdk-overlay-pane[role="dialog"]');
    expect(pane, 'popover should render into a dialog overlay pane').not.toBeNull();
    expect(pane!.getAttribute('aria-label')).toBe('Role');

    fixture.componentRef.setInput('label', 'Status');
    fixture.detectChanges();
    expect(pane!.getAttribute('aria-label'), 'label changes must propagate to the pane').toBe(
      'Status',
    );
  });

  it('reports business selection through aria-selected in both modes', () => {
    const fixture = createFilter({ multiple: true, values: ['admin'] });
    expect(optionBy('Administrator')?.getAttribute('aria-selected')).toBe('true');
    expect(optionBy('Member')?.getAttribute('aria-selected')).toBe('false');

    fixture.componentRef.setInput('multiple', false);
    fixture.componentRef.setInput('value', 'guest');
    fixture.detectChanges();
    expect(optionBy('Guest')?.getAttribute('aria-selected')).toBe('true');
    expect(optionBy('Administrator')?.getAttribute('aria-selected')).toBe('false');
  });

  it('moves the keyboard active option without changing the selection', () => {
    const fixture = createFilter({ multiple: true, values: ['admin'] });
    const selectedBefore = optionEls().map((o) => o.getAttribute('aria-selected'));

    expect(search()?.getAttribute('aria-activedescendant')).toBe(optionEls()[0].id);
    press(fixture, 'ArrowDown');
    expect(search()?.getAttribute('aria-activedescendant')).toBe(optionEls()[1].id);
    press(fixture, 'End');
    expect(search()?.getAttribute('aria-activedescendant')).toBe(optionEls()[2].id);
    press(fixture, 'ArrowDown'); // 环绕回首项
    expect(search()?.getAttribute('aria-activedescendant')).toBe(optionEls()[0].id);
    press(fixture, 'ArrowUp'); // 环绕到末项
    expect(search()?.getAttribute('aria-activedescendant')).toBe(optionEls()[2].id);

    expect(optionEls().map((o) => o.getAttribute('aria-selected'))).toEqual(selectedBefore);
  });

  it('toggles the active option with Enter and keeps the multi-select panel open', () => {
    const fixture = createFilter({ multiple: true, values: ['admin'] });
    let emitted: string[] | null = null;
    fixture.componentInstance.valuesChange.subscribe((values) => (emitted = values));

    press(fixture, 'ArrowDown');
    press(fixture, 'Enter');

    expect(emitted!).toEqual(['admin', 'member']);
    expect(fixture.componentInstance.state()).toBe('open');
  });

  it('ignores keys composed by an IME so confirming a candidate never selects', () => {
    const fixture = createFilter({ multiple: true, values: ['admin'] });
    let emitted: string[] | null = null;
    fixture.componentInstance.valuesChange.subscribe((values) => (emitted = values));

    press(fixture, 'ArrowDown', { isComposing: true });
    expect(search()?.getAttribute('aria-activedescendant')).toBe(optionEls()[0].id);

    press(fixture, 'Enter', { isComposing: true });
    expect(emitted).toBeNull();
    expect(fixture.componentInstance.state()).toBe('open');

    // 合成结束后按键恢复正常。
    press(fixture, 'Enter');
    expect(emitted!).toEqual([]);
  });

  it('keeps the empty state outside the listbox so it only contains options', () => {
    const fixture = createFilter({ multiple: true, values: [] });

    const input = search()!;
    input.value = 'zzz-no-match';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(optionEls().length).toBe(0);
    expect(listbox()?.children.length).toBe(0);
    const empty = Array.from(document.querySelectorAll('.cdk-overlay-container div')).find(
      (el) => el.textContent?.trim() === 'No results',
    );
    expect(empty, 'empty state should still render').toBeDefined();
    expect(listbox()?.contains(empty!)).toBe(false);
  });

  it('emits the single-select value on click and closes the panel', () => {
    const fixture = createFilter({ value: null });
    let emitted: unknown = 'untouched';
    fixture.componentInstance.valueChange.subscribe((value) => (emitted = value));

    optionBy('Guest')?.click();
    fixture.detectChanges();

    expect(emitted).toBe('guest');
    expect(fixture.componentInstance.state()).toBe('closed');
  });

  it('filters options by the search query and resets the active option', () => {
    const fixture = createFilter({ multiple: true, values: [] });

    press(fixture, 'End');
    expect(search()?.getAttribute('aria-activedescendant')).toBe(optionEls()[2].id);

    const input = search()!;
    input.value = 'mem';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(optionEls().length).toBe(1);
    expect(optionEls()[0].textContent).toContain('Member');
    expect(search()?.getAttribute('aria-activedescendant')).toBe(optionEls()[0].id);
  });

  it('keeps the clear command outside the listbox and free of option semantics', () => {
    createFilter({ multiple: true, values: ['admin'] });

    const clear = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Clear filter'),
    );
    expect(clear, 'clear button should render when a selection exists').toBeDefined();
    expect(clear?.getAttribute('role')).toBeNull();
    expect(listbox()?.contains(clear!)).toBe(false);
  });

  it('renders options without nested interactive elements', () => {
    createFilter({ multiple: true, values: ['admin'] });

    for (const option of optionEls()) {
      expect(
        option.querySelector('button, input, [tabindex], [role="checkbox"]'),
        `option "${option.textContent?.trim()}" must not nest interactive elements`,
      ).toBeNull();
    }
  });

  // 已选项是分类标签：用中性变体，主色留给主操作
  it('shows the selection on the trigger as neutral badges in both modes', () => {
    const badges = (fixture: ComponentFixture<FacetedFilter>) =>
      visibleBadges(fixture).map((b) => [b.textContent?.trim(), b.getAttribute('data-variant')]);

    const multi = createFilter({ multiple: true, values: ['admin', 'member', 'guest'] });
    expect(badges(multi)).toEqual([
      ['Administrator', 'secondary'],
      ['Member', 'secondary'],
      ['+1', 'secondary'],
    ]);

    const single = createFilter({ value: 'guest' });
    expect(badges(single)).toEqual([['Guest', 'secondary']]);
  });

  it('uses a distinct checked background in dark mode', () => {
    document.documentElement.classList.add('dark');
    try {
      createFilter({ multiple: true, values: ['admin'] });
      const graphic = (label: string) =>
        optionBy(label)?.querySelector<HTMLElement>('span[aria-hidden]');
      const checked = getComputedStyle(graphic('Administrator')!).backgroundColor;
      const unchecked = getComputedStyle(graphic('Member')!).backgroundColor;
      expect(checked).not.toBe(unchecked);
    } finally {
      document.documentElement.classList.remove('dark');
    }
  });

  const visibleBadges = (fixture: ComponentFixture<FacetedFilter>) =>
    Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('[data-slot="badge"]'),
    ).filter((b) => b.checkVisibility());

  // 与 shadcn data-table 一致：窄屏放不下 2 枚 Badge，只显示已选数量
  it('shows only the selection count below the lg breakpoint', async () => {
    onTestFinished(() => page.viewport(1280, 800));
    const fixture = createFilter({ multiple: true, values: ['admin', 'member', 'guest'] });

    await page.viewport(390, 844);
    expect(visibleBadges(fixture).map((b) => b.textContent?.trim())).toEqual(['3']);

    await page.viewport(1280, 800);
    expect(visibleBadges(fixture).map((b) => b.textContent?.trim())).toEqual([
      'Administrator',
      'Member',
      '+1',
    ]);
  });

  // 长标签与长选项在按钮里截断，按钮不超出容器
  it('truncates a long label and selection inside the button instead of overflowing', () => {
    const long = 'Authorized integration administrators of the platform';
    const fixture = TestBed.createComponent(FacetedFilter);
    fixture.componentRef.setInput('label', long);
    fixture.componentRef.setInput('options', [{ value: 'x', label: long }]);
    fixture.componentRef.setInput('value', 'x');
    const host = fixture.nativeElement as HTMLElement;
    const container = document.createElement('div');
    container.style.width = '240px';
    container.style.display = 'flex';
    document.body.append(container);
    onTestFinished(() => container.remove());
    container.append(host);
    fixture.detectChanges();

    const button = host.querySelector<HTMLElement>('button')!;
    expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(
      container.getBoundingClientRect().right + 0.5,
    );
    for (const text of host.querySelectorAll<HTMLElement>('.truncate')) {
      expect(text.scrollWidth, text.textContent ?? '').toBeGreaterThan(text.clientWidth);
    }
  });

  const panel = () => document.querySelector<HTMLElement>('[data-slot="popover-content"]')!;
  const labelled = (...labels: string[]) =>
    labels.map((label, index) => ({ value: `${index}`, label }));

  it('sizes the panel to its options between 200px and 320px', () => {
    const widthFor = (label: string) => {
      const fixture = createFilter({ options: labelled(label) });
      const width = panel().getBoundingClientRect().width;
      fixture.destroy();
      return width;
    };

    expect(widthFor('Yes')).toBe(200);
    const medium = widthFor('Changed permissions for the role');
    expect(medium).toBeGreaterThan(200);
    expect(medium).toBeLessThan(320);
    expect(widthFor('Outbound subscription … was disabled automatically after failures')).toBe(320);
  });

  it('keeps the opening width while the search narrows the options', () => {
    const fixture = createFilter({ options: labelled('Yes', 'Changed permissions for the role') });
    const width = panel().getBoundingClientRect().width;
    expect(width).toBeGreaterThan(200);

    const height = optionEls()[1].offsetHeight;
    const input = search()!;
    for (const keyword of ['yes', 'changed']) {
      input.value = keyword;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();

      expect(optionEls()).toHaveLength(1);
      expect(panel().getBoundingClientRect().width).toBe(Math.ceil(width));
    }
    // 定宽后最长的选项仍是一行
    expect(optionEls()[0].offsetHeight).toBe(height);
  });

  it('stays inside a viewport narrower than its maximum', async () => {
    onTestFinished(() => page.viewport(1280, 800));
    await page.viewport(300, 600);
    createFilter({
      options: labelled('Outbound subscription … was disabled automatically after failures'),
    });

    await expect
      .poll(() => panel().getBoundingClientRect().right)
      .toBeLessThanOrEqual(document.documentElement.clientWidth - 8);
    expect(panel().getBoundingClientRect().left).toBeGreaterThanOrEqual(8);
  });

  // 面板里的选项没有别的全文入口：长选项折行而不是截断，折行时勾选位与图标不被挤窄、各行文字仍对齐
  it('wraps a long option without squeezing its icons', () => {
    const long = 'Operations, logging and data retention administrator of the platform';
    createFilter({
      options: [
        { value: 'ops', label: long, icon: 'lucideCheck' },
        { value: 'all', label: 'All', icon: 'lucideCheck' },
      ],
    });

    const label = (text: string) =>
      Array.from(optionBy(text)!.querySelectorAll('span')).find((s) => s.textContent === text)!;
    expect(label(long).scrollWidth).toBeLessThanOrEqual(label(long).clientWidth);
    expect(label(long).getBoundingClientRect().height).toBeGreaterThan(
      parseFloat(getComputedStyle(label(long)).lineHeight),
    );
    const iconWidths = (text: string) =>
      Array.from(optionBy(text)!.querySelectorAll('ng-icon')).map(
        (icon) => icon.getBoundingClientRect().width,
      );
    expect(iconWidths('All')).toHaveLength(2);
    expect(iconWidths(long)).toEqual(iconWidths('All'));
    expect(label(long).getBoundingClientRect().left).toBe(
      label('All').getBoundingClientRect().left,
    );
  });

  describe('under a coarse pointer', () => {
    afterEach(async () => {
      await setCoarsePointer(false);
    });

    // 清除按钮是 Spartan 按钮，尺寸由 coarse-pointer.spec 的共享代表覆盖；这里只量组件自己补的目标
    it('gives the search box and options 44px targets', async () => {
      await setCoarsePointer(true);
      createFilter({ multiple: true, values: ['admin'] });

      const group = search()!.closest<HTMLElement>('hlm-input-group')!;
      expect(group.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
      // 输入框撑满框内高度（减去上下边框），点在框里任一高度都落在输入框上
      expect(search()!.getBoundingClientRect().height).toBeGreaterThanOrEqual(42);
      expectTouchTarget(optionBy('Member')!);
    });
  });
});
