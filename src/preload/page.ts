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
  });
} else watchForms();
