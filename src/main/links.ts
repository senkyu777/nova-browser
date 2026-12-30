import type { Suggestion } from '../shared/types';
import { hostOf } from './address';
import type { BookmarkStore, HistoryStore, TopSites } from './library';
import { siteOf } from './proxy';

/** Через столько дней посещение весит вдвое меньше. */
const HALF_LIFE = 14 * 86_400_000;
/** Закладка весит как несколько свежих посещений. */
const BOOKMARK = 3;
/** Страницы входа открываются сами по дороге на сайт, первыми их не предлагаем. */
const SIGN_IN = /^(accounts?|login|signin|auth|oauth|id|sso|passport)\./;

interface Link {
  url: string;
  title: string;
  /** Адрес без https:// и www. */
  key: string;
  host: string;
  /** Название и адрес словами, для поиска по началу слова. */
  words: string;
  visits: number;
  score: number;
  marked: boolean;
}

interface Site {
  host: string;
  /** Главное имя: spotify.com у open.spotify.com. */
  main: string;
  url: string;
  visits: number;
  score: number;
  marked: boolean;
}

/** Адрес без https://, www. и косой черты в конце. */
export const bare = (url: string): string => url.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/$/, '');

const better = <T extends { score: number }>(a: T | null, b: T): T => (a && a.score >= b.score ? a : b);

/** Подсказки из истории и закладок: чем чаще и недавнее открывали, тем выше. Ввод никуда не отправляется. */
export class Links {
  private known: { links: Link[]; sites: Site[] } | null = null;

  constructor(
    private readonly history: HistoryStore,
    private readonly bookmarks: BookmarkStore,
    private readonly icons: TopSites,
  ) {
    const forget = (): void => void (this.known = null);
    history.on('change', forget);
    bookmarks.on('change', forget);
  }

  private get all(): { links: Link[]; sites: Site[] } {
    if (this.known) return this.known;
    const now = Date.now();
    const links = new Map<string, Link>();
    const sites = new Map<string, Site>();
    const add = (url: string, title: string, score: number, visits: number, marked: boolean): void => {
      const key = bare(url);
      let link = links.get(key);
      if (!link) {
        let host: string;
        try {
          host = new URL(url).host.replace(/^www\./, '');
        } catch {
          return;
        }
        const words = ` ${`${title} ${key}`.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')}`;
        link = { url, title, key, host, words, visits: 0, score: 0, marked: false };
        links.set(key, link);
      }
      link.visits += visits;
      link.score += score;
      link.marked ||= marked;
      let site = sites.get(link.host);
      if (!site) {
        site = { host: link.host, main: siteOf(link.host.replace(/:\d+$/, '')), url: `${new URL(url).origin}/`, visits: 0, score: 0, marked: false };
        sites.set(link.host, site);
      }
      site.visits += visits;
      site.score += score;
      site.marked ||= marked;
    };
    // Записи идут от новых к старым, поэтому название и адрес берутся из последнего посещения.
    for (const e of this.history.list('', Infinity)) add(e.url, e.title, 2 ** ((e.time - now) / HALF_LIFE), 1, false);
    for (const b of this.bookmarks.list()) if (/^https?:/i.test(b.url)) add(b.url, b.title, BOOKMARK, 0, true);
    return (this.known = { links: [...links.values()], sites: [...sites.values()] });
  }

  private row(link: { url: string; title: string; marked: boolean }, fill?: string): Suggestion {
    const icon = this.icons.icon(link.url);
    return {
      type: link.marked ? 'bookmark' : 'history',
      title: link.title || bare(link.url),
      value: link.url,
      ...(icon ? { icon } : {}),
      ...(fill ? { fill } : {}),
    };
  }

  /** Самый привычный адрес, который начинается с набранного: «s» даёт spotify.com. */
  complete(text: string): Suggestion | null {
    const typed = text.replace(/^https?:\/\//i, '').replace(/^www\./i, '').toLowerCase();
    if (!typed || /[\s?]/.test(typed)) return null;
    const usual = (x: { visits: number; marked: boolean }): boolean => x.visits > 1 || x.marked || typed.length > 2;
    if (typed.includes('/')) {
      let best: Link | null = null;
      for (const l of this.all.links) if (l.key.toLowerCase().startsWith(typed) && usual(l)) best = better(best, l);
      return best && this.row(best, text + best.key.slice(typed.length));
    }
    let best: Site | null = null;
    for (const s of this.all.sites) {
      // Набран весь адрес: дописывать нечего.
      if (s.host === typed) {
        best = s;
        break;
      }
      // spotify.com набран целиком: открыть нужно его, а не open.spotify.com.
      const byMain = s.main.startsWith(typed) && s.main !== typed && !SIGN_IN.test(s.host);
      if ((s.host.startsWith(typed) || byMain) && usual(s)) best = better(best, s);
    }
    if (!best) return null;
    const { host, main, url } = best;
    const root = this.all.links.find((l) => l.key === host);
    const name = host.startsWith(typed) ? host : main;
    return this.row({ url, title: root?.title || name, marked: root?.marked ?? false }, text + name.slice(typed.length));
  }

  /** Страницы, где есть все набранные слова. */
  find(text: string, limit: number): Suggestion[] {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const found: { link: Link; score: number }[] = [];
    for (const link of this.all.links) {
      let boost = SIGN_IN.test(link.host) ? 0.1 : 1;
      const fits = words.every((w) => {
        // Название сайта важнее слова в заголовке, а начало слова важнее его середины.
        if (link.host.startsWith(w)) return (boost *= 4);
        if (link.words.includes(` ${w}`)) return (boost *= 2);
        // Одна или две буквы встречаются почти в любом адресе.
        return w.length > 2 && (link.words.includes(w) || link.key.toLowerCase().includes(w));
      });
      if (fits) found.push({ link, score: link.score * boost });
    }
    const seen = new Set<string>();
    const out: Suggestion[] = [];
    for (const { link } of found.sort((a, b) => b.score - a.score)) {
      // Одинаковые названия на одном сайте: хватит одной строки.
      const same = `${hostOf(link.url)} ${link.title}`;
      if (link.title && seen.has(same)) continue;
      seen.add(same);
      if (out.push(this.row(link)) >= limit) break;
    }
    return out;
  }
}
