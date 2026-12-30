import { EventEmitter } from 'node:events';
import type { Bookmark, HistoryEntry, SearchRecord, Suggestion, TopSite } from '../shared/types';
import { JsonStore, reviveArray } from './store';

const HISTORY_LIMIT = 10_000;
const isWeb = (url: string): boolean => /^https?:/i.test(url);

export class HistoryStore extends EventEmitter<{ change: []; forget: [string[]]; clear: [] }> {
  private readonly store = new JsonStore<HistoryEntry[]>('history', [], reviveArray);
  readonly intact = this.store.intact;
  // После объединения с другим устройством записи стоят по времени, а не по номеру.
  private nextId = this.store.data.reduce((max, e) => Math.max(max, e.id), 0) + 1;

  add(url: string, title: string): void {
    if (!isWeb(url)) return;
    const last = this.store.data.at(-1);
    if (last?.url === url) {
      // Обновление страницы не создаёт новую запись.
      last.time = Date.now();
      if (title) last.title = title;
    } else {
      this.store.data.push({ id: this.nextId++, url, title, time: Date.now() });
      if (this.store.data.length > HISTORY_LIMIT) this.store.data.splice(0, HISTORY_LIMIT / 10);
    }
    this.changed();
  }

  setTitle(url: string, title: string): void {
    const entry = this.store.data.slice(-20).findLast((e) => e.url === url);
    if (!entry || entry.title === title) return;
    entry.title = title;
    this.changed();
  }

  list(query: string, limit = 300): HistoryEntry[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const out: HistoryEntry[] = [];
    for (let i = this.store.data.length - 1; i >= 0 && out.length < limit; i--) {
      const e = this.store.data[i]!;
      const text = `${e.title} ${e.url}`.toLowerCase();
      if (words.every((w) => text.includes(w))) out.push(e);
    }
    return out;
  }

  remove(id: number): void {
    const url = this.store.data.find((e) => e.id === id)?.url;
    this.store.data = this.store.data.filter((e) => e.id !== id);
    if (url && !this.store.data.some((e) => e.url === url)) this.emit('forget', [url]);
    this.changed();
  }

  clear(): void {
    this.store.data = [];
    this.emit('clear');
    this.changed();
  }

  /** Последние страницы без повторов: для синхронизации. */
  pages(limit: number): HistoryEntry[] {
    const seen = new Map<string, HistoryEntry>();
    for (let i = this.store.data.length - 1; i >= 0 && seen.size < limit; i--) {
      const e = this.store.data[i]!;
      if (!seen.has(e.url)) seen.set(e.url, e);
    }
    return [...seen.values()];
  }

  /** Посещения из другого браузера. Возвращает, сколько из них новых. */
  include(visits: { url: string; title: string; time: number }[]): number {
    const known = new Set(this.store.data.map((e) => `${e.time} ${e.url}`));
    const fresh = visits.filter((v) => isWeb(v.url) && !known.has(`${v.time} ${v.url}`));
    if (fresh.length) this.merge(fresh.map(({ url, title, time }) => ({ key: url, value: { title, time } })));
    return fresh.length;
  }

  /** Страницы с других устройств. Число вместо записи: удалить всё, что старше. */
  merge(items: { key: string; value: { title: string; time: number } | number | null }[]): void {
    const drop = new Set<string>();
    let before = 0;
    const visits = new Set(this.store.data.map((e) => `${e.time} ${e.url}`));
    for (const { key, value } of items) {
      if (value === null) drop.add(key);
      else if (typeof value === 'number') before = Math.max(before, value);
      else if (isWeb(key) && Number.isFinite(value.time) && !visits.has(`${value.time} ${key}`)) {
        this.store.data.push({ id: this.nextId++, url: key, title: String(value.title ?? ''), time: value.time });
      }
    }
    this.store.data = this.store.data
      .filter((e) => !drop.has(e.url) && e.time >= before)
      .sort((a, b) => a.time - b.time)
      .slice(-HISTORY_LIMIT);
    this.changed();
  }

  private changed(): void {
    this.store.save();
    this.emit('change');
  }
}

const TILES = 8;
const DAY = 86_400_000;
/** Через столько дней посещение весит вдвое меньше. */
const HALF_LIFE = 14 * DAY;
const ICONS = 200;
const ICON_SIZE = 64 * 1024;

interface SiteData {
  icons: Record<string, string>;
  hidden: string[];
}

const nameOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

/** Частые сайты для главной страницы. Считаются по истории: удалили историю, исчезли и плитки. */
export class TopSites extends EventEmitter<{ change: [] }> {
  private readonly store = new JsonStore<SiteData>('sites', { icons: {}, hidden: [] }, (raw, defaults) => {
    const { icons, hidden } = (raw ?? {}) as Partial<SiteData>;
    return {
      icons: typeof icons === 'object' && icons !== null && !Array.isArray(icons) ? icons : defaults.icons,
      hidden: Array.isArray(hidden) ? hidden.filter((x) => typeof x === 'string') : defaults.hidden,
    };
  });

  constructor(private readonly history: HistoryStore) {
    super();
    history.on('clear', () => {
      this.store.data = { icons: {}, hidden: [] };
      this.changed();
    });
    // Удалили последнюю запись о сайте: его значок тоже не нужен.
    history.on('forget', () => {
      const left = new Set(history.list('', Infinity).map((e) => nameOf(e.url)));
      for (const name of Object.keys(this.store.data.icons)) if (!left.has(name)) delete this.store.data.icons[name];
      this.changed();
    });
  }

  get hidden(): number {
    return this.store.data.hidden.length;
  }

