import { isIP } from 'node:net';
import { parse } from 'tldts';
import type { SearchEngine, Settings } from '../shared/types';

export const HOME = 'nova://home/';

export const NOVA_SEARCH = 'nova';

export const ENGINES: SearchEngine[] = [
  { id: 'google', name: 'Google', url: 'https://www.google.com/search?q=%s' },
  // Своя страница результатов, искать помогает ваш сервер SearXNG.
  { id: NOVA_SEARCH, name: 'Nova Search', url: 'nova://search/?q=%s' },
  { id: 'duckduckgo', name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
  { id: 'yandex', name: 'Яндекс', url: 'https://yandex.ru/search/?text=%s' },
  { id: 'bing', name: 'Bing', url: 'https://www.bing.com/search?q=%s' },
  { id: 'brave', name: 'Brave Search', url: 'https://search.brave.com/search?q=%s' },
  { id: 'startpage', name: 'Startpage', url: 'https://www.startpage.com/do/search?q=%s' },
];

export const validSearchTemplate = (t: string): boolean =>
  /^https?:\/\/[^\s]+$/i.test(t) && t.includes('%s') && URL.canParse(t);

export const engineOf = (s: Settings): SearchEngine =>
  [...ENGINES, ...s.customEngines].find((e) => e.id === s.searchEngine) ?? ENGINES[0]!;

export const searchUrl = (query: string, s: Settings): string =>
  engineOf(s).url.replace('%s', () => encodeURIComponent(query));

/** Поисковик, который заменяет Nova Search, когда сервер SearXNG не отвечает. */
export const spareEngine = (s: Settings): SearchEngine =>
  [...ENGINES, ...s.customEngines].find((e) => e.id === s.spareEngine && e.id !== NOVA_SEARCH) ?? ENGINES[0]!;

export const spareUrl = (query: string, s: Settings): string =>
  spareEngine(s).url.replace('%s', () => encodeURIComponent(query));

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** Вход в Google: здесь Nova ничего не меняет на странице и не прячет. */
export const isSignIn = (url: string): boolean => /^https:\/\/accounts\.google\.com(?:[/?#]|$)/i.test(url);

/** Адреса, у которых обычно нет HTTPS: локальные имена и IP. */
export function isLocalHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  return isIP(h) !== 0 || !h.includes('.') || /\.(localhost|local|internal|lan|test|home\.arpa)$/.test(h);
}

/** Превращает ввод в адрес, или null, если это поисковый запрос. */
export function toUrl(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  if (/^(https?|file|nova):\/\//i.test(text)) return URL.canParse(text) ? new URL(text).href : null;
  if (/^about:blank$/i.test(text)) return 'about:blank';
  if (/^[a-z]:[\\/]/i.test(text)) return `file:///${encodeURI(text.replaceAll('\\', '/'))}`;
  if (/\s/.test(text) || text.includes('@')) return null;
  if (!URL.canParse(`http://${text}`)) return null;
  const { hostname, port } = new URL(`http://${text}`);
  const typed = text.split(/[/?#]/)[0]!.replace(/:\d+$/, '').toLowerCase();
  // «2.5» и «1/2» разбираются как IP, но человек имел в виду не адрес.
  if (isIP(hostname) && hostname !== typed) return null;
  if (isLocalHost(hostname)) {
    const known = hostname === 'localhost' || isIP(hostname) !== 0 || hostname.includes('.');
    return known || port ? `http://${text}` : null;
  }
  const { isIcann, domain } = parse(hostname);
  // Переход на HTTPS выполняет фильтр запросов, он же умеет вернуться на HTTP.
  return isIcann && domain ? `http://${text}` : null;
}

/** Страница ошибки хранит исходный адрес в параметре url. */
export const isErrorPage = (url: string): boolean => url.startsWith('nova://error/');

/** tried: через что ещё пробовали открыть адрес. */
export const errorPageUrl = (kind: string, url: string, detail = '', tried = ''): string =>
  `nova://error/?${new URLSearchParams({ kind, url, detail, ...(tried ? { tried } : {}) })}`;

/** Страница «Подключаюсь через Tor…». */
/** Страница, на которой вкладка ждёт Tor или VPN. */
export const isWaitPage = (url: string): boolean => /^nova:\/\/error\/\?kind=(tor|vpn)&/.test(url);

/** Режим чтения хранит адрес статьи так же. */
export const isReaderPage = (url: string): boolean => url.startsWith('nova://reader/');

export const readerPageUrl = (url: string): string => `nova://reader/?${new URLSearchParams({ url })}`;

export const errorTarget = (url: string): string => new URL(url).searchParams.get('url') ?? '';
