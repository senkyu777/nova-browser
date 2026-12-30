import type { Session } from 'electron';
import { EventEmitter } from 'node:events';
import { isIP } from 'node:net';
import type { Exit, ExitPlace } from '../shared/types';

/** Страница Cloudflare, которая сообщает адрес, страну и работает ли WARP. */
export const TRACE_URL = 'https://www.cloudflare.com/cdn-cgi/trace';
/** Cloudflare вместо страны узла Tor пишет T1. Адрес узла и его страну знает сам Tor Project. */
const TOR_IP_URL = 'https://check.torproject.org/api/ip';
const TOR_RELAY_URL = 'https://onionoo.torproject.org/details?type=relay&fields=country,exit_addresses,or_addresses&search=';
/** Узел Tor меняется и сам, у остальных выходов страна постоянная. */
const FRESH_MS = 5 * 60_000;
const RETRY_MS = 20_000;

interface Relay {
  country?: string;
  exit_addresses?: string[];
  or_addresses?: string[];
}

export const readTrace = (body: string): Record<string, string> =>
  Object.fromEntries(body.split('\n').map((line) => line.split('=') as [string, string]));
const isCountry = (v: unknown): v is string => typeof v === 'string' && /^[A-Z]{2}$/.test(v) && v !== 'XX';

/** Откуда сайты видят вкладку. Вопрос идёт тем же путём, что и сама вкладка, без cookie. */
export class ExitPlaces extends EventEmitter<{ change: [] }> {
  private readonly known = new Map<Exit, { place: ExitPlace | null; at: number }>();
  private readonly asking = new Map<Exit, symbol>();

  constructor(private readonly get: (from: Session, url: string) => Promise<string>) {
    super();
  }

  of(exit: Exit): ExitPlace | null {
    return this.known.get(exit)?.place ?? null;
  }

  busy(exit: Exit): boolean {
    return this.asking.has(exit);
  }

  /** Выход сменился: прежний ответ, даже если он ещё в пути, уже неверен. */
  forget(...exits: Exit[]): void {
    for (const exit of exits) {
      this.known.delete(exit);
      this.asking.delete(exit);
    }
  }

  async look(exit: Exit, from: Session): Promise<void> {
    const last = this.known.get(exit);
    if (this.asking.has(exit) || (last && Date.now() - last.at < (last.place ? FRESH_MS : RETRY_MS))) return;
    const turn = Symbol(exit);
    this.asking.set(exit, turn);
    this.emit('change');
    const place = await this.ask(exit, from);
    if (this.asking.get(exit) !== turn) return;
    this.asking.delete(exit);
    this.known.set(exit, { place, at: Date.now() });
    this.emit('change');
  }

  private async ask(exit: Exit, from: Session): Promise<ExitPlace | null> {
    try {
      if (exit !== 'tor') {
        const { loc, ip } = readTrace(await this.get(from, TRACE_URL));
        return isCountry(loc) ? { country: loc, ip: ip ?? '', ms: await this.delay(from, TRACE_URL) } : null;
      }
      const { IP: ip } = JSON.parse(await this.get(from, TOR_IP_URL)) as { IP?: unknown };
      if (typeof ip !== 'string' || !isIP(ip)) return null;
      const { relays } = JSON.parse(await this.get(from, TOR_RELAY_URL + encodeURIComponent(ip))) as { relays: Relay[] };
      // Поиск идёт по началу адреса, нужен точно этот.
      const own = relays.find((x) => x.exit_addresses?.includes(ip) || x.or_addresses?.some((a) => a.startsWith(`${ip}:`)));
      const country = own?.country?.toUpperCase();
      return isCountry(country) ? { country, ip, ms: await this.delay(from, TOR_IP_URL) } : null;
    } catch {
      return null;
    }
  }

  /** Соединение уже открыто, поэтому время запроса и есть задержка. */
  private async delay(from: Session, url: string): Promise<number> {
    const start = performance.now();
    return this.get(from, url).then(() => Math.round(performance.now() - start), () => 0);
  }
}
