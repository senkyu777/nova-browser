import { app, net, session, type Session } from 'electron';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFile, stat } from 'node:fs/promises';
import { connect } from 'node:net';
import { basename } from 'node:path';
import { getDomain } from 'tldts';
import { countryName } from '../shared/labels';
import { EXITS, PROXY_MODES, TOR_BRIDGES, type Exit, type ExitPlace, type ProxyMode, type ProxyServer, type ProxyState, type TorBridge, type VpnServer, type VpnView } from '../shared/types';
import { Bypass, bypassScript } from './bypass';
import { errorPageUrl, errorTarget, hostOf, isErrorPage, isLocalHost, isSignIn, isWaitPage } from './address';
import { ExitPlaces, readTrace, TRACE_URL } from './exit-place';
import type { SecretStore } from './secrets';
import type { LostRequests } from './security/broken-loads';
import type { SettingsStore } from './settings';
import { SocksDoor } from './socks-door';
import { addressOf, type Failure, type Tab, type TabManager } from './tabs';
import { Tor, type TorPlan } from './tor';
import { BridgeBench, bridgeLines, readBridges } from './tor-bridges';
import { Vpn } from './vpn';
import { readWireGuard, type WireGuard } from './wireguard';

const PASSWORD = 'proxy-password';
const vpnSecret = (id: string): string => `vpn-${id}`;
/** Сколько держать VPN, когда им никто не пользуется: в Proton Free одно подключение на аккаунт. */
const VPN_IDLE_MS = 60_000;
const TEST_MS = 12_000;
/** Сколько ждать первого ответа сайта, прежде чем попробовать прокси. */
const SILENCE_MS = 12_000;
/** Прокси и Tor медленнее, им даём больше времени. */
const EXIT_SILENCE_MS = 20_000;
const TOR_SILENCE_MS = 45_000;
/** Сколько цепочек Tor пробовать, если сайт отвечает «доступ запрещён». */
const CIRCUITS = 6;
/** Через неделю сайт снова пробуем открыть напрямую. */
const REMEMBER_MS = 7 * 24 * 60 * 60 * 1000;
/** Так помечаем ответ 451, чтобы обработать его вместе с обрывами связи. */
const BLOCKED_BY_LAW = 'HTTP_451';

/** Ошибки, при которых сайт может открыться другим путём. Ошибок сертификата здесь нет намеренно. */
const UNREACHABLE = new Set([
  'ERR_CONNECTION_TIMED_OUT',
  'ERR_CONNECTION_RESET',
  'ERR_CONNECTION_REFUSED',
  'ERR_CONNECTION_CLOSED',
  'ERR_CONNECTION_FAILED',
  'ERR_CONNECTION_ABORTED',
  'ERR_ADDRESS_UNREACHABLE',
  'ERR_NAME_NOT_RESOLVED',
  'ERR_DNS_TIMED_OUT',
  'ERR_TIMED_OUT',
  'ERR_EMPTY_RESPONSE',
  'ERR_SSL_PROTOCOL_ERROR',
  'ERR_QUIC_PROTOCOL_ERROR',
  BLOCKED_BY_LAW,
]);

/** Так выглядит связь, которую оборвал фильтр по дороге: сервер найден, а разговор не начался. */
const CUT = new Set(['ERR_CONNECTION_RESET', 'ERR_CONNECTION_CLOSED', 'ERR_CONNECTION_TIMED_OUT', 'ERR_CONNECTION_ABORTED', 'ERR_TIMED_OUT', 'ERR_EMPTY_RESPONSE', 'ERR_SSL_PROTOCOL_ERROR', 'ERR_QUIC_PROTOCOL_ERROR']);
/** Обход не помог: столько не пробуем его снова. */
const BYPASS_REST_MS = 30 * 60_000;
/** Пока страница только открывается, её можно обновить самим. */
const YOUNG_MS = 20_000;
/** Столько отказов от серверов сайта за время открытия означают, что он не любит этот узел Tor. */
const REFUSALS = 5;
const SIDE_CIRCUITS = 3;

const clean = (error: string): string => error.replace(/^net::/, '');
export const isProxyError = (error: string): boolean => /^(net::)?ERR_(PROXY|SOCKS|TUNNEL)_/.test(error);

export const siteOf = (host: string): string => getDomain(host, { allowPrivateDomains: true }) ?? host;

/** Что нужно знать о вкладке, чтобы выбрать ей путь. */
export type RouteTab = Pick<Tab, 'id' | 'exit' | 'route'>;

