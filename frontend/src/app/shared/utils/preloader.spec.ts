import { dismissPreloader } from './preloader';

describe('dismissPreloader', () => {
  it('lets clicks reach the page while the overlay fades out and then removes it', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => void vi.useRealTimers());
    const button = document.createElement('button');
    button.className = 'fixed top-0 left-0 size-10';
    const preloader = document.createElement('div');
    preloader.id = 'preloader';
    preloader.className = 'fixed inset-0 z-50';
    document.body.append(button, preloader);
    onTestFinished(() => {
      button.remove();
      preloader.remove();
    });
    expect(document.elementFromPoint(5, 5)).toBe(preloader);

    dismissPreloader();

    expect(preloader.isConnected).toBe(true);
    expect(document.elementFromPoint(5, 5)).toBe(button);
    vi.advanceTimersByTime(300);
    expect(preloader.isConnected).toBe(false);
  });
});
