import { shortcutLabel } from './shortcut-label';

describe('shortcutLabel', () => {
  it.each([
    ['MacIntel', '⌘K'],
    ['iPhone', '⌘K'],
    ['iPad', '⌘K'],
    ['Win32', 'Ctrl K'],
    ['Linux x86_64', 'Ctrl K'],
  ])('names the modifier key of %s', (platform, label) => {
    vi.spyOn(Navigator.prototype, 'platform', 'get').mockReturnValue(platform);

    expect(shortcutLabel('K')).toBe(label);
  });
});
