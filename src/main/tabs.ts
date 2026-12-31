import { WebContentsView, ipcMain, type Session, type WebContents, type WebFrameMain } from 'electron';
import { EventEmitter } from 'node:events';
import { freemem, totalmem } from 'node:os';
import { SLEEP_NOW, SLEEP_SOON, GROUP_HUES, type PermissionKind, type PermissionPrompt, type Exit, type ProxyRoute, type SiteSound, type TabGroup } from '../shared/types';
import { HOME, errorPageUrl, errorTarget, hostOf, isErrorPage } from './address';
import type { HistoryStore } from './library';
import { siteOf } from './proxy';
import type { SettingsStore } from './settings';
import { loadIcon } from './site-icon';
import { AWAKE_TEXT, awake, backTo } from './sleep';

const UPGRADE_TIMEOUT_MS = 8000;
const GESTURE_MS = 1500;
const CLOSED_LIMIT = 25;
/** Сколько значков страницы попробовать и когда повторить неудачные. */
const ICON_TRIES = 6;
const ICON_RETRY_MS = 5 * 60_000;
const ERR_ABORTED = -3;
const SWEEP_MS = 20_000;
/** Памяти компьютера осталось мало: вкладки засыпают раньше, чем выбрано в настройках. */
const LOW_MEMORY = 0.12;
const LOW_MEMORY_MINUTES = 5;
const SPLIT_MIN = 0.2;
/** Chromium снимает отметку «звучит» в каждой паузе между нотами, а вкладка молчит только после двух секунд. */
const HUSH_MS = 2000;
/** Ползунок двигают плавно, а на диск попадает только то, на чём остановились. */
const KEEP_SOUND_MS = 300;
/** Плееры, которыми управляют с телефона: уснувшая вкладка пропала бы из списка устройств. */
/** Через секунду после ухода: столько хватает, чтобы пролистать вкладки и не будить каждую заново. */
const LEAVE_MS = 1000;
/** Столько не трогаем вкладку, где остановили видео или музыку, и ту, которую ещё не открывали. */
const CALM_MINUTES = 30;
const PLAYERS = /^https:\/\/open\.spotify\.com\//;
/** Отдельный мир для своих проверок страницы: её скрипты их не видят. */
export const PROBE_WORLD = 1001;
/** Здесь слушают, а не читают: режим чтения только прервал бы музыку. */
export const isMusicSite = (url: string): boolean =>
  /^https:\/\/(open\.spotify\.com|music\.youtube\.com|music\.yandex\.[a-z.]+|music\.apple\.com|([a-z]+\.)?soundcloud\.com|www\.deezer\.com|listen\.tidal\.com|tidal\.com)\//.test(url);
/** Похоже ли это на статью: три длинных абзаца, которые видно. Окно про cookie и подвал не в счёт. */
const HAS_ARTICLE = `[...document.querySelectorAll('p')].slice(0, 400).filter((p) =>
  p.textContent.trim().length > 140 && p.getClientRects().length && p.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
  !p.closest('footer, nav, dialog, [role=dialog], [aria-modal=true]')).length >= 3`;
/** Сайты, которые меняют страницу без загрузки, дорисовывают её не сразу. */
const REDRAWN_MS = 1000;

/** Изоляция включена всегда и настройками не отключается. */
const WEB_PREFERENCES: Electron.WebPreferences = {
  // Курсор в адресной строке новой вкладки не должен уходить на страницу, когда она загрузится.
  focusOnNavigation: false,
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  // Node.js страницам это не даёт, он выключен строкой выше. Это запускает preload и внутри
  // встроенных кадров: там тоже есть реклама, плееры и формы входа.
  nodeIntegrationInSubFrames: true,
  webSecurity: true,
  webviewTag: false,
  spellcheck: false,
  safeDialogs: true,
};
/**
 * Подсказка dns-prefetch на странице спрашивает имя сайта у обычного DNS, даже если вкладка идёт
 * через прокси или Tor. В таких вкладках она отключена.
 */
const QUIET: Electron.WebPreferences = { additionalArguments: ['--blink-settings=dnsPrefetchingEnabled=false'] };

interface PendingPrompt extends PermissionPrompt {
  answer(allow: boolean, remember: boolean): void;
}