/** Есть ли в адресе ссылка обратно на сайт: так устроены страницы входа (retpath, redirect_uri, continue). */
function returnsTo(url: string, site: string): boolean {
  let text = url.slice(url.search(/[?#]/) >>> 0);
  for (let i = 0; i < 2; i++) {
    if (new RegExp(`https?://([\\w-]+\\.)*${site.replace(/[^\w-]/g, '\\$&')}(?![\\w.-])`, 'i').test(text)) return true;
    try {
      text = decodeURIComponent(text);
    } catch {
      return false;
    }
  }
  return new RegExp(`https?://([\\w-]+\\.)*${site.replace(/[^\w-]/g, '\\$&')}(?![\\w.-])`, 'i').test(text);
}

/** Вкладка, у которой сайт не открылся сразу и которая пробует другие пути. */
interface Attempt {
  /** Адрес, с которого началась цепочка: с него начинаем заново. */
  url: string;
  /** Сайты этой цепочки: сам сайт и его страница входа. */
  sites: Set<string>;
  /** Почему сайт не открылся напрямую. */
  error: string;
  exit: Exit;
  tried: Exit[];
  /** Сколько раз уже меняли цепочку Tor. */
  circuits: number;
}

/**
 * Прокси, WARP и Tor для отдельных вкладок. Вкладка, которой нужен обход,
 * переносится в отдельную сессию, где через выбранный выход идёт всё: сама
 * страница, картинки, видео и запросы скриптов. Остальные вкладки остаются в
 * обычной сессии и об этом не знают.
 */
export class ProxyManager extends EventEmitter<{ change: []; refused: [Exit, number]; retry: [number, number]; bypassed: [string] }> {
  readonly tor = new Tor();
  readonly bench = new BridgeBench();
  /** Чем закончилась проверка мостов. */
  verdict = '';
  readonly vpn = new Vpn();
  /** Идут ли загрузки: пока идут, VPN не выключаем, даже если вкладку закрыли. */
  busy: () => boolean = () => false;
  private vpnIdle = 0;
  readonly places = new ExitPlaces(async (from, url) => request(from, url, this.data.servers.custom?.user ?? '', await this.secrets.get(PASSWORD)));
  /** Вход на свой SOCKS5 с паролем. */
  private password = '';
  private readonly door = new SocksDoor(() => [this.data.servers.custom?.user ?? '', this.password]);
  private doorPort = 0;
  /** Встроенный обход для обычной сессии: тот же адрес и те же cookie, вкладка никуда не переезжает. */
  private readonly bypass = new Bypass(
    async (host) => (await this.web.resolveHost(host)).endpoints.map((e) => e.address),
    (host) => this.bypasses(host),
  );
  /** Сайты, для которых обход пробуем прямо сейчас, и ошибка, с которой всё началось. */
  private readonly learning = new Map<string, { error: string; at: number }>();
  private readonly useless = new Map<string, number>();
  /** Отказы серверов сайта во вкладке с Tor и сколько узлов из-за них уже сменили. */
  private readonly refusals = new Map<number, { site: string; since: number; count: number; circuits: number }>();
  private lostTimer: NodeJS.Timeout | null = null;
  private readonly trying = new Map<number, Attempt>();
  /** Вкладки, которые ждут подключения к Tor или VPN. */
  /** Вкладки, где человек решил оставить обход и для сайтов из списка «Всегда напрямую». */
  private readonly kept = new Set<number>();
  /** Вкладки с Tor, где играет видео, и те, где человек уже ответил на предложение VPN. */
  private readonly videos = new Set<number>();
  private readonly stay = new Set<number>();
  private readonly waiting = new Map<number, { url: string; exit: 'tor' | 'vpn' }>();
  private readonly timers = new Map<number, NodeJS.Timeout>();
  private readonly authTries = new Map<string, number>();
  /** Что уже настроено: сессия -> её прокси. */
  private readonly applied = new Map<string, string>();
  private doorFor = '';
  private applying: Promise<void> = Promise.resolve();

  constructor(
    private readonly web: Session,
    /** У каждого выхода своя сессия со своими cookie. */
    private readonly sessions: Record<Exit, Session>,
    /** Запросы самой Nova: фильтры, аккаунт, обновления. */
    private readonly services: Session[],
    private readonly settings: SettingsStore,
    private readonly secrets: SecretStore,
    private readonly tabs: TabManager,
    private readonly lost: LostRequests,
  ) {
    super();
    const { sites } = this.data;
    for (const [site, s] of Object.entries(sites)) if (!s.manual && Date.now() - s.time > REMEMBER_MS) delete sites[site];
    const { bypass } = this.data;
    for (const [site, time] of Object.entries(bypass.sites)) if (Date.now() - time > REMEMBER_MS) delete bypass.sites[site];
    void this.apply();
    lost.dropped = (...a) => this.onDropped(...a);
    lost.answered = (...a) => this.onAnswered(...a);
    this.places.on('change', () => this.emit('change'));
    this.bench.on('change', () => this.emit('change'));
    this.tor.plan = () => this.torPlan();
    lost.notice = () => this.noticeLost();

    tabs.on('attach', (tab) => {
      const { wc } = tab;
      wc.on('did-navigate', (_e, url, code) => {
        if (tab.wc === wc) this.onOpened(tab, url, code);
      });
      wc.on('media-started-playing', () => {
        if (tab.wc === wc && tab.exit === 'tor') void this.seeVideo(tab);
      });
      wc.on('did-start-navigation', (e) => {
        if (e.isMainFrame && !e.isSameDocument && this.videos.delete(tab.id)) this.emit('change');
      });
      this.setLeakPolicy(tab);
      const { id } = wc;
      wc.once('destroyed', () => this.lost.forget(id));
    });
    tabs.on('removed', (tab) => {
      this.unwatch(tab);
      this.trying.delete(tab.id);
      this.waiting.delete(tab.id);
      this.kept.delete(tab.id);
      this.videos.delete(tab.id);
      this.stay.delete(tab.id);
      this.refusals.delete(tab.id);
    });
    tabs.rescue = (tab, url, error) => this.rescue(tab, url, error);
    tabs.routes = (tab, url, from) => this.routes(tab, url, from);
    tabs.gate = (tab, exit, url) => this.gate(tab, exit, url);
    this.tor.on('ready', () => void this.torReady());
    this.tor.on('failed', () => this.torFailed());
    this.vpn.on('ready', () => void this.vpnReady());
    this.vpn.on('failed', () => void this.vpnFailed());
    setInterval(() => this.restVpn(), VPN_IDLE_MS).unref();

    app.on('login', (event, _wc, details, auth, callback) => {
      const server = this.data.servers.custom;
      if (!auth.isProxy || !server?.user || auth.host !== server.host || auth.port !== server.port) return;
      // Неверный пароль не повторяем бесконечно.
      const tries = (this.authTries.get(details.url) ?? 0) + 1;
      this.authTries.set(details.url, tries);
      setTimeout(() => this.authTries.delete(details.url), 10_000).unref();
      if (tries > 2) return;
      event.preventDefault();
      void this.secrets.get(PASSWORD).then((password) => callback(server.user, password));
    });
  }

  private get data() {
    return this.settings.data.proxy;
  }

  /** Настроенные выходы в том порядке, в котором Nova их пробует. */
  get exits(): Exit[] {
    const { servers, tor } = this.data;
    return EXITS.filter((e) =>
      e === 'tor' ? tor.on && this.tor.installed : e === 'vpn' ? this.data.vpn.list.length > 0 && this.vpn.installed : servers[e] !== null,
    );
  }

  /** Сервер, через который идут все вкладки в режиме «Всегда». Tor для этого не подходит. */
  private get always(): ProxyServer | null {
    const { mode, servers } = this.data;
    return mode === 'always' ? (servers.custom ?? servers.warp) : null;
  }

  // ---------- Выбор пути ----------

  /**
   * Через что открывать адрес в этой вкладке, пусто: напрямую. from: страница, с
   * которой перешли, пустая строка, если адрес ввёл или выбрал сам человек.
   */
  private routes(tab: RouteTab, url: string, from: string): Exit | '' {
    const { mode, sites, never } = this.data;
    const host = hostOf(url);
    if (!/^https?:/.test(url) || isLocalHost(host)) return '';
    const { exits } = this;
    const attempt = this.trying.get(tab.id);
    if (tab.route === 'off') return '';
    // Человек сам включил VPN: даже если файл удалён, напрямую такая вкладка не идёт.
    if (tab.route === 'vpn') return 'vpn';
    // В режиме «Всегда» через прокси идёт сама обычная сессия, переносить некуда.
    if (this.always) return tab.route === 'tor' && exits.includes('tor') ? 'tor' : '';
    if (tab.route === 'on') return attempt?.exit ?? exits[0] ?? '';
    if (tab.route !== 'auto') return exits.includes(tab.route) ? tab.route : '';
    if (mode !== 'auto') return '';
    const site = siteOf(host);
    if (never.includes(site)) return '';
    if (attempt?.sites.has(site)) return attempt.exit;
    const saved = Object.hasOwn(sites, site) ? sites[site]! : null;
    if (saved?.manual && saved.exit === 'vpn') return 'vpn';
    if (saved) return saved.exit && exits.includes(saved.exit) ? saved.exit : (exits[0] ?? '');
    if (!tab.exit || !from) return '';
    // Вход через другой сайт не рвём: иначе его cookie остались бы в другой сессии.
    const here = siteOf(hostOf(from));
    return here === site || returnsTo(url, here) ? tab.exit : '';
  }

  /** Через что страница идёт сейчас. */
  uses(tab: Tab, url = tab.wc.getURL()): Exit | '' {
    if (tab.exit) return tab.exit;
    const { always } = this;
    return always && /^https?:/.test(url) && !isLocalHost(hostOf(url)) ? always.kind : '';
  }

  /** Сайт из списка «Всегда напрямую» во вкладке с прокси. Сами режим не меняем, а предлагаем. */
  detour(tab: Tab): { site: string; exit: Exit } | null {
    // В режиме «Всегда» обойти прокси нельзя: он стоит у всей обычной сессии.
    if (tab.wc.isDestroyed() || this.always) return null;
    const url = tab.wc.getURL();
    const exit = this.uses(tab, url);
    const site = /^https?:/.test(url) ? siteOf(hostOf(url)) : '';
    if (!exit || !this.data.never.includes(site) || this.kept.has(tab.id)) return null;
    return { site, exit };
  }

  /** Ответ на предложение. */
  settleDetour(tab: Tab, direct: boolean): void {
    if (!this.detour(tab)) return;
    if (direct) return void this.setTab(tab, this.data.mode === 'auto' ? 'auto' : 'off');
    this.kept.add(tab.id);
    this.emit('change');
  }

  /** Видео через Tor тормозит. Сами вкладку не переключаем: сайт увидел бы другой адрес. */
  vpnOffer(tab: Tab): boolean {
    return tab.exit === 'tor' && this.videos.has(tab.id) && !this.stay.has(tab.id) && this.exits.includes('vpn') && !tab.wc.isDestroyed() && /^https?:/.test(tab.wc.getURL());
  }

  /** Музыка через Tor идёт нормально, предлагаем только при настоящем видео. */
  private async seeVideo(tab: Tab): Promise<void> {
    const { wc } = tab;
    const script = "[...document.querySelectorAll('video')].some((v) => !v.paused && v.videoWidth >= 320 && v.clientWidth >= 200)";
    for (const wait of [1500, 6000]) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      if (wc.isDestroyed() || tab.exit !== 'tor') return;
      const frames = wc.mainFrame.framesInSubtree.slice(0, 20);
      const seen = await Promise.all(frames.map((f) => f.executeJavaScript(script).catch(() => false)));
      if (!seen.includes(true)) continue;
      this.videos.add(tab.id);
      return void this.emit('change');
    }
  }

  settleOffer(tab: Tab, yes: boolean): void {
    if (!this.vpnOffer(tab)) return;
    this.stay.add(tab.id);
    if (yes) this.setTab(tab, 'vpn');
    this.emit('change');
  }

  /** Сайт этого адреса в списке «Всегда напрямую». */
  onlyDirect(url: string): boolean {
    return this.data.never.includes(siteOf(hostOf(url)));
  }

  state(tab: Tab, host: string): ProxyState {
    const { mode, sites, never } = this.data;
    const site = host && !isLocalHost(host) ? siteOf(host) : '';
    return {
      mode,
      exits: this.exits,
      exit: this.uses(tab),
      waiting: this.waiting.get(tab.id)?.exit === 'tor' ? this.tor.percent : -1,
      site,
      route: tab.route,
      listed: Object.hasOwn(sites, site),
      never: never.includes(site),
      place: this.placeOf(tab),
      looking: this.uses(tab) !== '' && this.places.busy(this.uses(tab) as Exit),
      wanted: this.uses(tab) === 'custom' ? (this.data.servers.custom?.country ?? '') : this.uses(tab) === 'vpn' ? (this.vpnServer?.country ?? '') : '',
      broken: tab.wc.isDestroyed() ? { count: 0, hosts: [] } : this.lost.of(tab.wc.id),
      vpn: { ...this.vpnView(), on: tab.route === 'vpn' || tab.exit === 'vpn' || this.waiting.get(tab.id)?.exit === 'vpn' },
    };
  }

  placeOf(tab: Tab): ExitPlace | null {
    const exit = tab.wc.isDestroyed() ? '' : this.uses(tab);
    return exit ? this.places.of(exit) : null;
  }

  /** Узнаёт страну выхода этой вкладки, если давно не спрашивали. */
  look(tab: Tab): void {
    const exit = this.uses(tab);
    if (exit) void this.places.look(exit, tab.exit ? this.sessions[exit] : this.web);
    this.emit('change');
  }

  /** Запросы обрываются пачками: интерфейсу хватит одного сообщения. */
  private noticeLost(): void {
    this.lostTimer ??= setTimeout(() => {
      this.lostTimer = null;
      this.emit('change');
    }, 1000);
  }

  // ---------- Настройка ----------

  async setMode(mode: string): Promise<string | null> {
    if (!PROXY_MODES.includes(mode as ProxyMode)) return null;
    if (mode === 'always' && !this.data.servers.custom && !this.data.servers.warp) {
      return 'Для режима «Всегда» нужен свой прокси или WARP: через Tor Nova открывает только отдельные вкладки';
    }
    this.data.mode = mode as ProxyMode;
    this.trying.clear();
    await this.changed();
    this.realign();
    return null;
  }

  /** Сохраняет сервер и сразу проверяет его настоящим запросом. */
  async setServer(server: ProxyServer, password: string | null): Promise<{ ok: boolean; text: string }> {
    const problem = validate(server);
    if (problem) return { ok: false, text: problem };
    if (server.kind === 'custom') {
      if (password !== null) await this.secrets.set(PASSWORD, password);
      if (!server.user) await this.secrets.set(PASSWORD, '');
    }
    this.data.servers[server.kind] = server;
    // Пароль мог смениться при том же адресе.
    this.applied.clear();
    this.doorFor = '';
    await Promise.all([this.web.clearAuthCache(), this.sessions[server.kind].clearAuthCache()]);
    await this.changed();
    return this.test(server.kind);
  }

  async removeServer(kind: ProxyServer['kind']): Promise<void> {
    this.data.servers[kind] = null;
    if (kind === 'custom') await this.secrets.set(PASSWORD, '');
    if (this.data.mode === 'always' && !this.always) this.data.mode = 'auto';
    await this.dropped(kind);
  }

  /** Выход больше не доступен: его вкладки открываем заново другим путём. */
  private async dropped(exit: Exit): Promise<void> {
    for (const tab of this.tabs.list) if (tab.route === exit || (tab.route === 'on' && !this.exits.length)) tab.route = 'auto';
    for (const [id, a] of this.trying) if (a.exit === exit) this.trying.delete(id);
    await this.changed();
    this.realign();
  }

  async setTor(patch: { on?: boolean; early?: boolean; bridge?: TorBridge; country?: string; own?: string }): Promise<string | null> {
    const { tor } = this.data;
    const way = (): string => JSON.stringify(this.tor.plan());
    const before = way();
    if (typeof patch.own === 'string') {
      const own = readBridges(patch.own);
      if (!own) return 'Это не похоже на мосты. Каждая строка выглядит так: obfs4 192.0.2.1:443 ОТПЕЧАТОК cert=… iat-mode=0';
      tor.own = own;
      if (!own.length && tor.bridge === 'own') tor.bridge = 'auto';
    }
    if (patch.bridge && TOR_BRIDGES.includes(patch.bridge)) {
      tor.bridge = patch.bridge;
      tor.bridges = false;
    }
    if (typeof patch.country === 'string' && /^([A-Z]{2})?$/.test(patch.country)) tor.country = patch.country;
    if (typeof patch.early === 'boolean') tor.early = patch.early;
    if (typeof patch.on === 'boolean') tor.on = patch.on;
    if (tor.on) {
      // Соединение перестраиваем, только если выбор действительно другой.
      if (way() !== before) {
        this.places.forget('tor');
        this.tor.restart();
      }
      await this.changed();
      return null;
    }
    this.tor.stop();
    for (const [id, w] of [...this.waiting]) if (w.exit === 'tor') this.giveUp(id);
    await this.dropped('tor');
    return null;
  }

  private torPlan(): TorPlan {
    const { bridge, bridges, own, best, country } = this.data.tor;
    return { bridges: bridgeLines(bridge, own, best), straight: bridge === 'auto' ? bridges : bridge !== 'off', fallback: bridge === 'auto', country };
  }

  /** Подключает Tor вместе с браузером, если им уже пользовались. Тогда первая вкладка не ждёт. */
  warmTor(): void {
    const { on, accepted, early } = this.data.tor;
    if (on && accepted && early) this.tor.start();
  }

  /** Узнаёт страну, адрес и задержку выхода, даже если вкладок с Tor нет. */
  lookTor(): void {
    if (this.tor.status === 'ready') void this.places.look('tor', this.sessions.tor);
  }

  /** «Сменить сервер»: новые узлы сразу для всех вкладок с Tor. */
  renewAllTor(): void {
    if (this.tor.status !== 'ready') return;
    this.tor.renew(() => true);
    this.places.forget('tor');
    for (const tab of this.tabs.list) if (tab.exit === 'tor' && !tab.asleep && !tab.wc.isDestroyed() && /^https?:/.test(tab.wc.getURL())) tab.wc.reload();
    this.lookTor();
    this.emit('change');
  }

  /** Меряет мосты и включает лучший. */
  async checkBridges(): Promise<void> {
    const { tor } = this.data;
    if (this.bench.view.running) return this.bench.stop();
    this.verdict = '';
    const best = await this.bench.run(tor.own, tor.bridge === 'auto' || tor.bridge === 'off');
    if (best === null) {
      this.verdict = this.bench.view.rows.length ? 'Ни один мост не подключился. Прежний выбор остался.' : '';
      return void this.emit('change');
    }
    const row = this.bench.view.rows.find((r) => r.best);
    this.verdict = best ? `Самый быстрый мост: ${row?.name}. Теперь Tor подключается через него.` : 'Без моста быстрее всего, Tor так и подключается.';
    if (best) tor.best = best;
    await this.setTor({ bridge: best ? 'best' : 'auto' });
  }

  /** Решение человека для одной вкладки. auto: снова выбирает Nova. */
  setTab(tab: Tab, route: Tab['route']): string | null {
    if (route === 'vpn' && !this.exits.includes('vpn')) return 'Сначала добавьте файл WireGuard в настройках';
    if (route !== 'auto' && route !== 'off' && !this.exits.length) return 'Сначала включите Tor или настройте прокси';
    tab.route = route;
    this.trying.delete(tab.id);
    const waited = this.waiting.get(tab.id);
    if (waited && route !== waited.exit && this.waits(tab.id)) {
      this.waiting.delete(tab.id);
      this.tabs.load(tab, waited.url);
    } else this.refresh(tab);
    this.emit('change');
    return null;
  }

  async setSite(input: string, on: boolean, exit: Exit | '' = ''): Promise<string | null> {
    const site = siteFrom(input);
    if (!site) return 'Введите адрес сайта, например example.com';
    if (on) {
      this.data.sites[site] = { time: Date.now(), manual: true, exit };
      this.data.never = this.data.never.filter((s) => s !== site);
    } else delete this.data.sites[site];
    return this.listed(site);
  }

  async setNever(input: string, on: boolean): Promise<string | null> {
    const site = siteFrom(input);
    if (!site) return 'Введите адрес сайта, например example.com';
    this.data.never = this.data.never.filter((s) => s !== site);
    if (on) {
      this.data.never.push(site);
      delete this.data.sites[site];
    }
    return this.listed(site);
  }

  private async listed(site: string): Promise<null> {
    for (const [id, a] of this.trying) if (a.sites.has(site)) this.trying.delete(id);
    await this.changed();
    for (const tab of [...this.tabs.list]) if (siteOf(hostOf(targetOf(tab))) === site) this.refresh(tab);
    return null;
  }

  /** Настройки изменились: вкладки, которые теперь идут не тем путём, открываем заново. */
  private realign(): void {
    for (const tab of [...this.tabs.list]) this.refresh(tab);
  }

  private refresh(tab: Tab): void {
    // Спящая вкладка выберет путь, когда проснётся.
    if (tab.asleep || tab.wc.isDestroyed()) return;
    const url = targetOf(tab);
    if (!/^https?:/.test(url)) return;
    const wrong = this.routes(tab, url, '') !== tab.exit;
    if (wrong || (isErrorPage(tab.wc.getURL()) && !['auto', 'off'].includes(tab.route))) this.tabs.load(tab, url);
  }

  async test(kind: ProxyServer['kind']): Promise<{ ok: boolean; text: string }> {
    const server = this.data.servers[kind];
    if (!server) return { ok: false, text: 'Прокси не настроен' };
    if (!(await listens(server.host, server.port))) {
      return {
        ok: false,
        text:
          kind === 'warp'
            ? `На порту ${server.port} никто не отвечает. Включите в WARP режим локального прокси и подключитесь`
            : `Сервер ${server.host}:${server.port} не отвечает`,
      };
    }
    const probe = session.fromPartition('nova-proxy-test');
    await probe.setProxy({ mode: 'fixed_servers', proxyRules: this.rulesOf(server) });
    // Иначе Chromium подставит пароль от прошлой проверки.
    await probe.clearAuthCache();
    await probe.closeAllConnections();
    try {
      const body = await request(probe, TRACE_URL, server.user, await this.secrets.get(PASSWORD));
      const trace = readTrace(body);
      const seen = trace.loc ? countryName(trace.loc) : '';
      if (kind === 'warp' && trace.warp !== 'on' && trace.warp !== 'plus') {
        return { ok: false, text: 'Прокси отвечает, но WARP не подключён' };
      }
      if (server.country && trace.loc && trace.loc !== server.country) {
        return { ok: false, text: `Прокси работает, но сайты видят другую страну: ${seen}. Вы указали: ${countryName(server.country)}` };
      }
      return { ok: true, text: `Работает${seen ? `. Сайты видят страну: ${seen}` : ''}` };
    } catch {
      return { ok: false, text: server.user ? 'Прокси не пропустил запрос. Проверьте тип, логин и пароль' : 'Прокси не пропустил запрос. Проверьте его тип и порт' };
    }
  }

  // ---------- Встроенный обход ----------

  /** Идёт ли этот адрес через встроенный обход. */
  private bypasses(host: string): boolean {
    const { on, sites } = this.data.bypass;
    const site = siteOf(host);
    return on && (Object.hasOwn(sites, site) || this.learning.has(site));
  }

  async setBypass(on: boolean): Promise<void> {
    this.data.bypass = { on, sites: {} };
    this.learning.clear();
    this.useless.clear();
    await this.changed();
  }

  async dropBypass(site: string): Promise<void> {
    delete this.data.bypass.sites[site];
    this.learning.delete(site);
    await this.changed();
  }

  private mayLearn(site: string, error: string): boolean {
    return this.data.bypass.on && CUT.has(error) && !this.bypasses(site) && Date.now() - (this.useless.get(site) ?? 0) > BYPASS_REST_MS;
  }

  /** Обход не помог: запоминаем это и возвращаем ошибку, с которой всё началось. */
  private bypassFailed(site: string): string {
    const first = this.learning.get(site)?.error ?? 'ERR_CONNECTION_RESET';
    this.learning.delete(site);
    delete this.data.bypass.sites[site];
    this.useless.set(site, Date.now());
    void this.changed();
    return first;
  }

  private bypassHelped(site: string): void {
    if (!this.learning.delete(site)) return;
    this.data.bypass.sites[site] = Date.now();
    this.settings.touch();
    this.emit('bypassed', site);
    this.emit('change');
  }

  /** Страница открылась, а соседний сервер с картинками или видео обрывают: обход нужен и ему. */
  private onDropped(contents: number, host: string, error: string, times: number, since: number): void {
    const tab = this.tabs.byContents(contents);
    const site = siteOf(host);
    if (!tab || tab.exit || times < 2 || isLocalHost(host)) return;
    if (this.bypasses(host)) {
      // Запросы страницы, открытой ещё без обхода, о нём ничего не говорят.
      if (since >= (this.learning.get(site)?.at ?? Infinity)) this.bypassFailed(site);
      return;
    }
    const url = tab.wc.getURL();
    if (!this.mayLearn(site, clean(error)) || !this.mayRescue(tab, url)) return;
    this.learning.set(site, { error: clean(error), at: Date.now() });
    void this.apply().then(() => {
      if (!tab.wc.isDestroyed() && tab.wc.getURL() === url && Date.now() - since < YOUNG_MS) tab.wc.reload();
    });
  }

  private onAnswered(contents: number, host: string, code: number, since: number): void {
    if (since >= (this.learning.get(siteOf(host))?.at ?? Infinity)) this.bypassHelped(siteOf(host));
    if (code !== 403 && code !== 429) return;
    const tab = this.tabs.byContents(contents);
    if (tab?.exit !== 'tor' || Date.now() - since > YOUNG_MS) return;
    // Сама страница открылась, но её видео и картинки этому узлу Tor не отдают.
    const site = siteOf(hostOf(tab.wc.getURL()));
    let seen = this.refusals.get(tab.id);
    if (seen?.site !== site) seen = { site, since, count: 0, circuits: 0 };
    else if (seen.since !== since) Object.assign(seen, { since, count: 0 });
    this.refusals.set(tab.id, seen);
    if (++seen.count !== REFUSALS || seen.circuits >= SIDE_CIRCUITS) return;
    seen.circuits++;
    this.emit('retry', seen.circuits, SIDE_CIRCUITS);
    this.tor.renew(() => true);
    this.places.forget('tor');
    this.tabs.transfer(tab, 'tor', tab.wc.getURL());
  }

  // ---------- Автоматическое переключение ----------

  /** Можно ли этой вкладке самой перейти на другой путь. */
  private mayRescue(tab: Tab, url: string): boolean {
    const { mode, never } = this.data;
    if (!/^https?:/.test(url) || isLocalHost(hostOf(url)) || this.always) return false;
    // Вход посреди дороги в другую сессию не переносим: Google увидит чужой адрес, а cookie потеряются.
    if (isSignIn(url)) return false;
    if (tab.route === 'on') return tab.exit !== '';
    return tab.route === 'auto' && mode === 'auto' && !never.includes(siteOf(hostOf(url)));
  }

  /** Сайт не открылся. true: вкладка уже пробует следующий путь, иначе что показать. */
  private rescue(tab: Tab, url: string, error: string): true | Failure | null {
    this.unwatch(tab);
    let reason = clean(error);
    // Tor или VPN закрылся или ещё не запускался.
    if (this.gate(tab, tab.exit, url)) return true;
    const known = this.trying.get(tab.id);
    if (!tab.exit) {
      if (!this.mayRescue(tab, url)) return null;
      const site = siteOf(hostOf(url));
      if (this.bypasses(site)) reason = this.bypassFailed(site);
      else if (url.startsWith('https:') && this.mayLearn(site, reason)) {
        this.learning.set(site, { error: reason, at: Date.now() });
        void this.apply().then(() => !tab.wc.isDestroyed() && this.tabs.load(tab, url));
        return true;
      }
      if (!UNREACHABLE.has(reason) || !this.exits.length) return null;
      this.trying.set(tab.id, { ...this.origin(tab, url), error: reason, exit: this.exits[0]!, tried: [], circuits: 0 });
      return this.advance(tab) ?? true;
    }
    const site = siteOf(hostOf(url));
    const attempt = known?.sites.has(site)
      ? known
      : { url, sites: new Set([site]), error: isProxyError(error) ? '' : reason, exit: tab.exit, tried: [tab.exit], circuits: 0 };
    this.trying.set(tab.id, attempt);
    if (this.mayRescue(tab, url)) return this.advance(tab, reason) ?? true;
    this.trying.delete(tab.id);
    return { error: reason, tried: tab.exit };
  }

  /**
   * С какого адреса начинать заново. Сайт мог открыться и тут же отправить на
   * страницу входа, а не открылась она. Тогда через прокси нужен весь путь:
   * например, kinopoisk.ru и sso.passport.yandex.ru.
   */
  private origin(tab: Tab, url: string): { url: string; sites: Set<string> } {
    const site = siteOf(hostOf(url));
    for (const from of [tab.chain.start, tab.wc.getURL()]) {
      const source = siteOf(hostOf(from));
      if (/^https?:/.test(from) && source !== site && returnsTo(url, source)) return { url: from, sites: new Set([source, site]) };
    }
    return { url, sites: new Set([site]) };
  }

  /** Следующий выход по порядку. Возвращает ошибку, если пробовать больше нечего. */
  private advance(tab: Tab, last = ''): Failure | null {
    const attempt = this.trying.get(tab.id)!;
    const next = this.exits.find((e) => !attempt.tried.includes(e));
    if (next) {
      attempt.tried.push(next);
      attempt.exit = next;
      this.tabs.transfer(tab, next, attempt.url);
      return null;
    }
    this.trying.delete(tab.id);
    this.forget(attempt);
    return { error: attempt.error || last, tried: attempt.tried.join(',') };
  }

  /** Обход больше не помогает: в следующий раз снова начнём с прямого соединения. */
  private forget(attempt: Attempt): void {
    let changed = false;
    for (const site of attempt.sites) {
      if (!this.data.sites[site] || this.data.sites[site].manual) continue;
      delete this.data.sites[site];
      changed = true;
    }
    if (changed) void this.changed();
  }

  private onOpened(tab: Tab, url: string, code: number): void {
    this.unwatch(tab);
    this.setLeakPolicy(tab);
    if (!/^https?:/.test(url)) {
      if (!isErrorPage(url)) this.trying.delete(tab.id);
      return;
    }
    if (this.uses(tab)) this.look(tab);
    else this.bypassHelped(siteOf(hostOf(url)));
    // «Недоступно по требованию закона»: сайт сам говорит, что закрыт для этой страны.
    if (code === 451 && !tab.exit) return void this.rescue(tab, url, BLOCKED_BY_LAW);
    const refused = code === 403 || code === 451;
    let attempt = this.trying.get(tab.id);
    if (!attempt && refused && tab.exit === 'tor') {
      attempt = { url, sites: new Set([siteOf(hostOf(url))]), error: '', exit: 'tor', tried: [...this.exits], circuits: 0 };
      this.trying.set(tab.id, attempt);
    }
    if (!attempt) return;
    if (!tab.exit || !attempt.sites.has(siteOf(hostOf(url)))) return void this.trying.delete(tab.id);
    // Сайт ответил, но не пускает этот выход. Пробуем следующий, а если его нет, оставляем
    // страницу: на ней может быть проверка «я не робот».
    if (refused) {
      if (tab.exit === 'tor' && attempt.circuits < CIRCUITS) {
        attempt.circuits++;
        this.emit('retry', attempt.circuits, CIRCUITS);
        this.anotherCircuit(tab, attempt.url, attempt.sites);
        return;
      }
      if (this.mayRescue(tab, url) && this.exits.some((e) => !attempt.tried.includes(e))) return void this.advance(tab, `HTTP_${code}`);
      this.emit('refused', tab.exit, code);
      return;
    }
    // Ошибку «сайт не отвечает» мог нарисовать сам прокси: такой сайт не запоминаем.
    if (code >= 500) return;
    this.trying.delete(tab.id);
    if (tab.route !== 'auto') return;
    // Запоминаем только сам сайт, а не общую страницу входа: ею пользуются и другие.
    const site = siteOf(hostOf(attempt.url));
    if (this.data.sites[site]?.manual) return;
    this.data.sites[site] = { time: Date.now(), manual: false, exit: tab.exit };
    void this.changed();
  }

  /** Вызывается фильтром запросов: сайт молчит слишком долго, значит, его, скорее всего, не пускают. */
  watch(tab: Tab, url: string, method: string): void {
    this.unwatch(tab);
    if (method !== 'GET' || (!tab.exit && ((!this.exits.length && !this.data.bypass.on) || !this.mayRescue(tab, url)))) return;
    if (/^https?:/.test(url) && isLocalHost(hostOf(url))) return;
    const { wc } = tab;
    this.timers.set(
      tab.id,
      setTimeout(() => {
        this.timers.delete(tab.id);
        if (tab.wc !== wc || wc.isDestroyed()) return;
        wc.stop();
        this.tabs.failed(tab, url, 'ERR_TIMED_OUT');
      }, tab.exit === 'tor' ? TOR_SILENCE_MS : tab.exit || this.bypasses(hostOf(url)) ? EXIT_SILENCE_MS : SILENCE_MS),
    );
  }

  /** Сайт ответил или вкладка закрылась. */
  unwatch(tab: Tab): void {
    clearTimeout(this.timers.get(tab.id));
    this.timers.delete(tab.id);
  }

  // ---------- Tor и VPN ----------

  /** Tor или VPN ещё не готов: вкладка показывает страницу ожидания, а адрес откроется потом. */
  private gate(tab: Tab, exit: Exit | '', url: string): boolean {
    if (exit !== 'tor' && exit !== 'vpn') {
      if (exit) this.waiting.delete(tab.id);
      return false;
    }
    if (this[exit].status === 'ready') return false;
    const last = this.waiting.get(tab.id);
    const again = last?.url === url && last.exit === exit && isWaitPage(tab.wc.getURL());
    this.waiting.set(tab.id, { url, exit });
    if (!again) this.tabs.transfer(tab, '', errorPageUrl(exit, url, this.trying.get(tab.id)?.error));
    if (exit === 'vpn') void this.startVpn();
    // Первый раз Tor запускается только после согласия на странице ожидания.
    else if (this.data.tor.accepted) this.tor.start();
    this.emit('change');
    return true;
  }

  // ---------- VPN ----------

  private get vpnServer(): VpnServer | undefined {
    const { list, active } = this.data.vpn;
    return list.find((v) => v.id === active);
  }

  vpnView(): VpnView {
    const { installed, status, problem } = this.vpn;
    return { installed, status, problem, ...this.data.vpn };
  }

  private async startVpn(): Promise<void> {
    const server = this.vpnServer;
    if (!server) return this.vpn.refuse('Файл WireGuard не добавлен. Импортируйте его в настройках прокси.');
    let conf: WireGuard;
    try {
      conf = JSON.parse(await this.secrets.get(vpnSecret(server.id))) as WireGuard;
    } catch {
      return this.vpn.refuse(`Не удалось расшифровать «${server.name}». Удалите этот сервер в настройках и добавьте файл заново.`);
    }
    if (this.vpnServer === server) this.vpn.start(conf);
  }

  /** Добавляет файлы, которые выбрал человек. Ключи сразу шифруются, в настройках остаётся только название. */
  async addVpn(files: string[]): Promise<{ ok: boolean; text: string }> {
    const { vpn } = this.data;
    const bad: string[] = [];
    let added = 0;
    for (const file of files.slice(0, 50)) {
      const title = basename(file);
      try {
        const found = (await stat(file)).size > 64_000 ? 'слишком большой файл' : readWireGuard(await readFile(file, 'utf8'), title);
        if (typeof found === 'string') {
          bad.push(`${title}: ${found}.`);
          continue;
        }
        // Новый файл того же сервера заменяет прежний: ключ мог смениться.
        const same = vpn.list.find((v) => v.name === found.name);
        const id = same?.id ?? randomUUID();
        await this.secrets.set(vpnSecret(id), JSON.stringify(found.conf));
        if (!same) vpn.list.push({ id, name: found.name, country: found.country });
        else if (id === vpn.active) this.vpn.stop();
        vpn.active ||= id;
        added++;
      } catch {
        bad.push(`${title}: не удалось прочитать или зашифровать.`);
      }
    }
    await this.changed();
    this.rejoinVpn();
    const text = [added ? `Добавлено: ${added}. Ключи сохранены зашифрованными, сами файлы .conf можно удалить.` : '', ...bad].filter(Boolean).join(' ');
    return { ok: !bad.length, text };
  }

  async pickVpn(id: string): Promise<void> {
    const { vpn } = this.data;
    if (id === vpn.active || !vpn.list.some((v) => v.id === id)) return;
    vpn.active = id;
    this.vpn.stop();
    await this.changed();
    this.rejoinVpn();
  }

  async removeVpn(id: string): Promise<void> {
    const { vpn } = this.data;
    vpn.list = vpn.list.filter((v) => v.id !== id);
    await this.secrets.set(vpnSecret(id), '');
    if (vpn.active !== id) return this.changed();
    vpn.active = vpn.list[0]?.id ?? '';
    this.vpn.stop();
    for (const [tab, a] of this.trying) if (a.exit === 'vpn') this.trying.delete(tab);
    await this.changed();
    this.rejoinVpn();
  }

  /** Сервер сменился: вкладки с VPN ждут нового и открываются через него. */
  private rejoinVpn(): void {
    if (this.vpn.status !== 'off') return;
    this.places.forget('vpn');
    for (const tab of [...this.tabs.list]) {
      if (tab.asleep || tab.wc.isDestroyed()) continue;
      const waited = this.waiting.get(tab.id);
      if (tab.exit === 'vpn') this.gate(tab, 'vpn', targetOf(tab));
      else if (waited?.exit === 'vpn' && this.waits(tab.id)) this.gate(tab, 'vpn', waited.url);
    }
  }

  private async vpnReady(): Promise<void> {
    this.vpnIdle = 0;
    await this.apply();
    if (this.vpn.status !== 'ready') return;
    this.open('vpn');
  }

  /** Вкладки остаются на странице с причиной. Дальше идут только те, которым путь выбирает Nova. */
  private async vpnFailed(): Promise<void> {
    await this.apply();
    for (const [id, { exit, url }] of [...this.waiting]) {
      const tab = this.waits(id);
      const attempt = this.trying.get(id);
      if (exit !== 'vpn' || !tab || !attempt || tab.route === 'vpn' || !this.mayRescue(tab, url)) continue;
      this.waiting.delete(id);
      const over = this.advance(tab);
      if (over) this.tabs.load(tab, errorPageUrl('network', attempt.url, over.error, over.tried));
    }
    this.emit('change');
  }

  private restVpn(): void {
    const { status } = this.vpn;
    if (status !== 'ready' && status !== 'lost') return;
    const used = this.busy() || [...this.waiting.values()].some((w) => w.exit === 'vpn') || this.tabs.list.some((t) => t.exit === 'vpn' && !t.asleep);
    if (used) this.vpnIdle = 0;
    else if (++this.vpnIdle > 1) {
      this.vpn.stop();
      void this.apply();
    }
  }

  // ---------- Выход для запросов самой Nova ----------

  /** Путь через этот выход, если он уже работает. */
  doorway(exit: 'custom' | 'vpn' | 'tor'): Electron.ProxyConfig | null {
    const { custom } = this.data.servers;
    if (exit === 'custom') return custom && (!needsDoor(custom) || this.doorPort) ? { ...NOWHERE, proxyRules: this.rulesOf(custom) } : null;
    const port = this[exit].status === 'ready' ? this[exit].port : 0;
    return port ? { ...NOWHERE, proxyRules: `socks5://127.0.0.1:${port}` } : null;
  }

  /** Подключает VPN или Tor. Tor без согласия человека не запускается. */
  async wake(exit: 'custom' | 'vpn' | 'tor'): Promise<void> {
    if (exit === 'vpn' && !this.waking('vpn')) await this.startVpn();
    if (exit === 'tor' && !this.waking('tor') && this.data.tor.on && this.data.tor.accepted) this.tor.start();
  }

  waking(exit: 'custom' | 'vpn' | 'tor'): boolean {
    return exit !== 'custom' && this[exit].status === 'starting';
  }

  async customLogin(): Promise<[user: string, password: string]> {
    return [this.data.servers.custom?.user ?? '', await this.secrets.get(PASSWORD)];
  }

  /** Подключается и спрашивает у Cloudflare, какой адрес и страну видят сайты. */
  async testVpn(): Promise<{ ok: boolean; text: string }> {
    if (this.vpn.status !== 'ready') {
      const done = new Promise<void>((resolve) => {
        const end = (): void => {
          this.vpn.off('ready', end).off('failed', end);
          resolve();
        };
        this.vpn.on('ready', end).on('failed', end);
      });
      await this.startVpn();
      if (this.vpn.status !== 'failed') await done;
    }
    if (this.vpn.status !== 'ready') return { ok: false, text: this.vpn.problem };
    await this.apply();
    this.places.forget('vpn');
    await this.places.look('vpn', this.sessions.vpn);
    const place = this.places.of('vpn');
    if (!place) return { ok: false, text: 'VPN подключился, но интернет через него не открылся. Попробуйте другой сервер.' };
    const wanted = this.vpnServer?.country;
    const text = `Сайты видят страну: ${countryName(place.country)}, адрес ${place.ip}`;
    return wanted && wanted !== place.country
      ? { ok: false, text: `VPN работает. ${text}. По названию файла ожидалась другая страна: ${countryName(wanted)}` }
      : { ok: true, text: `Работает. ${text}` };
  }

  // ---------- Tor ----------

  /** Открывает страницу заново через другие узлы Tor. */
  private anotherCircuit(tab: Tab, url: string, sites: Set<string>): void {
    // Вместе с сайтом закрываем и соединение, по которому узнавали страну: оно идёт через прежний узел.
    this.tor.renew((host) => sites.has(siteOf(host)) || siteOf(host) === 'torproject.org');
    this.places.forget('tor');
    this.tabs.transfer(tab, 'tor', url);
  }

  /** То же по просьбе человека. */
  renewTor(tab: Tab): void {
    const url = targetOf(tab);
    if (tab.exit === 'tor' && /^https?:/.test(url)) this.anotherCircuit(tab, url, new Set([siteOf(hostOf(url))]));
  }

  async acceptTor(): Promise<void> {
    this.data.tor.accepted = true;
    this.tor.start();
    await this.changed();
  }

  private async torReady(): Promise<void> {
    if (this.tor.bridged && this.data.tor.bridge === 'auto' && !this.data.tor.bridges) {
      this.data.tor.bridges = true;
      this.settings.touch();
    }
    await this.apply();
    this.open('tor');
    this.lookTor();
  }

  /** Связь есть: открываем адреса, которые её ждали. */
  private open(exit: 'tor' | 'vpn'): void {
    for (const [id, w] of [...this.waiting]) {
      if (w.exit !== exit) continue;
      const tab = this.waits(id);
      this.waiting.delete(id);
      if (tab) this.tabs.transfer(tab, exit, w.url);
    }
    this.emit('change');
  }

  private torFailed(): void {
    for (const [id, w] of [...this.waiting]) if (w.exit === 'tor') this.giveUp(id, true);
  }

  /** Вкладка, которая всё ещё показывает страницу ожидания. */
  private waits(id: number): Tab | undefined {
    const tab = this.tabs.list.find((t) => t.id === id);
    return tab && !tab.wc.isDestroyed() && (isWaitPage(tab.wc.getURL()) || isWaitPage(tab.moving)) ? tab : undefined;
  }

  /** Ждать Tor больше незачем: показываем, почему сайт не открылся сразу. */
  private giveUp(id: number, broken = false): void {
    const url = this.waiting.get(id)?.url;
    const tab = this.waits(id);
    this.waiting.delete(id);
    const attempt = this.trying.get(id);
    this.trying.delete(id);
    if (!tab || !url) return;
    if (tab.route === 'tor' || (tab.route === 'on' && this.exits.length < 2)) tab.route = 'auto';
    const others = (attempt?.tried ?? []).filter((e) => e !== 'tor');
    const tried = [...others, ...(broken ? ['tor-down'] : [])].join(',');
    this.tabs.load(tab, errorPageUrl('network', attempt?.url ?? url, attempt?.error || 'ERR_TIMED_OUT', tried));
    this.emit('change');
  }

  cancelTor(tab: Tab): void {
    this.giveUp(tab.id);
  }

  // ---------- Сессии ----------

  private async changed(): Promise<void> {
    this.settings.touch();
    this.emit('change');
    await this.apply();
  }

  private apply(): Promise<void> {
    this.applying = this.applying.then(() => this.applyNow()).catch((e) => console.error('Прокси:', e));
    return this.applying;
  }

  private async applyNow(): Promise<void> {
    const { servers } = this.data;
    const { always } = this;
    const port = this.tor.status === 'ready' ? this.tor.port : 0;
    const { custom } = servers;
    const door = custom && needsDoor(custom) ? JSON.stringify(custom) : 'нет';
    if (door !== this.doorFor) {
      this.doorFor = door;
      this.password = await this.secrets.get(PASSWORD);
      if (custom && needsDoor(custom)) this.doorPort = await this.door.listen(custom.host, custom.port);
      else this.door.close();
    }
    // Запасного прямого соединения нет намеренно: при отказе прокси сайт не откроется в обход него
    // незаметно. Выход, которого сейчас нет, ведёт в никуда.
    const through = (s: ProxyServer | null): Electron.ProxyConfig =>
      s ? { mode: 'fixed_servers', proxyRules: this.rulesOf(s), proxyBypassRules: BYPASS } : NOWHERE;
    await this.direct('custom', this.sessions.custom, through(servers.custom));
    await this.direct('warp', this.sessions.warp, through(servers.warp));
    // Имена сайтов по SOCKS5 узнаёт сам Tor. Локальные адреса тоже идут в него: иначе страница
    // могла бы обратиться к домашней сети в обход.
    const local = (p: number): Electron.ProxyConfig => (p ? { ...NOWHERE, proxyRules: `socks5://127.0.0.1:${p}` } : NOWHERE);
    await this.direct('tor', this.sessions.tor, local(port));
    // С VPN то же самое. Программа закрылась: порт становится нулём, и вкладка никуда не ходит.
    await this.direct('vpn', this.sessions.vpn, local(this.vpn.port));
    const main: Electron.ProxyConfig = always ? through(always) : { mode: 'system' };
    await this.direct('web', this.web, always ? main : await this.withBypass(main));
    // Служебные запросы не умеют отвечать на запрос пароля, при прокси с логином они идут напрямую.
    for (const s of this.services) await s.setProxy(always && (!always.user || needsDoor(always)) ? main : { mode: 'system' });
    for (const tab of this.tabs.list) this.setLeakPolicy(tab);
  }

  /** Сайты со встроенным обходом идут через Nova, остальные как обычно. */
  private async withBypass(plain: Electron.ProxyConfig): Promise<Electron.ProxyConfig> {
    const sites = this.data.bypass.on ? [...Object.keys(this.data.bypass.sites), ...this.learning.keys()].sort() : [];
    if (!sites.length) return this.bypass.close(), plain;
    // В Windows настроен свой прокси: без него сайты могут не открыться, поэтому не вмешиваемся.
    if ((await this.services[0]!.resolveProxy('https://example.com/')) !== 'DIRECT') return plain;
    await this.bypass.listen();
    const script = Buffer.from(bypassScript(sites, this.bypass.port)).toString('base64');
    return { mode: 'pac_script', pacScript: `data:application/x-ns-proxy-autoconfig;base64,${script}` };
  }

  /** Меняет путь только той сессии, у которой он другой: остальные вкладки ничего не заметят. */
  private async direct(name: Exit | 'web', from: Session, config: Electron.ProxyConfig): Promise<void> {
    const key = JSON.stringify(config);
    if (this.applied.get(name) === key) return;
    const before = this.applied.get(name);
    this.applied.set(name, key);
    if (name !== 'web') this.places.forget(name);
    await from.setProxy(config);
    // Обход добавился или исчез: остальных сайтов это не касается, их связь не рвём.
    if (name === 'web' && config.mode !== 'fixed_servers' && !before?.includes('fixed_servers')) return;
    // Открытые соединения иначе продолжили бы идти прежним путём.
    await from.closeAllConnections();
  }

  private rulesOf(s: ProxyServer): string {
    return needsDoor(s) ? `socks5://127.0.0.1:${this.doorPort}` : `${s.type === 'socks5' ? 'socks5' : 'http'}://${s.host}:${s.port}`;
  }

  /** Видеозвонки через прокси не должны раскрывать настоящий адрес. */
  private setLeakPolicy(tab: Tab): void {
    if (tab.wc.isDestroyed()) return;
    tab.wc.setWebRTCIPHandlingPolicy(this.uses(tab) ? 'disable_non_proxied_udp' : 'default_public_interface_only');
  }
}

const siteFrom = (input: string): string => {
  const host = hostOf(/^https?:/i.test(input) ? input : `http://${input}`);
  return !host || isLocalHost(host) ? '' : siteOf(host);
};

/** Порт, на котором никто не отвечает: страница не откроется, но и в обход не уйдёт. */
const NOWHERE: Electron.ProxyConfig = { mode: 'fixed_servers', proxyRules: 'socks5://127.0.0.1:9', proxyBypassRules: '<-loopback>' };

/** Адрес сайта во вкладке, в том числе не открывшийся. */
const targetOf = (tab: Tab): string => {
  const url = addressOf(tab);
  return isErrorPage(url) ? errorTarget(url) : url;
};

const BYPASS = '<local>;127.0.0.0/8;[::1];10.0.0.0/8;172.16.0.0/12;192.168.0.0/16;169.254.0.0/16;*.local;*.localhost';
/** SOCKS5 с логином Chromium не поддерживает, его открывает SocksDoor. */
const needsDoor = (s: ProxyServer): boolean => s.type === 'socks5' && s.user !== '';

function validate(s: ProxyServer): string | null {
  if (!/^[a-z0-9.-]+$/i.test(s.host) || s.host.length > 253) return 'Введите адрес сервера, например 192.168.1.10 или proxy.example.com';
  if (!Number.isInteger(s.port) || s.port < 1 || s.port > 65535) return 'Порт: число от 1 до 65535';
  if (Buffer.byteLength(s.user) > 255) return 'Слишком длинный логин';
  if (s.country && !/^[A-Z]{2}$/.test(s.country)) return 'Выберите страну из списка';
  return null;
}

/** fetch() не умеет вводить пароль прокси, поэтому здесь net.request. */
const request = (from: Session, url: string, user: string, password: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = net.request({ url, session: from, cache: 'no-store', credentials: 'omit' });
    const timer = setTimeout(() => {
      r.abort();
      reject(new Error('timeout'));
    }, TEST_MS);
    let asked = 0;
    r.on('login', (_info, callback) => (user && ++asked === 1 ? callback(user, password) : callback()));
    r.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    r.on('response', (res) => {
      const parts: Buffer[] = [];
      res.on('error', reject);
      res.on('data', (d) => parts.push(d));
      res.on('end', () => {
        clearTimeout(timer);
        if (res.statusCode === 200) resolve(Buffer.concat(parts).toString('utf8'));
        else reject(new Error(String(res.statusCode)));
      });
    });
    r.end();
  });

const listens = (host: string, port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ host, port, timeout: 5000 });
    const end = (ok: boolean) => () => {
      socket.destroy();
      resolve(ok);
    };
    socket.once('connect', end(true));
    socket.once('error', end(false));
    socket.once('timeout', end(false));
  });
