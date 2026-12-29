/** Движение выключено в настройках Nova или в самой Windows. */
export const still = (): boolean =>
  document.documentElement.classList.contains('no-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Пока страницы или окна не видно, анимации стоят. */
export function pauseWhenHidden(): void {
  const mark = (): void => void document.documentElement.classList.toggle('unseen', document.hidden);
  mark();
  document.addEventListener('visibilitychange', mark);
}
