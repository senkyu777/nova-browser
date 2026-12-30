import { randomUUID } from 'node:crypto';
import { net, session, type Session } from 'electron';
import { setTimeout as sleep } from 'node:timers/promises';
import { hostOf } from './address';
import type { ProxyManager } from './proxy';
import { introduce } from './identity';
import type { SettingsStore } from './settings';

/** Список качеств: twitch.tv сам берёт его с этого адреса, у записей путь другой. */
const MASTER = /^https:\/\/usher\.ttvnw\.net\/(?:api(?:\/v2)?\/channel\/hls|vod(?:\/v2)?)\/([a-z0-9_]+)\.m3u8\?/i;
/** Общедоступный номер самого сайта twitch.tv, к человеку не относится. */
const CLIENT = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
/** Что можно повторить в чужом запросе. Подписи, номера сеанса и устройства сюда не входят. */
const SAFE = [
  'allow_source', 'allow_audio_only', 'fast_bread', 'cdm', 'platform', 'player_backend', 'player_version',
  'playlist_include_framerate', 'reassignments_supported', 'supported_codecs', 'transcode_mode', 'multigroup_video',
];
/** Дольше зритель не ждёт: стрим откроется в обычном качестве. */
const LIMIT_MS = 4000;
/** Сколько не трогаем прокси, который не ответил. */
const REST_MS = 60_000;
/** Сколько помним, что на канале другая страна ничего не даёт. */
const SAME_MS = 10 * 60_000;
/** Свой адрес, по которому плеер забирает готовый список: на data: Chromium запрос не переводит. */
export const TWITCH_SCHEME = 'nova-twitch';
const TYPE = 'application/vnd.apple.mpegurl';

interface Pass {
  value: string;
  signature: string;
}

const QUERY = {
  live: 'query($id: String!) { pass: streamPlaybackAccessToken(channelName: $id, params: {platform: "web", playerBackend: "mediaplayer", playerType: "site"}) { value signature } }',
  vod: 'query($id: ID!) { pass: videoPlaybackAccessToken(id: $id, params: {platform: "web", playerBackend: "mediaplayer", playerType: "site"}) { value signature } }',
};

/** Лучшее качество из списка: высота картинки, при равной высоте число кадров. */
export function bestOf(list: string): number {
  let best = 0;
  for (const line of list.split('\n')) {
    const height = /^#EXT-X-STREAM-INF:.*RESOLUTION=\d+x(\d+)/.exec(line)?.[1];
    if (height) best = Math.max(best, Number(height) * 1000 + Math.round(Number(/FRAME-RATE=([\d.]+)/.exec(line)?.[1] ?? 0)));
  }
  return best;
}

/** socks5://1.2.3.4:1080 -> правило для Chromium. null: адрес не разобрать. */
export function proxyRule(address: string): string | null {
  const found = /^(?:(https?|socks5h?):\/\/)?([a-z0-9.-]{1,253}):(\d{1,5})\/?$/i.exec(address.trim());
  if (!found || !Number(found[3]) || Number(found[3]) > 65535) return null;
  return `${found[1]?.toLowerCase().startsWith('socks') ? 'socks5' : (found[1]?.toLowerCase() ?? 'http')}://${found[2]!.toLowerCase()}:${Number(found[3])}`;
}

/**
 * Полное качество на Twitch там, где его урезали по стране. Через другую страну идут два
 * маленьких запроса: разрешение на просмотр и список качеств. Оба без аккаунта: ни cookie, ни
 * ключ входа туда не попадают. Само видео плеер загружает напрямую.
 */
export class TwitchQuality {
  private readonly far: Session = session.fromPartition('nova-twitch', { cache: false });
  private route = '';
  private restUntil = 0;
  private lastUse = 0;
  private readonly same = new Map<string, number>();
  /** Готовые списки ждут плеер: случайный номер -> текст. */
  private readonly lists = new Map<string, string>();

  constructor(
    private readonly settings: SettingsStore,
    private readonly proxy: ProxyManager,
    /** Прямые запросы самой Nova. */
    private readonly near: Session,
  ) {
    introduce(this.far);
    let before = JSON.stringify(settings.data.twitch);
    settings.on('change', () => {
      const now = JSON.stringify(settings.data.twitch);
      if (now === before) return;
      before = now;
      this.restUntil = 0;
      this.same.clear();
    });
  }

