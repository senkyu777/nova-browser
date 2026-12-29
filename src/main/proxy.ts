import { app, net, session, type Session } from 'electron';
import { EventEmitter } from 'node:events';
import { connect } from 'node:net';
import { getDomain } from 'tldts';
import { PROXY_MODES, type ProxyMode, type ProxyServer, type ProxyState } from '../shared/types';
import { errorTarget, hostOf, isErrorPage, isLocalHost } from './address';
import type { SecretStore } from './secrets';
import type { SettingsStore } from './settings';
import { addressOf, type Tab, type TabManager } from './tabs';

const PASSWORD = 'proxy-password';
/** Страница Cloudflare, которая сообщает страну и работает ли WARP. */
const TRACE_URL = 'https://www.cloudflare.com/cdn-cgi/trace';
const TEST_MS = 12_000;
/** Сколько ждать первого ответа сайта, прежде чем попробовать прокси. */
const SILENCE_MS = 12_000;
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
export type RouteTab = Pick<Tab, 'id' | 'proxied' | 'route'>;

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

/**
 * Прокси для отдельных вкладок. Вкладка, которой он нужен, переносится в
 * отдельную сессию, где через прокси идёт всё: сама страница, картинки, видео и
 * запросы скриптов. Остальные вкладки остаются в обычной сессии и о прокси не знают.
 */
export class ProxyManager extends EventEmitter<{ change: [] }> {
  /** Вкладки, которые впервые пробуют сайт через прокси: вкладка -> сайт и исходная ошибка. */
  private readonly trying = new Map<number, { site: string; error: string }>();
  private readonly timers = new Map<number, NodeJS.Timeout>();
  private readonly authTries = new Map<string, number>();
  private applied = '';
  private applying: Promise<void> = Promise.resolve();

