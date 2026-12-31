import { app } from 'electron';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  EXITS,
  FEATURES,
  LEVELS,
  PROXY_MODES,
  SITE_ALL,
  SITE_FEATURES,
  SITE_THEMES,
  SLEEP_MINUTES,
  TOR_BRIDGES,
  TWITCH_WAYS,
  type Exit,
  type Feature,
  type LevelName,
  type PermissionDecision,
  type PermissionKind,
  type ProxyMode,
  type ProxyServer,
  type ProxySettings,
  type SearchEngine,
  type Settings,
  type SiteFeature,
  type SiteSound,
  type SiteTheme,
  type TorBridge,
  type TwitchSettings,
} from '../shared/types';
import { readBridges } from './tor-bridges';
import { SKY, cleanBackground } from '../shared/background';
import { TITLE, cleanTitle } from '../shared/title';
import { GLASS, cleanGlass } from '../shared/glass';
import { STYLES, type StyleName } from '../shared/styles';
import { cleanPalette, isPalette, type Theme } from '../shared/theme';
import { EQ_FLAT, cleanEqSettings } from '../shared/eq';
import { LANGUAGES } from '../shared/language';
import { VISUALIZER, cleanVisualizer } from '../shared/visualizer';
import { validSearchTemplate } from './address';
import { JsonStore } from './store';

/** Через чужую страну эти сайты показывают урезанный каталог или просят проверку. */
const DIRECT = ['kinopoisk.ru', 'yandex.ru', 'ya.ru', 'yandex.com', 'yandex.net', 'yastatic.net'];

const DEFAULTS: Settings = {
  protection: { ...LEVELS.normal },
  exceptions: {},
  permissions: {},
  searchEngine: 'google',
  customEngines: [],
  googleHints: false,
  homeMusic: true,
  lyrics: false,
  lyricsMore: false,
  saveSearches: true,
  theme: 'dark',
  customThemes: [],
  style: 'standard',
  glass: GLASS,
  background: SKY,
  title: TITLE,
  siteTheme: 'browser',
  darkenSites: false,
  darkenExcept: [],
  proxy: { mode: 'auto', servers: { custom: null, warp: null }, sites: {}, never: [...DIRECT], directSet: true, bypass: { on: true, sites: {} }, tor: { on: true, accepted: false, bridges: false, bridge: 'auto', own: [], best: '', country: '', early: true }, vpn: { list: [], active: '' } },
  homeUrl: '',
  animations: true,
  splash: true,
  ownMotion: false,
  sideButtons: false,
  translateTo: 'ru',
  ownGlass: false,
  restoreTabs: false,
  tiles: true,
  askDownloadPath: false,
  sleepAfter: 30,
  sleepExcept: [],
  dangerLists: ['phishing', 'malware'],
  oldLevel: '',
  levelsTold: false,
  twitch: { on: false, via: 'address', address: '' },
  savePasswords: true,
  fillPasswords: true,
  visualizer: VISUALIZER,
  equalizer: { last: EQ_FLAT, sites: {}, mine: [] },
  volume: 100,
  siteVolumes: {},
};

/** Что переносится между компьютерами. Прокси, фон и разрешения сайтов остаются на своём. */
export const SYNCED_SETTINGS = [
  'searchEngine',
  'customEngines',
  'saveSearches',
  'theme',
  'style',
  'glass',
  'siteTheme',
  'darkenSites',
  'darkenExcept',
  'homeUrl',
  'animations',
  'splash',
  'visualizer',
  'tiles',
  'homeMusic',
  'askDownloadPath',
  'sleepAfter',
  'savePasswords',
  'fillPasswords',
  'protection',
  'exceptions',
] as const satisfies (keyof Settings)[];

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isEngine = (v: unknown): v is SearchEngine =>
  isObject(v) &&
  typeof v.id === 'string' &&
  typeof v.name === 'string' &&
  typeof v.url === 'string' &&
  validSearchTemplate(v.url);

const isTheme = (v: unknown): v is Theme =>
  isObject(v) && typeof v.id === 'string' && typeof v.name === 'string' && isPalette(v.palette);

const percent = (v: unknown): number => Math.max(0, Math.min(100, Math.round(typeof v === 'number' && Number.isFinite(v) ? v : 100)));
const cleanSound = (v: Record<string, unknown>): SiteSound => ({ volume: percent(v.volume), muted: v.muted === true });

function reviveServer(raw: unknown, kind: ProxyServer['kind']): ProxyServer | null {
  if (!isObject(raw) || typeof raw.host !== 'string' || !/^[a-z0-9.-]+$/i.test(raw.host) || !Number.isInteger(raw.port)) return null;
  return {
    kind,
    type: raw.type === 'http' ? 'http' : 'socks5',
    host: raw.host,
    port: Number(raw.port),
    user: typeof raw.user === 'string' ? raw.user : '',
    country: typeof raw.country === 'string' && /^[A-Z]{2}$/.test(raw.country) ? raw.country : '',
  };
}

