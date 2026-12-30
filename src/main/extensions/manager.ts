import { app, ipcMain, type BaseWindow, type BrowserWindow, type Extension, type MenuItem, type Session, type WebContents } from 'electron';
import { ElectronChromeExtensions } from 'electron-chrome-extensions';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ActionInfo, AskInfo, Exit, ExtensionInfo } from '../../shared/types';
import { JsonStore } from '../store';
import { addressOf, type Tab, type TabManager } from '../tabs';
import { isExtensionId, openCrx, unpack } from './crx';
import { guardRouter, type Router } from './guard';
import { iconOf, limitsOf, localize, optionsOf, readManifest, uselessOf, warningsOf, type Manifest } from './manifest';

const UPDATE_URL = 'https://clients2.google.com/service/update2/crx';
const UPDATE_EVERY_MS = 5 * 60 * 60_000;
const FIRST_UPDATE_MS = 60_000;
const START_WAIT_MS = 1500;
const MAX_FILE = 200 * 1024 * 1024;

interface Saved extends ExtensionInfo {
  path: string;
  next: { path: string; version: string; warnings: string[] } | null;
}

/** Значки расширений внутри electron-chrome-extensions. */
interface Actions {
  observers: Set<{ isDestroyed(): boolean; send(): void }>;
  getState(): {
    actions: ({ id: string; tabs: Record<string, ActionState> } & ActionState)[];
  };
  handleCRXRequest(request: { url: string }): Response;
  activateClick(o: { eventType: 'click'; extensionId: string; tabId: number; anchorRect: Electron.Rectangle }): void;
}
interface ActionState {
  title?: string;
  text?: string;
  color?: string;
  iconModified?: number;
}

/** Расширения в одной сессии: в Chromium у каждой сессии свой набор. */
interface Realm {
  session: Session;
  chrome: ElectronChromeExtensions;
  actions: Actions;
  grant: (id: string, tab: number) => void;
}

const compare = (a: string, b: string): number => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 4; i++) if ((x![i] ?? 0) !== (y![i] ?? 0)) return (x![i] ?? 0) - (y![i] ?? 0);
  return 0;
};

const text = (e: unknown): string => (e instanceof Error ? e.message : 'Неизвестная ошибка');

/** Установка, обновление и работа расширений Chrome. */
export class Extensions extends EventEmitter<{ change: []; action: [] }> {
  ask: AskInfo | null = null;
  private readonly store = new JsonStore<Record<string, Saved>>('extensions', {}, (raw, d) =>
    typeof raw === 'object' && raw !== null ? (raw as Record<string, Saved>) : d,
  );
  /** Список из магазина, общий для всех компьютеров с этим аккаунтом. */
  private readonly shared = new JsonStore<Record<string, { name: string; time: number }>>('extension-list', {}, (raw, d) =>
    typeof raw === 'object' && raw !== null ? (raw as Record<string, { name: string; time: number }>) : d,
  );
  private readonly root = join(app.getPath('userData'), 'Extensions');
  private readonly main: Realm;
  /** Расширения во вкладках с прокси и Tor. Создаются, когда нужны впервые. */
  private readonly realms = new Map<Exit, Realm>();
  private readonly icons = new Map<string, string>();
  private readonly busy = new Set<string>();
  private answer: ((yes: boolean) => void) | null = null;
  private adding = false;

  constructor(
    private readonly web: Session,
    private readonly exits: Record<Exit, Session>,
    private readonly service: Session,
    private readonly tabs: TabManager,
    private readonly window: () => BaseWindow,
  ) {
    super();
    if (!this.shared.intact) for (const e of Object.values(this.store.data)) if (e.source === 'store') this.share(e.id, e.name);
    this.main = this.realm(web);
    // Вызовы для панели из другого сеанса: Nova рисует значки сама.
    ipcMain.removeHandler('crx-msg-remote');
    const add = (tab: Tab): void => this.addTab(tab);
    tabs.on('created', add);
    tabs.on('swapped', add);
    tabs.on('activated', (tab) => {
      if (!tab.exit || this.realms.has(tab.exit)) this.of(tab).chrome.selectTab(tab.wc);
    });
  }

  private of(tab: Tab): Realm {
    return (tab.exit && this.realms.get(tab.exit)) || this.main;
  }

