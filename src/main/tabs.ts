import { WebContentsView, type Session, type WebContents } from 'electron';
import { EventEmitter } from 'node:events';
import { GROUP_HUES, type PermissionKind, type PermissionPrompt, type TabGroup } from '../shared/types';
import { HOME, errorPageUrl, errorTarget, hostOf, isErrorPage } from './address';
import type { HistoryStore } from './library';
import type { SettingsStore } from './settings';

const UPGRADE_TIMEOUT_MS = 8000;
const GESTURE_MS = 1500;
const CLOSED_LIMIT = 25;
const FAVICON_LIMIT = 256 * 1024;
const ERR_ABORTED = -3;
const SWEEP_MS = 20_000;
const SPLIT_MIN = 0.2;
/** Отдельный мир для своих проверок страницы: её скрипты их не видят. */
export const PROBE_WORLD = 1001;
/** Похоже ли это на статью: три длинных абзаца. */
const HAS_ARTICLE =
  "[...document.querySelectorAll('p')].slice(0, 400).filter((p) => p.textContent.trim().length > 140).length >= 3";

/** Изоляция включена всегда и настройками не отключается. */
const WEB_PREFERENCES: Electron.WebPreferences = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webSecurity: true,
  webviewTag: false,
  spellcheck: false,
  safeDialogs: true,
};

interface PendingPrompt extends PermissionPrompt {
  answer(allow: boolean, remember: boolean): void;
}

export interface Tab {
  id: number;
  view: WebContentsView;
  wc: WebContents;
  title: string;
  favicon: string | null;
  loading: boolean;
  blocked: number;
  /** Идёт переход с http на https: куда вернуться, если защищённой версии нет. */
  upgrade: { host: string; from: string; timer: NodeJS.Timeout } | null;
  /** Адрес, остановленный Safe Browsing. */
  threat: { url: string; type: string } | null;
  /** Адрес последней неудачной загрузки, его убираем из истории вкладки. */
  failedUrl: string;
  gestureAt: number;
  prompts: PendingPrompt[];
  popup: { site: string; url: string } | null;
  /** id группы, 0: вне групп. */
  group: number;
  /** Вкладка спит: страница выгружена из памяти, здесь её история. */
  asleep: { entries: Electron.NavigationEntry[]; active: number } | null;
  /** Когда вкладку в последний раз видели. */
  seenAt: number;
  /** На странице что-то набрали: усыпление потеряло бы текст. */
  typed: boolean;
  /** Камера, микрофон или видео в отдельном окне: усыплять нельзя. */
  busy: boolean;
  /** На странице есть статья для режима чтения. */
  readable: boolean;
}

/** Адрес вкладки, в том числе спящей. */
export const addressOf = (tab: Tab): string =>
  tab.asleep ? (tab.asleep.entries[tab.asleep.active]?.url ?? '') : tab.wc.getURL();

interface ClosedTab {
  entries: Electron.NavigationEntry[];
  active: number;
  index: number;
}

export interface CreateOptions {
  url?: string;
  index?: number;
  background?: boolean;
  closed?: ClosedTab;
  group?: number;
  /** Готовое содержимое от window.open(), чтобы сохранить связь с открывшей страницей. */
  adopt?: WebContents;
}

type TabEvents = {
  /** Изменилось то, что показывает верхняя панель. */
  change: [];
  created: [Tab];
  activated: [Tab];
  removed: [Tab];
  /** Для подключения клавиш и контекстного меню. */
  attach: [Tab];
  /** У вкладки сменилось содержимое: она уснула. */
  swapped: [Tab, WebContentsView];
  /** Изменилось, какие вкладки видны и как они расположены. */
  arrange: [];
  fullscreen: [Tab, boolean];
};

export class TabManager extends EventEmitter<TabEvents> {
  readonly list: Tab[] = [];
  /** Последняя попытка перед страницей ошибки. true: вкладка уже загружается другим путём. */
  rescue: (tab: Tab, url: string, error: string) => boolean = () => false;
  /** Фон внутренних страниц до первой отрисовки. */
  background = '#05070f';
  activeId = 0;
  /** Сайты, которым на время сеанса разрешён HTTP или опасное содержимое. */
  readonly httpAllowed = new Set<string>();
  readonly dangerAllowed = new Set<string>();
  readonly groups = new Map<number, TabGroup>();
  /** Две вкладки на одном экране. ratio: доля левой. */
  split: { left: number; right: number; ratio: number } | null = null;
  private nextGroup = 1;
  private readonly closed: ClosedTab[] = [];
  private readonly icons = new Map<string, string | null>();
  private nextId = 1;
  private nextPrompt = 1;
  private disposing = false;