function reviveProxy(raw: unknown): ProxySettings {
  const out = structuredClone(DEFAULTS.proxy);
  if (!isObject(raw)) return out;
  const servers = isObject(raw.servers) ? raw.servers : {};
  out.servers = { custom: reviveServer(servers.custom, 'custom'), warp: reviveServer(servers.warp, 'warp') };
  // До версии 1.3 сервер был один, а без него режим всегда был «выключено».
  const old = isObject(raw.server) ? raw.server : null;
  if (old) {
    const kind = old.kind === 'warp' ? 'warp' : 'custom';
    out.servers[kind] ??= reviveServer(old, kind);
  }
  if (PROXY_MODES.includes(raw.mode as ProxyMode) && (old || isObject(raw.servers))) out.mode = raw.mode as ProxyMode;
  if (isObject(raw.sites)) {
    for (const [site, v] of Object.entries(raw.sites)) {
      if (isObject(v)) out.sites[site] = { time: Number(v.time) || 0, manual: v.manual === true, exit: EXITS.includes(v.exit as Exit) ? (v.exit as Exit) : '' };
    }
  }
  const own = Array.isArray(raw.never) ? raw.never.filter((x): x is string => typeof x === 'string') : [];
  // Готовый список добавляем один раз: удалённое человеком не возвращается, выбранное им «в обход» не меняется.
  out.never = raw.directSet === true ? own : [...new Set([...own, ...DIRECT.filter((site) => !out.sites[site]?.manual)])];
  if (isObject(raw.bypass)) {
    out.bypass.on = raw.bypass.on !== false;
    if (isObject(raw.bypass.sites)) for (const [site, time] of Object.entries(raw.bypass.sites)) if (/^[a-z0-9.-]+$/.test(site)) out.bypass.sites[site] = Number(time) || 0;
  }
  if (isObject(raw.tor)) {
    const t = raw.tor;
    for (const k of ['on', 'accepted', 'bridges', 'early'] as const) if (typeof t[k] === 'boolean') out.tor[k] = t[k];
    if (TOR_BRIDGES.includes(t.bridge as TorBridge)) out.tor.bridge = t.bridge as TorBridge;
    if (typeof t.country === 'string' && /^[A-Z]{2}$/.test(t.country)) out.tor.country = t.country;
    out.tor.own = readBridges(Array.isArray(t.own) ? t.own.join('\n') : '') ?? [];
    out.tor.best = readBridges(typeof t.best === 'string' ? t.best : '')?.[0] ?? '';
  }
  if (isObject(raw.vpn) && Array.isArray(raw.vpn.list)) {
    out.vpn.list = raw.vpn.list
      .filter((v): v is Record<string, string> => isObject(v) && ['id', 'name', 'country'].every((k) => typeof v[k] === 'string'))
      .map((v) => ({ id: v.id!, name: v.name!, country: v.country! }));
    const { active } = raw.vpn;
    out.vpn.active = out.vpn.list.find((v) => v.id === active)?.id ?? out.vpn.list[0]?.id ?? '';
  }
  return out;
}

/** Как этот набор назывался до версии 1.8. */
const oldLevelOf = (p: Settings['protection']): Settings['oldLevel'] =>
  !p.https || !p.safeBrowsing || !p.permissions
    ? 'custom'
    : p.adblock && p.popups && p.cookies && p.httpsOnly
      ? 'strict'
      : p.adblock && p.popups && !p.cookies && !p.httpsOnly
        ? 'normal'
        : !p.adblock && !p.popups && !p.cookies && !p.httpsOnly
          ? 'minimal'
          : 'custom';

/** Набор до версии 1.8: трекеры и реклама были одним переключателем, а защиты от отпечатка не было. */
const isOldSet = (protection: unknown): boolean => isObject(protection) && typeof protection.trackers !== 'boolean';

