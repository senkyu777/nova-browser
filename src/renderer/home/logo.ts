import { $ } from '../shared/dom';
import { still } from '../shared/motion';

const EVERY_MS = 15_000;

/**
 * Время от времени по надписи пробегает блик. Анимация запускается разово: пока блика
 * нет, страница ничего не рисует.
 */
export function shine(): void {
  if (document.hidden || still() || document.documentElement.classList.contains('wait')) return;
  $('h1').animate([{ backgroundPosition: '130% 0' }, { backgroundPosition: '-30% 0' }], { duration: 1300, easing: 'ease-in-out', pseudoElement: '::after' });
}

export function startLogo(): void {
  setTimeout(shine, 1600);
  setInterval(shine, EVERY_MS);
}
