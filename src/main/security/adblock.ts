import { ElectronBlocker } from '@ghostery/adblocker-electron';
import { app, ipcMain, type Session } from 'electron';
import { EventEmitter } from 'node:events';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { hostOf } from '../address';
import type { SettingsStore } from '../settings';

const REFRESH_MS = 3 * 24 * 60 * 60 * 1000;
const RETRY_MS = 60_000;

type Details = Electron.OnBeforeRequestListenerDetails;
type BlockResult = { cancel?: boolean; redirectURL?: string };

/**
 * Реклама и трекеры. Electron допускает лишь один обработчик webRequest на
 * событие, поэтому вместо enableBlockingInSession() движок вызывается из общего
 * фильтра запросов (requests.ts).
 */
export class Adblock extends EventEmitter<{ change: [] }> {
  ready = false;
  error: string | null = null;
  updatedAt: number | null = null;
  private engine: ElectronBlocker | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly cache = join(app.getPath('userData'), 'nova', 'adblock-engine.bin');

  constructor(
    private readonly settings: SettingsStore,
    private readonly service: Session,
  ) {
    super();
  }

  /** Подключает косметические фильтры: скрытие пустых рекламных блоков. */
  attach(...sessions: Session[]): void {
    for (const session of sessions) {
      session.registerPreloadScript({
        type: 'frame',
        filePath: join(__dirname, '..', 'preload', 'adblock.js'),
      });
    }
    ipcMain.handle('@ghostery/adblocker/inject-cosmetic-filters', (event, url: string, msg) => {
      const top = hostOf(event.sender.getURL());
      if (!this.engine || !/^https?:/.test(String(url)) || !this.settings.isOn('adblock', top)) return;
      return this.engine.onInjectCosmeticFilters(event, url, msg);
    });
    ipcMain.handle('@ghostery/adblocker/is-mutation-observer-enabled', (event) => {
      const top = hostOf(event.sender.getURL());
      return Boolean(this.engine && this.settings.isOn('adblock', top));
    });
  }

  async load(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    try {
      const age = await stat(this.cache).then((s) => Date.now() - s.mtimeMs, () => Infinity);
      if (age !== Infinity && !this.engine) {
        // Сначала работаем с сохранёнными фильтрами, затем обновляем их.
        try {
          this.use(ElectronBlocker.deserialize(await readFile(this.cache)), Date.now() - age);
        } catch {
          await unlink(this.cache).catch(() => {});
        }
      }
      if (age > REFRESH_MS || !this.engine) {
        const fresh = await ElectronBlocker.fromPrebuiltAdsAndTracking((url: string) =>
          this.service.fetch(url, { credentials: 'omit' }),
        );
        await mkdir(dirname(this.cache), { recursive: true });
        await writeFile(`${this.cache}.tmp`, fresh.serialize());
        await rename(`${this.cache}.tmp`, this.cache);
        this.use(fresh, Date.now());
      }
      this.schedule(REFRESH_MS);
    } catch (e) {
      this.error = this.engine ? null : 'Не удалось загрузить списки фильтров';
      console.error('Списки фильтров:', e);
      this.emit('change');
      this.schedule(RETRY_MS);
    }
  }

  private use(engine: ElectronBlocker, updatedAt: number): void {
    this.engine = engine;
    this.ready = true;
    this.error = null;
    this.updatedAt = updatedAt;
    this.emit('change');
  }

  private schedule(ms: number): void {
    this.timer = setTimeout(() => void this.load(), ms);
    this.timer.unref();
  }

  /** topUrl: адрес страницы, которая загружает ресурс. */
  check(details: Details, topUrl: string): BlockResult {
    if (!this.engine) return {};
    let result: BlockResult = {};
    // Обработчик движка синхронный, callback вызывается до выхода из метода.
    this.engine.onBeforeRequest({ ...details, referrer: topUrl } as Details, (r) => {
      result = r;
    });
    return result;
  }

  headers(details: Electron.OnHeadersReceivedListenerDetails): Record<string, string[]> | undefined {
    let out: Record<string, string[]> | undefined;
    this.engine?.onHeadersReceived(details, (r) => {
      out = r.responseHeaders as Record<string, string[]> | undefined;
    });
    return out;
  }
}
