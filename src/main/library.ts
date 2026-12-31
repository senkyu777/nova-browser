import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { Bookmark, HistoryEntry, SearchRecord, TopSite } from '../shared/types';
import { toUrl } from './address';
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

/** Больше плиток в два ряда не помещается, последнее место занимает «Добавить». */
const TILES_MAX = 15;
const NAME_MAX = 40;

interface Tile {
  id: string;
  name: string;
  url: string;
  /** Плитку добавил или поправил человек. Остальные собраны по истории и исчезают вместе с ней. */
  mine: boolean;
}

interface SiteData {
  icons: Record<string, string>;
  hidden: string[];
  /** null: плитки ещё ни разу не собирались. */
  tiles: Tile[] | null;
  /** Человек менял плитки: новых сама Nova больше не добавляет. */
  touched: boolean;
}

const isTile = (t: Partial<Tile> | null): t is Tile =>
  typeof t?.id === 'string' && typeof t.name === 'string' && typeof t.url === 'string' && isWeb(t.url) && URL.canParse(t.url);

const nameOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

/**
 * Плитки сайтов на главной. Свободные места занимают сайты, на которые заходят чаще всего.
 * Плитка, которая уже стоит, сама не меняется и не переезжает.
 */
export class TopSites extends EventEmitter<{ change: [] }> {
  private readonly store = new JsonStore<SiteData>('sites', { icons: {}, hidden: [], tiles: null, touched: false }, (raw, defaults) => {
    const { icons, hidden, tiles, touched } = (raw ?? {}) as Partial<SiteData>;
    return {
      icons: typeof icons === 'object' && icons !== null && !Array.isArray(icons) ? icons : defaults.icons,
      hidden: Array.isArray(hidden) ? hidden.filter((x) => typeof x === 'string') : defaults.hidden,
      tiles: Array.isArray(tiles)
        ? tiles.filter(isTile).slice(0, TILES_MAX).map(({ id, name, url, mine }) => ({ id, name: name.slice(0, NAME_MAX), url, mine: mine === true }))
        : null,
      touched: touched === true,
    };
  });

  constructor(private readonly history: HistoryStore) {
    super();
    history.on('clear', () => {
      const mine = (this.store.data.tiles ?? []).filter((t) => t.mine);
      const { icons, touched } = this.store.data;
      const kept = mine.flatMap((t) => (icons[nameOf(t.url)] ? [[nameOf(t.url), icons[nameOf(t.url)]!]] : []));
      this.store.data = { icons: Object.fromEntries(kept), hidden: [], tiles: mine, touched: touched && mine.length > 0 };
      this.changed();
    });
    // Удалили последнюю запись о сайте: его значок и плитка тоже не нужны.
    history.on('forget', () => {
      const { data } = this.store;
      const left = new Set(history.list('', Infinity).map((e) => nameOf(e.url)));
      for (const t of data.tiles ?? []) if (t.mine) left.add(nameOf(t.url));
      for (const name of Object.keys(data.icons)) if (!left.has(name)) delete data.icons[name];
      if (data.tiles) data.tiles = data.tiles.filter((t) => left.has(nameOf(t.url)));
      this.changed();
    });
  }

  /** Человек уже менял плитки. */
  get touched(): boolean {
    return this.store.data.touched;
  }

  /** Занимает свободные места частыми сайтами. */
  private fill(): Tile[] {
    const { data } = this.store;
    const first = data.tiles === null;
    const tiles = (data.tiles ??= []);
    const free = TILES - tiles.length;
    if (data.touched || free <= 0) return tiles;
    const now = Date.now();
    const skip = new Set([...data.hidden, ...tiles.map((t) => nameOf(t.url))]);
    const found = new Map<string, { visits: number; score: number; url: string }>();
    // Записи идут от новых к старым, поэтому адрес берётся из последнего посещения.
    for (const e of this.history.list('', 3000)) {
      const name = nameOf(e.url);
      if (!name || skip.has(name)) continue;
      const site = found.get(name) ?? { visits: 0, score: 0, url: `${new URL(e.url).origin}/` };
      site.visits++;
      site.score += 2 ** ((e.time - now) / HALF_LIFE);
      found.set(name, site);
    }
    const fresh = [...found]
      // Плитка останется надолго, поэтому двух случайных заходов мало.
      .filter(([, s]) => s.visits > (first ? 1 : 2))
      .sort(([, a], [, b]) => b.score - a.score)
      .slice(0, free)
      .map(([name, s]): Tile => ({ id: randomUUID(), name, url: s.url, mine: false }));
    tiles.push(...fresh);
    if (first || fresh.length) this.store.save();
    return tiles;
  }

  list(): TopSite[] {
    return this.fill().map(({ id, name, url }) => ({ id, name, url, icon: this.icon(url) }));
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

  /** Новая плитка (id пустой) или правка прежней. Возвращает, что не так с вводом. */
  put(id: string, name: string, address: string): string | null {
    const url = toUrl(address);
    if (!url || !isWeb(url)) return 'Введите адрес сайта, например example.com';
    const tiles = this.fill();
    const old = tiles.find((t) => t.id === id);
    const title = name.trim().slice(0, NAME_MAX) || nameOf(url);
    if (old) Object.assign(old, { name: title, url, mine: true });
    else if (tiles.length >= TILES_MAX) return `Больше ${TILES_MAX} плиток не поместится. Уберите лишнюю`;
    else tiles.push({ id: randomUUID(), name: title, url, mine: true });
    this.store.data.touched = true;
    this.changed();
    return null;
  }

  remove(id: string): void {
    const { data } = this.store;
    const tile = data.tiles?.find((t) => t.id === id);
    if (!tile) return;
    data.tiles = data.tiles!.filter((t) => t !== tile);
    data.touched = true;
    this.changed();
  }

  /** Плитки снова собираются по истории. */
  reset(): void {
    Object.assign(this.store.data, { hidden: [], tiles: null, touched: false });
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
