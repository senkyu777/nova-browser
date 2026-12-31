import { app, clipboard, dialog, ipcMain, shell } from 'electron';
import { readFile, stat, writeFile } from 'node:fs/promises';
import type { Background } from '../shared/background';
import { cleanTitle, type HomeTitle } from '../shared/title';
import type { Exit, ProxyRoute, ProxyServer, SearchKind, SyncKind, TwitchSettings } from '../shared/types';
import { exitCountries } from './tor-bridges';
import { proxyRule } from './twitch';
import { themeFromFile, themeToFile } from './appearance';
import {
  EXITS,
  FEATURES,
  SIDE_SECTIONS,
  levelOf,
  type Feature,
  type LevelName,
  type PermissionDecision,
  type PermissionKind,
  type Settings,
  type PasswordsView,
  type SettingsView,
  type SideSection,
  type SiteFeature,
  type SiteSound,
  type TabGroup,
} from '../shared/types';
import { createHash, randomUUID } from 'node:crypto';
import { ENGINES, errorTarget, hostOf, spareUrl, toUrl, validSearchTemplate } from './address';
import { letterOf, type Browser } from './browser';
import { saveSearchFiles } from './nova-search';
import { STORE } from './extensions/store-page';
import { maskLogin } from './passwords';
import { siteOf } from './proxy';
import { displayUrl, newTab, runCommand } from './commands';
import { sideItems } from './side';
import { LISTS } from './security/filter-lists';
import { tabAction, tabMenu } from './tab-menu';
import type { Tab } from './tabs';

/** Через минуту пароль исчезает из буфера обмена, если там всё ещё он. */
const CLIPBOARD_MS = 60_000;

type Handler = (tab: Tab, ...args: never[]) => unknown;

/**
 * Два канала. «nova:panel» принимает вызовы только от верхней панели,
 * «nova:page» только от страниц nova://, и каждой странице доступны лишь её
 * собственные методы. Обычные сайты не могут вызвать ничего, от них приходит
 * только отметка «здесь что-то ввели».
 */
/** Кабинет на сайте в новой вкладке. */
function openSite(b: Browser): void {
  if (b.account.site) b.tabs.create({ url: b.account.site });
}