  constructor(
    private readonly session: Session,
    private readonly settings: SettingsStore,
    private readonly history: HistoryStore,
  ) {
    super();
    setInterval(() => void this.sweep(), SWEEP_MS).unref();
  }

  get active(): Tab | undefined {
    return this.byId(this.activeId);
  }
  get canRestore(): boolean {
    return this.closed.length > 0;
  }
  byId(id: number): Tab | undefined {
    return this.list.find((t) => t.id === id);
  }
  byContents(webContentsId: number): Tab | undefined {
    return this.list.find((t) => t.wc.id === webContentsId);
  }
  homeUrl(): string {
    return this.settings.data.homeUrl || HOME;
  }

  // ---------- Открытие, закрытие, порядок ----------

  private newView(adopt?: WebContents): WebContentsView {
    const view = adopt
      ? new WebContentsView({ webContents: adopt })
      : new WebContentsView({ webPreferences: { ...WEB_PREFERENCES, session: this.session } });
    view.setBackgroundColor(this.background);
    return view;
  }

  create(o: CreateOptions = {}): Tab {
    const view = this.newView(o.adopt);
    const index = Math.min(o.index ?? this.list.length, this.list.length);
    const tab: Tab = {
      id: this.nextId++,
      view,
      wc: view.webContents,
      title: 'Новая вкладка',
      favicon: null,
      loading: false,
      blocked: 0,
      upgrade: null,
      threat: null,
      failedUrl: '',
      gestureAt: 0,
      prompts: [],
      popup: null,
      group: o.group && this.groups.has(o.group) ? o.group : this.groupAt(index),
      asleep: null,
      seenAt: Date.now(),
      typed: false,
      busy: false,
      readable: false,
    };
    this.list.splice(index, 0, tab);
    this.wire(tab);
    this.emit('attach', tab);
    this.emit('created', tab);

    if (o.closed) {
      void tab.wc.navigationHistory
        .restore({ entries: o.closed.entries, index: o.closed.active })
        .catch(() => {});
    } else if (o.url || !o.adopt) {
      this.load(tab, o.url ?? this.homeUrl());
    }
    if (o.background) this.emit('change');
    else this.activate(tab.id);
    return tab;
  }

  activate(id: number): void {
    const tab = this.byId(id);
    if (!tab) return;
    for (const t of [...this.visible, tab]) t.seenAt = Date.now();
    this.activeId = id;
    const group = this.groups.get(tab.group);
    if (group) group.collapsed = false;
    for (const t of this.visible) this.wake(t);
    this.emit('activated', tab);
    this.emit('change');
  }

  close(id: number): void {
    const tab = this.byId(id);
    if (!tab) return;
    const nav = tab.wc.navigationHistory;
    const all = tab.asleep?.entries ?? nav.getAllEntries();
    const current = tab.asleep?.active ?? nav.getActiveIndex();
    const entries = all.filter((e) => !isErrorPage(e.url));
    const worthKeeping = entries.length > 1 || (entries[0] && entries[0].url !== HOME);
    if (worthKeeping) {
      const before = all.slice(0, current + 1).filter((e) => !isErrorPage(e.url)).length;
      this.closed.push({ entries, active: Math.max(0, before - 1), index: this.list.indexOf(tab) });
      if (this.closed.length > CLOSED_LIMIT) this.closed.shift();
    }
    this.remove(tab);
    tab.wc.close();
  }

  private remove(tab: Tab): void {
    const index = this.list.indexOf(tab);
    if (index < 0) return;
    this.list.splice(index, 1);
    this.endUpgrade(tab);
    this.dropPrompts(tab);
    if (this.disposing) return;
    // Из двух половин остаётся та, которую не закрыли.
    const { split } = this;
    const pair = split && [split.left, split.right].includes(tab.id) ? split : null;
    if (pair) this.split = null;
    this.emit('removed', tab);
    this.tidyGroups();
    if (!this.list.length) this.create();
    else if (this.activeId === tab.id) {
      const rest = pair ? this.byId(pair.left === tab.id ? pair.right : pair.left) : undefined;
      this.activate((rest ?? this.nearest(index)).id);
    } else if (pair) this.emit('arrange');
    this.emit('change');
  }