  list(): TopSite[] {
    const now = Date.now();
    const found = new Map<string, { visits: number; score: number; url: string }>();
    // Записи идут от новых к старым, поэтому адрес берётся из последнего посещения.
    for (const e of this.history.list('', 3000)) {
      const name = nameOf(e.url);
      if (!name || this.store.data.hidden.includes(name)) continue;
      const site = found.get(name) ?? { visits: 0, score: 0, url: `${new URL(e.url).origin}/` };
      site.visits++;
      site.score += 2 ** ((e.time - now) / HALF_LIFE);
      found.set(name, site);
    }
    return [...found]
      .filter(([, s]) => s.visits > 1)
      .sort(([, a], [, b]) => b.score - a.score)
      .slice(0, TILES)
      .map(([name, s]) => ({ name, url: s.url, icon: this.store.data.icons[name] ?? null }));
  }

  icon(page: string): string | null {
    return this.store.data.icons[nameOf(page)] ?? null;
  }

  setIcon(page: string, icon: string | null): void {
    const name = nameOf(page);
    const { icons } = this.store.data;
    if (!name || !icon || icon.length > ICON_SIZE || icons[name] === icon) return;
    delete icons[name];
    icons[name] = icon;
    const names = Object.keys(icons);
    if (names.length > ICONS) delete icons[names[0]!];
    this.store.save();
  }

  hide(name: string): void {
    this.store.data.hidden = [...new Set([...this.store.data.hidden, name])];
    this.changed();
  }

  restore(): void {
    this.store.data.hidden = [];
    this.changed();
  }

  private changed(): void {
    this.store.save();
    this.emit('change');
  }
}

const SEARCH_LIMIT = 500;

/** Поисковые запросы, только на этом компьютере. Новые в начале списка. */
export class SearchStore extends EventEmitter<{ change: [] }> {
  private readonly store = new JsonStore<SearchRecord[]>('searches', [], reviveArray);

  add(query: string): void {
    const text = query.trim().slice(0, 300);
    if (!text) return;
    const same = text.toLowerCase();
    this.store.data = this.store.data.filter((s) => s.query.toLowerCase() !== same);
    this.store.data.unshift({ query: text, time: Date.now() });
    this.store.data.length = Math.min(this.store.data.length, SEARCH_LIMIT);
    this.changed();
  }

  list(filter = '', limit = 100): SearchRecord[] {
    const text = filter.trim().toLowerCase();
    return this.store.data.filter((s) => s.query.toLowerCase().includes(text)).slice(0, limit);
  }

  remove(query: string): void {
    this.store.data = this.store.data.filter((s) => s.query !== query);
    this.changed();
  }

  clear(): void {
    this.store.data = [];
    this.changed();
  }

  private changed(): void {
    this.store.save();
    this.emit('change');
  }
}

export class BookmarkStore extends EventEmitter<{ change: [] }> {
  private readonly store = new JsonStore<Bookmark[]>('bookmarks', [], reviveArray);
  readonly intact = this.store.intact;

  list(): Bookmark[] {
    return this.store.data;
  }

  has(url: string): boolean {
    return this.store.data.some((b) => b.url === url);
  }

  toggle(url: string, title: string, favicon: string | null): void {
    if (this.has(url)) {
      this.store.data = this.store.data.filter((b) => b.url !== url);
    } else {
      const id = Math.max(0, ...this.store.data.map((b) => b.id)) + 1;
      this.store.data.unshift({ id, url, title: title || url, favicon, time: Date.now() });
    }
    this.changed();
  }

  /** Закладки с других устройств. value: null удаляет. */
  merge(items: { url: string; value: Omit<Bookmark, 'id' | 'url'> | null }[]): void {
    let id = Math.max(0, ...this.store.data.map((b) => b.id));
    const all = new Map(this.store.data.map((b) => [b.url, b]));
    for (const { url, value } of items) {
      if (value === null) all.delete(url);
      else if (isWeb(url)) {
        const old = all.get(url);
        const favicon = typeof value.favicon === 'string' && value.favicon.startsWith('data:image/') ? value.favicon : null;
        all.set(url, {
          id: old?.id ?? ++id,
          url,
          title: String(value.title || url),
          favicon: favicon ?? old?.favicon ?? null,
          time: Number(value.time) || 0,
        });
      }
    }
    this.store.data = [...all.values()].sort((a, b) => b.time - a.time);
    this.changed();
  }

  rename(id: number, title: string): void {
    const b = this.store.data.find((x) => x.id === id);
    if (!b || !title.trim()) return;
    b.title = title.trim();
    this.changed();
  }

  remove(id: number): void {
    this.store.data = this.store.data.filter((b) => b.id !== id);
    this.changed();
  }

  private changed(): void {
    this.store.save();
    this.emit('change');
  }
}

/** Подсказки адресной строки: только локальные данные, ввод никуда не отправляется. */
export function localSuggestions(
  query: string,
  history: HistoryStore,
  bookmarks: BookmarkStore,
): Suggestion[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const match = (title: string, url: string): boolean => {
    const text = `${title} ${url}`.toLowerCase();
    return words.every((w) => text.includes(w));
  };
  const seen = new Set<string>();
  const out: Suggestion[] = [];
  const push = (type: Suggestion['type'], title: string, url: string): void => {
    if (seen.has(url)) return;
    seen.add(url);
    out.push({ type, title: title || url, value: url });
  };
  for (const b of bookmarks.list()) {
    if (out.length >= 3) break;
    if (match(b.title, b.url)) push('bookmark', b.title, b.url);
  }
  for (const h of history.list(query, 60)) {
    if (out.length >= 6) break;
    push('history', h.title, h.url);
  }
  return out;
}
