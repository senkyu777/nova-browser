import { app, dialog, nativeImage, shell, type BaseWindow, type DownloadItem, type Session } from 'electron';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { basename, extname, join, parse } from 'node:path';
import { kindOf, type DownloadView } from '../shared/downloads';
import type { DownloadInfo, Exit } from '../shared/types';
import { hostOf } from './address';
import type { SafeBrowsing } from './security/safe-browsing';
import type { SettingsStore } from './settings';
import { JsonStore, reviveArray } from './store';
import type { TabManager } from './tabs';

const LIMIT = 300;
/** Через сколько пробовать снова, когда связь оборвалась. */
const RETRY_MS = [1000, 2000, 4000];
/** Файлы, которые выполняют код: перед открытием спрашиваем. */
const RISKY = new Set(
  ('.exe .msi .msix .appx .bat .cmd .com .scr .pif .ps1 .psm1 .vbs .vbe .js .jse .wsf .wsh .hta .jar ' +
    '.reg .lnk .url .cpl .dll .iso .img .vhd .vhdx .chm .msc .gadget .application .settingcontent-ms').split(' '),
);

export class Downloads extends EventEmitter<{ change: [] }> {
  private readonly store = new JsonStore<DownloadInfo[]>('downloads', [], reviveArray);
  private readonly items = new Map<number, DownloadItem>();
  /** Загрузка -> страница, которая её начала. */
  private readonly sources = new Map<number, number>();

  /** Скачались, но человек их ещё не видел. */
  private readonly fresh = new Set<number>();

  constructor(
    private readonly settings: SettingsStore,
    private readonly safeBrowsing: SafeBrowsing,
  ) {
    super();
    // Загрузки, прерванные закрытием браузера, продолжить нельзя.
    for (const d of this.store.data) if (d.state === 'progress' || d.state === 'paused') d.state = 'failed';
  }

  attach(session: Session, tabs: TabManager, via: Exit | ''): void {
    session.on('will-download', (_e, item, wc) => {
      const id = Math.max(0, ...this.store.data.map((d) => d.id)) + 1;
      if (this.settings.data.askDownloadPath) {
        item.setSaveDialogOptions({ defaultPath: join(app.getPath('downloads'), item.getFilename()) });
      } else {
        item.setSavePath(this.freePath(item.getFilename()));
      }
      const info: DownloadInfo = {
        id,
        url: item.getURL(),
        name: item.getFilename(),
        path: item.getSavePath(),
        received: 0,
        total: item.getTotalBytes(),
        state: 'progress',
        time: Date.now(),
        via,
      };
      this.store.data.unshift(info);
      this.store.data.length = Math.min(this.store.data.length, LIMIT);
      this.items.set(id, item);
      if (wc) this.sources.set(id, wc.id);
      this.changed();

      // Сбой самой проверки не должен оставить загрузку незаконченной.
      const checked = this.verify(item, info).catch(() => false);

      const sync = (): void => {
        info.path = item.getSavePath() || info.path;
        if (info.path) info.name = basename(info.path);
        info.received = item.getReceivedBytes();
        info.total = item.getTotalBytes();
      };
      let tries = 0;
      let best = 0;
      let gaveUp = false;
      item.on('updated', (_ev, state) => {
        sync();
        // Начатый сначала файл снова проходит те же байты, это не продвижение.
        if (info.received > best) {
          if (best) tries = 0;
          best = info.received;
        }
        info.cut = state === 'interrupted';
        info.state = item.isPaused() || info.cut ? 'paused' : 'progress';
        this.changed();
        if (!info.cut) return;
        // Связь оборвалась: пробуем сами, потом решает человек.
        const pause = RETRY_MS[tries++];
        if (pause) setTimeout(() => this.items.has(id) && info.cut && item.resume(), pause);
        else if (!item.canResume()) {
          gaveUp = true;
          item.cancel();
        }
      });
      item.once('done', (_ev, state) => {
        sync();
        this.items.delete(id);
        this.sources.delete(id);
        if (state === 'completed') void this.finish(info, checked);
        else if (info.state !== 'blocked') info.state = state === 'cancelled' && !gaveUp ? 'cancelled' : 'failed';
        this.changed();
      });

      // Вкладка, открытая только ради загрузки, осталась бы пустой.
      const tab = wc ? tabs.byContents(wc.id) : undefined;
      if (tab && !tab.wc.getURL() && tabs.list.length > 1) setImmediate(() => tabs.close(tab.id));
      else if (tab) setImmediate(() => tabs.settle(tab));
    });
  }

  /** Опасен ли адрес файла. Незаконченную загрузку опасного файла сразу останавливает. */
  private async verify(item: DownloadItem, info: DownloadInfo): Promise<boolean> {
    const host = hostOf(info.url);
    if (!this.settings.isOn('safeBrowsing', host) || !this.safeBrowsing.status.hasKey) return false;
    if (!(await this.safeBrowsing.check(info.url, false))) return false;
    // У законченной загрузки объекта уже нет, ею займётся finish().
    if (this.items.has(info.id)) {
      info.state = 'blocked';
      item.cancel();
    }
    return true;
  }

