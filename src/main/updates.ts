import { app } from 'electron';
import { autoUpdater } from 'electron-updater';
import { EventEmitter } from 'node:events';
import type { UpdateView } from '../shared/types';
import { CONFIG } from './config';

const FIRST_MS = 20_000;
/** Свой адрес обновлений для проверок. Только при запуске из исходников. */
const TEST_URL = app.isPackaged ? '' : (process.env.NOVA_UPDATES ?? '');
const EVERY_MS = 4 * 60 * 60_000;
const FRESH_MS = 10 * 60_000;

/**
 * Обновления из GitHub Releases. Nova сама только проверяет, есть ли новая
 * версия. Скачивает и перезапускается по кнопке.
 */
export class Updates extends EventEmitter<{ change: [] }> {
  private view_: UpdateView = { status: 'off', version: '', progress: 0, error: '', checkedAt: 0 };

  /** beforeRestart запоминает открытые вкладки. */
  constructor(private readonly beforeRestart: () => void) {
    super();
    const { owner, repo } = CONFIG.updates;
    const url = TEST_URL || CONFIG.updates.url;
    if (!(app.isPackaged || TEST_URL) || (!url && !(owner && repo))) return;
    if (TEST_URL) autoUpdater.forceDevUpdateConfig = true;
    this.view_.status = 'idle';
    autoUpdater.setFeedURL(url ? { provider: 'generic', url } : { provider: 'github', owner, repo });
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.logger = null;
    autoUpdater.on('download-progress', (p) => this.set({ progress: Math.round(p.percent) }));
    autoUpdater.on('update-downloaded', () => {
      // Скачано по просьбе человека: поставится и при обычном закрытии.
      autoUpdater.autoInstallOnAppQuit = true;
      this.set({ status: 'ready', progress: 100 });
      if (this.eager) setTimeout(() => this.eager && this.restart(), 900);
    });
    // Ошибки приходят и сюда, и из самих вызовов. Без слушателя Node завершил бы программу.
    autoUpdater.on('error', () => {});
    // При запуске с заставкой проверка уже была.
    setTimeout(() => void this.check(true), FIRST_MS).unref();
    setInterval(() => void this.check(), EVERY_MS).unref();
  }

  /** На заставке нажали «Обновить сейчас»: новая версия поставится сразу после загрузки. */
  private eager = false;

  now(): Promise<void> {
    this.eager = true;
    return this.download();
  }

  /** Заставка ушла: перезапускать браузер под руками человека нельзя, дальше только по кнопке. */
  calm(): void {
    this.eager = false;
  }

  view(): UpdateView {
    return this.view_;
  }

  /** Версия, о которой стоит напомнить точкой на меню. */
  get news(): string {
    return ['available', 'downloading', 'ready'].includes(this.view_.status) ? this.view_.version : '';
  }

  private set(patch: Partial<UpdateView>): void {
    this.view_ = { ...this.view_, ...patch };
    this.emit('change');
  }

  /** soft: не проверять, если проверяли только что. */
  async check(soft = false): Promise<void> {
    const { status, checkedAt } = this.view_;
    if (['off', 'checking', 'downloading', 'ready'].includes(status)) return;
    if (soft && Date.now() - checkedAt < FRESH_MS) return;
    this.set({ status: 'checking', error: '' });
    try {
      const found = await autoUpdater.checkForUpdates();
      const fresh = found?.isUpdateAvailable === true;
      this.set({ status: fresh ? 'available' : 'latest', version: fresh ? found.updateInfo.version : '', checkedAt: Date.now() });
    } catch (e) {
      console.error('Проверка обновлений:', e instanceof Error ? e.message.split('\n')[0] : 'ошибка');
      this.set({ status: 'idle', error: 'Не удалось проверить обновления. Проверьте подключение и попробуйте позже' });
    }
  }

  async download(): Promise<void> {
    if (this.view_.status !== 'available') return;
    this.set({ status: 'downloading', progress: 0, error: '' });
    try {
      await autoUpdater.downloadUpdate();
    } catch (e) {
      console.error('Загрузка обновления:', e instanceof Error ? e.message.split('\n')[0] : 'ошибка');
      this.set({ status: 'available', error: 'Обновление не скачалось. Попробуйте ещё раз' });
    }
  }

  /** Закрывает Nova, ставит новую версию и открывает её с теми же вкладками. */
  restart(): void {
    if (this.view_.status !== 'ready') return;
    this.beforeRestart();
    autoUpdater.quitAndInstall(true, true);
  }
}
