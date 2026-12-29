import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { fitItems, OverflowFit } from './overflow-fit';

describe('fitItems', () => {
  it('keeps every item while the row fits, without reserving room for the menu', () => {
    expect(fitItems([100, 100, 100], 4, 60, 308, 0)).toEqual([0, 1, 2]);
  });

  it('drops items from the end and leaves room for the menu', () => {
    expect(fitItems([100, 100, 100], 4, 60, 307, 0)).toEqual([0, 1]);
    expect(fitItems([100, 100, 100], 4, 60, 267, 0)).toEqual([0]);
  });

  it('keeps the selected item in the row, in its original order', () => {
    expect(fitItems([100, 100, 100, 100], 4, 60, 300, 3)).toEqual([0, 3]);
    expect(fitItems([100, 100, 100, 100], 4, 60, 120, 2)).toEqual([2]);
  });

  it('works without a selected item', () => {
    expect(fitItems([100, 100, 100], 4, 60, 200, -1)).toEqual([0]);
  });
});

@Component({
  imports: [OverflowFit],
  template: `<div
    style="position: relative"
    [style.width.px]="width()"
    [appOverflowFit]="selected()"
    #fit="appOverflowFit"
  >
    <div data-overflow-ruler style="display: flex; column-gap: 4px; height: 0; overflow: hidden">
      @for (size of sizes(); track $index) {
        <span data-overflow-item style="flex-shrink: 0" [style.width.px]="size"></span>
      }
      <span data-overflow-more style="flex-shrink: 0; width: 60px"></span>
    </div>
    @for (size of sizes(); track $index) {
      @if (fit.isVisible($index)) {
        <i>{{ $index }}</i>
      }
    }
  </div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class Host {
  readonly width = signal(400);
  readonly selected = signal(0);
  readonly sizes = signal([100, 100, 100]);
}

describe('OverflowFit', () => {
  it('re-measures when the width, the selection or the content changes', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.autoDetectChanges();
    const shown = () =>
      [...(fixture.nativeElement as HTMLElement).querySelectorAll('i')].map((item) =>
        Number(item.textContent),
      );
    await expect.poll(shown).toEqual([0, 1, 2]);
    fixture.componentInstance.width.set(270);
    await expect.poll(shown).toEqual([0, 1]);
    fixture.componentInstance.selected.set(2);
    await expect.poll(shown).toEqual([0, 2]);
    fixture.componentInstance.sizes.set([80, 80, 80]);
    await expect.poll(shown).toEqual([0, 1, 2]);
  });
});
