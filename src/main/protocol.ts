import { protocol, type Session } from 'electron';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { TWITCH_SCHEME } from './twitch';

const ROOT = join(__dirname, '..', 'renderer');
const HOSTS = new Set(['chrome', 'home', 'settings', 'history', 'bookmarks', 'downloads', 'error', 'reader', 'side', 'search', 'welcome']);
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** Вызывается до app.ready. */
export function registerNovaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'nova', privileges: { standard: true, secure: true } },
    // Сюда плеер Twitch приходит за списком качеств, см. twitch.ts.
    { scheme: TWITCH_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  ]);
}

/** Интерфейс и внутренние страницы: nova://home, nova://settings и другие. */
export function serveNova(
  session: Session,
  look: () => Promise<string>,
  photo: (id: string) => Promise<Uint8Array<ArrayBuffer> | null>,
  found: (id: string) => Promise<{ body: ArrayBuffer; type: string } | null>,
): void {
  session.protocol.handle('nova', async (request) => {
    const url = new URL(request.url);
    if (!HOSTS.has(url.hostname) || request.method !== 'GET') return new Response(null, { status: 404 });
    let path: string;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      return new Response(null, { status: 400 });
    }
    if (path === '/') path = '/index.html';
    if (url.hostname === 'search' && path.startsWith('/image/')) {
      const image = await found(path.slice(7)).catch(() => null);
      return image
        ? new Response(image.body, { headers: { 'content-type': image.type, 'content-security-policy': "default-src 'none'", 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' } })
        : new Response(null, { status: 404 });
    }
    const base = path.startsWith('/shared/') ? ROOT : join(ROOT, url.hostname);
    const file = normalize(join(base, path));
    if (!file.startsWith(base + sep)) return new Response(null, { status: 403 });
    try {
      // Оформление собирается на лету из темы и стиля.
      const own = path === '/shared/photo';
      const body = path === '/shared/look.css' ? await look() : own ? await photo(url.search.slice(1)) : new Uint8Array(await readFile(file));
      if (body === null) return new Response(null, { status: 404 });
      return new Response(body, {
        headers: {
          'content-type': own ? 'image/webp' : (TYPES[extname(file)] ?? 'application/octet-stream'),
          // В режиме чтения нужны картинки статьи, скрипты по-прежнему только свои.
          'content-security-policy': url.hostname === 'reader' ? CSP.replace("img-src 'self' data:", "img-src 'self' data: https: http:") : CSP,
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
          'x-frame-options': 'DENY',
          'cache-control': 'no-store',
        },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}