  /** Ближайшая вкладка, которую видно в полосе. */
  private nearest(index: number): Tab {
    const open = (t: Tab | undefined): t is Tab => t !== undefined && !this.groups.get(t.group)?.collapsed;
    for (let d = 0; d <= this.list.length; d++) {
      const found = [this.list[index + d], this.list[index - 1 - d]].find(open);
      if (found) return found;
    }
    return this.list[Math.min(index, this.list.length - 1)]!;
  }

  restoreClosed(): void {
    const closed = this.closed.pop();
    if (closed) this.create({ closed, index: closed.index });
  }

  move(id: number, index: number): void {
    const from = this.list.findIndex((t) => t.id === id);
    if (from < 0 || !Number.isInteger(index)) return;
    const tab = this.list.splice(from, 1)[0]!;
    const to = Math.max(0, Math.min(index, this.list.length));
    const inside = this.groupAt(to);
    const beside = [this.list[to - 1], this.list[to]].some((t) => t?.group === tab.group);
    // Внутрь группы: вступает. В стороне от своей группы: выходит из неё.
    if (inside) tab.group = inside;
    else if (!beside && this.list.some((t) => t.group === tab.group)) tab.group = 0;
    this.list.splice(to, 0, tab);
    this.tidyGroups();
    this.emit('change');
  }

  cycle(step: number): void {
    const shown = this.list.filter((t) => t.id === this.activeId || !this.groups.get(t.group)?.collapsed);
    const i = shown.findIndex((t) => t.id === this.activeId);
    const next = shown[(i + step + shown.length) % shown.length];
    if (next) this.activate(next.id);
  }

  // ---------- Группы. Вкладки одной группы всегда стоят подряд ----------

  /** Группа, внутрь которой попадает это место. */
  private groupAt(index: number): number {
    const [before, after] = [this.list[index - 1]?.group, this.list[index]?.group];
    return before && before === after ? before : 0;
  }

  private tidyGroups(): void {
    for (const id of this.groups.keys()) if (!this.list.some((t) => t.group === id)) this.groups.delete(id);
  }

  newGroup(tabId: number): number {
    const tab = this.byId(tabId);
    if (!tab) return 0;
    const id = this.nextGroup++;
    this.groups.set(id, { id, name: '', color: (id - 1) % GROUP_HUES.length, collapsed: false });
    this.setGroup(tabId, id);
    return id;
  }

  /** group = 0: вынуть из группы. */
  setGroup(tabId: number, group: number): void {
    const tab = this.byId(tabId);
    if (!tab || tab.group === group || (group && !this.groups.has(group))) return;
    const at = this.list.indexOf(tab);
    this.list.splice(at, 1);
    const after = (g: number): number => (g ? this.list.findLastIndex((t) => t.group === g) + 1 : 0);
    // К новой группе в конец, а если её ещё нет, то сразу за прежней.
    const to = after(group) || after(tab.group) || at;
    this.list.splice(to, 0, tab);
    tab.group = group;
    this.tidyGroups();
    this.emit('change');
  }

  editGroup(id: number, patch: Partial<Omit<TabGroup, 'id'>>): void {
    const group = this.groups.get(id);
    if (!group) return;
    if (typeof patch.name === 'string') group.name = patch.name.trim().slice(0, 40);
    if (patch.color !== undefined && GROUP_HUES[patch.color] !== undefined) group.color = patch.color;
    if (typeof patch.collapsed === 'boolean') {
      group.collapsed = patch.collapsed;
      const { active } = this;
      if (group.collapsed && active?.group === id) {
        const next = this.nearest(this.list.indexOf(active));
        // Свернули всё, что было: открываем новую вкладку.
        if (next.group === id) this.create();
        else this.activate(next.id);
      }
    }
    this.emit('change');
  }

  ungroup(id: number): void {
    for (const t of this.list) if (t.group === id) t.group = 0;
    this.tidyGroups();
    this.emit('change');
  }

  closeGroup(id: number): void {
    for (const t of this.list.filter((x) => x.group === id)) this.close(t.id);
  }

  // ---------- Разделение экрана ----------

  /** Вкладки, которые сейчас на экране, слева направо. */
  get visible(): Tab[] {
    const { split, active } = this;
    if (!active) return [];
    if (!split || (split.left !== active.id && split.right !== active.id)) return [active];
    return [split.left, split.right].flatMap((id) => this.byId(id) ?? []);
  }