  private get on(): boolean {
    return this.settings.data.twitch.on;
  }

  wants(url: string): boolean {
    return this.on && MASTER.test(url) && Date.now() > this.restUntil;
  }

  /** Нужен ли ещё VPN, через который Nova спрашивает Twitch. */
  get active(): boolean {
    return this.on && Date.now() - this.lastUse < 5 * 60_000;
  }

  /** Человек открыл Twitch: подключаемся заранее, чтобы стрим не ждал. */
  prepare(url: string): void {
    if (!this.on || !/(^|\.)twitch\.tv$/.test(hostOf(url))) return;
    this.lastUse = Date.now();
    void this.connect(Date.now() + 30_000).catch(() => false);
  }

  /** Список качеств лучше того, что даёт своя страна. null: пусть плеер спросит сам. */
  async better(url: string): Promise<string | null> {
    const [, id = ''] = MASTER.exec(url) ?? [];
    this.lastUse = Date.now();
    if ((this.same.get(id) ?? 0) > Date.now()) return null;
    const until = Date.now() + LIMIT_MS;
    try {
      const [own, other] = await Promise.all([
        ask(this.near, url, until).catch(() => ''),
        this.foreign(id, url, until),
      ]);
      if (bestOf(other) > bestOf(own)) return this.offer(other);
      if (this.same.size > 500) this.same.clear();
      this.same.set(id, Date.now() + SAME_MS);
    } catch {
      this.restUntil = Date.now() + REST_MS;
    }
    return null;
  }

  /** Одноразовый адрес списка. Угадать его чужая страница не может. */
  private offer(list: string): string {
    const id = randomUUID();
    this.lists.set(id, list);
    setTimeout(() => this.lists.delete(id), 30_000).unref();
    return `${TWITCH_SCHEME}://${id}/list.m3u8`;
  }

  serve(to: Session): void {
    to.protocol.handle(TWITCH_SCHEME, (request) => {
      const id = hostOf(request.url);
      const list = this.lists.get(id);
      this.lists.delete(id);
      // Для остальных адреса будто нет: по нему нельзя узнать, что человек сидит в Nova.
      if (!list) return Response.error();
      return new Response(list, { headers: { 'Content-Type': TYPE, 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } });
    });
  }

  private async foreign(id: string, url: string, until: number): Promise<string> {
    if (!(await this.connect(until))) throw new Error('нет связи');
    const pass = await this.pass(id, url.includes('/vod/') ? 'vod' : 'live', until);
    // Закрытую запись или канал без аккаунта не посмотреть, прокси тут ни при чём.
    if (!pass) return '';
    const from = new URL(url);
    const params = new URLSearchParams();
    for (const key of SAFE) if (from.searchParams.has(key)) params.set(key, from.searchParams.get(key)!);
    params.set('p', String(Math.floor(Math.random() * 1e7)));
    params.set(from.pathname.startsWith('/vod/') ? 'nauth' : 'token', pass.value);
    params.set(from.pathname.startsWith('/vod/') ? 'nauthsig' : 'sig', pass.signature);
    return ask(this.far, `${from.origin}${from.pathname}?${params}`, until, this.login());
  }

  private async pass(id: string, kind: 'live' | 'vod', until: number): Promise<Pass | null> {
    const body = JSON.stringify({ query: QUERY[kind], variables: { id } });
    const answer = JSON.parse(await ask(this.far, 'https://gql.twitch.tv/gql', until, this.login(), body)) as { data?: { pass?: Pass | null } };
    return answer.data?.pass ?? null;
  }

  private login(): () => Promise<[string, string]> {
    return () => (this.settings.data.twitch.via === 'custom' ? this.proxy.customLogin() : Promise.resolve(['', '']));
  }