  constructor(
    private readonly web: Session,
    /** Сессия вкладок с прокси. Cookie и данные сайтов в ней свои. */
    private readonly via: Session,
    /** Запросы самой Nova: фильтры, аккаунт, обновления. */
    private readonly services: Session[],
    private readonly settings: SettingsStore,
    private readonly secrets: SecretStore,
    private readonly tabs: TabManager,
  ) {
    super();
    const { sites } = this.data;
    for (const [site, s] of Object.entries(sites)) if (!s.manual && Date.now() - s.time > REMEMBER_MS) delete sites[site];
    void this.apply();

    tabs.on('attach', (tab) => {
      const { wc } = tab;
      wc.on('did-navigate', (_e, url, code) => {
        if (tab.wc === wc) this.onOpened(tab, url, code);
      });
      this.setLeakPolicy(tab);
    });
    tabs.on('removed', (tab) => {
      this.unwatch(tab);
      this.trying.delete(tab.id);
    });
    tabs.rescue = (tab, url, error) => this.rescue(tab, url, error);
    tabs.routes = (tab, url, from) => this.routes(tab, url, from);

    app.on('login', (event, _wc, details, auth, callback) => {
      const server = this.data.server;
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

  // ---------- Выбор пути ----------

  /**
   * Через прокси ли открывать адрес в этой вкладке. from: страница, с которой
   * перешли, пустая строка, если адрес ввёл или выбрал сам человек.
   */
  private routes(tab: RouteTab, url: string, from: string): boolean {
    const { mode, server, sites } = this.data;
    const host = hostOf(url);
    // В режиме «Всегда» через прокси идёт сама обычная сессия, переносить некуда.
    if (!server || mode === 'always' || !/^https?:/.test(url) || isLocalHost(host)) return false;
    if (tab.route !== 'auto') return tab.route === 'on';
    if (mode !== 'auto') return false;
    const site = siteOf(host);
    if (Object.hasOwn(sites, site) || this.trying.get(tab.id)?.site === site) return true;
    if (!tab.proxied || !from) return false;
    // Вход через другой сайт не рвём: иначе его cookie остались бы в другой сессии.
    const here = siteOf(hostOf(from));
    return here === site || returnsTo(url, here);
  }

  /** Идёт ли страница через прокси сейчас. */
  uses(tab: Tab, url = tab.wc.getURL()): boolean {
    if (tab.proxied) return true;
    const { mode, server } = this.data;
    return mode === 'always' && server !== null && /^https?:/.test(url) && !isLocalHost(hostOf(url));
  }

  state(tab: Tab, host: string): ProxyState {
    const { mode, server, sites } = this.data;
    const site = host && !isLocalHost(host) ? siteOf(host) : '';
    return {
      mode,
      name: server ? (server.kind === 'warp' ? 'Cloudflare WARP' : `${server.host}:${server.port}`) : '',
      via: this.uses(tab),
      site,
      route: tab.route,
      listed: Object.hasOwn(sites, site),
    };
  }

  // ---------- Настройка ----------

  async setMode(mode: string): Promise<string | null> {
    if (!PROXY_MODES.includes(mode as ProxyMode)) return null;
    if (mode !== 'off' && !this.data.server) return 'Сначала настройте прокси или WARP';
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
    if (password !== null) await this.secrets.set(PASSWORD, password);
    if (!server.user) await this.secrets.set(PASSWORD, '');
    this.data.server = server;
    await Promise.all([this.web.clearAuthCache(), this.via.clearAuthCache()]);
    await this.changed();
    return this.test();
  }

  async removeServer(): Promise<void> {
    this.data.server = null;
    this.data.mode = 'off';
    this.trying.clear();
    for (const tab of this.tabs.list) tab.route = 'auto';
    await this.secrets.set(PASSWORD, '');
    await this.changed();
    this.realign();
  }

  /** Решение человека для одной вкладки. auto: снова выбирает Nova. */
  setTab(tab: Tab, route: Tab['route']): string | null {
    if (!this.data.server) return 'Сначала настройте прокси или WARP';
    tab.route = route;
    this.trying.delete(tab.id);
    this.refresh(tab);
    this.emit('change');
    return null;
  }

  async setSite(input: string, on: boolean): Promise<string | null> {
    const host = hostOf(/^https?:/i.test(input) ? input : `http://${input}`);
    if (!host || isLocalHost(host)) return 'Введите адрес сайта, например example.com';
    const site = siteOf(host);
    if (on) this.data.sites[site] = { time: Date.now(), manual: true };
    else delete this.data.sites[site];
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
    const wrong = this.routes(tab, url, '') !== tab.proxied;
    if (wrong || (isErrorPage(tab.wc.getURL()) && tab.route === 'on')) this.tabs.load(tab, url);
  }

  async test(): Promise<{ ok: boolean; text: string }> {
    const { server } = this.data;
    if (!server) return { ok: false, text: 'Прокси не настроен' };
    if (!(await listens(server.host, server.port))) {
      return {
        ok: false,
        text:
          server.kind === 'warp'
            ? `На порту ${server.port} никто не отвечает. Включите в WARP режим локального прокси и подключитесь`
            : `Сервер ${server.host}:${server.port} не отвечает`,
      };
    }
    const probe = session.fromPartition('nova-proxy-test');
    await probe.setProxy({ mode: 'fixed_servers', proxyRules: rulesOf(server) });
    // Иначе Chromium подставит пароль от прошлой проверки.
    await probe.clearAuthCache();
    await probe.closeAllConnections();
    try {
      const body = await request(probe, TRACE_URL, server.user, await this.secrets.get(PASSWORD));
      const trace = Object.fromEntries(body.split('\n').map((l) => l.split('=') as [string, string]));
      const where = trace.loc ? `, страна выхода ${trace.loc}` : '';
      if (server.kind === 'warp' && trace.warp !== 'on' && trace.warp !== 'plus') {
        return { ok: false, text: 'Прокси отвечает, но WARP не подключён' };
      }
      return { ok: true, text: `Работает${where}` };
    } catch {
      return { ok: false, text: server.user ? 'Прокси не пропустил запрос. Проверьте тип, логин и пароль' : 'Прокси не пропустил запрос. Проверьте его тип и порт' };
    }
  }

  // ---------- Автоматическое переключение ----------

  /**
   * Сайт не открылся. true: вкладка уже пробует ещё раз через прокси. Строка:
   * показать эту ошибку вместо полученной.
   */
  private rescue(tab: Tab, url: string, error: string): boolean | string {
    this.unwatch(tab);
    const site = siteOf(hostOf(url));
    const { mode, server, sites } = this.data;
    if (tab.proxied) {
      const first = this.trying.get(tab.id);
      this.trying.delete(tab.id);
      // Прокси выключен или умер: в следующий раз снова начнём с прямого соединения.
      if (isProxyError(error) && sites[site] && !sites[site].manual) {
        delete sites[site];
        void this.changed();
      }
      // Не помог и прокси. Если он сам живой, честнее показать, почему сайт не открылся сразу.
      return first?.site === site && clean(error) !== 'ERR_PROXY_CONNECTION_FAILED' ? first.error : false;
    }
    if (mode !== 'auto' || !server || tab.route === 'off' || !/^https?:/.test(url) || isLocalHost(hostOf(url))) return false;
    if (!UNREACHABLE.has(clean(error))) return false;
    this.trying.set(tab.id, { site, error: clean(error) });
    this.tabs.transfer(tab, true, url);
    return true;
  }

  private onOpened(tab: Tab, url: string, code: number): void {
    this.unwatch(tab);
    this.setLeakPolicy(tab);
    if (!/^https?:/.test(url)) return;
    // «Недоступно по требованию закона»: сайт сам говорит, что закрыт для этой страны.
    if (code === 451 && !tab.proxied) return void this.rescue(tab, url, BLOCKED_BY_LAW);
    const site = siteOf(hostOf(url));
    const first = this.trying.get(tab.id);
    this.trying.delete(tab.id);
    // Ошибку «сайт не отвечает» мог нарисовать сам прокси: такой сайт не запоминаем.
    if (!tab.proxied || first?.site !== site || (code >= 502 && code <= 504)) return;
    this.data.sites[site] = { time: Date.now(), manual: false };
    void this.changed();
  }

  /** Вызывается фильтром запросов: сайт молчит слишком долго, значит, его, скорее всего, не пускают. */
  watch(tab: Tab, url: string, method: string): void {
    this.unwatch(tab);
    if (method !== 'GET' || tab.proxied || tab.route === 'off' || this.data.mode !== 'auto' || !this.data.server || isLocalHost(hostOf(url))) return;
    this.timers.set(
      tab.id,
      setTimeout(() => {
        this.timers.delete(tab.id);
        if (tab.wc.isDestroyed() || tab.proxied) return;
        tab.wc.stop();
        this.rescue(tab, url, 'ERR_TIMED_OUT');
      }, SILENCE_MS),
    );
  }

  /** Сайт ответил или вкладка закрылась. */
  unwatch(tab: Tab): void {
    clearTimeout(this.timers.get(tab.id));
    this.timers.delete(tab.id);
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
    const { mode, server } = this.data;
    const all = mode === 'always' && server !== null;
    const key = JSON.stringify([server, all]);
    if (key === this.applied) return;
    this.applied = key;
    // Запасного прямого соединения нет намеренно: при отказе прокси сайт не откроется в обход него незаметно.
    const through: Electron.ProxyConfig = server
      ? { mode: 'fixed_servers', proxyRules: rulesOf(server), proxyBypassRules: BYPASS }
      : { mode: 'system' };
    await this.via.setProxy(through);
    await this.web.setProxy(all ? through : { mode: 'system' });
    // Служебные запросы не умеют отвечать на запрос пароля, при прокси с логином они идут напрямую.
    for (const s of this.services) await s.setProxy(all && !server.user ? through : { mode: 'system' });
    // Открытые соединения иначе продолжили бы идти прежним путём.
    await Promise.all([this.via.closeAllConnections(), this.web.closeAllConnections()]);
    for (const tab of this.tabs.list) this.setLeakPolicy(tab);
  }

  /** Видеозвонки через прокси не должны раскрывать настоящий адрес. */
  private setLeakPolicy(tab: Tab): void {
    if (tab.wc.isDestroyed()) return;
    tab.wc.setWebRTCIPHandlingPolicy(this.uses(tab) ? 'disable_non_proxied_udp' : 'default_public_interface_only');
  }
}

/** Адрес сайта во вкладке, в том числе не открывшийся. */
const targetOf = (tab: Tab): string => {
  const url = addressOf(tab);
  return isErrorPage(url) ? errorTarget(url) : url;
};

const BYPASS = '<local>;127.0.0.0/8;[::1];10.0.0.0/8;172.16.0.0/12;192.168.0.0/16;169.254.0.0/16;*.local;*.localhost';
const rulesOf = (s: ProxyServer): string => `${scheme(s)}://${s.host}:${s.port}`;const scheme = (s: ProxyServer): string => (s.type === 'socks5' ? 'socks5' : 'http');

function validate(s: ProxyServer): string | null {
  if (!/^[a-z0-9.-]+$/i.test(s.host) || s.host.length > 253) return 'Введите адрес сервера, например 192.168.1.10 или proxy.example.com';
  if (!Number.isInteger(s.port) || s.port < 1 || s.port > 65535) return 'Порт: число от 1 до 65535';
  if (s.type === 'socks5' && s.user) return 'Chromium не поддерживает SOCKS5 с логином. Используйте HTTP-прокси или SOCKS5 без пароля';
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