export interface Tab {
  id: number;
  view: WebContentsView;
  wc: WebContents;
  title: string;
  favicon: string | null;
  /** Номер поиска значка: ответ прежнего поиска опоздал и уже не нужен. 0: страница о значке ещё не говорила. */
  iconTurn: number;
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
  /** Закреплена: стоит слева и открывается при каждом запуске. */
  pinned: boolean;
  /** Вкладка спит: страница выгружена из памяти, здесь её история. */
  asleep: { entries: Electron.NavigationEntry[]; active: number; scroll?: number } | null;
  /** Когда вкладку в последний раз видели. */
  seenAt: number;
  /** Вкладку открывали, а потом ушли на другую. */
  left: boolean;
  /** На странице что-то набрали: усыпление потеряло бы текст. */
  typed: boolean;
  /** Сайту дали камеру или микрофон: усыплять нельзя. */
  busy: boolean;
  /** На странице есть статья для режима чтения. */
  readable: boolean;
  /** Через что идёт вкладка. У каждого выхода своя сессия, пусто: обычная, напрямую. */
  exit: Exit | '';
  /** Решение человека о прокси для этой вкладки. */
  route: ProxyRoute;
  /** Адрес, ради которого вкладку переносят в другую сессию, пока он не открылся. */
  moving: string;
  /** Последний запрос страницы: по нему видно цепочку перенаправлений. */
  chain: { id: number; url: string; start: string };
  /** Куда вкладка идёт сейчас, вместе с частью после «#». */
  heading: string;
  /** Вкладку перенесли, но новая страница ещё не открылась. */
  landing: boolean;
  /** Громкость, 0–100. Держится, пока вкладка открыта. */
  volume: number;
  /** Сайт, чья сохранённая громкость сейчас действует. Пусто: громкость выбрана только для вкладки. */
  soundOf: string;
  keepTimer: NodeJS.Timeout | null;
  /** На вкладке что-то играет. Короткие паузы не считаются тишиной. */
  sounding: boolean;
  hushTimer: NodeJS.Timeout | null;
}

const withoutHash = (url: string): string => url.split('#')[0]!;
const sameAddress = (a: string | undefined, b: string): boolean => a !== undefined && withoutHash(a) === withoutHash(b);

/** Адрес вкладки, в том числе спящей. */
export const addressOf = (tab: Tab): string =>
  tab.asleep ? (tab.asleep.entries[tab.asleep.active]?.url ?? '') : tab.wc.getURL();

interface ClosedTab {
  entries: Electron.NavigationEntry[];
  active: number;
  index: number;
  route: ProxyRoute;
  pinned?: boolean;
}

/** Открытые вкладки на время перезапуска. */
export interface SavedTabs {
  tabs: (ClosedTab & { group: number })[];
  groups: TabGroup[];
  active: number;
  /** Номера вкладок, открытых рядом. */
  split: [number, number] | null;
}

/** Что написать на странице ошибки. tried: через что уже пробовали. */
export interface Failure {
  error: string;
  tried: string;
}

export interface CreateOptions {
  url?: string;
  index?: number;
  background?: boolean;
  closed?: ClosedTab;
  group?: number;
  /** Готовое содержимое от window.open(), чтобы сохранить связь с открывшей страницей. */
  adopt?: WebContents;
  /** Сессия готового содержимого. */
  exit?: Exit | '';
  /** Вместе с closed: не загружать страницу, пока вкладку не откроют. */
  asleep?: boolean;
  route?: ProxyRoute;
  pinned?: boolean;
}

type TabEvents = {
  /** Изменилось то, что показывает верхняя панель. */
  change: [];
  /** Загружен значок страницы: её адрес и сам значок. */
  icon: [string, string];
  created: [Tab];
  activated: [Tab];
  removed: [Tab];
  /** Для подключения клавиш и контекстного меню. */
  attach: [Tab];
  /** У вкладки сменилось содержимое: она уснула или перешла в другую сессию. */
  swapped: [Tab, WebContentsView];
  /** Изменилось, какие вкладки видны и как они расположены. */
  arrange: [];
  fullscreen: [Tab, boolean];
};

export class TabManager extends EventEmitter<TabEvents> {
  readonly list: Tab[] = [];
  /** Последняя попытка перед страницей ошибки. true: вкладка уже загружается другим путём, иначе что показать. */
  rescue: (tab: Tab, url: string, error: string) => true | Failure | null = () => null;
  /** Через что открывать адрес. Решает ProxyManager. */
  routes: (tab: Pick<Tab, 'id' | 'exit' | 'route'>, url: string, from: string) => Exit | '' = () => '';
  /** Выход ещё не готов: true, если вкладку уже отправили ждать. */
  gate: (tab: Tab, exit: Exit | '', url: string) => boolean = () => false;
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
  /** Общая громкость браузера. Пока ползунок двигают, отличается от сохранённой. */
  private master = 100;
  private readonly closed: ClosedTab[] = [];
  /** Адрес значка -> сам значок. */
  private readonly icons = new Map<string, { icon: string | null; until: number }>();
  private iconTurns = 0;
  /** Сайт -> его последний значок. */
  private readonly known = new Map<string, string>();
  /** Значки прошлых запусков. */
  savedIcon: (url: string) => string | null = () => null;
  private nextId = 1;
  private nextPrompt = 1;
  private disposing = false;

