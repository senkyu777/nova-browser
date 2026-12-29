import { cssColor } from './look';

/** «Эффекты анимации» в самой Windows. */
export const windowsMotion = matchMedia('(prefers-reduced-motion: reduce)');

/** В Windows анимации выключены, и показывать их всё равно не просили. */
export const calm = (): boolean => windowsMotion.matches && !cssColor('--own-motion');

/** Движение выключено в настройках Nova или в самой Windows. */
export const still = (): boolean => document.documentElement.classList.contains('no-motion') || calm();

/** Пока страницы или окна не видно, анимации стоят. */
export function pauseWhenHidden(): void {
  const mark = (): void => void document.documentElement.classList.toggle('unseen', document.hidden);
  mark();
  document.addEventListener('visibilitychange', mark);
}
