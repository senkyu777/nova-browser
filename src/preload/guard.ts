import { DOMMonitor } from '@ghostery/adblocker-content';
import { ipcRenderer, webFrame } from 'electron';
import type { PageFeatures, PageGuard } from '../main/security/adblock';

/**
 * Фильтры рекламы внутри страницы. Скрипты нужны до первой строки кода самого сайта:
 * YouTube читает список рекламы сразу, и опоздавший фильтр уже ничего не меняет.
 */
if (/^https?:$/.test(location.protocol)) {
  const top = window.top === window;
  const { css, scripts } = ipcRenderer.sendSync('nova:guard', location.href, top) as PageGuard;
  // Каждый в своей функции: у скриптов одинаковые имена, вместе они ломают и друг друга, и страницу.
  for (const code of scripts) void webFrame.executeJavaScript(`(() => {${code}\n})();0`).catch(() => {});
  const hide = (style: string): void => void (style && webFrame.insertCSS(style, { cssOrigin: 'user' }));
  hide(css);
  // Пустой ответ бывает только там, где блокировка выключена.
  if (css) {
    const monitor = new DOMMonitor((update) => {
      if (update.type !== 'features') return;
      const { classes, hrefs, ids } = update as PageFeatures;
      void ipcRenderer.invoke('nova:guard-more', location.href, { classes, hrefs, ids }).then(hide, () => {});
    });
    addEventListener(
      'DOMContentLoaded',
      () => {
        monitor.queryAll(window);
        monitor.start(window as never);
      },
      { once: true },
    );
  }
}
