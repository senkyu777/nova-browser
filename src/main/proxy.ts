import { app, net, session, type Session } from 'electron';
import { EventEmitter } from 'node:events';
import { connect } from 'node:net';
import { getDomain } from 'tldts';
import { countryName } from '../shared/labels';
import { EXITS, PROXY_MODES, type Exit, type ExitPlace, type ProxyMode, type ProxyServer, type ProxyState } from '../shared/types';
import { errorPageUrl, errorTarget, hostOf, isErrorPage, isLocalHost, isSignIn, isTorPage } from './address';
import { ExitPlaces, readTrace, TRACE_URL } from './exit-place';
import type { SecretStore } from './secrets';
import type { LostRequests } from './security/broken-loads';
import type { SettingsStore } from './settings';
import { SocksDoor } from './socks-door';
import { addressOf, type Failure, type Tab, type TabManager } from './tabs';
import { Tor } from './tor';

const PASSWORD = 'proxy-password';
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
export class ProxyManager extends EventEmitter<{ change: []; refused: [Exit, number]; retry: [number, number] }> {
  readonly tor = new Tor();
  readonly places = new ExitPlaces(async (from, url) => request(from, url, this.data.servers.custom?.user ?? '', await this.secrets.get(PASSWORD)));
  /** Вход на свой SOCKS5 с паролем. */
  private password = '';
  private readonly door = new SocksDoor(() => [this.data.servers.custom?.user ?? '', this.password]);
  private doorPort = 0;
  private lostTimer: NodeJS.Timeout | null = null;
  private readonly trying = new Map<number, Attempt>();
  /** Вкладки, которые ждут подключения к Tor: вкладка -> адрес. */
  private readonly waiting = new Map<number, string>();
  private readonly timers = new Map<number, NodeJS.Timeout>();
  private readonly authTries = new Map<string, number>();
  private applied = '';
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
    void this.apply();
    this.places.on('change', () => this.emit('change'));
    lost.notice = () => this.noticeLost();

    tabs.on('attach', (tab) => {
      const { wc } = tab;
      wc.on('did-navigate', (_e, url, code) => {
        if (tab.wc === wc) this.onOpened(tab, url, code);
      });
      this.setLeakPolicy(tab);
      const { id } = wc;
      wc.once('destroyed', () => this.lost.forget(id));
    });
    tabs.on('removed', (tab) => {
      this.unwatch(tab);
      this.trying.delete(tab.id);
      this.waiting.delete(tab.id);
    });
    tabs.rescue = (tab, url, error) => this.rescue(tab, url, error);
    tabs.routes = (tab, url, from) => this.routes(tab, url, from);
    tabs.gate = (tab, exit, url) => this.gate(tab, exit, url);
    this.tor.on('ready', () => void this.torReady());
    this.tor.on('failed', () => this.torFailed());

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
    return EXITS.filter((e) => (e === 'tor' ? tor.on && this.tor.installed : servers[e] !== null));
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
    // В режиме «Всегда» через прокси идёт сама обычная сессия, переносить некуда.
    if (this.always) return tab.route === 'tor' && exits.includes('tor') ? 'tor' : '';
    if (tab.route === 'on') return attempt?.exit ?? exits[0] ?? '';
    if (tab.route !== 'auto') return exits.includes(tab.route) ? tab.route : '';
    if (mode !== 'auto') return '';
    const site = siteOf(host);
    if (never.includes(site)) return '';
    if (attempt?.sites.has(site)) return attempt.exit;
    const saved = Object.hasOwn(sites, site) ? sites[site]! : null;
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

