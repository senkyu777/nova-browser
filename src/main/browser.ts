import { session, type Session } from 'electron';
import type { Exit, PagePrefs, SideSection, Suggestion, TorView, UiState } from '../shared/types';
import { EXIT_LABELS } from '../shared/labels';
import { EXITS, levelOf } from '../shared/types';
import { Account } from './cloud/account';
import { Appearance } from './appearance';
import { HomeBackground } from './background';
import { NOVA_SEARCH, engineOf, hostOf, isErrorPage, isReaderPage, searchUrl, toUrl } from './address';
import { attachContextMenu, attachShortcuts, attachStop, displayUrl } from './commands';
import { DarkSites } from './dark-sites';
import { Downloads } from './downloads';
import { Drm } from './drm';
import { Extensions } from './extensions/manager';
import { serveStorePage } from './extensions/store-page';
import { introduce } from './identity';
import { Importer } from './import';
import { installIpc } from './ipc';
import { BookmarkStore, HistoryStore, SearchStore, TopSites } from './library';
import { GoogleHints } from './google-hints';
import { Links, bare } from './links';
import { join } from 'node:path';
import { domainToUnicode } from 'node:url';
import { NovaSearch } from './nova-search';
import { Passwords } from './passwords';
import { serveNova } from './protocol';
import { Adblock } from './security/adblock';
import { installPermissions } from './security/permissions';
import { LostRequests } from './security/broken-loads';
import { DangerLists } from './security/danger-lists';
import { Translator } from './translate/translator';
import { installFingerprintGuard } from './security/fingerprint';
import { installRequestFilter } from './security/requests';
import { TwitchQuality } from './twitch';
import { SafeBrowsing } from './security/safe-browsing';
import { ProxyManager, siteOf } from './proxy';
import { SiteLogin } from './site-login';
import { SecretStore } from './secrets';
import { SettingsStore } from './settings';
import { TabManager, addressOf, permissionPromptView, type Tab } from './tabs';
import { saveForRestart } from './restart';
import { Updates } from './updates';
import { NowPlaying } from './now-playing';
import { Capture } from './capture';
import { Equalizer } from './equalizer';
import { Visualizer } from './visualizer';
import { BrowserWindowShell } from './window';

/** Буква вместо значка. Домены на кириллице приходят в виде xn--…, показываем настоящую. */
export const letterOf = (url: string): string => (/^https?:/.test(url) ? (domainToUnicode(siteOf(hostOf(url))).match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase() ?? '') : '');

