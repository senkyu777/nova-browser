import { app, net, session, type Session } from 'electron';
import { EventEmitter } from 'node:events';
import { connect } from 'node:net';
import { getDomain } from 'tldts';
import { PROXY_MODES, type ProxyMode, type ProxyServer, type ProxyState } from '../shared/types';
import { hostOf, isLocalHost } from './address';
import type { SecretStore } from './secrets';
import type { SettingsStore } from './settings';
import type { Tab, TabManager } from './tabs';

const PASSWORD = 'proxy-password';
/** Страница Cloudflare, которая сообщает страну и работает ли WARP. */
const TRACE_URL = 'https://www.cloudflare.com/cdn-cgi/trace';
const TEST_MS = 12_000;
/** Сколько ждать первого ответа сайта, прежде чем попробовать прокси. */
const SILENCE_MS = 12_000;
/** Через неделю сайт снова пробуем открыть напрямую. */
const REMEMBER_MS = 7 * 24 * 60 * 60 * 1000;
const RELATED_LIMIT = 40;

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
]);

const clean = (error: string): string => error.replace(/^net::/, '');
export const isProxyError = (error: string): boolean => /^(net::)?ERR_(PROXY|SOCKS|TUNNEL)_/.test(error);

export const siteOf = (host: string): string => getDomain(host, { allowPrivateDomains: true }) ?? host;

/**
 * Прокси по доменам. PAC-скрипт отправляет через прокси только сайты из списка,
 * остальные вкладки работают напрямую. Список меняется вместе со скриптом.
 */
export class ProxyManager extends EventEmitter<{ change: [] }> {
  /** Сайты, которые сейчас пробуем через прокси впервые: домен -> исходная ошибка. */
  private readonly trying = new Map<string, string>();
  private readonly timers = new Map<number, NodeJS.Timeout>();
  private readonly authTries = new Map<string, number>();
  private readonly related = new Map<number, { site: string; since: number; reloaded: boolean }>();
  private applied = '';
  private applying: Promise<void> = Promise.resolve();

