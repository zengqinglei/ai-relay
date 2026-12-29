/** 淡出并移除 index.html 的启动遮罩；遮罩盖住全屏，淡出期间不能再挡住已经渲染好的页面。 */
export function dismissPreloader(): void {
  const preloader = document.getElementById('preloader');
  if (preloader) {
    preloader.classList.add('opacity-0', 'pointer-events-none');
    setTimeout(() => preloader.remove(), 300);
  }
}