  /** Открывает рядом с текущей другую вкладку, адрес или новую вкладку. */
  openBeside(id: number, url?: string): void {
    const { active } = this;
    if (!active || id === active.id) return;
    const index = this.list.indexOf(active) + 1;
    const other = this.byId(id) ?? this.create({ index, group: active.group, background: true, ...(url ? { url } : {}) });
    this.split = { left: active.id, right: other.id, ratio: 0.5 };
    this.activate(other.id);
  }

  unsplit(): void {
    this.split = null;
    this.emit('arrange');
    this.emit('change');
  }

  swapHalves(): void {
    const { split } = this;
    if (!split) return;
    this.split = { left: split.right, right: split.left, ratio: 1 - split.ratio };
    this.emit('arrange');
    this.emit('change');
  }

  setRatio(ratio: number): void {
    if (!this.split) return;
    this.split.ratio = Math.max(SPLIT_MIN, Math.min(1 - SPLIT_MIN, ratio));
    this.emit('arrange');
  }

  // ---------- Сон ----------

  canSleep(tab: Tab): boolean {
    return (
      !tab.asleep &&
      !tab.loading &&
      !tab.typed &&
      !tab.busy &&
      !tab.prompts.length &&
      !this.visible.includes(tab) &&
      /^https?:/.test(tab.wc.getURL()) &&
      !tab.wc.isCurrentlyAudible() &&
      !tab.wc.isDevToolsOpened()
    );
  }

  /** Выгружает страницу. История вкладки и место прокрутки сохраняются. */
  sleep(tab: Tab): boolean {
    if (!this.canSleep(tab)) return false;
    const nav = tab.wc.navigationHistory;
    tab.asleep = { entries: nav.getAllEntries(), active: nav.getActiveIndex() };
    const old = tab.view;
    this.endUpgrade(tab);
    tab.view = this.newView();
    tab.wc = tab.view.webContents;
    tab.loading = false;
    this.wire(tab);
    this.emit('swapped', tab, old);
    this.emit('attach', tab);
    old.webContents.close();
    this.emit('change');
    return true;
  }

  private wake(tab: Tab): void {
    if (!tab.asleep) return;
    const { entries, active } = tab.asleep;
    tab.asleep = null;
    void tab.wc.navigationHistory.restore({ entries, index: active }).catch(() => {});
  }

  private async sweep(): Promise<void> {
    const minutes = this.settings.data.sleepAfter;
    if (!minutes) return;
    for (const tab of [...this.list]) {
      if (Date.now() - tab.seenAt < minutes * 60_000 || !this.canSleep(tab)) continue;
      // Видео в отдельном окне исчезло бы вместе со страницей.
      const pip = await Promise.race([
        tab.wc.executeJavaScriptInIsolatedWorld(PROBE_WORLD, [{ code: 'Boolean(document.pictureInPictureElement)' }]).catch(() => true),
        new Promise((r) => setTimeout(() => r(true), 1000)),
      ]);
      if (!pip && this.list.includes(tab)) this.sleep(tab);
    }
  }

  /** Окно уже закрыто: только завершаем страницы, интерфейс не трогаем. */
  dispose(): void {
    this.disposing = true;
    for (const t of this.list.splice(0)) {
      this.endUpgrade(t);
      if (!t.wc.isDestroyed()) t.wc.close();
    }
  }

  setBackground(color: string): void {
    this.background = color;
    for (const t of this.list) if (t.wc.getURL().startsWith('nova:')) t.view.setBackgroundColor(color);
  }

  // ---------- Навигация ----------

  load(tab: Tab, url: string): void {
    this.dropPrompts(tab);
    tab.asleep = null;
    // Ошибки загрузки обрабатывает событие did-fail-load.
    tab.wc.loadURL(url).catch(() => {});
  }

  /** Обновление. На странице ошибки повторяет исходный адрес. */
  reload(tab: Tab, ignoreCache = false): void {
    if (tab.asleep) return this.wake(tab);
    const url = tab.wc.getURL();
    if (isErrorPage(url)) this.load(tab, errorTarget(url));
    else if (ignoreCache) tab.wc.reloadIgnoringCache();
    else tab.wc.reload();
  }

  beginUpgrade(tab: Tab, host: string, from: string): void {
    // Сайт вернул нас с https обратно на http: защищённой версии нет.
    if (tab.upgrade?.host === host && tab.upgrade.from === from) return;
    this.endUpgrade(tab);
    const timer = setTimeout(() => {
      if (tab.upgrade?.timer !== timer) return;
      tab.wc.stop();
      this.upgradeFailed(tab, 'ERR_TIMED_OUT');
    }, UPGRADE_TIMEOUT_MS);
    tab.upgrade = { host, from, timer };
  }

