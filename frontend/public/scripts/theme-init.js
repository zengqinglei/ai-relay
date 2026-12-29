// 在 Angular 启动前应用与 ThemeService 相同的主题偏好。放在子目录：根目录的脚本按带内容哈希处理，会缓存一年。
(function () {
  let mode = 'system';
  try {
    const stored = JSON.parse(localStorage.getItem('theme_config') || '{}');
    if (stored.mode === 'light' || stored.mode === 'dark') {
      mode = stored.mode;
    }
  } catch {
    localStorage.removeItem('theme_config');
  }

  const isDark =
    mode === 'dark' ||
    (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', isDark);
})();