  /** Настраивает выход в другую страну и ждёт, пока он заработает. */
  private async connect(until: number): Promise<boolean> {
    const { via, address } = this.settings.data.twitch;
    let config: Electron.ProxyConfig | null = null;
    if (via === 'address') {
      const rule = proxyRule(address);
      // Прямого запасного пути нет: иначе запрос ушёл бы из своей страны и ничего не дал.
      config = rule ? { mode: 'fixed_servers', proxyRules: rule, proxyBypassRules: '<-loopback>' } : null;
    } else {
      if (!this.proxy.doorway(via)) await this.proxy.wake(via);
      while (!(config = this.proxy.doorway(via)) && Date.now() < until && this.proxy.waking(via)) await sleep(150);
    }
    if (!config) return false;
    const route = JSON.stringify(config);
    if (route !== this.route) {
      await this.far.setProxy(config);
      await this.far.closeAllConnections();
      this.route = route;
    }
    return true;
  }

  /** Кнопка «Проверить»: что Twitch разрешает из той страны. */
  async check(): Promise<{ ok: boolean; text: string }> {
    const { via, address } = this.settings.data.twitch;
    if (via === 'address' && !proxyRule(address)) return { ok: false, text: 'Сначала введите адрес прокси.' };
    this.lastUse = Date.now();
    const until = Date.now() + 25_000;
    if (!(await this.connect(until))) return { ok: false, text: 'Не удалось подключиться. Стримы будут открываться в обычном качестве.' };
    this.restUntil = 0;
    this.same.clear();
    try {
      const top = JSON.parse(
        await ask(this.near, 'https://gql.twitch.tv/gql', until, undefined, JSON.stringify({ query: '{streams(first:1){edges{node{broadcaster{login}}}}}' })),
      ) as { data?: { streams?: { edges?: { node?: { broadcaster?: { login?: string } } }[] } } };
      const channel = top.data?.streams?.edges?.[0]?.node?.broadcaster?.login ?? 'twitch';
      const start = Date.now();
      const pass = await this.pass(channel, 'live', until);
      const ms = Date.now() - start;
      if (!pass) return { ok: false, text: 'Прокси работает, но Twitch не дал разрешение на просмотр. Попробуйте позже.' };
      const why = (JSON.parse(pass.value) as { maximum_resolution_reasons?: Record<string, string[]> }).maximum_resolution_reasons ?? {};
      const region = (level: string): boolean => (why[level] ?? []).some((r) => r.includes('GEO'));
      if (region('FULL_HD')) return { ok: false, text: `Twitch ответил за ${ms} мс, но в той стране 1080p тоже ограничено. Выберите другую.` };
      const more = region('QUAD_HD')
        ? '1440p там закрыто по региону.'
        : why.QUAD_HD?.length
          ? '1440p регион разрешает, но Twitch показывает его только после входа, а ваш вход через прокси Nova не отправляет.'
          : '1440p доступно.';
      return { ok: true, text: `Работает, Twitch ответил за ${ms} мс. 1080p доступно. ${more}` };
    } catch {
      return { ok: false, text: 'Прокси не пропустил запрос к Twitch. Стримы будут открываться в обычном качестве.' };
    }
  }
}

/** Запрос без cookie. Тело есть только у запроса разрешения. */
const ask = (from: Session, url: string, until: number, login?: () => Promise<[string, string]>, body = ''): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = net.request({ url, session: from, method: body ? 'POST' : 'GET', cache: 'no-store', credentials: 'omit' });
    const timer = setTimeout(() => {
      r.abort();
      reject(new Error('долго'));
    }, Math.max(1, until - Date.now()));
    const fail = (e: Error): void => {
      clearTimeout(timer);
      reject(e);
    };
    if (body) {
      r.setHeader('Client-ID', CLIENT);
      r.setHeader('Content-Type', 'application/json');
    }
    let asked = 0;
    r.on('login', (_info, callback) => {
      if (!login || asked++) return callback();
      void login().then(([user, password]) => (user ? callback(user, password) : callback()));
    });
    r.on('error', fail);
    r.on('response', (res) => {
      const parts: Buffer[] = [];
      res.on('error', fail);
      res.on('data', (d) => parts.push(d));
      res.on('end', () => {
        clearTimeout(timer);
        if (res.statusCode === 200) resolve(Buffer.concat(parts).toString('utf8'));
        // 403 и 404 отвечает сам Twitch: канал закрыт или стрим закончился.
        else if (res.statusCode === 403 || res.statusCode === 404) resolve('');
        else reject(new Error(String(res.statusCode)));
      });
    });
    r.end(body || undefined);
  });
