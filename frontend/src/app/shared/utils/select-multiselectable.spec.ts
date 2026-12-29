import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HlmSelectImports } from '@spartan-ng/helm/select';
import { userEvent } from 'vitest/browser';

@Component({
  imports: [HlmSelectImports],
  template: `
    <hlm-select-multiple>
      <hlm-select-trigger aria-label="Roles">Roles</hlm-select-trigger>
      <hlm-select-content *hlmSelectPortal>
        <hlm-select-item value="admin">Admin</hlm-select-item>
      </hlm-select-content>
    </hlm-select-multiple>
    <hlm-select>
      <hlm-select-trigger aria-label="Role"><hlm-select-value /></hlm-select-trigger>
      <hlm-select-content *hlmSelectPortal>
        <hlm-select-item value="admin">Admin</hlm-select-item>
      </hlm-select-content>
    </hlm-select>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class Host {}

/** 列表框按所属选择框自己声明能否多选（helm 定制，见 docs/standards/frontend-spartan.md）。 */
describe('select listbox multi-selection', () => {
  it.each([
    { name: 'Roles', multiselectable: 'true' },
    { name: 'Role', multiselectable: null },
  ])('declares $multiselectable for "$name"', async ({ name, multiselectable }) => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const listbox = () => document.querySelector('[role="listbox"]');

    await userEvent.click(
      (fixture.nativeElement as HTMLElement).querySelector(
        `[role="combobox"][aria-label="${name}"]`,
      )!,
    );
    await expect.poll(listbox).not.toBeNull();
    expect(listbox()!.getAttribute('aria-multiselectable')).toBe(multiselectable);
  });
});
