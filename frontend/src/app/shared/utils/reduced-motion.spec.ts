/// <reference types="@vitest/browser-playwright" />
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HlmSwitchImports } from '@spartan-ng/helm/switch';
import { cdp } from 'vitest/browser';

@Component({
  imports: [...HlmSwitchImports],
  template: `<hlm-switch aria-label="Option" />`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class Host {}

/** 系统开启"减少动效"时滑块直接到位（styles.css）；平时有位移过渡，用例才能证伪。 */
describe('switch under reduced motion', () => {
  const emulate = (value: string) =>
    cdp().send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value }],
    });

  it('moves the thumb without a transition', async () => {
    // 单测全局关闭了过渡，本用例要看样式表自己的结果
    const disabled = document.getElementById('test-disable-motion')!;
    disabled.remove();
    onTestFinished(async () => {
      document.head.append(disabled);
      await emulate('');
    });
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const property = () =>
      getComputedStyle(
        (fixture.nativeElement as HTMLElement).querySelector('[data-slot="switch-thumb"]')!,
      ).transitionProperty;

    await emulate('no-preference');
    await expect.poll(property).toContain('transform');

    await emulate('reduce');
    await expect.poll(property).toBe('none');
  });
});