  state(tab: Tab, host: string): ProxyState {
    const { mode, sites, never } = this.data;
    const site = host && !isLocalHost(host) ? siteOf(host) : '';
    return {
      mode,
      exits: this.exits,
      exit: this.uses(tab),
      waiting: this.waiting.has(tab.id) ? this.tor.percent : -1,
      site,
      route: tab.route,
      listed: Object.hasOwn(sites, site),
      never: never.includes(site),
      place: this.placeOf(tab),
      looking: this.uses(tab) !== '' && this.places.busy(this.uses(tab) as Exit),
      wanted: this.uses(tab) === 'custom' ? (this.data.servers.custom?.country ?? '') : '',
      broken: tab.wc.isDestroyed() ? { count: 0, hosts: [] } : this.lost.of(tab.wc.id),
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
    this.applied = '';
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

  async setTor(patch: { on?: boolean; bridges?: boolean }): Promise<void> {
    const { tor } = this.data;
    if (typeof patch.bridges === 'boolean' && patch.bridges !== tor.bridges) {
      tor.bridges = patch.bridges;
      this.tor.stop();
    }
    if (typeof patch.on === 'boolean') tor.on = patch.on;
    if (tor.on) return this.changed();
    this.tor.stop();
    for (const id of [...this.waiting.keys()]) this.giveUp(id);
    await this.dropped('tor');
  }

  /** Решение человека для одной вкладки. auto: снова выбирает Nova. */
  setTab(tab: Tab, route: Tab['route']): string | null {
    if (route !== 'auto' && route !== 'off' && !this.exits.length) return 'Сначала включите Tor или настройте прокси';
    tab.route = route;
    this.trying.delete(tab.id);
    this.refresh(tab);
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
    const reason = clean(error);
    // Tor закрылся или ещё не запускался.
    if (tab.exit === 'tor' && isProxyError(error) && this.gate(tab, 'tor', url)) return true;
    const known = this.trying.get(tab.id);
    if (!tab.exit) {
      if (!this.mayRescue(tab, url) || !UNREACHABLE.has(reason) || !this.exits.length) return null;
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
    if (method !== 'GET' || (!tab.exit && (!this.exits.length || !this.mayRescue(tab, url)))) return;
    if (/^https?:/.test(url) && isLocalHost(hostOf(url))) return;
    const { wc } = tab;
    this.timers.set(
      tab.id,
      setTimeout(() => {
        this.timers.delete(tab.id);
        if (tab.wc !== wc || wc.isDestroyed()) return;
        wc.stop();
        this.tabs.failed(tab, url, 'ERR_TIMED_OUT');
      }, tab.exit === 'tor' ? TOR_SILENCE_MS : tab.exit ? EXIT_SILENCE_MS : SILENCE_MS),
    );
  }

  /** Сайт ответил или вкладка закрылась. */
  unwatch(tab: Tab): void {
    clearTimeout(this.timers.get(tab.id));
    this.timers.delete(tab.id);
  }

  // ---------- Tor ----------

  /** Tor ещё не готов: вкладка показывает страницу ожидания, а адрес откроется потом. */
  private gate(tab: Tab, exit: Exit | '', url: string): boolean {
    if (exit !== 'tor') {
      if (exit) this.waiting.delete(tab.id);
      return false;
    }
    if (this.tor.status === 'ready') return false;
    const again = this.waiting.get(tab.id) === url && isTorPage(tab.wc.getURL());
    this.waiting.set(tab.id, url);
    if (!again) this.tabs.transfer(tab, '', errorPageUrl('tor', url, this.trying.get(tab.id)?.error));
    // Первый раз Tor запускается только после согласия на странице ожидания.
    if (this.data.tor.accepted) this.tor.start(this.data.tor.bridges);
    this.emit('change');
    return true;
  }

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
    this.tor.start(this.data.tor.bridges);
    await this.changed();
  }

  private async torReady(): Promise<void> {
    if (this.tor.bridged && !this.data.tor.bridges) {
      this.data.tor.bridges = true;
      this.settings.touch();
    }
    await this.apply();
    for (const [id, url] of [...this.waiting]) {
      const tab = this.waits(id);
      this.waiting.delete(id);
      if (tab) this.tabs.transfer(tab, 'tor', url);
    }
    this.emit('change');
  }

  private torFailed(): void {
    for (const id of [...this.waiting.keys()]) this.giveUp(id, true);
  }

  /** Вкладка, которая всё ещё показывает страницу ожидания. */
  private waits(id: number): Tab | undefined {
    const tab = this.tabs.list.find((t) => t.id === id);
    return tab && !tab.wc.isDestroyed() && (isTorPage(tab.wc.getURL()) || isTorPage(tab.moving)) ? tab : undefined;
  }

  /** Ждать Tor больше незачем: показываем, почему сайт не открылся сразу. */
  private giveUp(id: number, broken = false): void {
    const url = this.waiting.get(id);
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
    const key = JSON.stringify([servers, always, port]);
    if (key === this.applied) return;
    this.applied = key;
    this.places.forget(...EXITS);
    this.password = await this.secrets.get(PASSWORD);
    const { custom } = servers;
    if (custom && needsDoor(custom)) this.doorPort = await this.door.listen(custom.host, custom.port);
    else this.door.close();
    // Запасного прямого соединения нет намеренно: при отказе прокси сайт не откроется в обход него
    // незаметно. Выход, которого сейчас нет, ведёт в никуда.
    const through = (s: ProxyServer | null): Electron.ProxyConfig =>
      s ? { mode: 'fixed_servers', proxyRules: this.rulesOf(s), proxyBypassRules: BYPASS } : NOWHERE;
    await this.sessions.custom.setProxy(through(servers.custom));
    await this.sessions.warp.setProxy(through(servers.warp));
    // Имена сайтов по SOCKS5 узнаёт сам Tor. Локальные адреса тоже идут в него: иначе страница
    // могла бы обратиться к домашней сети в обход.
    await this.sessions.tor.setProxy(port ? { ...NOWHERE, proxyRules: `socks5://127.0.0.1:${port}` } : NOWHERE);
    const main: Electron.ProxyConfig = always ? through(always) : { mode: 'system' };
    await this.web.setProxy(main);
    // Служебные запросы не умеют отвечать на запрос пароля, при прокси с логином они идут напрямую.
    for (const s of this.services) await s.setProxy(always && (!always.user || needsDoor(always)) ? main : { mode: 'system' });
    // Открытые соединения иначе продолжили бы идти прежним путём.
    await Promise.all([this.web, ...Object.values(this.sessions)].map((s) => s.closeAllConnections()));
    for (const tab of this.tabs.list) this.setLeakPolicy(tab);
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
