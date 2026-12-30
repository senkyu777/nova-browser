import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

/** Часть manifest.json, которая нужна браузеру. */
export interface Manifest {
  manifest_version: number;
  name: string;
  version: string;
  key?: string;
  description?: string;
  default_locale?: string;
  icons?: Record<string, string>;
  permissions?: string[];
  optional_permissions?: string[];
  host_permissions?: string[];
  optional_host_permissions?: string[];
  content_scripts?: { matches?: string[] }[];
  options_page?: string;
  options_ui?: { page?: string };
  chrome_url_overrides?: Record<string, string>;
  commands?: object;
  background?: { service_worker?: string };
}

const isPattern = (p: string): boolean => p === '<all_urls>' || p.includes('://');
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

/** Сайты, к которым у расширения есть доступ через API. */
export const hostsOf = (m: Manifest): string[] => [
  ...strings(m.host_permissions),
  ...strings(m.permissions).filter(isPattern),
];

export function matches(patterns: string[], url: string): boolean {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return false;
  }
  if (!/^(https?|ftp|file):$/.test(target.protocol)) return false;
  return patterns.some((p) => {
    if (p === '<all_urls>') return true;
    const m = /^(\*|[a-z]+):\/\/(\*|(?:\*\.)?[^/*]*)(\/.*)?$/i.exec(p);
    if (!m) return false;
    const [, scheme, host = '', path = '/*'] = m;
    if (scheme === '*' ? !/^https?:$/.test(target.protocol) : `${scheme}:` !== target.protocol) return false;
    const bare = host.replace(/^\*\./, '').replace(/:\*$/, '');
    const hostOk =
      host === '*' ||
      target.hostname === bare ||
      target.host === bare ||
      (host.startsWith('*.') && target.hostname.endsWith(`.${bare}`));
    if (!hostOk) return false;
    const rule = path.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    return new RegExp(`^${rule}$`).test(target.pathname + target.search);
  });
}

const WARNINGS: Record<string, string> = {
  tabs: 'Видеть адреса и названия открытых вкладок',
  webNavigation: 'Видеть, какие страницы вы открываете',
  cookies: 'Читать и менять cookie этих сайтов, в том числе cookie входа',
  nativeMessaging: 'Запускать установленные программы и обмениваться с ними данными',
  clipboardRead: 'Читать буфер обмена',
  clipboardWrite: 'Менять буфер обмена',
  management: 'Управлять другими расширениями',
  proxy: 'Менять настройки прокси',
  notifications: 'Показывать уведомления',
  declarativeNetRequest: 'Блокировать запросы на любых страницах',
  declarativeNetRequestWithHostAccess: 'Блокировать запросы на этих сайтах',
  webRequest: 'Видеть запросы страниц',
  userScripts: 'Выполнять на сайтах собственный код',
};

const everywhere = (p: string): boolean => p === '<all_urls>' || /^(\*|https?):\/\/\*\//.test(p);

/** Что расширение сможет делать, простыми словами. */
export function warningsOf(m: Manifest): string[] {
  const hosts = [...hostsOf(m), ...(m.content_scripts ?? []).flatMap((s) => strings(s?.matches))];
  const out: string[] = [];
  if (hosts.some(everywhere)) out.push('Видеть и менять всё на всех сайтах, включая то, что вы вводите');
  else if (hosts.length) {
    const names = [...new Set(hosts.map((p) => p.replace(/^[^:]*:\/\//, '').replace(/^\*\./, '').replace(/\/.*$/, '')))].sort();
    const shown = names.slice(0, 6).join(', ');
    out.push(`Видеть и менять данные на сайтах: ${shown}${names.length > 6 ? ` и ещё ${names.length - 6}` : ''}`);
  }
  for (const p of strings(m.permissions)) if (Object.hasOwn(WARNINGS, p)) out.push(WARNINGS[p]!);
  return out;
}

/** Проверено на Electron 45: этих возможностей Chrome в нём нет. */
const MISSING: Record<string, string> = {
  declarativeNetRequest: 'сетевые правила (блокировка запросов)',
  declarativeNetRequestWithHostAccess: 'сетевые правила (блокировка запросов)',
  userScripts: 'пользовательские скрипты',
  proxy: 'смена прокси',
  offscreen: 'скрытые страницы',
  declarativeContent: 'значок по условию',
  webRequest: 'перехват запросов (webRequest)',
  webRequestBlocking: 'перехват запросов (webRequest)',
  debugger: 'отладчик',
  bookmarks: 'закладки',
  history: 'история',
  downloads: 'загрузки',
  sidePanel: 'боковая панель',
  identity: 'вход через аккаунт Google',
  tabGroups: 'группы вкладок',
  tabCapture: 'запись вкладки',
  desktopCapture: 'запись экрана',
  browsingData: 'очистка данных',
  contentSettings: 'настройки сайтов',
  privacy: 'настройки приватности',
  topSites: 'частые сайты',
  sessions: 'закрытые вкладки',
  tts: 'чтение вслух',
};

/** Главное, ради чего такое расширение ставят, в Nova не заработает. Пустая строка: таких пробелов нет. */
export function uselessOf(m: Manifest): string {
  const all = strings(m.permissions);
  const has = (...names: string[]): boolean => names.some((n) => all.includes(n));
  const wide = hostsOf(m).some(everywhere) || (m.content_scripts ?? []).some((s) => strings(s?.matches).some(everywhere));
  if (has('proxy')) return 'VPN и прокси из расширения в Nova не включатся: Electron не даёт расширениям менять подключение. В Nova есть свои: кнопка «VPN» и раздел «Прокси».';
  if (has('declarativeNetRequest', 'declarativeNetRequestWithHostAccess', 'webRequestBlocking') && wide) {
    return 'Рекламу и слежку на уровне сети расширение в Nova не заблокирует: Electron не выполняет его правила. Рекламу блокирует встроенный AdBlock, от расширений он не зависит.';
  }
  if (has('userScripts')) return 'Пользовательские скрипты выполняться не будут: в Electron нет нужной возможности Chrome.';
  return '';
}

/** О чём предупредить до установки: часть функций не заработает. */
export function limitsOf(m: Manifest): string[] {
  const all = strings(m.permissions);
  const out = all.filter((p) => Object.hasOwn(MISSING, p)).map((p) => MISSING[p]!);
  if (all.includes('activeTab') && !hostsOf(m).some(everywhere)) out.push('доступ к странице по нажатию на значок');
  if (m.commands) out.push('сочетания клавиш');
  if (m.chrome_url_overrides) out.push('своя страница новой вкладки');
  return [...new Set(out)];
}

export const optionsOf = (m: Manifest): string => m.options_ui?.page ?? m.options_page ?? '';

function inside(dir: string, file: string): string | null {
  const path = resolve(dir, file.replace(/^\/+/, ''));
  return path.startsWith(resolve(dir) + sep) ? path : null;
}

async function json(path: string | null): Promise<unknown> {
  if (!path) return null;
  try {
    return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

export async function readManifest(dir: string): Promise<Manifest | null> {
  const raw = (await json(inside(dir, 'manifest.json'))) as Partial<Manifest> | null;
  if (!raw || typeof raw.name !== 'string' || typeof raw.version !== 'string' || typeof raw.manifest_version !== 'number') return null;
  // Версия становится именем папки.
  return /^[\d.]{1,40}$/.test(raw.version) ? (raw as Manifest) : null;
}

/** Подставляет перевод вместо __MSG_имя__. */
export async function localize(dir: string, m: Manifest, text: string): Promise<string> {
  const key = /^__MSG_(\w+)__$/.exec(text)?.[1]?.toLowerCase();
  if (!key) return text;
  for (const locale of ['ru', m.default_locale ?? 'en', 'en']) {
    if (!/^\w+$/.test(locale)) continue;
    const list = (await json(inside(dir, `_locales/${locale}/messages.json`))) as Record<string, { message?: string }> | null;
    const found = Object.entries(list ?? {}).find(([k]) => k.toLowerCase() === key)?.[1]?.message;
    if (found) return found;
  }
  return '';
}

const IMAGES: Record<string, string> = { '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.svg': 'svg+xml', '.webp': 'webp' };

export async function iconOf(dir: string, m: Manifest): Promise<string> {
  const size = Object.keys(m.icons ?? {}).sort((a, b) => Math.abs(Number(a) - 64) - Math.abs(Number(b) - 64))[0];
  const file = size ? m.icons![size] : undefined;
  const path = typeof file === 'string' ? inside(dir, file) : null;
  const type = IMAGES[extname(file ?? '').toLowerCase()];
  if (!path || !type) return '';
  const body = await readFile(path).catch(() => null);
  return body && body.length < 300_000 ? `data:image/${type};base64,${body.toString('base64')}` : '';
}