/** Собирает части браузера вместе и рассылает состояние интерфейсу. */
export class Browser {
  readonly web = session.defaultSession;
  /** У вкладок с прокси, VPN, WARP и Tor свои cookie и данные сайтов, они сохраняются между запусками. */
  readonly exits: Record<Exit, Session> = {
    custom: session.fromPartition('persist:nova-proxy'),
    vpn: session.fromPartition('persist:nova-vpn'),
    warp: session.fromPartition('persist:nova-warp'),
    tor: session.fromPartition('persist:nova-tor'),
  };
  /** Все сессии, в которых живут сайты. */
  readonly sites = [this.web, ...Object.values(this.exits)];
  /** Служебные запросы (фильтры, Safe Browsing) идут отдельно, без cookie. */
  readonly service = session.fromPartition('nova-service');
  readonly settings = new SettingsStore();
  readonly secrets = new SecretStore();
  readonly appearance = new Appearance(this.settings);
  readonly background = new HomeBackground(this.settings);
  readonly history = new HistoryStore();
  readonly bookmarks = new BookmarkStore();
  readonly searches = new SearchStore();
  readonly topSites = new TopSites(this.history);
  private readonly googleHints = new GoogleHints(this.service);
  readonly links = new Links(this.history, this.bookmarks, this.topSites);
  readonly safeBrowsing = new SafeBrowsing(this.service, new DangerLists(this.settings, this.service));
  readonly adblock = new Adblock(this.settings, this.service);
  readonly drm = new Drm();
  readonly novaSearch = new NovaSearch(this.service, this.settings);
  readonly downloads = new Downloads(this.settings, this.safeBrowsing);
  readonly tabs = new TabManager(this.web, this.exits, this.settings, this.history);
  readonly lost = new LostRequests();
  /** Под этим именем сессию для обновлений создаёт electron-updater. */
  private readonly updater = session.fromPartition('electron-updater', { cache: false });
  readonly updates = new Updates(() => saveForRestart(this.tabs));
  readonly proxy = new ProxyManager(this.web, this.exits, [this.service, this.updater], this.settings, this.secrets, this.tabs, this.lost);
  readonly siteLogin = new SiteLogin(this.tabs);
  readonly passwords = new Passwords(this.secrets, this.settings, this.tabs);
  readonly importer = new Importer(this.bookmarks, this.history, this.passwords);
  readonly darkSites = new DarkSites(this.settings, this.appearance, this.tabs);
  readonly twitch = new TwitchQuality(this.settings, this.proxy, this.service);
  readonly extensions = new Extensions(this.web, this.exits, this.service, this.tabs, () => this.shell.win);
  readonly account = new Account(this.service, this.secrets, this.settings, this.bookmarks, this.history, this.passwords, this.extensions);
  readonly shell: BrowserWindowShell;
  readonly playing: NowPlaying;
  readonly visualizer: Visualizer;
  readonly capture: Capture;
  readonly equalizer = new Equalizer(this);
  readonly translator = new Translator(this);
  private find: { active: number; total: number } | null = null;
  private pending: NodeJS.Timeout | null = null;
  /** Страницы, открытые в режиме чтения: адрес -> исходный HTML. */
  readonly articles = new Map<string, string>();
  notice: { text: string; path: string } | null = null;
  private noticeTimer: NodeJS.Timeout | null = null;

  /** Пока листать историю боковыми кнопками мыши не разрешили, это отменяет скрипт на страницах. */
  private freeSideButtons(): void {
    const ids = new Map<Session, string>();
    const sync = (): void => {
      for (const s of this.sites) {
        const id = ids.get(s);
        if (this.settings.data.sideButtons === (id === undefined)) continue;
        if (id === undefined) ids.set(s, s.registerPreloadScript({ type: 'frame', filePath: join(__dirname, '..', 'preload', 'mouse.js') }));
        else {
          s.unregisterPreloadScript(id);
          ids.delete(s);
        }
      }
    };
    this.settings.on('change', sync);
    sync();
  }