  private endUpgrade(tab: Tab): void {
    if (tab.upgrade) clearTimeout(tab.upgrade.timer);
    tab.upgrade = null;
  }

  private upgradeFailed(tab: Tab, error: string): void {
    const up = tab.upgrade;
    if (!up) return;
    this.endUpgrade(tab);
    // Отказ на порту HTTPS обычно значит, что у сайта его нет, и прокси не поможет.
    if (error !== 'ERR_CONNECTION_REFUSED' && this.rescue(tab, up.from, error)) return;
    if (this.settings.isOn('httpsOnly', up.host)) {
      this.load(tab, errorPageUrl('https', up.from));
    } else {
      this.httpAllowed.add(up.host);
      this.load(tab, up.from);
    }
  }

  countBlocked(tab: Tab): void {
    tab.blocked++;
    this.emit('change');
  }

  hadGesture(tab: Tab): boolean {
    return Date.now() - tab.gestureAt < GESTURE_MS;
  }

  // ---------- Запросы разрешений ----------

  ask(tab: Tab, p: Omit<PendingPrompt, 'id'>): void {
    tab.prompts.push({ ...p, id: this.nextPrompt++ });
    this.emit('change');
  }

  answer(promptId: number, allow: boolean, remember: boolean): void {
    for (const tab of this.list) {
      const i = tab.prompts.findIndex((p) => p.id === promptId);
      if (i < 0) continue;
      const [prompt] = tab.prompts.splice(i, 1);
      prompt!.answer(allow, remember);
      this.emit('change');
      return;
    }
  }

  private dropPrompts(tab: Tab): void {
    for (const p of tab.prompts.splice(0)) p.answer(false, false);
  }

  // ---------- События страницы ----------