  constructor(
    private readonly web: Session,
    private readonly service: Session,
    private readonly settings: SettingsStore,
    private readonly secrets: SecretStore,
    private readonly tabs: TabManager,
  ) {
    super();
    const { sites } = this.data;
    for (const [site, s] of Object.entries(sites)) if (!s.manual && Date.now() - s.time > REMEMBER_MS) delete sites[site];
    void this.apply();

    tabs.on('attach', (tab) => {
      tab.wc.on('did-navigate', (_e, url) => this.onOpened(tab, url));
      this.setLeakPolicy(tab);
    });
    tabs.on('removed', (tab) => {
      this.unwatch(tab);
      this.related.delete(tab.id);
    });
    tabs.rescue = (tab, url, error) => this.rescue(tab, url, error);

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

  // ---------- Состояние ----------

  private routed(host: string): boolean {
    const { mode, server, sites } = this.data;
    if (!server || mode === 'off' || !host || isLocalHost(host)) return false;
    if (mode === 'always') return true;
    const site = siteOf(host);
    return Object.hasOwn(sites, site) || this.trying.has(site);
  }

  state(host: string): ProxyState {
    const { mode, server } = this.data;
    return {
      mode,
      name: server ? (server.kind === 'warp' ? 'Cloudflare WARP' : `${server.host}:${server.port}`) : '',
      via: this.routed(host),
      site: host && !isLocalHost(host) ? siteOf(host) : '',
    };
  }

  // ---------- Настройка ----------

  async setMode(mode: string): Promise<string | null> {
    if (!PROXY_MODES.includes(mode as ProxyMode)) return null;
    if (mode !== 'off' && !this.data.server) return 'Сначала настройте прокси или WARP';
    this.data.mode = mode as ProxyMode;
    this.trying.clear();
    await this.changed();
    return null;
  }

  /** Сохраняет сервер и сразу проверяет его настоящим запросом. */
  async setServer(server: ProxyServer, password: string | null): Promise<{ ok: boolean; text: string }> {
    const problem = validate(server);
    if (problem) return { ok: false, text: problem };
    if (password !== null) await this.secrets.set(PASSWORD, password);
    if (!server.user) await this.secrets.set(PASSWORD, '');
    this.data.server = server;
    await this.web.clearAuthCache();
    await this.changed();
    return this.test();
  }

  removeServer(): void {
    this.data.server = null;
    this.data.mode = 'off';
    void this.secrets.set(PASSWORD, '');
    void this.changed();
  }

  async setSite(input: string, on: boolean): Promise<string | null> {
    const host = hostOf(/^https?:/i.test(input) ? input : `http://${input}`);
    if (!host || isLocalHost(host)) return 'Введите адрес сайта, например example.com';
    const site = siteOf(host);
    this.trying.delete(site);
    if (on) this.data.sites[site] = { time: Date.now(), manual: true, related: [] };
    else delete this.data.sites[site];
    await this.changed();
    return null;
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
    await probe.setProxy({ mode: 'fixed_servers', proxyRules: `${scheme(server)}://${server.host}:${server.port}` });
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

  /** Сайт не открылся. true: пробуем ещё раз через прокси, страницу ошибки показывать не нужно. */
  private rescue(tab: Tab, url: string, error: string): boolean {
    this.unwatch(tab);
    const host = hostOf(url);
    const site = siteOf(host);
    if (this.trying.has(site)) {
      // Через прокси тоже не вышло: возвращаем прямое соединение.
      this.trying.delete(site);
      void this.changed();
      return false;
    }
    const { mode, server, sites } = this.data;
    if (mode !== 'auto' || !server || !/^https?:/.test(url) || isLocalHost(host)) return false;
    if (Object.hasOwn(sites, site)) {
      // Прокси выключен или умер: в следующий раз снова начнём с прямого соединения.
      if (isProxyError(error) && !sites[site]!.manual) {
        delete sites[site];
        void this.changed();
      }
      return false;
    }
    if (!UNREACHABLE.has(clean(error))) return false;
    this.trying.set(site, clean(error));
    void this.changed().then(() => {
      if (!tab.wc.isDestroyed()) this.tabs.load(tab, url);
    });
    return true;
  }

  private onOpened(tab: Tab, url: string): void {
    this.unwatch(tab);
    this.setLeakPolicy(tab);
    const site = siteOf(hostOf(url));
    if (!/^https?:/.test(url)) return;
    if (this.trying.delete(site)) {
      this.data.sites[site] = { time: Date.now(), manual: false, related: [] };
      void this.changed();
    }
    if (this.data.mode === 'auto' && Object.hasOwn(this.data.sites, site)) {
      const previous = this.related.get(tab.id);
      this.related.set(tab.id, { site, since: Date.now(), reloaded: previous?.site === site && previous.reloaded });
    } else this.related.delete(tab.id);
  }

  /** Вызывается фильтром запросов: сайт молчит слишком долго, значит, его, скорее всего, не пускают. */
  watch(tab: Tab, url: string, method: string): void {
    this.unwatch(tab);
    if (method !== 'GET' || this.data.mode !== 'auto' || !this.data.server || this.routed(hostOf(url))) return;
    this.timers.set(
      tab.id,
      setTimeout(() => {
        this.timers.delete(tab.id);
        if (tab.wc.isDestroyed()) return;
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

  /**
   * Часть сайта (картинки, стили) может лежать на другом закрытом домене.
   * Добавляем его к сайту и один раз обновляем страницу.
   */
  resourceFailed(tab: Tab, url: string, error: string): void {
    const page = this.related.get(tab.id);
    if (!page || !UNREACHABLE.has(clean(error)) || Date.now() - page.since > 30_000) return;
    const host = hostOf(url);
    const entry = this.data.sites[page.site];
    const site = siteOf(host);
    if (!entry || isLocalHost(host) || this.listed().has(site) || entry.related.length >= RELATED_LIMIT) return;
    entry.related.push(site);
    void this.changed();
    if (page.reloaded) return;
    page.reloaded = true;
    setTimeout(() => {
      if (!tab.wc.isDestroyed() && this.related.get(tab.id) === page) this.tabs.reload(tab);
    }, 1200);
  }

  // ---------- PAC ----------

  private listed(): Set<string> {
    const { sites } = this.data;
    return new Set([...Object.keys(sites), ...Object.values(sites).flatMap((s) => s.related), ...this.trying.keys()]);
  }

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
    const all = mode === 'always';
    const sites = mode === 'auto' ? [...this.listed()].sort() : [];
    const on = server !== null && (all || sites.length > 0);
    const key = on ? JSON.stringify([server, all, sites]) : '';
    if (key === this.applied) return;
    this.applied = key;
    let config: Electron.ProxyConfig = { mode: 'system' };
    if (on) {
      // Остальные сайты идут так же, как шли бы без Nova: напрямую или через прокси Windows.
      const direct = session.fromPartition('nova-direct');
      const system = await direct.resolveProxy('https://example.com/').catch(() => 'DIRECT');
      const script = pacScript(server, all, sites, system);
      config = { mode: 'pac_script', pacScript: `data:application/x-ns-proxy-autoconfig;base64,${Buffer.from(script).toString('base64')}` };
    }
    await this.web.setProxy(config);
    // Служебные запросы не умеют отвечать на запрос пароля, при прокси с логином они идут напрямую.
    await this.service.setProxy(server?.user ? { mode: 'system' } : config);
    for (const tab of this.tabs.list) this.setLeakPolicy(tab);
  }

  /** При прокси для всего видеозвонки не должны раскрывать настоящий адрес. */
  private setLeakPolicy(tab: Tab): void {
    if (tab.wc.isDestroyed()) return;
    const hide = this.routed(hostOf(tab.wc.getURL()));
    tab.wc.setWebRTCIPHandlingPolicy(hide ? 'disable_non_proxied_udp' : 'default_public_interface_only');
  }
}

const scheme = (s: ProxyServer): string => (s.type === 'socks5' ? 'socks5' : 'http');

function validate(s: ProxyServer): string | null {
  if (!/^[a-z0-9.-]+$/i.test(s.host) || s.host.length > 253) return 'Введите адрес сервера, например 192.168.1.10 или proxy.example.com';
  if (!Number.isInteger(s.port) || s.port < 1 || s.port > 65535) return 'Порт: число от 1 до 65535';
  if (s.type === 'socks5' && s.user) return 'Chromium не поддерживает SOCKS5 с логином. Используйте HTTP-прокси или SOCKS5 без пароля';
  return null;
}

export function pacScript(server: ProxyServer, all: boolean, sites: string[], system: string): string {
  const via = `${server.type === 'socks5' ? 'SOCKS5' : 'PROXY'} ${server.host}:${server.port}`;
  // Запасного «DIRECT» нет намеренно: при отказе прокси сайт не откроется в обход него незаметно.
  return `var sites = ${JSON.stringify(Object.fromEntries(sites.map((s) => [s, 1])))};
function FindProxyForURL(url, host) {
  host = host.toLowerCase();
  if (isPlainHostName(host) || /^(127\\.|10\\.|192\\.168\\.|169\\.254\\.|172\\.(1[6-9]|2\\d|3[01])\\.)/.test(host) || /(\\.local|\\.localhost)$/.test(host) || host.indexOf(':') >= 0) return 'DIRECT';
  if (${all}) return ${JSON.stringify(via)};
  for (var name = host; name; name = name.indexOf('.') < 0 ? '' : name.slice(name.indexOf('.') + 1)) {
    if (sites.hasOwnProperty(name)) return ${JSON.stringify(via)};
  }
  return ${JSON.stringify(system)};
}`;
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
