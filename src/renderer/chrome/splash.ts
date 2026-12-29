import { $ } from '../shared/dom';

const HOLD_MS = 1500;
const FADE_MS = 500;
const SKIP_MS = 180;

/** Заставка: около двух секунд, пропускается нажатием мыши или клавиши. */
export function playSplash(enabled: boolean, done: () => Promise<unknown>): void {
  const splash = $('#splash');
  const finish = (): void => {
    splash.remove();
    void done();
  };
  if (!enabled || matchMedia('(prefers-reduced-motion: reduce)').matches) return finish();

  let leaving = false;
  const leave = (ms: number): void => {
    if (leaving) return;
    leaving = true;
    removeEventListener('keydown', skip);
    if (ms === SKIP_MS) splash.classList.add('skip');
    splash.classList.add('leave');
    setTimeout(finish, ms);
  };
  const skip = (): void => leave(SKIP_MS);
  splash.addEventListener('pointerdown', skip);
  addEventListener('keydown', skip);
  splash.classList.add('play');
  setTimeout(() => leave(FADE_MS), HOLD_MS);
}
