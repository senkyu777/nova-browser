import { ipcRenderer } from 'electron';

/**
 * Боковые кнопки мыши (Mouse4 и Mouse5). Chromium листает ими историю вкладки, и страница, с
 * которой ушли, возвращается от случайного нажатия. Отменяем только это: сам сайт, например
 * игра, нажатие получает как обычно.
 */
for (const type of ['mousedown', 'mouseup'] as const) {
  window.addEventListener(type, (e) => (e.button === 3 || e.button === 4) && ipcRenderer.sendSync('nova:side-buttons') !== true && e.preventDefault(), true);
}