/** Настройки с диска: неизвестное отбрасываем, недостающее берём из значений по умолчанию. */
function revive(raw: unknown, defaults: Settings): Settings {
  const out = structuredClone(defaults);
  if (!isObject(raw)) return out;
  if (isObject(raw.protection)) {
    for (const f of FEATURES) {
      if (typeof raw.protection[f] === 'boolean') out.protection[f] = raw.protection[f];
    }
    // Набор человека остаётся прежним, о новых уровнях Nova только рассказывает.
    if (isOldSet(raw.protection)) {
      out.protection.trackers = out.protection.adblock;
      out.protection.fingerprint = false;
      out.oldLevel = oldLevelOf(out.protection);
    }
  }
  if (isObject(raw.exceptions)) {
    for (const [host, list] of Object.entries(raw.exceptions)) {
      if (!Array.isArray(list)) continue;
      // Кто раньше отключил на сайте рекламу, отключил и трекеры.
      const off = isOldSet(raw.protection) && list.includes('adblock') ? [...list, 'trackers'] : list;
      out.exceptions[host] = SITE_FEATURES.filter((f) => off.includes(f));
    }
  }
  // Nova Search убрана: вместо неё ищет запасной поисковик, который выбрал человек.
  if (raw.searchEngine === 'nova') raw.searchEngine = typeof raw.spareEngine === 'string' && raw.spareEngine !== 'nova' ? raw.spareEngine : defaults.searchEngine;
  if (isObject(raw.permissions)) out.permissions = raw.permissions as Settings['permissions'];
  if (Array.isArray(raw.customEngines)) out.customEngines = raw.customEngines.filter(isEngine).slice(0, 30);
  // До версии 1.1 была одна своя система, а DuckDuckGo стоял по умолчанию.
  if (typeof raw.customSearchUrl === 'string') {
    const old = { id: 'custom', name: 'Своя', url: raw.customSearchUrl };
    if (isEngine(old)) out.customEngines.push(old);
    if (raw.searchEngine === 'duckduckgo') raw.searchEngine = defaults.searchEngine;
  }
  if (Array.isArray(raw.customThemes)) {
    out.customThemes = raw.customThemes
      .filter(isTheme)
      .map((t) => ({ id: t.id, name: t.name.slice(0, 40), palette: cleanPalette(t.palette) }));
  }
  if (SLEEP_MINUTES.includes(raw.sleepAfter as number)) out.sleepAfter = raw.sleepAfter as number;
  out.volume = percent(raw.volume);
  if (isObject(raw.siteVolumes)) {
    out.siteVolumes = Object.fromEntries(Object.entries(raw.siteVolumes).flatMap(([site, v]) => (site && isObject(v) ? [[site, cleanSound(v)]] : [])));
  }
  out.proxy = reviveProxy(raw.proxy);
  if (Array.isArray(raw.dangerLists)) out.dangerLists = defaults.dangerLists.filter((id) => (raw.dangerLists as unknown[]).includes(id));
  if (['strict', 'normal', 'minimal', 'custom', ''].includes(raw.oldLevel as string)) out.oldLevel = raw.oldLevel as Settings['oldLevel'];
  if (isObject(raw.twitch)) {
    const { on, via, address } = raw.twitch;
    out.twitch = {
      on: on === true,
      via: TWITCH_WAYS.includes(via as TwitchSettings['via']) ? (via as TwitchSettings['via']) : 'address',
      address: typeof address === 'string' ? address.slice(0, 300) : '',
    };
  }
  out.glass = cleanGlass(raw.glass);
  out.visualizer = cleanVisualizer(raw.visualizer);
  out.equalizer = cleanEqSettings(raw.equalizer);
  out.background = cleanBackground(raw.background);
  out.title = cleanTitle(raw.title);
  if (SITE_THEMES.includes(raw.siteTheme as SiteTheme)) out.siteTheme = raw.siteTheme as SiteTheme;
  for (const k of ['darkenExcept', 'sleepExcept'] as const) {
    const list = raw[k];
    if (Array.isArray(list)) out[k] = [...new Set(list.filter((x): x is string => typeof x === 'string'))].slice(0, 1000);
  }
  if (typeof raw.style === 'string' && Object.hasOwn(STYLES, raw.style)) out.style = raw.style as StyleName;
  for (const k of ['searchEngine', 'homeUrl', 'theme'] as const) {
    if (typeof raw[k] === 'string') out[k] = raw[k];
  }
  if (Object.hasOwn(LANGUAGES, String(raw.translateTo))) out.translateTo = String(raw.translateTo);
  for (const k of ['animations', 'splash', 'ownMotion', 'sideButtons', 'ownGlass', 'restoreTabs', 'tiles', 'askDownloadPath', 'googleHints', 'homeMusic', 'lyrics', 'lyricsMore', 'saveSearches', 'savePasswords', 'fillPasswords', 'darkenSites', 'levelsTold'] as const) {
    if (typeof raw[k] === 'boolean') out[k] = raw[k];
  }
  return out;
}

/** example.com для www.example.com: исключения действуют на сайт и его поддомены. */
export const siteKey = (host: string): string => host.toLowerCase().replace(/^www\./, '');

export class SettingsStore extends EventEmitter<{ change: [] }> {
  private readonly store = new JsonStore('settings', DEFAULTS, revive);
  readonly intact = this.store.intact;
  /** Первый запуск после появления новых уровней защиты: об этом надо рассказать. */
  readonly levelsChanged: boolean;

