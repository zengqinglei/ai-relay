import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { provideTranslocoTesting } from '../../i18n/transloco.testing';
import { NavigationProgressService } from '../../services/navigation-progress-service';
import { NavigationProgress } from './navigation-progress';

/** 在真实浏览器 DOM 验证无障碍与两种挂载位置，假时钟只推进进度延迟，不替换渲染调度。 */
describe('NavigationProgress', () => {
  let fixture: ComponentFixture<NavigationProgress>;
  let service: NavigationProgressService;
  const progressbar = () =>
    (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('[role="progressbar"]');

  beforeEach(async () => {
    TestBed.configureTestingModule({
      // prettier-ignore
      providers: [
        provideRouter([]),
        ...provideTranslocoTesting(),
      ],
    });
    fixture = TestBed.createComponent(NavigationProgress);
    service = TestBed.inject(NavigationProgressService);
    fixture.detectChanges();
    await fixture.whenStable();
  });

  afterEach(() => vi.useRealTimers());

  async function show() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const release = service.begin();
    vi.advanceTimersByTime(299);
    fixture.detectChanges();
    expect(progressbar()).toBeNull();
    vi.advanceTimersByTime(1);
    vi.useRealTimers();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return release;
  }

  it('removes the progressbar from the DOM while idle', () => {
    expect(progressbar()).toBeNull();
  });

  it('shows a named indeterminate bar after the delay and removes it on release', async () => {
    const release = await show();
    expect(progressbar()).not.toBeNull();
    expect(progressbar()!.getAttribute('aria-label')).toBe('app.navigation.loading');
    expect(progressbar()!.hasAttribute('aria-valuenow')).toBe(false);
    const host = getComputedStyle(fixture.nativeElement as HTMLElement);
    expect(host.position).toBe('fixed');
    expect(host.top).toBe('0px');
    expect(Number(host.zIndex)).toBeGreaterThan(30);
    // 外层叠在顶部且承担淡入淡出；进度条本身无底轨，只留滑块
    const layer = getComputedStyle(progressbar()!.parentElement!);
    expect(layer.position).toBe('absolute');
    expect(layer.pointerEvents).toBe('none');
    const style = getComputedStyle(progressbar()!);
    expect(style.height).toBe('2px');
    expect(style.backgroundColor).toBe('rgba(0, 0, 0, 0)');
    const slider = progressbar()!.querySelector<HTMLElement>('hlm-progress-indicator')!;
    expect(slider.offsetWidth).toBeGreaterThan(0);
    expect(slider.offsetHeight).toBe(2);
    release();
    fixture.detectChanges();
    expect(progressbar()).toBeNull();
  });

  it('yields the viewport bar to a content-area host and takes over again once it is gone', async () => {
    const content = TestBed.createComponent(NavigationProgress);
    content.componentRef.setInput('placement', 'content');
    content.detectChanges();
    const release = await show();
    content.detectChanges();
    expect(progressbar()).toBeNull();
    const contentBar = (content.nativeElement as HTMLElement).querySelector('[role="progressbar"]');
    expect(contentBar).not.toBeNull();
    const host = getComputedStyle(content.nativeElement as HTMLElement);
    expect(host.position).toBe('relative');
    expect(host.height).toBe('0px');
    content.destroy();
    fixture.detectChanges();
    expect(progressbar()).not.toBeNull();
    release();
  });
});
