import type { Session } from 'electron';

const ADDRESS = 'https://suggestqueries.google.com/complete/search';
const WAIT_MS = 1500;
/** Google не ответил: столько его не спрашиваем. */
const REST_MS = 30_000;

/** Подсказки запросов от Google. Уходит только набранный текст: без cookie, аккаунта и адреса страницы. */
export class GoogleHints {
  private asked = 0;
  private restUntil = 0;

  constructor(private readonly service: Session) {}

  async ask(q: string): Promise<string[]> {
    if (Date.now() < this.restUntil) return [];
    const mine = ++this.asked;
    // Быстрый набор не превращается в запрос на каждую букву.
    await new Promise((r) => setTimeout(r, 120));
    if (mine !== this.asked) return [];
    try {
      const query = new URLSearchParams({ client: 'firefox', ie: 'utf-8', oe: 'utf-8', q });
      const res = await this.service.fetch(`${ADDRESS}?${query}`, {
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(WAIT_MS),
      });
      if (!res.ok) throw new Error(String(res.status));
      // Ответ: ["запрос", ["подсказка", …], …].
      const data: unknown = JSON.parse(await res.text());
      const found: unknown = Array.isArray(data) ? data[1] : null;
      if (!Array.isArray(found)) return [];
      return found.filter((s): s is string => typeof s === 'string' && s.trim() !== '').map((s) => s.slice(0, 100)).slice(0, 10);
    } catch {
      this.restUntil = Date.now() + REST_MS;
      return [];
    }
  }
}