  private addTab(tab: Tab): void {
    const { tabs } = this;
    // Расширения этого выхода ещё не загружены, вкладку добавит openExit.
    if (tab.exit && !this.realms.has(tab.exit)) return void this.openExit(tab.exit);
    // Библиотека считает активной каждую новую вкладку, даже фоновую.
    this.adding = true;
    this.of(tab).chrome.addTab(tab.wc, this.window());
    this.adding = false;
    if (tabs.active && tabs.active !== tab && (!tabs.active.exit || this.realms.has(tabs.active.exit))) this.of(tabs.active).chrome.selectTab(tabs.active.wc);
  }

  /** Включает расширения во вкладках с этим выходом. Настройки расширений там отдельные. */
  async openExit(exit: Exit): Promise<void> {
    if (this.realms.has(exit)) return;
    const realm = this.realm(this.exits[exit]);
    this.realms.set(exit, realm);
    for (const tab of this.tabs.list) if (tab.exit === exit) this.addTab(tab);
    for (const e of Object.values(this.store.data)) if (e.enabled) await this.loadIn(realm, e).catch(() => {});
  }

  private realm(web: Session): Realm {
    const { tabs, window } = this;
    const open = (url: string | undefined, active = true): [WebContents, BaseWindow] => {
      const at = tabs.active ? tabs.list.indexOf(tabs.active) + 1 : undefined;
      const tab = tabs.create({ ...(url ? { url } : {}), ...(at === undefined ? {} : { index: at }), background: !active });
      return [tab.wc, window()];
    };
    const chrome = new ElectronChromeExtensions({
      session: web,
      createTab: async (d) => open(d.url, d.active !== false),
      createWindow: async (d) => open([d.url].flat()[0])[1],
      selectTab: (wc) => {
        const tab = tabs.byContents(wc.id);
        if (tab && !this.adding && tab !== tabs.active) tabs.activate(tab.id);
      },
      removeTab: (wc) => {
        const tab = tabs.byContents(wc.id);
        if (tab) tabs.close(tab.id);
      },
      removeWindow: () => {},
      assignTabDetails: (details, wc) => {
        const tab = tabs.byContents(wc.id);
        if (!tab?.asleep) return;
        Object.assign(details, { discarded: true, title: tab.title, url: addressOf(tab) });
      },
      requestPermissions: (extension, p) => this.askMore(extension, { permissions: p.permissions ?? [], host_permissions: p.origins ?? [] }),
    });
    const inner = chrome as unknown as { ctx: { router: Router; store: { windows: Set<BaseWindow> } }; api: { browserAction: Actions } };
    // Окно у Nova одно. Иначе библиотека забывает его вместе с последней вкладкой сессии и потом подписывается снова.
    inner.ctx.store.windows.delete = () => false;
    const actions = inner.api.browserAction;
    const { grant } = guardRouter(inner.ctx.router, web, (id) => tabs.list.find((t) => t.wc.id === id)?.wc.getURL() ?? '');
    actions.observers.add({ isDestroyed: () => false, send: () => this.emit('action') });
    chrome.on('browser-action-popup-created', (popup: { browserWindow?: BrowserWindow }) => {
      popup.browserWindow?.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:/.test(url)) open(url);
        return { action: 'deny' };
      });
    });
    return { session: web, chrome, actions, grant };
  }

  /** Загружает установленное. Вызывается один раз при запуске. */
  async start(): Promise<void> {
    const all = Promise.all(Object.values(this.store.data).map((e) => (e.enabled ? this.load(e) : null))).then(() => this.changed());
    // Сломанное расширение не должно задерживать запуск браузера.
    await Promise.race([all, new Promise((done) => setTimeout(done, START_WAIT_MS))]);
    setTimeout(() => void this.update(), FIRST_UPDATE_MS).unref();
    setInterval(() => void this.update(), UPDATE_EVERY_MS).unref();
  }

  private changed(): void {
    this.store.save();
    this.emit('change');
  }

  // ---------- Список ----------

  list(): ExtensionInfo[] {
    return Object.values(this.store.data)
      .map(({ next, ...e }) => ({ ...e, pending: next ? { version: next.version, warnings: next.warnings } : null }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  find(id: string): ExtensionInfo | undefined {
    return this.list().find((e) => e.id === id);
  }

  private share(id: string, name: string): void {
    this.shared.data[id] = { name, time: Date.now() };
    this.shared.save();
  }

  /** Для синхронизации. Сами расширения не передаются, только их список. */
  get sharedIntact(): boolean {
    return this.shared.intact;
  }
  sharedList(): Map<string, { name: string; time: number }> {
    return new Map(Object.entries(this.shared.data));
  }
  /** Удаление на другом компьютере убирает расширение из списка, но здесь его не удаляет. */
  mergeShared(items: { key: string; value: unknown; time: number }[]): void {
    for (const { key, value, time } of items) {
      if (value === null) delete this.shared.data[key];
      else if (isExtensionId(key)) this.shared.data[key] = { name: String((value as { name?: unknown }).name ?? '').slice(0, 100), time };
    }
    this.shared.save();
    this.emit('change');
  }
  others(): { id: string; name: string }[] {
    return Object.entries(this.shared.data)
      .filter(([id]) => !this.get(id))
      .map(([id, { name }]) => ({ id, name: name || id }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  forgetShared(id: string): void {
    delete this.shared.data[id];
    this.shared.save();
    this.emit('change');
  }

  private get(id: string): Saved | undefined {
    return Object.hasOwn(this.store.data, id) ? this.store.data[id] : undefined;
  }

  /** Ответ: почему не запустился фоновый скрипт, или пустая строка. */
  private async loadIn({ session }: Realm, e: Saved): Promise<string> {
    const loaded = await session.extensions.loadExtension(e.path);
    if (!(loaded.manifest as Manifest).background?.service_worker) return '';
    const { serviceWorkers } = session;
    let reason = '';
    const listen = (_e: unknown, d: Electron.MessageDetails): void => {
      if (d.level === 3 && d.sourceUrl.startsWith(loaded.url) && /^Uncaught (?!\(in promise\))/.test(d.message)) reason ||= d.message.slice(0, 200);
    };
    serviceWorkers.on('console-message', listen);
    try {
      // Сразу после установки скрипт бывает ещё не готов, поэтому попыток несколько.
      for (const pause of [0, 500, 1500, 3000]) {
        await new Promise((done) => setTimeout(done, pause));
        if (!session.extensions.getExtension(loaded.id)) return '';
        const started = await serviceWorkers.startWorkerForScope(loaded.url).then(() => true, () => false);
        if (started || Object.values(serviceWorkers.getAllRunning()).some((w) => w.scope === loaded.url)) return '';
      }
      return reason || 'фоновый скрипт не ответил';
    } finally {
      serviceWorkers.off('console-message', listen);
    }
  }

  private async load(e: Saved): Promise<string> {
    // Список того, что Nova не умеет, мог измениться с её обновлением.
    const known = await readManifest(e.path);
    if (known) Object.assign(e, { limits: limitsOf(known), useless: uselessOf(known) });
    try {
      const reason = await this.loadIn(this.main, e);
      if (reason) console.error('Расширение без фонового скрипта:', e.name, reason);
      e.error = reason ? `Расширение не работает: ему нужны возможности Chrome, которых в Nova нет. Ошибка: ${reason}` : '';
      for (const realm of this.realms.values()) await this.loadIn(realm, e).catch(() => {});
    } catch (error) {
      console.error('Расширение не загрузилось:', text(error));
      e.error = known ? 'Расширение не запустилось: Nova его не поддерживает или в нём ошибка' : 'Папка расширения не найдена или повреждена';
      return e.error;
    }
    return '';
  }

  private unload(id: string): void {
    for (const { extensions } of [this.web, ...Object.values(this.exits)]) if (extensions.getExtension(id)) extensions.removeExtension(id);
    for (const key of this.icons.keys()) if (key.startsWith(id)) this.icons.delete(key);
  }

  async setEnabled(id: string, on: boolean): Promise<void> {
    const e = this.get(id);
    if (!e || e.enabled === on) return;
    e.enabled = on;
    if (on) await this.load(e);
    else this.unload(id);
    this.changed();
  }

  setPinned(id: string, on: boolean): void {
    const e = this.get(id);
    if (!e) return;
    e.pinned = on;
    this.changed();
  }

  /** После очистки данных сайтов фоновые скрипты нужно зарегистрировать заново. */
  async reload(): Promise<void> {
    for (const e of Object.values(this.store.data)) {
      if (!e.enabled) continue;
      this.unload(e.id);
      await this.load(e);
    }
    this.changed();
  }

  openOptions(id: string): void {
    const e = this.web.extensions.getExtension(id);
    const page = e ? optionsOf(e.manifest as Manifest) : '';
    if (e && page) this.tabs.create({ url: new URL(page, e.url).href });
  }

  // ---------- Вопросы человеку ----------

  private question(q: Omit<AskInfo, 'id'>): Promise<boolean> {
    // Второй вопрос поверх первого не показываем.
    if (this.ask) return Promise.resolve(false);
    this.ask = { ...q, id: randomUUID() };
    this.emit('action');
    return new Promise((resolve) => (this.answer = resolve));
  }

  reply(id: string, yes: boolean): void {
    if (this.ask?.id !== id) return;
    const { answer } = this;
    this.ask = null;
    this.answer = null;
    this.emit('action');
    answer?.(yes);
  }

  private askInstall(e: Saved, from: string): Promise<boolean> {
    return this.question({
      title: `Установить «${e.name}»?`,
      icon: e.icon,
      text: e.warnings.length ? `${from} Расширение сможет:` : `${from} Особых разрешений оно не просит.`,
      list: e.warnings,
      note: [e.useless, e.limits.length ? `В Nova не будут работать: ${e.limits.join(', ')}.` : ''].filter(Boolean).join(' '),
      yes: 'Установить',
    });
  }

  /** Расширение установлено, но не заработало: молчать об этом нельзя. */
  private async tell(e: Saved): Promise<void> {
    const remove = await this.question({ title: `«${e.name}» не работает в Nova`, icon: e.icon, text: e.error, list: [], note: 'Оно останется в списке, но пользы от него не будет.', yes: 'Удалить', no: 'Оставить' });
    if (remove) await this.remove(e.id);
  }

  /** Магазин о причине неудачи не пишет. */
  async failed(problem: string): Promise<void> {
    await this.question({ title: 'Расширение не установлено', icon: '', text: problem.endsWith('.') ? problem : `${problem}.`, list: [], note: '', yes: '', no: 'Понятно' });
  }

  private async askMore(extension: Extension, extra: Pick<Manifest, 'permissions' | 'host_permissions'>): Promise<boolean> {
    const list = warningsOf({ manifest_version: 3, name: '', version: '', ...extra });
    if (!list.length) return true;
    return this.question({
      title: `«${extension.name}» просит новые разрешения`,
      icon: this.get(extension.id)?.icon ?? '',
      text: 'Расширение сможет:',
      list,
      note: '',
      yes: 'Разрешить',
    });
  }

  async askRemove(id: string): Promise<boolean> {
    const e = this.get(id);
    if (!e) return false;
    const yes = await this.question({ title: `Удалить «${e.name}»?`, icon: e.icon, text: 'Его данные и настройки тоже удалятся.', list: [], note: '', yes: 'Удалить' });
    if (yes) await this.remove(id);
    return yes;
  }

  // ---------- Установка ----------

  private async describe(dir: string, m: Manifest, id: string, source: ExtensionInfo['source']): Promise<Saved> {
    return {
      id,
      source,
      path: dir,
      name: (await localize(dir, m, m.name)) || 'Без названия',
      version: m.version,
      description: (await localize(dir, m, m.description ?? '')).slice(0, 300),
      icon: await iconOf(dir, m),
      warnings: warningsOf(m),
      limits: limitsOf(m),
      useless: uselessOf(m),
      options: optionsOf(m) !== '',
      enabled: true,
      pinned: true,
      error: '',
      pending: null,
      next: null,
    };
  }

  /** Скачивает, проверяет подпись и распаковывает во временную папку. */
  private async fetch(id: string): Promise<{ dir: string; manifest: Manifest }> {
    const query = new URLSearchParams({
      response: 'redirect',
      acceptformat: 'crx3',
      prodversion: process.versions.chrome,
      x: `id=${id}&uc`,
    });
    const res = await this.service.fetch(`${UPDATE_URL}?${query}`, { credentials: 'omit', signal: AbortSignal.timeout(180_000) }).catch(() => null);
    if (!res) throw new Error('Не удалось скачать расширение. Проверьте подключение');
    if (!res.ok || res.status === 204) throw new Error('Магазин не отдал файл: возможно, расширение удалено или не подходит этой версии');
    if (Number(res.headers.get('content-length')) > MAX_FILE) throw new Error('Расширение слишком большое');
    const { zip, key } = openCrx(Buffer.from(await res.arrayBuffer()), id);
    const dir = join(this.root, `.new-${randomUUID()}`);
    try {
      await unpack(zip, dir);
      const manifest = await readManifest(dir);
      if (!manifest) throw new Error('В расширении нет правильного manifest.json');
      if (manifest.manifest_version < 3) throw new Error('Это расширение старого формата, Chrome его тоже больше не поддерживает');
      // Без ключа идентификатор зависел бы от папки.
      await writeFile(join(dir, 'manifest.json'), JSON.stringify({ ...manifest, key }));
      return { dir, manifest };
    } catch (e) {
      await rm(dir, { recursive: true, force: true });
      throw e;
    }
  }

  private async place(id: string, dir: string, version: string): Promise<string> {
    const path = join(this.root, id, `${version}_${Date.now().toString(36)}`);
    await mkdir(join(this.root, id), { recursive: true });
    await rename(dir, path);
    return path;
  }

  /** null: установлено, 'cancelled': человек отказался, иначе текст ошибки. */
  async installFromStore(id: string): Promise<string | null> {
    if (!isExtensionId(id)) return 'Неверный идентификатор расширения';
    if (this.get(id)) return 'Расширение уже установлено';
    if (this.busy.has(id)) return 'Расширение уже устанавливается';
    this.busy.add(id);
    let temp = '';
    try {
      const { dir, manifest } = await this.fetch(id);
      temp = dir;
      const e = await this.describe(dir, manifest, id, 'store');
      if (!(await this.askInstall(e, 'Из Chrome Web Store.'))) return 'cancelled';
      e.path = await this.place(id, dir, manifest.version);
      temp = '';
      const problem = await this.load(e);
      if (problem) {
        await rm(join(this.root, id), { recursive: true, force: true });
        return problem;
      }
      this.store.data[id] = e;
      this.share(id, e.name);
      this.changed();
      if (e.error) void this.tell(e);
      return null;
    } catch (e) {
      return text(e);
    } finally {
      this.busy.delete(id);
      if (temp) await rm(temp, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** Распакованная папка: так ставятся расширения Edge и собственные. */
  async installFromFolder(dir: string): Promise<string | null> {
    const manifest = await readManifest(dir);
    if (!manifest) return 'В этой папке нет правильного manifest.json. Выберите папку, в которой он лежит';
    const e = await this.describe(dir, manifest, '', 'folder');
    if (!(await this.askInstall(e, 'Из папки, магазин его не проверял.'))) return null;
    try {
      const loaded = await this.web.extensions.loadExtension(dir);
      const old = this.get(loaded.id);
      if (old?.source === 'store') {
        // Та же программа уже стоит из магазина: оставляем проверенную.
        this.unload(old.id);
        if (old.enabled) await this.load(old);
        return 'Это расширение уже установлено из магазина';
      }
      e.id = loaded.id;
      this.unload(e.id);
      const problem = await this.load(e);
      if (problem) return problem;
      this.store.data[e.id] = e;
      this.changed();
      if (e.error) void this.tell(e);
      return null;
    } catch (error) {
      return `Расширение не загрузилось: ${text(error)}`;
    }
  }

  async remove(id: string): Promise<void> {
    const e = this.get(id);
    if (!e) return;
    this.unload(id);
    delete this.store.data[id];
    delete this.shared.data[id];
    this.shared.save();
    this.changed();
    for (const s of [this.web, ...Object.values(this.exits)]) await s.clearStorageData({ origin: `chrome-extension://${id}` }).catch(() => {});
    // Папку пользователя не трогаем, удаляем только то, что скачали сами.
    if (e.source === 'store' && isExtensionId(id)) await rm(join(this.root, id), { recursive: true, force: true }).catch(() => {});
  }

  // ---------- Обновления ----------

  async update(): Promise<string> {
    const own = Object.values(this.store.data).filter((e) => e.source === 'store');
    if (!own.length) return 'Расширений из магазина нет';
    let count = 0;
    try {
      const query = new URLSearchParams({ response: 'updatecheck', acceptformat: 'crx3', prodversion: process.versions.chrome });
      for (const e of own) query.append('x', `id=${e.id}&v=${e.version}&uc`);
      const res = await this.service.fetch(`${UPDATE_URL}?${query}`, { credentials: 'omit', signal: AbortSignal.timeout(30_000) });
      const answer = await res.text();
      for (const e of own) {
        const part = answer.split('<app ').find((p) => p.includes(`appid="${e.id}"`)) ?? '';
        const version = /<updatecheck [^>]*\bversion="([\d.]+)"/.exec(part)?.[1];
        if (!version || compare(version, e.next?.version ?? e.version) <= 0 || this.busy.has(e.id)) continue;
        await this.upgrade(e).then(() => count++).catch((error) => console.error('Обновление расширения:', text(error)));
      }
    } catch {
      return 'Не удалось проверить обновления';
    }
    this.changed();
    return count ? `Обновлено расширений: ${count}` : 'Все расширения свежие';
  }

  private async upgrade(e: Saved): Promise<void> {
    const { dir, manifest } = await this.fetch(e.id);
    const fresh = await this.describe(dir, manifest, e.id, 'store');
    const path = await this.place(e.id, dir, manifest.version);
    if (e.next) await rm(e.next.path, { recursive: true, force: true }).catch(() => {});
    const extra = fresh.warnings.filter((w) => !e.warnings.includes(w));
    // Новые разрешения включаются только с согласия, до него работает прежняя версия.
    e.next = { path, version: manifest.version, warnings: extra };
    if (!extra.length) await this.approve(e.id);
  }

  async approve(id: string): Promise<void> {
    const e = this.get(id);
    if (!e?.next) return;
    const { path } = e.next;
    const manifest = await readManifest(path);
    if (!manifest) return;
    const old = e.path;
    this.unload(id);
    Object.assign(e, await this.describe(path, manifest, id, 'store'), { enabled: e.enabled, pinned: e.pinned });
    if (e.enabled) await this.load(e);
    this.changed();
    await rm(old, { recursive: true, force: true }).catch(() => {});
  }

  // ---------- Панель и меню ----------

  toolbar(tab: Tab): ActionInfo[] {
    const tabId = tab.wc.id;
    const { actions } = this.of(tab);
    return actions.getState().actions.flatMap((a) => {
      const e = this.get(a.id);
      if (!e?.enabled) return [];
      const own = a.tabs[tabId] ?? {};
      const stamp = own.iconModified ?? a.iconModified ?? 0;
      return [
        {
          id: a.id,
          title: own.title ?? a.title ?? e.name,
          name: e.name,
          badge: String(own.text ?? a.text ?? '').slice(0, 5),
          color: /^#[0-9a-f]{3,8}$/i.test(String(own.color ?? a.color)) ? String(own.color ?? a.color) : '',
          icon: this.icon(actions, a.id, tabId, stamp) || e.icon,
          pinned: e.pinned,
        },
      ];
    });
  }

  private icon(actions: Actions, id: string, tabId: number, stamp: number): string {
    const key = `${id} ${stamp ? tabId : 0} ${stamp}`;
    const known = this.icons.get(key);
    if (known !== undefined) return known;
    if (this.icons.size > 300) this.icons.clear();
    this.icons.set(key, '');
    const res = actions.handleCRXRequest({ url: `crx://extension-icon/${id}/32/2?tabId=${tabId}` });
    if (res.ok) {
      void res.arrayBuffer().then((body) => {
        this.icons.set(key, `data:image/png;base64,${Buffer.from(body).toString('base64')}`);
        this.emit('action');
      });
    }
    return '';
  }

  activate(id: string, tab: Tab, anchorRect: Electron.Rectangle): void {
    if (!this.get(id)?.enabled) return;
    const { grant, actions } = this.of(tab);
    grant(id, tab.wc.id);
    actions.activateClick({ eventType: 'click', extensionId: id, tabId: tab.wc.id, anchorRect });
  }

  menu(wc: WebContents, params: Electron.ContextMenuParams): MenuItem[] {
    const tab = this.tabs.byContents(wc.id);
    return tab && /^https?:/.test(wc.getURL()) ? this.of(tab).chrome.getContextMenuItems(wc, params) : [];
  }
}
