import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const BODY_LIMIT = 32 * 1024;

const PAGE = (nonce: string): string => `<!doctype html><html lang="ru"><meta charset="utf-8"><title>Nova</title>
<meta name="viewport" content="width=device-width">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#05070f;color:#eef1fa;font:17px/1.5 'Segoe UI',sans-serif;text-align:center}p{max-width:32em;padding:0 24px}</style>
<p id="t" role="status">Возвращаюсь в Nova…</p>
<script nonce="${nonce}">
const data = location.hash.slice(1) || location.search.slice(1);
history.replaceState(null, '', location.pathname);
fetch(location.pathname, { method: 'POST', body: data }).then((r) => r.text(), () => 'Nova не отвечает. Откройте её и войдите по почте и паролю.').then((t) => { document.getElementById('t').textContent = t; });
</script></html>`;

/**
 * Ждёт возвращения из системного браузера: после входа через Google или по
 * ссылке из письма. Слушает только этот компьютер, адрес каждый раз случайный,
 * поэтому посторонняя страница не сможет подсунуть чужой вход.
 */
export class Loopback {
  private server: Server | null = null;
  private timer: NodeJS.Timeout | null = null;

  /** Возвращает адрес, на который нужно вернуться. Прежнее ожидание отменяется. */
  async open(minutes: number, accept: (reply: URLSearchParams) => Promise<string>): Promise<string> {
    this.close();
    const path = `/nova/${randomBytes(24).toString('base64url')}`;
    let host = '';
    let used = false;
    const server = createServer((req, res) => {
      const { pathname } = new URL(req.url ?? '/', 'http://x');
      const send = (code: number, type: string, body: string, script = ''): void => {
        res.writeHead(code, {
          'content-type': `${type}; charset=utf-8`,
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'${script}`,
        });
        res.end(body);
      };
      if (req.headers.host !== host || pathname !== path) return send(404, 'text/plain', '');
      if (req.method === 'GET') {
        const nonce = randomBytes(12).toString('base64url');
        return send(200, 'text/html', PAGE(nonce), `; script-src 'nonce-${nonce}'`);
      }
      if (req.method !== 'POST' || req.headers.origin !== `http://${host}`) return send(405, 'text/plain', '');
      const parts: Buffer[] = [];
      let size = 0;
      req.on('data', (part: Buffer) => {
        size += part.length;
        if (size > BODY_LIMIT) req.destroy();
        else parts.push(part);
      });
      req.on('end', () => {
        if (used) return send(200, 'text/plain', 'Эта ссылка уже использована. Вернитесь в Nova.');
        used = true;
        void accept(new URLSearchParams(Buffer.concat(parts).toString('utf8'))).then((text) => {
          send(200, 'text/plain', text);
          if (this.server === server) this.close();
        });
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    this.server = server;
    host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    this.timer = setTimeout(() => this.close(), minutes * 60_000);
    this.timer.unref();
    return `http://${host}${path}`;
  }

  close(): void {
    if (this.timer) clearTimeout(this.timer);
    this.server?.close();
    this.server = null;
  }
}