  /** Файл скачан, но готовым он считается только после проверки: маленький успевает раньше неё. */
  private async finish(info: DownloadInfo, checked: Promise<boolean>): Promise<void> {
    info.state = 'progress';
    await markFromInternet(info.path);
    const dangerous = await checked;
    if (dangerous) await rm(info.path, { force: true }).catch((e) => console.error('Опасный файл не удалился:', e));
    info.state = dangerous ? 'blocked' : 'done';
    this.fresh.add(info.id);
    this.changed();
  }

  /** Готовый файл, который создал сам браузер, например снимок страницы. */
  add(path: string, url: string, size: number): void {
    const id = Math.max(0, ...this.store.data.map((d) => d.id)) + 1;
    this.store.data.unshift({ id, url, name: basename(path), path, received: size, total: size, state: 'done', time: Date.now() });
    this.changed();
  }

  freePath(filename: string): string {
    const dir = app.getPath('downloads');
    const { name, ext } = parse(filename || 'download');
    let path = join(dir, `${name}${ext}`);
    const taken = new Set([...this.items.values()].map((i) => i.getSavePath()));
    for (let i = 1; existsSync(path) || taken.has(path); i++) path = join(dir, `${name} (${i})${ext}`);
    return path;
  }

  list(): DownloadView[] {
    return this.store.data.map((d) => {
      const item = d.state === 'progress' ? this.items.get(d.id) : undefined;
      return { ...d, speed: item?.getCurrentBytesPerSecond() ?? 0, again: d.via !== undefined && /^https?:/.test(d.url) && (d.state === 'failed' || d.state === 'cancelled') };
    });
  }

  find(id: number): DownloadInfo | undefined {
    return this.store.data.find((d) => d.id === id);
  }

  /** Список открыли: точка на кнопке больше не нужна. */
  seen(): void {
    if (!this.fresh.size) return;
    this.fresh.clear();
    this.emit('change');
  }

  /** Скачанные файлы, которых на диске уже нет. */
  missing(): number[] {
    return this.store.data.filter((d) => d.state === 'done' && !existsSync(d.path)).map((d) => d.id);
  }

  /** Уменьшенная картинка или значок, который показывает Windows. */
  async picture(id: number): Promise<{ url: string; photo: boolean } | null> {
    const info = this.find(id);
    if (info?.state !== 'done' || !existsSync(info.path)) return null;
    if (['image', 'video'].includes(kindOf(info.name))) {
      const small = await nativeImage.createThumbnailFromPath(info.path, { width: 128, height: 128 }).catch(() => null);
      if (small && !small.isEmpty()) return { url: small.toDataURL(), photo: true };
    }
    const own = await app.getFileIcon(info.path, { size: 'large' }).catch(() => null);
    return own && !own.isEmpty() ? { url: own.toDataURL(), photo: false } : null;
  }

  /** Качает ли что-нибудь эта страница. */
  from(contents: number): boolean {
    return [...this.items.keys()].some((id) => this.sources.get(id) === contents);
  }

  summary(): { active: number; progress: number; fresh: number } {
    const active = this.store.data.filter((d) => this.items.has(d.id));
    const known = active.filter((d) => d.total > 0);
    const total = known.reduce((s, d) => s + d.total, 0);
    const received = known.reduce((s, d) => s + d.received, 0);
    return { active: active.length, progress: total ? received / total : 0, fresh: this.fresh.size };
  }

  async action(id: number, action: string, win: BaseWindow): Promise<void> {
    const info = this.store.data.find((d) => d.id === id);
    if (!info) return;
    const item = this.items.get(id);
    if (action === 'pause') item?.pause();
    else if (action === 'resume') item?.resume();
    else if (action === 'cancel') item?.cancel();
    else if (action === 'folder' && info.path) shell.showItemInFolder(info.path);
    else if (action === 'open' && info.state === 'done') await this.open(info, win);
    else if (action === 'trash' && !item && info.path) {
      // Файл уходит в корзину Windows, оттуда его можно вернуть.
      const gone = !existsSync(info.path) || (await shell.trashItem(info.path).then(() => true, () => false));
      if (gone) this.store.data = this.store.data.filter((d) => d.id !== id);
    } else if (action === 'remove' && !item) this.store.data = this.store.data.filter((d) => d.id !== id);
    this.changed();
  }

  private async open(info: DownloadInfo, win: BaseWindow): Promise<void> {
    if (RISKY.has(extname(info.path).toLowerCase())) {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        title: 'Nova',
        message: `Открыть «${info.name}»?`,
        detail: 'Файлы этого типа могут изменить настройки компьютера или повредить данные. Открывайте их, только если доверяете источнику.',
        buttons: ['Не открывать', 'Открыть'],
        defaultId: 0,
        cancelId: 0,
      });
      if (response !== 1) return;
    }
    await shell.openPath(info.path);
  }

  clearFinished(): void {
    this.store.data = this.store.data.filter((d) => this.items.has(d.id));
    this.changed();
  }

  private changed(): void {
    this.store.save();
    this.emit('change');
  }
}

/** Метка «файл из интернета»: по ней срабатывает проверка SmartScreen в Windows. */
async function markFromInternet(path: string): Promise<void> {
  try {
    await writeFile(`${path}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n');
  } catch {
    /* диск без NTFS не поддерживает метку */
  }
}
