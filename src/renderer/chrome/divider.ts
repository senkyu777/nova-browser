import { call } from './api';

// Граница между половинами экрана. Координаты считает основной процесс.
const drag = (phase: string): void => void call('drag', phase);
const end = (): void => {
  if (!document.body.classList.contains('dragging')) return;
  document.body.classList.remove('dragging');
  drag('end');
};

addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  document.body.setPointerCapture(e.pointerId);
  document.body.classList.add('dragging');
  drag('start');
});
addEventListener('pointermove', (e) => {
  if (!document.body.classList.contains('dragging')) return;
  if (e.buttons & 1) drag('move');
  else end();
});
addEventListener('pointerup', end);
addEventListener('pointercancel', end);
addEventListener('blur', end);
addEventListener('dblclick', () => drag('reset'));
