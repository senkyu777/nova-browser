import type { BrokenLoads as View } from '../../shared/types';

/** Без этих частей страница выглядит недогруженной. Счётчики и долгие запросы сюда не входят. */
const PARTS = new Set(['stylesheet', 'script', 'image', 'font', 'subFrame', 'xhr']);
/** Обрыв связи. Отменённые и заблокированные самой Nova запросы не считаем. */
const LOST = /ERR_(CONNECTION_|TIMED_OUT|NAME_NOT_RESOLVED|DNS_|ADDRESS_UNREACHABLE|EMPTY_RESPONSE|SSL_PROTOCOL|QUIC_|HTTP2_|INCOMPLETE_CHUNKED|CONTENT_LENGTH_MISMATCH|PROXY_|SOCKS_|TUNNEL_)/;
/** Столько запрос может молчать. Долгие xhr бывают нарочно, их по времени не судим. */
const STALLED_MS = 15_000;

interface Page {
  since: number;
  open: Map<number, { host: string; since: number }>;
  lost: Map<string, number>;
}

/**
 * Что на открытой странице не загрузилось из-за связи. Сеть может пропустить саму
 * страницу и оборвать картинки с соседнего сервера: снаружи это видно только так.
 */
export class LostRequests {
  /** Число потерь могло измениться. */
  notice: () => void = () => {};
  /** Связь с этим сервером оборвалась. since: когда открыли страницу. */
  dropped: (contents: number, host: string, error: string, times: number, since: number) => void = () => {};
  /** Сервер ответил: успешно или отказом. */
  answered: (contents: number, host: string, code: number, since: number) => void = () => {};
  private readonly pages = new Map<number, Page>();

  start(contents: number, id: number, type: string, host: string): void {
    if (type === 'mainFrame') {
      const page: Page = { since: Date.now(), open: new Map(), lost: new Map() };
      this.pages.set(contents, page);
      // О зависшем запросе Chromium не сообщает, поэтому проверяем сами, один раз на страницу.
      setTimeout(() => {
        if (this.pages.get(contents) === page && page.open.size) this.notice();
      }, STALLED_MS + 5000).unref();
      return;
    }
    if (PARTS.has(type) && type !== 'xhr') this.pages.get(contents)?.open.set(id, { host, since: Date.now() });
  }

  /** Запрос закончился. error: чем, если не удался. */
  end(contents: number, id: number, type = '', host = '', error = '', code = 0): void {
    const page = this.pages.get(contents);
    if (!page) return;
    page.open.delete(id);
    if (code && type !== 'mainFrame') this.answered(contents, host, code, page.since);
    if (!PARTS.has(type) || !LOST.test(error)) return;
    const times = (page.lost.get(host) ?? 0) + 1;
    page.lost.set(host, times);
    this.dropped(contents, host, error, times, page.since);
    this.notice();
  }

  forget(contents: number): void {
    this.pages.delete(contents);
  }

  of(contents: number): View {
    const page = this.pages.get(contents);
    if (!page) return { count: 0, hosts: [] };
    const all = new Map(page.lost);
    for (const { host, since } of page.open.values()) if (Date.now() - since > STALLED_MS) all.set(host, (all.get(host) ?? 0) + 1);
    const hosts = [...all].sort((a, b) => b[1] - a[1]);
    return { count: hosts.reduce((sum, [, n]) => sum + n, 0), hosts: hosts.slice(0, 3).map(([host]) => host) };
  }
}
