import { contextBridge, ipcRenderer } from 'electron';
import { watchForms } from './forms';

// Этот файл выполняется на каждой странице, но доступ получают только
// внутренние страницы. Основной процесс проверяет отправителя ещё раз.
if (location.protocol === 'nova:' && location.hostname !== 'chrome') {
  contextBridge.exposeInMainWorld('nova', {
    call: (method: string, ...args: unknown[]) => ipcRenderer.invoke('nova:page', method, ...args),
    on: (listener: (topic: string) => void) => {
      ipcRenderer.on('nova:page', (_e, topic: string) => listener(topic));
    },
    onLevels: (listener: (levels: Uint8Array) => void) => {
      ipcRenderer.on('nova:levels', (_e, levels: Uint8Array) => listener(levels));
    },
  });
} else {
  watchForms();
  watchInput();
}

/**
 * Любой ввод человека, в том числе вставка и панель эмодзи: такую вкладку нельзя
 * усыплять. Набор с клавиатуры основной процесс видит и сам.
 */
function watchInput(): void {
  let sent = false;
  addEventListener(
    'input',
    (e) => {
      if (sent || !e.isTrusted) return;
      sent = true;
      ipcRenderer.send('nova:typed');
    },
    true,
  );
  // Страница, к которой вернулись, могла сохраниться вместе с этой отметкой.
  addEventListener('pageshow', () => (sent = false));
}