  private wire(tab: Tab): void {
    const { wc, view } = tab;
    const changed = (): void => void this.emit('change');

    wc.on('did-start-loading', () => {
      tab.loading = true;
      changed();
    });
    wc.on('did-stop-loading', () => {
      if (tab.wc !== wc) return;
      tab.loading = false;
      changed();
      if (!/^https?:/.test(wc.getURL())) return;
      void wc
        .executeJavaScriptInIsolatedWorld(PROBE_WORLD, [{ code: HAS_ARTICLE }])
        .then((readable) => {
          tab.readable = readable === true;
          changed();
        })
        .catch(() => {});
    });
    // Щелчок по второй половине экрана делает её главной.
    wc.on('focus', () => {
      if (tab.wc === wc && tab.id !== this.activeId && this.visible.includes(tab)) this.activate(tab.id);
    });
    wc.on('page-title-updated', (_e, title) => {
      tab.title = title;
      this.history.setTitle(wc.getURL(), title);
      changed();
    });
    wc.on('page-favicon-updated', (_e, urls) => void this.loadFavicon(tab, urls));
    wc.on('audio-state-changed', changed);

    wc.on('input-event', (_e, input) => {
      if (input.type === 'mouseDown' || input.type === 'keyDown' || input.type === 'rawKeyDown') {
        tab.gestureAt = Date.now();
      }
      if (input.type === 'char') tab.typed = true;
    });

    wc.on('did-navigate', (_e, url) => {
      this.endUpgrade(tab);
      this.dropPrompts(tab);
      tab.blocked = 0;
      tab.favicon = null;
      tab.popup = null;
      tab.typed = tab.busy = tab.readable = false;
      tab.title = wc.getTitle() || hostOf(url) || 'Новая вкладка';
      // Страницам без своего фона нужен белый, внутренним нужен тёмный.
      view.setBackgroundColor(url.startsWith('nova:') ? this.background : '#ffffff');
      this.cleanErrorEntries(tab);
      this.history.add(url, wc.getTitle());
      changed();
    });
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (!isMainFrame) return;
      this.history.add(url, wc.getTitle());
      changed();
    });

    wc.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
      if (!isMainFrame) return;
      const threat = tab.threat;
      tab.threat = null;
      if (threat && hostOf(threat.url) === hostOf(url)) {
        this.endUpgrade(tab);
        this.load(tab, errorPageUrl('danger', threat.url, threat.type));
        return;
      }
      if (code === ERR_ABORTED) return;
      tab.failedUrl = url;
      if (tab.upgrade && tab.upgrade.host === hostOf(url)) {
        this.upgradeFailed(tab, description);
        return;
      }
      if (this.rescue(tab, url, description)) return;
      // Коды от -200 до -299: ошибки сертификата. Обойти их нельзя.
      const kind = code <= -200 && code > -300 ? 'cert' : 'network';
      this.load(tab, errorPageUrl(kind, url, description));
    });

    wc.on('render-process-gone', (_e, d) => {
      if (d.reason !== 'clean-exit' && tab.wc === wc) this.load(tab, errorPageUrl('crash', wc.getURL(), d.reason));
    });
    wc.on('destroyed', () => {
      if (tab.wc === wc) this.remove(tab);
    });

    // Сайты не могут открывать внутренние страницы nova://.
    const guard = (e: Electron.Event, url: string): void => {
      if (url.startsWith('nova:') && !wc.getURL().startsWith('nova:')) e.preventDefault();
    };
    wc.on('will-frame-navigate', (e) => guard(e, e.url));
    wc.on('will-redirect', (e) => guard(e, e.url));
    wc.on('will-attach-webview', (e) => e.preventDefault());
    wc.setWebRTCIPHandlingPolicy('default_public_interface_only');

    wc.on('enter-html-full-screen', () => this.emit('fullscreen', tab, true));
    wc.on('leave-html-full-screen', () => this.emit('fullscreen', tab, false));

    wc.setWindowOpenHandler(({ url, disposition }) => {
      const from = wc.getURL();
      if (url.startsWith('nova:') && !from.startsWith('nova:')) return { action: 'deny' };
      const host = hostOf(from);
      if (!this.hadGesture(tab) && this.settings.isOn('popups', host)) {
        tab.popup = { site: host, url };
        tab.blocked++;
        changed();
        return { action: 'deny' };
      }
      // Одно нажатие открывает не больше одной вкладки.
      tab.gestureAt = 0;
      return {
        action: 'allow',
        outlivesOpener: true,
        overrideBrowserWindowOptions: { webPreferences: WEB_PREFERENCES },
        createWindow: (options) => {
          const adopt = (options as { webContents?: WebContents }).webContents;
          return this.create({
            ...(adopt ? { adopt } : { url }),
            index: this.list.indexOf(tab) + 1,
            group: tab.group,
            background: disposition === 'background-tab',
          }).wc;
        },
      };
    });
  }

  /** Чтобы «назад» не возвращал на страницу ошибки, убираем её из истории вкладки. */
  private cleanErrorEntries(tab: Tab): void {
    const nav = tab.wc.navigationHistory;
    const active = nav.getActiveIndex();
    if (tab.failedUrl && active > 0 && nav.getEntryAtIndex(active - 1)?.url === tab.failedUrl) {
      nav.removeEntryAtIndex(active - 1);
    }
    tab.failedUrl = '';
    if (isErrorPage(tab.wc.getURL())) return;
    for (let i = nav.length() - 1; i >= 0; i--) {
      if (i !== nav.getActiveIndex() && isErrorPage(nav.getEntryAtIndex(i)?.url ?? '')) nav.removeEntryAtIndex(i);
    }
  }

  /** Значок загружается без cookie и хранится как data URL. */
  private async loadFavicon(tab: Tab, urls: string[]): Promise<void> {
    const page = tab.wc.getURL();
    const url = urls.find((u) => /^(https?|data):/i.test(u));
    if (!url) return;
    let icon = this.icons.get(url);
    if (icon === undefined) {
      icon = await this.fetchIcon(url);
      if (this.icons.size > 500) this.icons.clear();
      this.icons.set(url, icon);
    }
    if (tab.wc.isDestroyed() || hostOf(tab.wc.getURL()) !== hostOf(page)) return;
    tab.favicon = icon;
    this.emit('change');
  }

  private async fetchIcon(url: string): Promise<string | null> {
    if (url.startsWith('data:')) return url.startsWith('data:image/') && url.length < FAVICON_LIMIT ? url : null;
    try {
      // Та же сессия, что у страницы: значок идёт тем же путём, напрямую или через прокси.
      const res = await this.session.fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(8000) });
      const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim();
      if (!res.ok || !/^image\/[\w.+-]+$/.test(type)) return null;
      const body = Buffer.from(await res.arrayBuffer());
      return body.length && body.length < FAVICON_LIMIT ? `data:${type};base64,${body.toString('base64')}` : null;
    } catch {
      return null;
    }
  }
}

export const permissionPromptView = (tab: Tab): PermissionPrompt | null => {
  const p = tab.prompts[0];
  return p ? { id: p.id, site: p.site, kinds: p.kinds as PermissionKind[], detail: p.detail } : null;
};