  constructor() {
    // Помощника ИИ больше нет: его ключи на компьютере не нужны.
    for (const old of ['gemini', 'openrouter']) if (this.secrets.has(old)) void this.secrets.set(old, '');
    serveNova(this.web, () => this.appearance.css(), (id) => this.background.read(id), (id) => this.novaSearch.picture(id));
    this.safeBrowsing.init();
    this.safeBrowsing.lists.start();
    installFingerprintGuard(this.sites, this.settings);
    this.freeSideButtons();
    // Защита, пароли и загрузки во всех сессиях одинаковые.
    this.twitch.serve(this.web);
    for (const s of this.sites) {
      introduce(s);
      s.registerPreloadScript({ type: 'frame', filePath: join(__dirname, '..', 'preload', 'page.js') });
      s.registerPreloadScript({ type: 'frame', filePath: join(__dirname, '..', 'preload', 'volume.js') });
      s.registerPreloadScript({ type: 'frame', filePath: join(__dirname, '..', 'preload', 'media.js') });
      s.registerPreloadScript({ type: 'frame', filePath: join(__dirname, '..', 'preload', 'google-answer.js') });
      installRequestFilter(s, this.settings, this.adblock, this.safeBrowsing, this.tabs, this.proxy, this.lost, this.twitch);
      installPermissions(s, this.settings, this.tabs);
      this.downloads.attach(s, this.tabs, EXITS.find((exit) => this.exits[exit] === s) ?? '');
    }
    this.adblock.attach(...this.sites);
    this.tabs.background = this.appearance.native().bg;
    this.shell = new BrowserWindowShell(this.tabs, this.appearance.native(), this.web);
    this.playing = new NowPlaying(this);
    this.capture = new Capture(this);
    this.visualizer = new Visualizer(this);
    if (this.shell.side) attachShortcuts(this, this.shell.side.webContents);
    this.appearance.on('change', () => {
      const look = this.appearance.native();
      this.tabs.setBackground(look.bg);
      this.shell.setLook(look);
      // Оформление меняют не только настройки, но и сама Windows.
      this.touch();
      this.sendPages('settings');
    });
    installIpc(this);
    // И во вкладках с прокси, VPN и Tor: иначе кнопка «Установить» там не работает.
    for (const s of this.sites) s.registerPreloadScript({ type: 'frame', filePath: join(__dirname, '..', 'preload', 'webstore.js') });
    serveStorePage(this.extensions, this.tabs);
    this.extensions.on('action', () => this.touch());
    this.extensions.on('change', () => {
      this.touch();
      this.sendPages('settings', 'settings');
    });

    this.tabs.on('attach', (tab) => {
      attachShortcuts(this, tab.wc);
      attachStop(tab);
      // Под заставкой клавиатура уже у страницы: нажатие пропускает заставку, а буква попадает в поиск.
      tab.wc.on('before-input-event', (_e, i) => {
        if (this.shell.splashing && i.type === 'keyDown') this.sendPanel('skip');
      });
      attachContextMenu(this, tab);
      tab.wc.on('found-in-page', (_e, r) => {
        if (tab !== this.tabs.active || !this.find) return;
        this.find = { active: r.activeMatchOrdinal, total: r.matches };
        this.touch();
      });
      // Ctrl и колесо мыши.
      tab.wc.on('zoom-changed', (_e, direction) => this.zoom(tab, direction === 'in' ? 1 : -1));
    });
    this.proxy.on('change', () => {
      this.touch();
    });
    this.proxy.on('refused', (exit, code) => {
      this.say(`Сайт ответил, но, похоже, не пускает посетителей через ${EXIT_LABELS[exit].by} (код ${code})`);
    });
    this.proxy.on('bypassed', (site) => this.say(`Связь с ${site} обрывалась. Nova открыла его встроенным обходом`));
    this.proxy.on('retry', (count, of) => this.say(`Сайт не пускает этот узел Tor, пробую другой: ${count} из ${of}`));
    this.proxy.tor.on('change', () => {
      this.touch();
      this.sendPages('tor', 'error');
      this.sendPages('settings', 'settings');
    });
    this.proxy.vpn.on('change', () => {
      this.touch();
      this.sendPages('vpn', 'error');
      this.sendPages('settings', 'settings');
    });
    this.proxy.busy = () => this.downloads.summary().active > 0 || this.twitch.active;
    this.tabs.on('activated', () => this.closeFind());
    this.tabs.on('change', () => this.touch());
    this.settings.on('change', () => {
      this.touch();
      this.sendPages('settings');
    });
    this.history.on('change', () => this.sendPages('history', 'history'));
    this.tabs.on('icon', (page, icon) => {
      this.topSites.setIcon(page, icon);
    });
    this.tabs.downloading = (contents) => this.downloads.from(contents);
    this.tabs.savedIcon = (url) => this.topSites.icon(url);
    this.topSites.on('change', () => {
      this.sendPages('sites', 'home');
      this.sendPages('settings', 'settings');
    });
    this.searches.on('change', () => this.sendPages('settings', 'settings'));
    this.bookmarks.on('change', () => {
      this.touch();
      this.sendPages('bookmarks', 'bookmarks');
    });
    this.downloads.on('change', () => {
      this.touch();
      this.sendPages('downloads', 'downloads');
    });
    this.passwords.on('change', () => {
      this.touch();
      this.sendPages('settings', 'settings');
    });
    this.passwords.on('offer', () => this.touch());
    this.siteLogin.on('change', () => {
      const { active } = this.tabs;
      if (active && this.siteLogin.view(active)) this.shell.focusPanel();
      this.touch();
    });
    this.account.on('change', () => {
      this.touch();
      this.sendPages('settings', 'settings');
    });
    this.updates.on('change', () => {
      if (this.shell.splashing) this.sendPanel('update', this.updates.view());
      this.touch();
      this.sendPages('settings', 'settings');
    });
    this.account.on('returned', () => {
      this.openInternal('settings', 'account');
      if (this.shell.win.isMinimized()) this.shell.win.restore();
      this.shell.win.focus();
    });
    this.drm.on('change', () => this.sendPages('settings', 'settings'));
    this.adblock.on('change', () => this.sendPages('settings', 'settings'));
    this.safeBrowsing.on('change', () => {
      this.touch();
      this.sendPages('settings', 'settings');
    });
    attachShortcuts(this, this.shell.panel.webContents);
  }