export function installIpc(b: Browser): void {
  // Предел Chromium для адреса. При меньшем длинные ссылки открывались бы обрезанными.
  const str = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 2 * 1024 * 1024) : '');
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

  /** Исключение из затемнения действует на весь сайт вместе с поддоменами. */
  const darkenSite = (host: string, on: boolean): void => {
    const site = siteOf(host);
    const rest = b.settings.data.darkenExcept.filter((s) => s !== site);
    b.settings.update({ darkenExcept: on ? rest : [...rest, site] });
  };

  const files = {
    list: () => b.downloads.list(),
    action: (_t: unknown, id: number, action: string) => (action === 'again' ? b.downloadAgain(num(id)) : b.downloads.action(num(id), str(action), b.shell.win)),
    picture: (_t: unknown, id: number) => b.downloads.picture(num(id)),
  };

  // ---------- Верхняя панель ----------

  const panel: Record<string, (...a: unknown[]) => unknown> = {
    // Без анимаций заставка была бы просто пустым экраном.
    ready: () => ({ splash: b.settings.data.splash && b.settings.data.animations, started: b.shell.started, state: b.state(), title: b.settings.data.title }),
    accountPhoto: () => b.account.view().avatar,
    accountEmail: () => b.account.view().email,
    accountLook: () => b.account.look(),
    accountSync: () => b.account.syncNow(),
    accountLeave: () => b.account.signOut(),
    accountSite: () => openSite(b),
    updateNow: () => b.updates.now(),
    updateAsk: () => b.shell.focusPanel(),
    splashLeave: (ms) => {
      b.updates.calm();
      b.shell.revealControls(num(ms));
      b.sendPages('reveal', 'home');
      b.welcome.show();
    },
    splashDone: () => {
      b.shell.revealControls(0);
      b.sendPages('reveal', 'home');
      b.visualizer.reset();
      b.shell.setOverlay(false);
      b.welcome.show();
      b.shell.focusPage();
      b.tellLevels();
    },
    levels: (raw) => b.playing.levels(raw),
    downloadList: () => b.downloads.list().slice(0, 6),
    downloadSeen: () => b.downloads.seen(),
    downloadMissing: () => b.downloads.missing(),
    downloadPicture: (id) => b.downloads.picture(num(id)),
    download: (id, action) => (action === 'again' ? b.downloadAgain(num(id)) : b.downloads.action(num(id), str(action), b.shell.win)),
    grab: (id, echo) => b.capture.grab(num(id), echo === true),
    eq: (id, sound) => b.equalizer.set(num(id), sound),
    eqBind: (id, on) => b.equalizer.bind(num(id), on === true),
    eqKeep: (name, sound) => b.equalizer.keep(str(name), sound),
    eqForget: (name) => b.equalizer.forget(str(name)),
    eqSilent: (id) => b.equalizer.silent(num(id)),
    overlay: (on, ms) => b.shell.setOverlay(on === true, num(ms)),
    command: (name, arg) => runCommand(b, str(name), typeof arg === 'number' ? arg : undefined),
    activate: (id) => b.tabs.activate(num(id)),
    move: (id, index) => b.tabs.move(num(id), num(index)),
    tabMenu: (id) => tabMenu(b, num(id)),
    tabAction: (id, key) => tabAction(b, num(id), str(key)),
    rememberVolume: (id, on) => {
      const tab = b.tabs.byId(num(id));
      if (tab) b.tabs.rememberSound(tab, on === true);
    },
    mute: (id) => {
      const tab = b.tabs.byId(num(id));
      if (tab) b.tabs.setMuted(tab, !tab.wc.isAudioMuted());
    },
    volume: (id, percent) => {
      const tab = b.tabs.byId(num(id));
      if (tab) b.tabs.setVolume(tab, num(percent));
    },
    beside: (id) => b.tabs.openBeside(num(id)),
    group: (id, patch) => b.tabs.editGroup(num(id), (patch ?? {}) as Partial<TabGroup>),
    groupAction: (id, action) => {
      const last = b.tabs.list.findLastIndex((t) => t.group === num(id));
      if (last < 0) return;
      if (action === 'new-tab') newTab(b, { index: last + 1, group: num(id) });
      if (action === 'ungroup') b.tabs.ungroup(num(id));
      if (action === 'close') b.tabs.closeGroup(num(id));
    },
    notice: (action) => {
      if (action === 'folder' && b.notice?.path) shell.showItemInFolder(b.notice.path);
      b.hush();
    },
    navigate: (input) => {
      const tab = b.tabs.active;
      if (!tab) return;
      b.navigate(tab, str(input));
    },
    suggest: (q, complete) => b.suggest(str(q), complete === true),
    hints: (q, complete) => b.hints(str(q).slice(0, 200), complete === true),
    forgetSearch: (q) => b.searches.remove(str(q)),
    focusPage: () => b.shell.focusPage(),
    answer: (id, allow, remember) => b.tabs.answer(num(id), allow === true, remember === true),
    siteLogin: (id, username, password) => {
      if (typeof username === 'string') b.siteLogin.answer(num(id), str(username), str(password));
      else b.siteLogin.answer(num(id));
      b.shell.focusPage();
    },
    exception: (feature, disabled) => {
      const tab = b.tabs.active;
      if (!tab) return;
      const host = hostOf(tab.wc.getURL());
      if (!/^https?:/.test(tab.wc.getURL())) return;
      b.settings.setException(host, str(feature) as SiteFeature, disabled === true);
      b.tabs.reload(tab, true);
    },
    /** Общий выключатель защиты для открытого сайта. Без кэша: иначе уже загруженная реклама осталась бы. */
    protect: (on) => {
      const tab = b.tabs.active;
      if (!tab || !/^https?:/.test(tab.wc.getURL())) return;
      b.settings.setSite(hostOf(tab.wc.getURL()), on === true);
      b.tabs.reload(tab, true);
    },
    /** AdBlock для всех сайтов прямо из окна щита. */
    adblock: (on) => {
      b.settings.setFeature('adblock', on === true);
      if (b.tabs.active && /^https?:/.test(b.tabs.active.wc.getURL())) b.tabs.reload(b.tabs.active, true);
    },
    popup: (action) => {
      const tab = b.tabs.active;
      if (!tab?.popup) return;
      const { site, url } = tab.popup;
      tab.popup = null;
      if (action === 'open' || action === 'always') {
        if (action === 'always') b.settings.setException(site, 'popups', true);
        if (/^https?:/.test(url)) b.tabs.create({ url, index: b.tabs.list.indexOf(tab) + 1, route: b.tabs.passed(tab) });
      }
      b.touch();
    },
    ask: (id, yes) => b.extensions.reply(str(id), yes === true),
    extension: (id, x, y, width, height) => {
      const tab = b.tabs.active;
      if (tab) b.extensions.activate(str(id), tab, { x: num(x), y: num(y), width: num(width), height: num(height) });
    },
    pin: (id, on) => b.extensions.setPinned(str(id), on === true),
    fill: (id) => {
      const tab = b.tabs.active;
      if (tab) return b.passwords.fill(tab, str(id));
    },
    /** Удалить из меню в адресной строке можно только вход текущего сайта. */
    fillForget: (id) => {
      const url = b.tabs.active?.wc.getURL() ?? '';
      if (b.passwords.forSite(url).some((l) => l.id === id)) return b.passwords.remove(str(id));
    },
    login: (action) => {
      const tab = b.tabs.active;
      if (tab) b.passwords.answer(tab, str(action));
    },
    proxyMode: (mode) => b.proxy.setMode(str(mode)),
    proxySite: async (on) => {
      const tab = b.tabs.active;
      const url = tab ? displayUrl(tab.wc.getURL()) : '';
      return /^https?:/.test(url) ? b.proxy.setSite(url, on === true) : null;
    },
    proxyTab: (route) => {
      const tab = b.tabs.active;
      const known = ['on', 'off', ...EXITS].includes(str(route));
      return tab ? b.proxy.setTab(tab, known ? (route as ProxyRoute) : 'auto') : null;
    },
    darken: (on) => {
      const host = b.tabs.active ? hostOf(displayUrl(b.tabs.active.wc.getURL())) : '';
      if (host) darkenSite(host, on === true);
    },
    proxyLook: () => {
      if (b.tabs.active) b.proxy.look(b.tabs.active);
    },
    clearSite: () => (b.tabs.active ? b.clearSite(b.tabs.active) : undefined),
    vpnServer: (id) => b.proxy.pickVpn(str(id)),
    torRenew: () => {
      if (b.tabs.active) b.proxy.renewTor(b.tabs.active);
    },
    detour: (direct) => {
      if (b.tabs.active) b.proxy.settleDetour(b.tabs.active, direct === true);
    },
    vpnOffer: (yes) => {
      if (b.tabs.active) b.proxy.settleOffer(b.tabs.active, yes === true);
    },
    proxyNever: (on) => {
      const url = b.tabs.active ? displayUrl(b.tabs.active.wc.getURL()) : '';
      return /^https?:/.test(url) ? b.proxy.setNever(url, on === true) : null;
    },
    find: (text, forward, next) => b.findText(str(text), forward !== false, next === true),
    closeFind: () => {
      b.closeFind();
      b.shell.focusPage();
    },
  };

  ipcMain.handle('nova:panel', (event, method: unknown, ...args: unknown[]) => {
    const divider = b.shell.divider?.webContents;
    if (divider && event.sender === divider && event.senderFrame === divider.mainFrame) {
      if (method === 'drag') b.shell.drag(str(args[0]));
      return undefined;
    }
    const wc = b.shell.panel.webContents;
    if (event.sender !== wc || event.senderFrame !== wc.mainFrame) throw new Error('Нет доступа');
    const name = str(method);
    if (!Object.hasOwn(panel, name)) throw new Error(`Нет метода ${name}`);
    return panel[name]!(...args);
  });

  ipcMain.on('nova:typed', (event) => {
    const tab = b.tabs.byContents(event.sender.id);
    if (tab) tab.typed = true;
  });

  // ---------- Внутренние страницы ----------

  /** Сайты и замаскированные логины получает только та вкладка, где ввели код. */
  const passwordsView = (tab: Tab | null): PasswordsView => {
    const until = tab ? b.access.openFor(tab.wc) : 0;
    const { never, lost, count } = b.passwords;
    return {
      count,
      list: until ? b.passwords.list().map((l) => ({ ...l, username: maskLogin(l.username) })) : [],
      never: until ? never : [],
      neverCount: never.length,
      lost,
      until,
      asked: b.access.asked,
    };
  };

  const settingsView = (tab: Tab | null): SettingsView => ({
    settings: b.settings.data,
    level: levelOf(b.settings.data.protection),
    engines: ENGINES,
    searches: b.searches.list(),
    hiddenSites: b.topSites.hidden,
    safeBrowsing: b.safeBrowsing.status,
    dangerLists: b.safeBrowsing.lists.view,
    account: b.account.view(),
    extensions: b.extensions.list(),
    otherExtensions: b.extensions.others(),
    passwords: passwordsView(tab),
    defaultBrowser: b.defaultBrowser.view(),
    adblock: { ready: b.adblock.ready, error: b.adblock.error, updatedAt: b.adblock.updatedAt, updating: b.adblock.updating, total: b.adblock.total, lists: LISTS.map((l) => l.name) },
    version: {
      app: app.getVersion(),
      chromium: process.versions.chrome ?? '',
      electron: process.versions.electron ?? '',
    },
    update: b.updates.view(),
    drm: b.drm.view(),
    tor: b.tor(),
    vpn: b.proxy.vpnView(),
  });

  const common: Record<string, Handler> = {
    prefs: () => b.prefs(),
  };
  const open = (tab: Tab, url: string, newTab: boolean): void => {
    if (!/^https?:/i.test(str(url))) return;
    if (newTab) b.tabs.create({ url, index: b.tabs.list.indexOf(tab) + 1, background: true, route: b.tabs.passed(tab) });
    else b.tabs.load(tab, url);
  };

  const typing: Record<string, Handler> = {
    suggest: (_t, text: string, complete: boolean) => b.suggest(str(text), complete === true),
    hints: (_t, text: string, complete: boolean) => b.hints(str(text).slice(0, 200), complete === true),
    forgetSearch: (_t, q: string) => b.searches.remove(str(q)),
  };

  const pages: Record<string, Record<string, Handler>> = {
    home: {
      music: (_t, known: number) => b.playing.view(num(known)),
      lyricsOn: () => {
        b.settings.update({ lyrics: true });
        b.playing.changed();
      },
      sites: () => b.topSites.list(),
      hideSite: (_t, name: string) => b.topSites.hide(str(name)),
      open: (tab, url: string, newTab: boolean) => open(tab, url, newTab === true),
      navigate: (tab, text: string) => b.navigate(tab, str(text)),
      ...typing,
      background: (_t, patch: Partial<Background>) => b.background.set(patch ?? {}),
      backgroundPhoto: (_t, body: unknown) => b.background.savePhoto(body),
      backgroundForget: () => b.background.removePhoto(),
      homeTitle: (_t, patch: Partial<HomeTitle>) => b.settings.update({ title: cleanTitle({ ...b.settings.data.title, ...patch }) }),
    },
    search: {
      ...typing,
      navigate: (tab, text: string) => b.navigate(tab, str(text)),
      open: (tab, url: string, newTab: boolean) => open(tab, url, newTab === true),
      find: (_t, q: string, kind: SearchKind, page: number) =>
        b.novaSearch.search(str(q).slice(0, 2000), ['images', 'videos', 'news'].includes(kind) ? kind : 'all', Math.max(1, Math.min(10, Math.round(num(page))))),
      search: (tab, q: string, kind: SearchKind) => {
        const text = str(q).trim().slice(0, 2000);
        if (!text) return;
        if (b.settings.data.saveSearches) b.searches.add(text);
        b.tabs.load(tab, `nova://search/?${new URLSearchParams({ q: text, ...(kind === 'all' ? {} : { kind: str(kind) }) })}`);
      },
      spare: (tab, q: string) => b.tabs.load(tab, spareUrl(str(q), b.settings.data)),
      searchSettings: () => b.openInternal('settings', 'search'),
    },
    reader: {
      open,
      get: (tab) => b.articles.get(errorTarget(tab.wc.getURL())) ?? null,
      original: (tab) => b.tabs.load(tab, errorTarget(tab.wc.getURL())),
    },
    side: {
      open: (tab, url: string, newTab: boolean) => open(tab, url, newTab === true),
      section: () => b.shell.section,
      show: (_t, section: string) => {
        if (section === '' || SIDE_SECTIONS.includes(section as SideSection)) b.showSide(section as SideSection | '');
      },
      items: (_t, query: string) => sideItems(b, str(query)),
      activate: (_t, id: number) => b.tabs.activate(num(id)),
      close: (_t, id: number) => b.tabs.close(num(id)),
      download: (_t, id: number, action: string) => b.downloads.action(num(id), str(action), b.shell.win),
    },
    history: {
      open,
      list: (_t, query: string) => b.history.list(str(query)),
      remove: (_t, id: number) => b.history.remove(num(id)),
      clear: () => b.history.clear(),
    },
    bookmarks: {
      open,
      list: () => b.bookmarks.list().map((x) => ({ ...x, favicon: x.favicon ?? b.topSites.icon(x.url), letter: letterOf(x.url) })),
      rename: (_t, id: number, title: string) => b.bookmarks.rename(num(id), str(title)),
      remove: (_t, id: number) => b.bookmarks.remove(num(id)),
    },
    downloads: {
      ...files,
      seen: () => b.downloads.seen(),
      missing: () => b.downloads.missing(),
      folder: () => void shell.openPath(app.getPath('downloads')),
      clear: () => b.downloads.clearFinished(),
    },
    settings: {
      get: (tab) => settingsView(tab),
      defaultBrowser: () => b.defaultBrowser.choose(),
      update: (_t, patch: Partial<Settings>) => {
        const next = { ...patch };
        if (next.homeUrl) {
          const url = toUrl(str(next.homeUrl));
          if (!url) return 'Введите адрес сайта, например example.com';
          next.homeUrl = url;
        }
        b.settings.update(next);
        return null;
      },
      addEngine: (_t, name: string, url: string) => {
        const engine = { id: randomUUID(), name: str(name).trim().slice(0, 40), url: str(url).trim() };
        if (!engine.name) return 'Введите название';
        if (!validSearchTemplate(engine.url)) return 'Адрес должен начинаться с https:// и содержать %s на месте запроса';
        b.settings.update({ customEngines: [...b.settings.data.customEngines, engine], searchEngine: engine.id });
        return null;
      },
      removeEngine: (_t, id: string) => {
        const { customEngines, searchEngine } = b.settings.data;
        b.settings.update({
          customEngines: customEngines.filter((e) => e.id !== id),
          ...(searchEngine === id ? { searchEngine: ENGINES[0]!.id } : {}),
        });
      },
      forgetSearch: (_t, q: string) => b.searches.remove(str(q)),
      novaSearch: (_t, url: string) => b.novaSearch.setServer(str(url)),
      novaSearchFiles: () => saveSearchFiles(b.shell.win),
      saveTheme: (_t, id: string | null, name: string, palette: unknown) =>
        b.appearance.save(typeof id === 'string' ? id : null, str(name), palette),
      removeTheme: (_t, id: string) => b.appearance.remove(str(id)),
      exportTheme: async (_t, id: string) => {
        const theme = b.settings.data.customThemes.find((t) => t.id === id);
        if (!theme) return;
        const { filePath } = await dialog.showSaveDialog(b.shell.win, {
          defaultPath: `${theme.name.replace(/[<>:"/\\|?*]/g, '_')}.nova-theme.json`,
          filters: [{ name: 'Тема Nova', extensions: ['json'] }],
        });
        if (filePath) await writeFile(filePath, themeToFile(theme));
      },
      importTheme: async () => {
        const { filePaths } = await dialog.showOpenDialog(b.shell.win, {
          properties: ['openFile'],
          filters: [{ name: 'Тема Nova', extensions: ['json'] }],
        });
        const file = filePaths[0];
        if (!file) return null;
        const small = (await stat(file)).size < 100_000;
        const theme = small ? themeFromFile(await readFile(file, 'utf8')) : null;
        return theme ? b.appearance.save(null, theme.name, theme.palette) : 'Это не файл темы Nova';
      },
      masterVolume: (_t, percent: number) => b.tabs.setMaster(num(percent)),
      siteVolume: (_t, site: string, sound: SiteSound | null) =>
        b.tabs.setSiteSound(str(site), sound ? { volume: num(sound.volume), muted: sound.muted === true } : null),
      proxyMode: (_t, mode: string) => b.proxy.setMode(str(mode)),
      bypass: (_t, on: boolean) => b.proxy.setBypass(on === true),
      translateStored: () => b.translator.stored(),
      translateClear: () => b.translator.clear(),
      bypassDrop: (_t, site: string) => b.proxy.dropBypass(str(site)),
      proxySite: (_t, site: string, on: boolean, exit: Exit) => b.proxy.setSite(str(site), on === true, EXITS.includes(exit) ? exit : ''),
      proxyNever: (_t, site: string, on: boolean) => b.proxy.setNever(str(site), on === true),
      tor: (_t, patch: Parameters<typeof b.proxy.setTor>[0] | null) => b.proxy.setTor(patch ?? {}),
      torStart: () => b.proxy.acceptTor(),
      torLook: () => b.proxy.lookTor(),
      torRenew: () => b.proxy.renewAllTor(),
      torBridges: () => void b.proxy.checkBridges(),
      torCountries: () => exitCountries(),
      proxyServer: (_t, s: (Partial<ProxyServer> & { remove?: boolean }) | null, password: string | null) => {
        if (!s || s.remove) return b.proxy.removeServer(s?.kind === 'warp' ? 'warp' : 'custom');
        const warp = s.kind === 'warp';
        return b.proxy.setServer(
          {
            kind: warp ? 'warp' : 'custom',
            type: !warp && s.type === 'http' ? 'http' : 'socks5',
            host: warp ? '127.0.0.1' : str(s.host).trim(),
            port: num(s.port),
            user: warp ? '' : str(s.user).trim(),
            country: warp ? '' : str(s.country),
          },
          typeof password === 'string' ? password : null,
        );
      },
      vpnImport: async () => {
        const { filePaths } = await dialog.showOpenDialog(b.shell.win, {
          properties: ['openFile', 'multiSelections'],
          title: 'Файлы WireGuard из кабинета Proton',
          filters: [{ name: 'WireGuard', extensions: ['conf'] }],
        });
        return filePaths.length ? b.proxy.addVpn(filePaths) : null;
      },
      vpnServer: (_t, id: string) => b.proxy.pickVpn(str(id)),
      vpnRemove: (_t, id: string) => b.proxy.removeVpn(str(id)),
      vpnTest: () => b.proxy.testVpn(),
      proxyTest: (_t, kind: string) => b.proxy.test(kind === 'warp' ? 'warp' : 'custom'),
      style: (_t, name: string) => b.appearance.setStyle(str(name)),
      customize: () => runCommand(b, 'customize'),
      darkenSite: (_t, site: string, on: boolean) => {
        const url = toUrl(str(site));
        if (!url || !/^https?:/.test(url)) return 'Введите адрес сайта, например example.com';
        darkenSite(hostOf(url), on === true);
        return null;
      },
      sleepSite: (_t, site: string, on: boolean) => {
        const url = toUrl(str(site));
        if (!url || !/^https?:/.test(url)) return 'Введите адрес сайта, например example.com';
        const name = siteOf(hostOf(url));
        const rest = b.settings.data.sleepExcept.filter((s) => s !== name);
        b.settings.update({ sleepExcept: on ? rest : [...rest, name] });
        return null;
      },
      twitch: (_t, patch: Partial<TwitchSettings>) => {
        const next = { ...b.settings.data.twitch, ...patch };
        next.address = str(next.address).trim();
        if (next.address && !proxyRule(next.address)) return 'Адрес прокси выглядит так: socks5://203.0.113.5:1080 или http://proxy.example.com:8080';
        b.settings.update({ twitch: next });
        return null;
      },
      twitchTest: () => b.twitch.check(),
      resetLook: () => b.appearance.reset(),
      extensionStore: (tab) => b.tabs.load(tab, STORE),
      extensionFolder: async () => {
        const { filePaths } = await dialog.showOpenDialog(b.shell.win, { properties: ['openDirectory'], title: 'Папка расширения' });
        return filePaths[0] ? b.extensions.installFromFolder(filePaths[0]) : null;
      },
      extensionUpdate: () => b.extensions.update(),
      extensionInstall: (_t, id: string) => b.extensions.installFromStore(str(id)),
      extensionForget: (_t, id: string) => b.extensions.forgetShared(str(id)),
      extensionEnable: (_t, id: string, on: boolean) => b.extensions.setEnabled(str(id), on === true),
      extensionRemove: async (_t, id: string) => void (await b.extensions.askRemove(str(id))),
      extensionApprove: (_t, id: string) => b.extensions.approve(str(id)),
      extensionOptions: (_t, id: string) => b.extensions.openOptions(str(id)),
      updateCheck: (_t, soft: boolean) => b.updates.check(soft === true),
      updateDownload: () => b.updates.download(),
      updateRestart: () => b.updates.restart(),
      importSources: () => b.importer.sources(),
      importRun: (_t, browser: string, profile: string, what: { bookmarks?: boolean; history?: boolean } | null) =>
        b.importer.run(str(browser), str(profile), { bookmarks: what?.bookmarks === true, history: what?.history === true }),
      importPasswords: () => b.importer.takePasswords(b.shell.win),
      importDropFile: () => b.importer.dropFile(),
      importExtensions: (_t, browser: string, profile: string) => b.importer.extensions(str(browser), str(profile)),

      importSearch: (tab, name: string) => open(tab, `${STORE}/search/${encodeURIComponent(str(name))}`, true),
      importOpen: (_t, url: string) => {
        if (/^https:/i.test(str(url))) b.tabs.create({ url });
      },
      accountProject: (_t, url: string, key: string) => b.account.setProject(str(url), str(key)),
      accountLook: () => b.account.look(),
      accountCode: (_t, code: string) => b.account.enterCode(str(code)),
      accountProfile: (_t, nick: unknown, avatar: unknown) =>
        b.account.editProfile(typeof nick === 'string' ? nick : undefined, avatar === null ? null : typeof avatar === 'string' && avatar ? avatar : undefined),
      accountDevices: () => b.account.devices(),
      accountDeviceEnd: (_t, id: string) => b.account.endDevice(str(id)),
      accountDeleteCode: (_t, code: string) => b.account.confirmRemoval(str(code)),
      accountSite: () => openSite(b),
      accountCreate: (_t, email: string, password: string, nick: string) => b.account.signUp(str(email), str(password), str(nick)),
      accountEnter: (_t, email: string, password: string) => b.account.signIn(str(email), str(password)),
      accountExternal: (_t, provider: string) => b.account.external(provider === 'azure' || provider === 'apple' ? provider : 'google'),
      accountRecover: (_t, email: string) => b.account.recover(str(email)),
      accountUnlock: (_t, password: string) => b.account.unlock(str(password)),
      accountReset: (_t, password: string, key: string, erase: boolean) => b.account.reset(str(password), str(key), erase === true),
      accountCancel: () => b.account.cancel(),
      accountDelete: (_t, password: string) => b.account.remove(str(password)),
      accountRecoveryKey: () => b.account.newRecoveryKey(),
      accountRecoverySaved: () => b.account.forgetRecovery(),
      accountRecoveryFile: async () => {
        const { recovery, email } = b.account.view();
        if (!recovery) return;
        const { filePath } = await dialog.showSaveDialog(b.shell.win, { defaultPath: 'Ключ восстановления Nova.txt', filters: [{ name: 'Текст', extensions: ['txt'] }] });
        if (filePath) await writeFile(filePath, `Ключ восстановления Nova\r\nАккаунт: ${email}\r\n${recovery}\r\n\r\nОн открывает ваши данные в облаке, если вы забудете пароль. Никому его не показывайте.\r\n`);
      },
      accountLeave: () => b.account.signOut(),
      accountSync: () => b.account.syncNow(),
      accountWipe: () => b.account.wipe(),
      accountPassword: (_t, current: string, next: string) => b.account.setPassword(str(current), str(next)),
      accountKind: (_t, kind: SyncKind, on: boolean) => b.account.setKind(kind, on === true),
      passwordAdd: (_t, site: string, name: string, password: string) =>
        b.passwords.add(str(site).trim(), str(name), str(password)),
      passwordAsk: () => b.access.ask(),
      passwordCode: (tab, code: string) => b.access.enter(tab.wc, str(code).slice(0, 20)),
      passwordHide: () => b.access.close(),
      passwordReveal: async (tab, id: string) => {
        if (!b.access.openFor(tab.wc)) return '';
        const password = await b.passwords.reveal(str(id));
        // Доступ мог закрыться, пока список расшифровывался.
        return b.access.openFor(tab.wc) ? password : '';
      },
      passwordCopy: async (tab, id: string) => {
        if (!b.access.openFor(tab.wc)) return false;
        const password = await b.passwords.reveal(str(id));
        if (!password || !b.access.openFor(tab.wc)) return false;
        await clipboard.writeText(password);
        // Ждём минуту с отпечатком, а не с самим паролем в памяти.
        const print = (text: string): string => createHash('sha256').update(text).digest('hex');
        const copied = print(password);
        setTimeout(async () => {
          if (print(await clipboard.readText()) === copied) clipboard.clear();
        }, CLIPBOARD_MS).unref();
        return true;
      },
      passwordRemove: (_t, id: string) => b.passwords.remove(str(id)),
      passwordAllow: (_t, site: string) => b.passwords.allowAgain(str(site)),
      adblockUpdate: () => b.adblock.refresh(),
      welcome: () => b.welcome.repeat(),
      level: (_t, level: LevelName) => b.settings.setLevel(str(level) as LevelName),
      feature: (_t, feature: Feature, on: boolean) => {
        if (FEATURES.includes(feature)) b.settings.setFeature(feature, on === true);
      },
      exception: (_t, site: string, feature: SiteFeature, disabled: boolean) => {
        const url = toUrl(str(site));
        const host = url ? hostOf(url) : '';
        if (!host) return 'Введите адрес сайта, например example.com';
        b.settings.setException(host, str(feature) as SiteFeature, disabled === true);
        return null;
      },
      removeException: (_t, site: string) => b.settings.removeException(str(site)),
      permission: (_t, origin: string, kind: PermissionKind, decision: PermissionDecision | null) =>
        b.settings.setPermission(
          str(origin),
          str(kind) as PermissionKind,
          decision === 'allow' || decision === 'block' ? decision : null,
        ),
      dangerList: (_t, id: string, on: boolean) => {
        const rest = b.settings.data.dangerLists.filter((x) => x !== id);
        b.settings.update({ dangerLists: on === true && (id === 'phishing' || id === 'malware') ? [...rest, id] : rest });
        void b.safeBrowsing.lists.refresh();
      },
      levelSeen: () => b.settings.update({ oldLevel: '' }),
      safeBrowsingKey: (_t, key: string) => b.safeBrowsing.setKey(str(key)),
      updateFilters: () => b.adblock.load(),
      restoreSites: () => b.topSites.restore(),
      clearData: (_t, what: string) => b.clearData(str(what)),
    },
    error: {
      retry: (tab) => b.tabs.reload(tab),
      proxySettings: () => b.openInternal('settings', 'proxy'),
      viaProxy: (tab) => void b.proxy.setTab(tab, 'on'),
      onlyDirect: (tab) => b.proxy.onlyDirect(errorTarget(tab.wc.getURL())),
      tor: () => b.tor(),
      torAccept: () => b.proxy.acceptTor(),
      torRefuse: () => b.proxy.setTor({ on: false }),
      torCancel: (tab) => b.proxy.cancelTor(tab),
      vpn: () => b.proxy.vpnView(),
      vpnOff: (tab) => b.proxy.setTab(tab, 'off'),
      back: (tab) => {
        const nav = tab.wc.navigationHistory;
        if (nav.canGoBack()) nav.goBack();
        else b.tabs.load(tab, b.tabs.homeUrl());
      },
      proceed: (tab) => {
        const page = new URL(tab.wc.getURL());
        const target = errorTarget(page.href);
        const kind = page.searchParams.get('kind');
        // Ошибку сертификата обойти нельзя, продолжить можно только здесь.
        if (kind === 'https') b.tabs.httpAllowed.add(hostOf(target));
        else if (kind === 'danger') b.tabs.dangerAllowed.add(hostOf(target));
        else return;
        b.tabs.load(tab, target);
      },
    },
  };

  // Знакомство меняет те же настройки теми же вызовами, что и страница настроек.
  const shared = /^(get|update|level|feature|bypass|defaultBrowser|account(?!Delete|Kind|Erase)\w*|import(Sources|Run|Passwords|DropFile))$/;
  pages.welcome = {
    ...Object.fromEntries(Object.entries(pages.settings!).filter(([name]) => shared.test(name))),
    background: pages.home!.background!,
    get: () => settingsView(null),
    start: () => b.welcome.view(),
    step: (_t, id: string, own: boolean) => b.welcome.step(str(id), own === true),
    finish: () => b.welcome.finish(),
  };

  ipcMain.handle('nova:page', (event, method: unknown, ...args: unknown[]) => {
    const side = event.sender === b.shell.side?.webContents;
    const cover = event.sender === b.welcome.wc;
    const tab = side || cover ? b.tabs.active : b.tabs.byContents(event.sender.id);
    const frame = event.senderFrame;
    const url = frame?.url ?? '';
    if (!tab || !url.startsWith('nova://') || frame !== event.sender.mainFrame || side !== url.startsWith('nova://side/') || cover !== url.startsWith('nova://welcome/')) {
      throw new Error('Нет доступа');
    }
    const own = pages[hostOf(url)] ?? {};
    const name = str(method);
    const handler = Object.hasOwn(own, name) ? own[name] : Object.hasOwn(common, name) ? common[name] : undefined;
    if (!handler) throw new Error(`Нет метода ${name}`);
    return handler(tab, ...(args as never[]));
  });
}
