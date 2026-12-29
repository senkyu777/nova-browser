import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('nova', {
  call: (method: string, ...args: unknown[]) => ipcRenderer.invoke('nova:panel', method, ...args),
  on: (listener: (channel: string, data: unknown) => void) => {
    ipcRenderer.on('nova:panel', (_e, channel: string, data: unknown) => listener(channel, data));
  },
});