  /** Сколько осталось до Tor: страница ожидания спрашивает сама и по событию. */
  tor(): TorView {
    const { tor, places, bench, verdict } = this.proxy;
    const { installed, status, percent, bridged, ping } = tor;
    return { installed, status, percent, bridged, ping, accepted: this.settings.data.proxy.tor.accepted, place: places.of('tor'), looking: places.busy('tor'), check: bench.view, verdict };
  }

  /** Отложенная отправка состояния: много событий подряд дают одно обновление. */
  touch(): void {
    this.pending ??= setTimeout(() => {
      this.pending = null;
      if (this.shell.win.isDestroyed()) return;
      const state = this.state();
      if (state) this.sendPanel('state', state);
      this.visualizer.update();
      this.sendPages('tabs', 'side');
    }, 8);
  }

  /** Сообщение под панелью, исчезает само. */
  say(text: string, path = ''): void {
    this.notice = { text, path };
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => this.hush(), 7000);
    this.touch();
  }

  private levelsTold = false;

  /** Один раз после обновления: уровни защиты стали другими, а набор человека остался прежним. */
  tellLevels(): void {
    if (this.levelsTold || !this.settings.levelsChanged) return;
    this.levelsTold = true;
    this.say('Уровни защиты стали другими, ваш набор остался прежним. Подробности: Настройки, раздел «Приватность»');
  }

  hush(): void {
    this.notice = null;
    this.touch();
  }

  showSide(section: SideSection | ''): void {
    const { shell } = this;
    const fresh = !shell.side;
    shell.openSide(section);
    if (fresh && shell.side) attachShortcuts(this, shell.side.webContents);
    if (section && shell.focusMode) shell.setFocusMode(false);
    this.sendPages('section', 'side');
    this.touch();
  }

  sendPanel(channel: string, data?: unknown): void {
    if (this.shell.win.isDestroyed()) return;
    const wc = this.shell.panel.webContents;
    if (!wc.isDestroyed()) wc.send('nova:panel', channel, data);
  }

  /** Сообщает внутренним страницам, что данные изменились. */
  sendPages(topic: string, host?: string): void {
    const side = this.shell.side?.webContents;
    // Боковая панель показывает и закладки, и историю, и загрузки.
    for (const wc of [...this.tabs.list.map((t) => t.wc), ...(side ? [side] : [])]) {
      if (wc === side && host && host !== 'settings') {
        wc.send('nova:page', topic);
        continue;
      }
      const url = wc.getURL();
      if (url.startsWith(host ? `nova://${host}/` : 'nova://')) wc.send('nova:page', topic);
    }
  }

  state(): UiState | null {
    const tab = this.tabs.active;
    if (!tab || tab.wc.isDestroyed()) return null;
    const real = tab.wc.getURL();
    const url = displayUrl(real);
    const host = hostOf(url);
    const { protection, animations } = this.settings.data;
    const error = isErrorPage(real);
    const reader = isReaderPage(real);
    const web = !reader && /^https?:/.test(url);
    const login = this.passwords.offer(tab);
    this.shell.setBar(this.find !== null || tab.popup !== null || login !== null || this.notice !== null || this.proxy.detour(tab) !== null || this.proxy.vpnOffer(tab));
    const { split } = this.tabs;
    return {
      tabs: this.tabs.list.map((t) => ({
        id: t.id,
        title: t.title,
        favicon: t.favicon,
        letter: letterOf(displayUrl(addressOf(t))),
        loading: t.loading,
        audible: t.sounding,
        muted: t.wc.isAudioMuted(),
        volume: t.volume,
        site: t.wc.isDestroyed() ? '' : this.tabs.siteOf(t),
        remembered: t.soundOf !== '',
        eq: this.equalizer.view(t),
        group: t.group,
        asleep: t.asleep !== null,
        pinned: t.pinned,
        exit: t.wc.isDestroyed() ? '' : this.proxy.uses(t),
        country: this.proxy.placeOf(t)?.country ?? '',
      })),
      activeId: tab.id,
      groups: [...this.tabs.groups.values()],
      split: split ? { left: split.left, right: split.right } : null,
      focus: this.shell.focusMode,
      side: this.shell.section !== '',
      reader,
      readable: web && !error && tab.readable,
      translate: web && !error ? this.translator.view(tab) : null,
      detour: this.proxy.detour(tab),
      vpnOffer: this.proxy.vpnOffer(tab),
      notice: this.notice ? { text: this.notice.text, folder: this.notice.path !== '' } : null,
      url,
      host: web ? host : '',
      kind: error ? 'error' : web ? 'web' : 'internal',
      secure: !error && url.startsWith('https:'),
      loading: tab.loading,
      canBack: tab.wc.navigationHistory.canGoBack(),
      canForward: tab.wc.navigationHistory.canGoForward(),
      canRestore: this.tabs.canRestore,
      bookmarked: web && this.bookmarks.has(url),
      blocked: tab.blocked,
      zoom: Math.round(tab.wc.getZoomFactor() * 100),
      protection,
      level: levelOf(protection),
      siteExceptions: web ? this.settings.exceptionsFor(host) : [],
      safeBrowsingReady: this.safeBrowsing.status.hasKey || this.safeBrowsing.lists.ready,
      prompt: permissionPromptView(tab),
      siteLogin: this.siteLogin.view(tab),
      popup: tab.popup,
      find: this.find,
      downloads: this.downloads.summary(),
      animations,
      visualizer: this.settings.data.visualizer,
      eq: { last: this.settings.data.equalizer.last, mine: this.settings.data.equalizer.mine },
      look: this.appearance.key,
      proxy: this.proxy.state(tab, /^https?:/.test(url) ? host : ''),
      logins: web && !error ? this.passwords.forSite(url) : [],
      login,
      extensions: this.extensions.toolbar(tab),
      ask: this.extensions.ask,
      darken: this.darkSites.active && web && !error ? { site: siteOf(host), on: !this.darkSites.excepted(url) } : null,
      update: this.updates.news,
      account: this.account.badge(),
    };
  }

  prefs(): PagePrefs {
    const { data } = this.settings;
    return {
      animations: data.animations,
      look: this.appearance.key,
      engine: engineOf(data).name,
      proxyReady: this.proxy.exits.length > 0,
      background: data.background,
      title: data.title,
      tiles: data.tiles,
      homeMusic: data.homeMusic,
      splash: this.shell.splashing,
      glass: data.style === 'glass',
    };
  }

  navigate(tab: Tab, input: string): void {
    const text = input.trim();
    if (!text) return;
    // «?» в начале: искать, даже если текст похож на адрес.
    const forced = text.startsWith('?') && text.length > 1;
    const url = forced ? null : toUrl(text);
    this.tabs.load(tab, url ?? this.search(forced ? text.slice(1) : text));
    tab.wc.focus();
  }

  /** Адрес страницы поиска. Запрос попадает в историю поиска. */
  search(query: string): string {
    if (this.settings.data.saveSearches) this.searches.add(query);
    return searchUrl(query.trim(), this.settings.data);
  }

  /** Первой стоит та строка, которую откроет Enter. complete: можно дописать набранное до привычного адреса. */
  suggest(query: string, complete = false): Suggestion[] {
    const text = query.trim();
    const recent = this.searches
      .list(text, text ? 4 : 8)
      .filter((s) => s.query.toLowerCase() !== text.toLowerCase())
      .map((s): Suggestion => ({ type: 'recent', title: s.query, value: `?${s.query}` }));
    if (!text) return recent;
    const search: Suggestion = {
      type: 'search',
      title: `${text} — поиск в ${engineOf(this.settings.data).name}`,
      value: `?${text}`,
    };
    const url = toUrl(text);
    const usual = complete ? this.links.complete(text) : null;
    const first: Suggestion[] = usual ? [usual] : [];
    if (url && (!usual || bare(usual.value) !== bare(url))) first.push({ type: 'url', title: text, value: url });
    const known = new Set(first.map((s) => bare(s.value)));
    const links = this.links.find(text, 6).filter((s) => !known.has(bare(s.value))).slice(0, 5);
    // Набирают адрес: сначала ссылки, поиск после них.
    return [...(first.length ? [...first, ...links, search] : [search, ...links]), ...recent.slice(0, 3)].slice(0, 9);
  }

  /** Подсказки запросов: сервер SearXNG или Google, если человек это включил. */
  private async phrases(text: string): Promise<string[]> {
    const { searchEngine, searchHints, googleHints } = this.settings.data;
    if (searchEngine === NOVA_SEARCH) return searchHints ? this.novaSearch.hints(text) : [];
    if (searchEngine !== 'google' || !googleHints) return [];
    // Эти запросы идут напрямую. Если поиск из этой вкладки ушёл бы через Tor, VPN или прокси, набранное наружу не отдаём.
    const { active } = this.tabs;
    if (!active) return [];
    if (!this.direct(active, searchUrl(text, this.settings.data))) return [];
    return this.googleHints.ask(text);
  }

  /** Адрес из этой вкладки открылся бы напрямую, без Tor, VPN и прокси. */
  direct(tab: Tab, url: string): boolean {
    // uses() знает про режим «Всегда», а выбранный выход мог ещё не подключиться.
    const chosen = tab.route !== 'auto' && tab.route !== 'off';
    return !chosen && !tab.exit && !this.proxy.uses(tab, url) && !this.tabs.routes(tab, url, '');
  }

  /** Качает файл ещё раз, тем же путём, что и раньше. */
  downloadAgain(id: number): void {
    const info = this.downloads.find(id);
    if (!info || info.via === undefined || !/^https?:/.test(info.url)) return;
    // Правила могли поменяться: сайт, которому теперь положен VPN, напрямую не откроется.
    const exit = info.via || this.tabs.routes({ id: 0, exit: '', route: 'auto' }, info.url, '');
    if (exit && !this.proxy.exits.includes(exit)) return this.say(`Этот файл качали через ${EXIT_LABELS[exit].by}. Сначала включите его`);
    void this.downloads.action(id, 'remove', this.shell.win);
    (exit ? this.exits[exit] : this.web).downloadURL(info.url);
  }

  /** Список suggest() вместе с подсказками запросов. Пусто: добавить нечего. */
  async hints(query: string, complete = false): Promise<Suggestion[]> {
    const text = query.trim();
    // Адреса и почту не отправляем: в них бывает личное.
    if (text.length < 2 || toUrl(text) || /:\/|[@/\\]|^www\./i.test(text)) return [];
    const phrases = await this.phrases(text);
    if (!phrases.length) return [];
    const base = this.suggest(text, complete);
    const known = new Set(base.map((s) => s.title.toLowerCase()).concat(text.toLowerCase()));
    const fresh = phrases
      .filter((p) => !known.has(p.toLowerCase()))
      .map((p): Suggestion => ({ type: 'search', title: p, value: `?${p}` }));
    // Место под подсказки: прежних строк остаётся меньше, а порядок у них тот же.
    let [links, recent] = [0, 0];
    const kept = base.filter((s) => (s.type === 'recent' ? ++recent <= 2 : s.type === 'history' || s.type === 'bookmark' ? ++links <= 3 : true));
    const at = kept.findIndex((s) => s.type === 'search') + 1;
    return [...kept.slice(0, at), ...fresh.slice(0, 5), ...kept.slice(at)].slice(0, 10);
  }

  async clearData(what: string): Promise<void> {
    if (what === 'history') this.history.clear();
    if (what === 'searches') this.searches.clear();
    if (what === 'cache') await Promise.all(this.sites.map((s) => s.clearCache()));
    if (what === 'cookies') {
      await Promise.all(this.sites.map((s) => s.clearStorageData()));
      await this.extensions.reload();
    }
  }

  /**
   * Cookie и данные одного сайта вместе с его поддоменами, только в той сессии, где открыта
   * вкладка: вход на этот сайт в обычных вкладках остаётся, когда чистят вкладку с прокси.
   */
  async clearSite(tab: Tab): Promise<void> {
    const url = displayUrl(tab.wc.getURL());
    if (!/^https?:/.test(url)) return;
    const { session } = tab.wc;
    const site = siteOf(hostOf(url));
    const cookies = await session.cookies.get({ domain: site });
    const hosts = new Set([site, `www.${site}`, hostOf(url), ...cookies.map((c) => (c.domain ?? '').replace(/^\./, ''))]);
    for (const frame of tab.wc.mainFrame.framesInSubtree) {
      const host = hostOf(frame.url);
      if (host && siteOf(host) === site) hosts.add(host);
    }
    hosts.delete('');
    await session.clearData({
      origins: [...hosts].flatMap((host) => [`https://${host}`, `http://${host}`]),
      dataTypes: ['backgroundFetch', 'cache', 'cookies', 'fileSystems', 'indexedDB', 'localStorage', 'serviceWorkers', 'webSQL'],
    });
    // Новое содержимое вкладки: данные самой вкладки (sessionStorage) уходят вместе со старым.
    if (!tab.wc.isDestroyed()) this.tabs.transfer(tab, tab.exit, url);
    this.say(`Данные ${site} удалены${tab.exit ? ` для вкладок через ${EXIT_LABELS[tab.exit].by}` : ''}`);
  }

  toggleBookmark(): void {
    const tab = this.tabs.active;
    const url = tab?.wc.getURL() ?? '';
    if (tab && /^https?:/.test(url)) this.bookmarks.toggle(url, tab.title, tab.favicon);
  }

  /** Открывает внутреннюю страницу или переключается на уже открытую. */
  openInternal(name: string, part = ''): void {
    const url = `nova://${name}/${part ? `#${part}` : ''}`;
    const existing = this.tabs.list.find((t) => t.wc.getURL().startsWith(`nova://${name}/`));
    if (existing) {
      if (part) this.tabs.load(existing, url);
      this.tabs.activate(existing.id);
    } else if (this.tabs.active?.wc.getURL().startsWith('nova://home')) this.tabs.load(this.tabs.active, url);
    else this.tabs.create({ url });
  }

  zoom(tab: Tab, step: number): void {
    const level = step === 0 ? 0 : Math.max(-4, Math.min(5, tab.wc.getZoomLevel() + step * 0.5));
    tab.wc.setZoomLevel(level);
    this.touch();
  }

  // ---------- Поиск по странице ----------

  openFind(): void {
    this.find ??= { active: 0, total: 0 };
    this.touch();
    this.shell.focusPanel();
    this.sendPanel('focus-find');
  }

  findText(text: string, forward: boolean, next: boolean): void {
    const tab = this.tabs.active;
    if (!tab || !this.find) return;
    if (text) {
      tab.wc.findInPage(text, { forward, findNext: !next });
    } else {
      tab.wc.stopFindInPage('clearSelection');
      this.find = { active: 0, total: 0 };
      this.touch();
    }
  }

  closeFind(): void {
    if (!this.find) return;
    this.find = null;
    for (const t of this.tabs.list) t.wc.stopFindInPage('keepSelection');
    this.touch();
  }
}
