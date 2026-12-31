import { app, shell } from 'electron';
import { EventEmitter } from 'node:events';
import type { DefaultBrowserView } from '../shared/types';

/** Основной ли браузер Nova. Регистрирует её установщик, см. build/installer.nsh. */
export class DefaultBrowser extends EventEmitter<{ change: [] }> {
  private mine = false;

  view(): DefaultBrowserView {
    // Запуск из исходников Windows не знает: предлагать нечего.
    return { can: app.isPackaged, mine: this.mine };
  }

  /** Спрашивает у Windows, чем открываются ссылки. */
  async check(): Promise<void> {
    if (!app.isPackaged) return;
    const path = await app.getApplicationInfoForProtocol('https://').then((i) => i.path, () => '');
    const mine = path.toLowerCase() === process.execPath.toLowerCase();
    if (mine === this.mine) return;
    this.mine = mine;
    this.emit('change');
  }

  /** Выбрать основной браузер может только человек: открываем нужную страницу «Параметров». */
  async choose(): Promise<void> {
    const everyone = process.execPath.toLowerCase().startsWith((process.env.ProgramFiles ?? 'c:\\program files').toLowerCase());
    await shell.openExternal(`ms-settings:defaultapps?registeredApp${everyone ? 'Machine' : 'User'}=${app.getName()}`);
  }
}
