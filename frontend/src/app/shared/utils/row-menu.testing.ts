import { userEvent } from 'vitest/browser';

/**
 * 点开行操作菜单，按显示顺序读出可见项的图标名：分隔线记为 `|`，破坏性项（`variant="destructive"`）前缀 `!`。
 * 按图标而不是文案，读数不随语言与词条是否加载变化。读完再点触发器收起。
 * 用于钉住「菜单里破坏性项在分隔线之后」的列表规范。
 */
export async function readRowMenu(
  trigger: HTMLElement,
  settle: () => Promise<unknown>,
): Promise<string[]> {
  await clickStable(trigger);
  await expect.poll(() => trigger.getAttribute('aria-expanded')).toBe('true');
  await settle();
  const entries = [
    ...document.querySelectorAll<HTMLElement>(
      'hlm-dropdown-menu [hlmDropdownMenuItem], hlm-dropdown-menu hlm-dropdown-menu-separator',
    ),
  ].filter((entry) => entry.checkVisibility());
  const icons = entries.map((entry) => {
    if (entry.tagName === 'HLM-DROPDOWN-MENU-SEPARATOR') return '|';
    const icon = entry.querySelector('ng-icon')?.getAttribute('name') ?? '';
    return entry.getAttribute('variant') === 'destructive' ? `!${icon}` : icon;
  });
  // 再点一次触发器收起；等浮层里的菜单移除，下一次读数不会混入这一份
  await clickStable(trigger);
  await expect.poll(() => document.querySelector('hlm-dropdown-menu')).toBeNull();
  await settle();
  return icons;
}

/**
 * 真实点击：浏览器端按元素生成定位符，默认取所在行的可访问名；列收纳重排会改写行名，
 * 定位符就对不上了。临时挂一个唯一的 test id，定位只认它。
 */
async function clickStable(element: HTMLElement): Promise<void> {
  const original = element.getAttribute('data-testid');
  element.setAttribute('data-testid', `row-menu-probe-${crypto.randomUUID()}`);
  try {
    await userEvent.click(element);
  } finally {
    if (original === null) element.removeAttribute('data-testid');
    else element.setAttribute('data-testid', original);
  }
}