  constructor() {
    super();
    // Настройки могли ни разу не меняться, тогда файла нет, а защита была строгой.
    const known = this.store.intact || existsSync(join(app.getPath('userData'), 'nova', 'filters'));
    if (known && !this.store.intact) {
      this.data.protection = { ...LEVELS.strict, fingerprint: false };
      this.data.oldLevel = 'strict';
    }
    this.levelsChanged = this.data.oldLevel !== '' && !this.data.levelsTold;
    if (this.levelsChanged) {
      this.data.levelsTold = true;
      this.store.save();
    }
  }

  get data(): Settings {
    return this.store.data;
  }

  /** Данные изменены владельцем раздела напрямую: сохранить и сообщить всем. */
  touch(): void {
    this.changed();
  }

  private changed(): void {
    this.store.save();
    this.emit('change');
  }

  /** Включена ли функция защиты, с учётом исключения для сайта. */
  isOn(feature: Feature, host?: string): boolean {
    if (!this.data.protection[feature]) return false;
    return !host || !this.exceptionsFor(host).includes(feature as SiteFeature);
  }

  exceptionsFor(host: string): SiteFeature[] {
    let key = siteKey(host);
    for (;;) {
      const found = this.data.exceptions[key];
      if (found) return found;
      const dot = key.indexOf('.');
      if (dot < 0) return [];
      key = key.slice(dot + 1);
    }
  }

  setFeature(feature: Feature, on: boolean): void {
    if (!FEATURES.includes(feature)) return;
    this.data.protection[feature] = on;
    // «Спрашивать без HTTPS» не имеет смысла без самого перехода на HTTPS.
    if (feature === 'https' && !on) this.data.protection.httpsOnly = false;
    if (feature === 'httpsOnly' && on) this.data.protection.https = true;
    this.changed();
  }

  setLevel(level: LevelName): void {
    if (!Object.hasOwn(LEVELS, level)) return;
    const { adblock } = this.data.protection;
    // В обычном уровне рекламой управляет свой переключатель, его положение сохраняем.
    this.data.protection = { ...LEVELS[level], ...(level === 'normal' ? { adblock } : {}) };
    this.data.oldLevel = '';
    this.changed();
  }

  /** Общий выключатель защиты для сайта. */
  setSite(host: string, on: boolean): void {
    for (const f of SITE_ALL) this.setException(host, f, !on);
  }

  setException(host: string, feature: SiteFeature, disabled: boolean): void {
    const key = siteKey(host);
    if (!key || !SITE_FEATURES.includes(feature)) return;
    // Начинаем с действующего списка: он мог прийти от родительского домена.
    const list = new Set(this.exceptionsFor(key));
    if (disabled) list.add(feature);
    else list.delete(feature);
    const inherited = this.inherits(key);
    if (list.size || inherited) this.data.exceptions[key] = [...list];
    else delete this.data.exceptions[key];
    this.changed();
  }

  private inherits(key: string): boolean {
    return Object.keys(this.data.exceptions).some((k) => key.endsWith(`.${k}`));
  }

  /** null: забыть громкость сайта. */
  setSiteVolume(site: string, sound: SiteSound | null): void {
    if (!site) return;
    if (sound) this.data.siteVolumes[site] = cleanSound({ ...sound });
    else delete this.data.siteVolumes[site];
    this.changed();
  }

  removeException(host: string): void {
    delete this.data.exceptions[host];
    this.changed();
  }

  permission(origin: string, kind: PermissionKind): PermissionDecision | undefined {
    return this.data.permissions[origin]?.[kind];
  }

  setPermission(origin: string, kind: PermissionKind, decision: PermissionDecision | null): void {
    const entry = { ...this.data.permissions[origin] };
    if (decision) entry[kind] = decision;
    else delete entry[kind];
    if (Object.keys(entry).length) this.data.permissions[origin] = entry;
    else delete this.data.permissions[origin];
    this.changed();
  }

  /** Настройки с другого компьютера. */
  merge(patch: Record<string, unknown>): void {
    const { proxy, permissions, oldLevel } = this.data;
    // Набор от старой версии Nova не знает о новых функциях: их оставляем как здесь.
    const { protection } = patch;
    const known = isObject(protection) ? { protection: { ...this.data.protection, ...protection } } : {};
    this.store.data = { ...revive({ ...this.data, ...patch, ...known }, DEFAULTS), proxy, permissions, oldLevel };
    this.changed();
  }

  update(patch: Partial<Settings>): void {
    const next = revive({ ...this.data, ...patch }, DEFAULTS);
    // Защита, исключения, разрешения и прокси меняются только своими методами.
    next.proxy = this.data.proxy;
    next.protection = this.data.protection;
    next.exceptions = this.data.exceptions;
    next.permissions = this.data.permissions;
    next.oldLevel = patch.oldLevel === '' ? '' : this.data.oldLevel;
    this.store.data = next;
    this.changed();
  }
}
