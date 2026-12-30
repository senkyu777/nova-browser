import { app, type Session } from 'electron';
import { getDomain } from 'tldts';
import { hostOf, isSignIn } from './address';

/**
 * Как Nova представляется сайтам. Строка User-Agent, заголовки Client Hints и то, что
 * видит скрипт страницы, должны говорить одно и то же: это настоящий Chromium настоящей версии.
 */
const MAJOR = process.versions.chrome.split('.')[0]!;

/** Полную версию строка не сообщает, как и в самом Chromium: 156.0.0.0. Она есть в Client Hints. */
export function cleanUserAgent(): void {
  app.userAgentFallback = app.userAgentFallback
    .replace(/\s(?:Electron|Nova|nova-browser)\/\S+/g, '')
    .replace(/Chrome\/[\d.]+/, `Chrome/${MAJOR}.0.0.0`);
}

/** Сайты, которые отказывают программе, назвавшейся просто Chrome: ArtStation отвечает ей «Доступ запрещён». */
const SIGNED = new Set(['artstation.com']);

/**
 * Этим сайтам и странице входа Google Nova называет себя. На остальных сайтах подписи нет, с ней
 * не открывается WhatsApp. Подпись есть только в заголовке: setUserAgent посреди перехода отменяет его.
 */
const signs = (page: string): boolean => isSignIn(page) || SIGNED.has(getDomain(hostOf(page)) ?? '');

export function withUserAgent(page: string, headers: Record<string, string>): Record<string, string> | null {
  if (!signs(page)) return null;
  const rest = Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'user-agent');
  return { ...Object.fromEntries(rest), 'User-Agent': `${app.userAgentFallback} Nova/${app.getVersion()}` };
}

/** Список марок: имя и место лишней марки Chromium выбирает по номеру версии. */
function brands(): string {
  const seed = Number(MAJOR);
  const signs = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'];
  const extra = `"Not${signs[seed % 11]}A${signs[(seed + 1) % 11]}Brand";v="${['8', '99', '24'][seed % 3]}"`;
  const own = `"Chromium";v="${MAJOR}"`;
  return (seed % 2 ? [own, extra] : [extra, own]).join(', ');
}

const HINTS: Record<string, string> = {
  'sec-ch-ua': brands(),
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
};

/** Electron не шлёт Client Hints с запросом самой страницы, хотя её скрипты и картинки их шлют. */
export function withHints(url: string, headers: Record<string, string>): Record<string, string> | null {
  if (!url.startsWith('https:')) return null;
  const has = new Set(Object.keys(headers).map((name) => name.toLowerCase()));
  const missing = Object.entries(HINTS).filter(([name]) => !has.has(name));
  return missing.length ? { ...headers, ...Object.fromEntries(missing) } : null;
}

/** Без списка языков заголовок называет один язык, а скрипт страницы видит все. */
export function introduce(session: Session): void {
  session.setUserAgent(app.userAgentFallback, app.getPreferredSystemLanguages().join(','));
}