  constructor(
    private readonly session: Session,
    private readonly exits: Record<Exit, Session>,
    private readonly settings: SettingsStore,
    private readonly history: HistoryStore,
  ) {
    super();
    setInterval(() => void this.sweep(), SWEEP_MS).unref();
    // Страница или кадр внутри неё загрузились заново: громкость там снова полная.
    ipcMain.on('nova:volume', (e) => {
      const tab = this.byContents(e.sender.id);
      if (tab && this.levelOf(tab) < 1 && e.senderFrame) this.tellVolume(tab, e.senderFrame);
    });
    this.master = settings.data.volume;
    settings.on('change', () => {
      if (this.master !== settings.data.volume) this.setMaster(settings.data.volume);
    });
  }

  // ---------- Звук ----------

  setMuted(tab: Tab, muted: boolean): void {
    tab.wc.setAudioMuted(muted);
    this.keepSound(tab);
    this.emit('change');
  }

  setMaster(percent: number): void {
    this.master = Math.max(0, Math.min(100, Math.round(percent)));
    for (const tab of this.list) this.tellAll(tab);
  }

  /** Сайт вкладки без поддоменов. Пусто на внутренних страницах. */
  siteOf(tab: Tab): string {
    const url = addressOf(tab);
    return /^https?:/.test(url) ? siteOf(hostOf(url)) : '';
  }

  /** «Запомнить для этого сайта». */
  rememberSound(tab: Tab, on: boolean): void {
    const site = this.siteOf(tab);
    if (!site) return;
    if (on) return this.setSiteSound(site, { volume: tab.volume, muted: tab.wc.isAudioMuted() });
    // Забыли сайт, но сейчас всё звучит так же, как до нажатия.
    for (const t of this.list) if (t.soundOf === site) t.soundOf = '';
    this.settings.setSiteVolume(site, null);
  }

  /** Громкость сайта во всех его вкладках. null: забыть и вернуть полную. */
  setSiteSound(site: string, sound: SiteSound | null): void {
    this.settings.setSiteVolume(site, sound);
    for (const tab of this.list) if (this.siteOf(tab) === site) this.followSite(tab);
    this.emit('change');
  }

  /** Ставит вкладке громкость сайта, на который она перешла. */
  private followSite(tab: Tab): void {
    const site = this.siteOf(tab);
    const saved = site ? this.settings.data.siteVolumes[site] : undefined;
    // Громкость, выбранная только для вкладки, переходит вместе с ней.
    if (!saved && !tab.soundOf) return;
    tab.soundOf = saved ? site : '';
    tab.volume = saved?.volume ?? 100;
    tab.wc.setAudioMuted(saved?.muted ?? false);
    this.tellAll(tab);
  }

  private keepSound(tab: Tab): void {
    if (!tab.soundOf) return;
    if (tab.keepTimer) clearTimeout(tab.keepTimer);
    const site = tab.soundOf;
    tab.keepTimer = setTimeout(() => {
      tab.keepTimer = null;
      if (tab.soundOf === site && !tab.wc.isDestroyed()) this.setSiteSound(site, { volume: tab.volume, muted: tab.wc.isAudioMuted() });
    }, KEEP_SOUND_MS);
  }

  setVolume(tab: Tab, percent: number): void {
    tab.volume = Math.max(0, Math.min(100, Math.round(percent)));
    this.tellAll(tab);
    // Прибавили громкость на вкладке без звука: ждут, что она заиграет.
    if (tab.volume && tab.wc.isAudioMuted()) tab.wc.setAudioMuted(false);
    this.keepSound(tab);
    this.emit('change');
  }

  private heard(tab: Tab, audible: boolean): void {
    if (tab.hushTimer) clearTimeout(tab.hushTimer);
    tab.hushTimer = null;
    if (audible === tab.sounding) return;
    const set = (): void => {
      tab.hushTimer = null;
      tab.sounding = audible;
      this.emit('change');
    };
    if (audible) set();
    else tab.hushTimer = setTimeout(set, HUSH_MS);
  }

