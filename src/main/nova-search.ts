import { app, dialog, shell, type BaseWindow, type Session } from 'electron';
import { randomBytes } from 'node:crypto';
import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import type { FoundItem, SearchKind, SearchReply } from '../shared/types';
import { hostOf, isLocalHost, spareEngine } from './address';
import type { SettingsStore } from './settings';

const TIMEOUT_MS = 15_000;
const HINTS_MS = 1500;
/** После отказа подсказки не дёргают сервер на каждую букву. */
const REST_MS = 30_000;
const IMAGE_LIMIT = 8 * 1024 * 1024;
const KEEP_IMAGES = 3000;
/** Разделы SearXNG. */
const CATEGORIES: Record<SearchKind, string> = { all: 'general', images: 'images', videos: 'videos', news: 'news' };

const text = (v: unknown, limit = 600): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, limit) : '');
const web = (v: unknown): string => (typeof v === 'string' && /^https?:\/\//i.test(v) && URL.canParse(v) ? v : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const record = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {});

/** Длительность приходит секундами или готовой строкой. */
function duration(v: unknown): string {
  if (typeof v !== 'number') return text(v, 12);
  const s = Math.round(v);
  const two = (n: number): string => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

/** Проверяет адрес сервера. Без HTTPS запросы можно слать только на свой компьютер или в свою сеть. */
export function checkSearchServer(input: string): { url: string } | string {
  const raw = input.trim();
  const full = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  if (!raw || !URL.canParse(full)) return 'Введите адрес сервера, например http://127.0.0.1:8888';
  const u = new URL(full);
  if (u.protocol !== 'https:' && !isLocalHost(u.hostname)) return 'Сервер в интернете должен работать по HTTPS, иначе запросы увидят посторонние';
  return { url: `${u.origin}${u.pathname.replace(/\/+$/, '')}` };
}

/**
 * Nova Search: спрашивает ваш сервер SearXNG и отдаёт странице результатов
 * готовый список. Запросы идут отдельно от сайтов, без cookie.
 */
export class NovaSearch {
  private restUntil = 0;
  private asked = 0;

  /** Картинки, которые может показать страница результатов: номер -> адрес. */
  private readonly images = new Map<string, string>();

  constructor(
    private readonly service: Session,
    private readonly settings: SettingsStore,
  ) {}

  private async ask(server: string, q: string, kind: SearchKind, page: number): Promise<Record<string, unknown> | string> {
    let res: Response;
    try {
      res = await this.service.fetch(`${server}/search`, {
        // POST: запрос не попадает в журнал адресов сервера.
        method: 'POST',
        body: new URLSearchParams({ q, format: 'json', categories: CATEGORIES[kind], pageno: String(page) }).toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      return e instanceof DOMException && e.name === 'TimeoutError' ? 'Сервер слишком долго не отвечает.' : 'Сервер не отвечает. Проверьте, что Docker и контейнер SearXNG запущены.';
    }
    if (res.status === 403) return 'Сервер не отдаёт результаты в формате JSON. Включите его в settings.yml, в разделе search, formats.';
    if (res.status === 429) return 'Сервер ограничил число запросов. Подождите немного.';
    if (!res.ok) return `Сервер ответил ошибкой ${res.status}.`;
    try {
      const data = record(JSON.parse(await res.text()));
      return Array.isArray(data.results) ? data : 'По этому адресу отвечает не SearXNG.';
    } catch {
      return 'По этому адресу отвечает не SearXNG.';
    }
  }

  /** Подсказки во время набора. Ошибки молчат: без подсказок можно искать дальше. */
  async hints(q: string): Promise<string[]> {
    if (Date.now() < this.restUntil) return [];
    const mine = ++this.asked;
    // Быстрый набор не превращается в запрос на каждую букву.
    await new Promise((r) => setTimeout(r, 90));
    if (mine !== this.asked) return [];
    try {
      const res = await this.service.fetch(`${this.settings.data.novaSearch}/autocompleter`, {
        method: 'POST',
        body: new URLSearchParams({ q }).toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(HINTS_MS),
      });
      if (!res.ok) return [];
      const data = list(JSON.parse(await res.text()));
      // Обычно ["запрос", ["подсказка", …]], а для страницы самой SearXNG сразу список.
      return list(Array.isArray(data[1]) ? data[1] : data).map((s) => text(s, 100)).filter(Boolean).slice(0, 10);
    } catch {
      this.restUntil = Date.now() + REST_MS;
      return [];
    }
  }

  async search(q: string, kind: SearchKind, page: number): Promise<SearchReply> {
    const spare = spareEngine(this.settings.data).name;
    const empty: SearchReply = { problem: '', spare, items: [], total: 0, answers: [], corrections: [], suggestions: [], card: null, silent: [] };
    const data = await this.ask(this.settings.data.novaSearch, q, kind, page);
    if (typeof data === 'string') return { ...empty, problem: data };
    this.restUntil = 0;
    const words = (v: unknown): string[] => list(v).map((s) => text(s, 100)).filter(Boolean).slice(0, 8);
    const items = list(data.results).flatMap((r) => this.item(record(r)) ?? []);
    const [box] = list(data.infoboxes).map(record);
    return {
      ...empty,
      items,
      total: Math.max(0, Math.round(Number(data.number_of_results)) || 0),
      answers: list(data.answers).flatMap((a) => {
        const answer = typeof a === 'string' ? text(a) : text(record(a).answer);
        return answer ? [{ text: answer, url: web(record(a).url) }] : [];
      }).slice(0, 3),
      corrections: words(data.corrections).slice(0, 2),
      suggestions: words(data.suggestions),
      card: box
        ? {
            title: text(box.infobox, 120),
            text: text(box.content, 700),
            image: this.image(box.img_src),
            links: list(box.urls).map(record).flatMap((u) => (web(u.url) ? [{ title: text(u.title, 60) || hostOf(web(u.url)), url: web(u.url) }] : [])).slice(0, 4),
          }
        : null,
      silent: list(data.unresponsive_engines).map((e) => text(list(e)[0], 40)).filter(Boolean),
    };
  }

  private item(r: Record<string, unknown>): FoundItem | null {
    const url = web(r.url);
    if (!url) return null;
    const time = Date.parse(text(r.publishedDate, 40));
    return {
      url,
      host: hostOf(url).replace(/^www\./, ''),
      title: text(r.title, 200) || url,
      text: text(r.content),
      image: this.image(r.thumbnail_src) || this.image(r.thumbnail) || this.image(r.img_src),
      time: Number.isFinite(time) ? time : 0,
      length: duration(r.length),
      author: text(r.author, 80) || text(r.source, 80),
      engines: list(r.engines).map((e) => text(e, 30)).filter(Boolean).slice(0, 5),
    };
  }

  private image(v: unknown): string {
    const url = web(typeof v === 'string' && v.startsWith('//') ? `https:${v}` : v);
    // Чужая страница результатов не должна заставить браузер стучаться в домашнюю сеть.
    if (!url || isLocalHost(hostOf(url))) return '';
    const id = randomBytes(12).toString('base64url');
    this.images.set(id, url);
    if (this.images.size > KEEP_IMAGES) this.images.delete(this.images.keys().next().value!);
    return `/image/${id}`;
  }

  /** Картинку загружает Nova без cookie и без адреса страницы. */
  async picture(id: string): Promise<{ body: ArrayBuffer; type: string } | null> {
    const url = this.images.get(id);
    if (!url) return null;
    const res = await this.service.fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(TIMEOUT_MS) });
    const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim();
    if (!res.ok || !/^image\/[\w.+-]+$/.test(type) || Number(res.headers.get('content-length')) > IMAGE_LIMIT) return null;
    const body = await res.arrayBuffer();
    return body.byteLength <= IMAGE_LIMIT ? { body, type } : null;
  }

  /** Сохраняет адрес сервера и сразу проверяет его настоящим запросом. */
  async setServer(input: string): Promise<{ ok: boolean; text: string }> {
    const server = checkSearchServer(input);
    if (typeof server === 'string') return { ok: false, text: server };
    this.restUntil = 0;
    this.settings.update({ novaSearch: server.url });
    const answer = await this.ask(server.url, 'nova', 'all', 1);
    if (typeof answer === 'string') return { ok: false, text: `Адрес сохранён. ${answer}` };
    const count = list(answer.results).length;
    return count ? { ok: true, text: `Работает, результатов на пробный запрос: ${count}.` } : { ok: false, text: 'Сервер отвечает, но ничего не нашёл: поисковики могли временно закрыть ему доступ.' };
  }
}

/** Кладёт в выбранную папку docker-compose, настройки и файл запуска SearXNG. */
export async function saveSearchFiles(win: BaseWindow): Promise<{ ok: boolean; text: string } | null> {
  const { filePaths } = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], title: 'Куда сохранить файлы SearXNG' });
  if (!filePaths[0]) return null;
  const to = join(filePaths[0], 'nova-search');
  try {
    // Папку, где SearXNG уже настроен, не перезаписываем.
    await cp(join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'searxng'), to, {
      recursive: true,
      force: false,
      filter: (f) => !f.endsWith('.env'),
    });
  } catch {
    return { ok: false, text: 'Не удалось сохранить файлы в эту папку.' };
  }
  await shell.openPath(to);
  return { ok: true, text: `Файлы лежат в ${to}. Установите Docker Desktop и запустите там «Запустить SearXNG.cmd».` };
}