  /** Что слышно на самом деле: громкость вкладки вместе с общей, 0–1. */
  private levelOf(tab: Tab): number {
    return (tab.volume * this.master) / 10_000;
  }

  private tellAll(tab: Tab): void {
    if (tab.wc.isDestroyed()) return;
    for (const frame of tab.wc.mainFrame.framesInSubtree) this.tellVolume(tab, frame);
  }

  private tellVolume(tab: Tab, frame: WebFrameMain): void {
    if (!frame.isDestroyed()) frame.send('nova:volume', this.levelOf(tab));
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

  /** Ссылка из вкладки с VPN открывается тоже через VPN, а не напрямую. */
  passed(tab: Tab): ProxyRoute {
    return tab.route === 'vpn' ? 'vpn' : 'auto';
  }

  // ---------- Открытие, закрытие, порядок ----------

  private newView(exit: Exit | '', adopt?: WebContents): WebContentsView {
    const view = adopt
      ? new WebContentsView({ webContents: adopt })
      : new WebContentsView({ webPreferences: { ...WEB_PREFERENCES, session: exit ? this.exits[exit] : this.session, ...(exit ? QUIET : {}) } });
    view.setBackgroundColor(this.background);
    return view;
  }

  create(o: CreateOptions = {}): Tab {
    const route = o.route ?? o.closed?.route ?? 'auto';
    const start = o.closed ? (o.closed.entries[o.closed.active]?.url ?? '') : (o.url ?? this.homeUrl());
    const exit = o.adopt ? (o.exit ?? '') : this.routes({ id: 0, exit: '', route }, start, '');
    const view = this.newView(exit, o.adopt);
    const pinned = o.pinned ?? o.closed?.pinned === true;
    const index = this.place(o.index ?? this.list.length, pinned);
    const tab: Tab = {
      id: this.nextId++,
      view,
      wc: view.webContents,
      title: 'Новая вкладка',
      favicon: this.iconOf(start),
      iconTurn: 0,
      loading: false,
      blocked: 0,
      upgrade: null,
      threat: null,
      failedUrl: '',
      gestureAt: 0,
      prompts: [],
      popup: null,
      group: pinned ? 0 : o.group && this.groups.has(o.group) ? o.group : this.groupAt(index),
      pinned,
      asleep: null,
      seenAt: Date.now(),
      left: false,
      typed: false,
      busy: false,
      readable: false,
      exit,
      route,
      moving: '',
      chain: { id: 0, url: '', start: '' },
      heading: '',
      landing: false,
      volume: 100,
      soundOf: '',
      keepTimer: null,
      sounding: false,
      hushTimer: null,
    };
    this.list.splice(index, 0, tab);
    this.wire(tab);
    this.emit('attach', tab);
    this.emit('created', tab);

    if (o.closed && o.asleep) {
      tab.asleep = { entries: o.closed.entries, active: o.closed.active };
      tab.title = o.closed.entries[o.closed.active]?.title || tab.title;
      this.followSite(tab);
    } else if (o.closed && this.gate(tab, exit, start)) {
      // Tor или VPN ещё подключается: страница откроется, когда он будет готов.
    } else if (o.closed) {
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
    const before = this.visible;
    for (const t of [...before, tab]) t.seenAt = Date.now();
    this.activeId = id;
    const { visible } = this;
    for (const t of before) t.left = !visible.includes(t);
    for (const t of visible) t.left = false;
    const wait = this.sleepSoon();
    if (wait && before.some((t) => t.left)) setTimeout(() => void this.sweep(), wait).unref();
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
      this.closed.push({ entries, active: Math.max(0, before - 1), index: this.list.indexOf(tab), route: tab.route, pinned: tab.pinned });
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

  // ---------- Перезапуск ----------

  /** all = false: только закреплённые, они открываются при каждом запуске. */
  snapshot(all: boolean): SavedTabs {
    const tabs = this.list.map((tab, index) => {
      const nav = tab.wc.navigationHistory;
      const { entries, active } = tab.asleep ?? { entries: nav.getAllEntries(), active: nav.getActiveIndex() };
      // Вместо страницы ошибки запоминаем адрес, который не открылся.
      const real = entries.map((e) => (isErrorPage(e.url) ? { url: errorTarget(e.url), title: e.title } : e));
      return { entries: real, active, index, route: tab.route, group: tab.group, pinned: tab.pinned };
    });
    const at = (id: number): number => this.list.findIndex((t) => t.id === id);
    return {
      tabs: tabs.filter((t) => t.entries.length && (all || t.pinned)),
      groups: all ? [...this.groups.values()] : [],
      active: all ? at(this.activeId) : -1,
      split: all && this.split ? [at(this.split.left), at(this.split.right)] : null,
    };
  }

  /** Открывает сохранённые вкладки. Загружаются только видимые, остальные спят. false: открывать на экране нечего. */
  restore(saved: SavedTabs): boolean {
    for (const g of saved.groups) {
      this.groups.set(g.id, { ...g });
      this.nextGroup = Math.max(this.nextGroup, g.id + 1);
    }
    const made = new Map<number, Tab>();
    for (const t of saved.tabs) made.set(t.index, this.create({ closed: t, group: t.group, asleep: true, background: true }));
    const [left, right] = (saved.split ?? []).map((i) => made.get(i));
    if (left && right) this.split = { left: left.id, right: right.id, ratio: 0.5 };
    // Были сохранены одни закреплённые: рядом с ними нужна обычная вкладка.
    if (saved.active < 0) return false;
    const active = made.get(saved.active) ?? this.list[0];
    if (active) this.activate(active.id);
    return active !== undefined;
  }

  restoreClosed(): void {
    const closed = this.closed.pop();
    if (closed) this.create({ closed, index: closed.index });
  }

  /** Закреплённые всегда левее остальных. */
  private place(index: number, pinned: boolean): number {
    const pins = this.list.filter((t) => t.pinned).length;
    return pinned ? Math.max(0, Math.min(index, pins)) : Math.max(pins, Math.min(index, this.list.length));
  }

  setPinned(tab: Tab, on: boolean): void {
    if (tab.pinned === on) return;
    this.list.splice(this.list.indexOf(tab), 1);
    // И закреплённая, и откреплённая встаёт на границу: последней среди закреплённых или первой после них.
    this.list.splice(this.list.filter((t) => t.pinned).length, 0, tab);
    tab.pinned = on;
    tab.group = 0;
    this.tidyGroups();
    this.emit('change');
  }

  move(id: number, index: number): void {
    const from = this.list.findIndex((t) => t.id === id);
    if (from < 0 || !Number.isInteger(index)) return;
    const tab = this.list.splice(from, 1)[0]!;
    const to = this.place(index, tab.pinned);
    if (tab.pinned) {
      this.list.splice(to, 0, tab);
      this.emit('change');
      return;
    }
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
    this.setPinned(tab, false);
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
    const other = this.byId(id) ?? this.create({ index, group: active.group, background: true, ...(url ? { url, route: this.passed(active) } : {}) });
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

  /** Из вкладки ещё качается файл. */
  downloading: (contents: number) => boolean = () => false;

  /** Можно ли усыпить, судя по самой вкладке. Что происходит на странице, спрашивает sleep(). */
  canSleep(tab: Tab): boolean {
    return (
      !tab.asleep &&
      !tab.loading &&
      !tab.busy &&
      !tab.prompts.length &&
      !this.visible.includes(tab) &&
      /^https?:/.test(tab.wc.getURL()) &&
      !PLAYERS.test(tab.wc.getURL()) &&
      !tab.sounding &&
      !tab.wc.isCurrentlyAudible() &&
      !tab.wc.isDevToolsOpened() &&
      !this.downloading(tab.wc.id)
    );
  }

  /**
   * Выгружает страницу. История вкладки и место прокрутки сохраняются.
   * Возвращает причину, если страница занята, и пустую строку, если вкладка уснула.
   */
  async sleep(tab: Tab, soon = false): Promise<string> {
    const { wc } = tab;
    if (!this.canSleep(tab)) return 'вкладка сейчас занята';
    // Окно входа передаёт ответ странице, которая его открыла.
    if (soon && this.list.some((t) => !t.asleep && !t.wc.isDestroyed() && t.wc.opener?.top === wc.mainFrame)) return 'ждёт открытое ею окно';
    const why = await awake(wc, tab.typed, soon);
    if (why) return AWAKE_TEXT[why];
    const scroll = Number(await wc.executeJavaScriptInIsolatedWorld(PROBE_WORLD, [{ code: 'scrollY' }]).catch(() => 0));
    // Пока спрашивали страницу, вкладку могли открыть, закрыть или увести на другой адрес.
    if (tab.wc !== wc || !this.list.includes(tab) || !this.canSleep(tab)) return 'вкладка сейчас занята';
    const nav = wc.navigationHistory;
    tab.asleep = { entries: nav.getAllEntries(), active: nav.getActiveIndex(), scroll };
    this.replace(tab, tab.exit);
    this.emit('change');
    return '';
  }

  async sleepAll(tabs: Tab[]): Promise<number> {
    const answers = await Promise.all(tabs.map((t) => this.sleep(t)));
    return answers.filter((why) => !why).length;
  }

  /** Ставит вкладке пустое содержимое в нужной сессии вместо прежнего. */
  private replace(tab: Tab, exit: Exit | ''): void {
    const old = tab.view;
    this.endUpgrade(tab);
    this.dropPrompts(tab);
    tab.exit = exit;
    tab.view = this.newView(exit);
    tab.wc = tab.view.webContents;
    tab.wc.setAudioMuted(old.webContents.isAudioMuted());
    this.heard(tab, false);
    tab.loading = tab.typed = tab.busy = tab.readable = false;
    this.wire(tab);
    this.emit('swapped', tab, old);
    this.emit('attach', tab);
    // Мы можем быть внутри события этой самой страницы.
    setImmediate(() => {
      if (!old.webContents.isDestroyed()) old.webContents.close();
    });
  }

  // ---------- Перенос в сессию с прокси и обратно ----------

  /**
   * Открывает адрес в другой сессии. Менять сессию готовой страницы Chromium не
   * умеет, поэтому вкладка получает новое содержимое, а её история сохраняется.
   */
  transfer(tab: Tab, exit: Exit | '', url: string): void {
    if (this.gate(tab, exit, url)) return;
    const nav = tab.wc.navigationHistory;
    const all = tab.asleep?.entries ?? nav.getAllEntries();
    const at = tab.asleep?.active ?? nav.getActiveIndex();
    const target = sameAddress(tab.heading, url) ? tab.heading : url;
    // «Назад» или «Вперёд» на страницу из другой сессии: место в истории сохраняем.
    // Пока идёт такой переход, номер записи уже указывает на его цель, а адрес ещё прежний.
    const moved = sameAddress(all[at]?.url, url) && !sameAddress(tab.wc.getURL(), url);
    const step = tab.failedUrl ? undefined : moved ? at : [at - 1, at + 1].find((i) => sameAddress(all[i]?.url, url));
    const before = all.slice(0, at + 1).filter((e) => !isErrorPage(e.url));
    while (before.length && sameAddress(before.at(-1)!.url, url)) before.pop();

    const focused = tab.wc.isFocused();
    tab.asleep = null;
    this.replace(tab, exit);
    tab.moving = URL.canParse(target) ? new URL(target).href : target;
    tab.loading = tab.landing = true;
    const { navigationHistory } = tab.wc;
    if (step !== undefined) void navigationHistory.restore({ entries: all, index: step }).catch(() => {});
    else {
      // Восстановленная страница тут же уступает место новой, её запрос отменит фильтр.
      if (before.length) void navigationHistory.restore({ entries: before, index: before.length - 1 }).catch(() => {});
      tab.wc.loadURL(target).catch(() => {});
    }
    if (this.visible.includes(tab)) this.emit('arrange');
    if (focused) tab.wc.focus();
    this.emit('change');
  }

  /**
   * Решает судьбу запроса страницы. stop: запрос нужно отменить, потому что
   * вкладка откроет адрес в другой сессии или уже открывает другой адрес.
   */
  checkRoute(tab: Tab, id: number, url: string, method: string): 'go' | 'stop' {
    if (tab.moving) {
      if (!sameAddress(tab.moving, url)) return 'stop';
      tab.moving = '';
    }
    const next = tab.chain.id === id;
    const from = next ? tab.chain.url : tab.wc.getURL();
    tab.chain = { id, url, start: next ? tab.chain.start : url };
    // Отправленную форму заново в другой сессии не повторить.
    if (method !== 'GET') return 'go';
    const exit = this.routes(tab, url, from);
    if (exit === tab.exit) return 'go';
    const { wc } = tab;
    // Раньше, чем придёт событие об отменённом запросе.
    queueMicrotask(() => {
      if (tab.wc === wc && this.list.includes(tab)) this.transfer(tab, exit, url);
    });
    return 'stop';
  }

  /** Вместо страницы началась загрузка файла: возвращаем вкладку туда, где она была. */
  settle(tab: Tab): void {
    if (!tab.landing) return;
    tab.landing = false;
    if (tab.wc.navigationHistory.length()) tab.wc.reload();
  }

  private wake(tab: Tab): void {
    if (!tab.asleep) return;
    const { entries, active, scroll } = tab.asleep;
    if (this.gate(tab, tab.exit, entries[active]?.url ?? '')) return;
    tab.asleep = null;
    const { wc } = tab;
    if (scroll) {
      wc.once('did-navigate', (_e, url) => {
        if (!sameAddress(entries[active]?.url, url)) return;
        wc.once('dom-ready', () => void wc.executeJavaScriptInIsolatedWorld(PROBE_WORLD, [{ code: backTo(scroll) }]).catch(() => {}));
      });
    }
    void wc.navigationHistory.restore({ entries, index: active }).catch(() => {});
  }

  /** Через сколько миллисекунд усыплять вкладку, с которой ушли. 0: срок длинный, хватает обычного обхода. */
  private sleepSoon(): number {
    const chosen = this.settings.data.sleepAfter;
    if (chosen === SLEEP_NOW) return LEAVE_MS;
    return chosen <= SLEEP_SOON ? chosen * 60_000 : 0;
  }

  private async sweep(): Promise<void> {
    const chosen = this.settings.data.sleepAfter;
    if (!chosen) return;
    const soon = this.sleepSoon();
    const minutes = freemem() / totalmem() < LOW_MEMORY ? Math.min(chosen, LOW_MEMORY_MINUTES) : chosen;
    for (const tab of [...this.list]) {
      const away = (Date.now() - tab.seenAt) / 60_000;
      const calm = soon > 0 && away < CALM_MINUTES;
      if (soon ? (calm && !tab.left) || away * 60_000 < soon - 50 : away < minutes) continue;
      if (!this.canSleep(tab) || this.settings.data.sleepExcept.includes(this.siteOf(tab))) continue;
      await this.sleep(tab, calm);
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
    const exit = this.routes(tab, url, '');
    if (exit !== tab.exit) return this.transfer(tab, exit, url);
    tab.asleep = null;
    // Ошибки загрузки обрабатывает событие did-fail-load.
    tab.wc.loadURL(url).catch(() => {});
  }

  /** Адрес не открылся: пробуем другой путь, а если его нет, говорим об этом. */
  failed(tab: Tab, url: string, error: string): void {
    const result = this.rescue(tab, url, error);
    if (result !== true) this.load(tab, errorPageUrl('network', url, result?.error ?? error, result?.tried));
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

  endUpgrade(tab: Tab): void {
    if (tab.upgrade) clearTimeout(tab.upgrade.timer);
    tab.upgrade = null;
  }

  private upgradeFailed(tab: Tab, error: string): void {
    const up = tab.upgrade;
    if (!up) return;
    this.endUpgrade(tab);
    // Отказ на порту HTTPS обычно значит, что у сайта его нет, и прокси не поможет.
    if (error !== 'ERR_CONNECTION_REFUSED' && !tab.exit && this.rescue(tab, up.from, error) === true) return;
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
    // После сна или переноса прежняя страница ещё шлёт события, они уже не о вкладке.
    const live = (): boolean => tab.wc === wc;
    const changed = (): void => {
      if (live()) this.emit('change');
    };

    const probe = (): void => {
      const url = wc.isDestroyed() ? '' : wc.getURL();
      if (!live() || !/^https?:/.test(url)) return;
      void (isMusicSite(url) ? Promise.resolve(false) : wc.executeJavaScriptInIsolatedWorld(PROBE_WORLD, [{ code: HAS_ARTICLE }]))
        .then((readable) => {
          if (!live() || tab.readable === (readable === true)) return;
          tab.readable = readable === true;
          changed();
        })
        .catch(() => {});
    };
    let redrawn: NodeJS.Timeout | undefined;
    wc.on('did-start-navigation', (d) => {
      if (live() && d.isMainFrame && !d.isSameDocument) tab.heading = d.url;
    });
    wc.on('did-start-loading', () => {
      if (!live()) return;
      tab.loading = true;
      changed();
    });
    wc.on('did-stop-loading', () => {
      if (tab.wc !== wc) return;
      tab.loading = false;
      changed();
      if (!/^https?:/.test(wc.getURL())) return;
      if (!tab.iconTurn) void this.loadFavicon(tab, []);
      probe();
    });
    // Щелчок по второй половине экрана делает её главной.
    wc.on('focus', () => {
      if (tab.wc === wc && tab.id !== this.activeId && this.visible.includes(tab)) this.activate(tab.id);
    });
    wc.on('page-title-updated', (_e, title) => {
      if (!live()) return;
      tab.title = title;
      this.history.setTitle(wc.getURL(), title);
      changed();
    });
    wc.on('page-favicon-updated', (_e, urls) => {
      if (live()) void this.loadFavicon(tab, urls);
    });
    wc.on('audio-state-changed', (e) => {
      if (live()) this.heard(tab, e.audible);
    });

    wc.on('input-event', (_e, input) => {
      if (input.type === 'mouseDown' || input.type === 'keyDown' || input.type === 'rawKeyDown') {
        tab.gestureAt = Date.now();
      }
      if (input.type === 'char') tab.typed = true;
    });

    wc.on('did-navigate', (_e, url) => {
      if (!live()) return;
      tab.moving = '';
      tab.landing = false;
      this.endUpgrade(tab);
      this.dropPrompts(tab);
      tab.blocked = 0;
      tab.favicon = this.iconOf(url);
      tab.iconTurn = 0;
      tab.popup = null;
      tab.typed = tab.busy = tab.readable = false;
      tab.title = wc.getTitle() || hostOf(url) || 'Новая вкладка';
      // Страницам без своего фона нужен белый, внутренним нужен тёмный.
      view.setBackgroundColor(url.startsWith('nova:') ? this.background : '#ffffff');
      this.cleanErrorEntries(tab);
      this.followSite(tab);
      this.history.add(url, wc.getTitle());
      changed();
    });
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (!isMainFrame) return;
      this.history.add(url, wc.getTitle());
      changed();
      clearTimeout(redrawn);
      redrawn = setTimeout(probe, REDRAWN_MS);
    });

    wc.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
      if (!isMainFrame || !live()) return;
      // Восстановленная страница уступила место новой.
      if (tab.moving && !sameAddress(tab.moving, url)) return;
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
      // Коды от -200 до -299: ошибки сертификата. Обойти их нельзя.
      if (code <= -200 && code > -300) return this.load(tab, errorPageUrl('cert', url, description));
      this.failed(tab, url, description);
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

    wc.setWindowOpenHandler(({ url, disposition, postBody }) => {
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
      const place = { index: this.list.indexOf(tab) + 1, group: tab.group, background: disposition === 'background-tab' };
      // Новой вкладке нужен другой путь: открываем её отдельно, без связи с этой страницей.
      const route = this.passed(tab);
      const other = /^https?:/.test(url) && this.routes({ id: 0, exit: tab.exit, route }, url, from) !== tab.exit;
      if (other && !postBody) {
        this.create({ ...place, url, route });
        return { action: 'deny' };
      }
      return {
        action: 'allow',
        outlivesOpener: true,
        overrideBrowserWindowOptions: { webPreferences: { ...WEB_PREFERENCES, ...(tab.exit ? QUIET : {}) } },
        createWindow: (options) => {
          const adopt = (options as { webContents?: WebContents }).webContents;
          return this.create({ ...place, route, ...(adopt ? { adopt, exit: tab.exit } : { url }) }).wc;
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

  // ---------- Значки сайтов ----------

  /** Уже известный значок сайта: он виден сразу, пока страница загружается, и у спящей вкладки. */
  private iconOf(url: string): string | null {
    const page = isErrorPage(url) ? errorTarget(url) : url;
    return /^https?:/.test(page) ? (this.known.get(hostOf(page)) ?? this.savedIcon(page)) : null;
  }

  /** Пробует все значки, которые назвала страница, а за ними обычный /favicon.ico. */
  private async loadFavicon(tab: Tab, urls: string[]): Promise<void> {
    const { wc } = tab;
    const page = wc.getURL();
    if (!/^https?:/.test(page)) return;
    const turn = (tab.iconTurn = ++this.iconTurns);
    const all = [...urls.filter((u) => /^(https?|data):/i.test(u)).slice(0, ICON_TRIES), new URL('/favicon.ico', page).href];
    for (const url of new Set(all)) {
      const icon = await this.iconAt(url, wc.session);
      if (tab.wc !== wc || wc.isDestroyed() || tab.iconTurn !== turn) return;
      if (!icon) continue;
      this.known.set(hostOf(page), icon);
      tab.favicon = icon;
      this.emit('icon', page, icon);
      this.emit('change');
      return;
    }
  }

  private async iconAt(url: string, from: Session): Promise<string | null> {
    const old = this.icons.get(url);
    if (old && old.until > Date.now()) return old.icon;
    const icon = await loadIcon(url, from);
    if (this.icons.size > 500) this.icons.clear();
    // Не открылся сейчас, но связь могла просто пропасть: через несколько минут пробуем снова.
    this.icons.set(url, { icon, until: icon ? Infinity : Date.now() + ICON_RETRY_MS });
    return icon;
  }
}

export const permissionPromptView = (tab: Tab): PermissionPrompt | null => {
  const p = tab.prompts[0];
  return p ? { id: p.id, site: p.site, kinds: p.kinds as PermissionKind[], detail: p.detail } : null;
};
