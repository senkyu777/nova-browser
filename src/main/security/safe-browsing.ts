import { safeStorage, type Session } from 'electron';
import { EventEmitter } from 'node:events';
import type { SafeBrowsingStatus } from '../../shared/types';
import { JsonStore } from '../store';
import type { DangerLists } from './danger-lists';
import { expressions, sha256 } from './url-hash';

const ENDPOINT = 'https://safebrowsing.googleapis.com/v5/hashes:search';
const TIMEOUT_MS = 3000;
// Условия Google: предупреждать можно, только если данным не больше 30 минут.
const MAX_CACHE_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 20_000;
const TEST_URL = 'https://testsafebrowsing.appspot.com/s/phishing.html';

const THREATS = new Set([
  'MALWARE',
  'SOCIAL_ENGINEERING',
  'UNWANTED_SOFTWARE',
  'POTENTIALLY_HARMFUL_APPLICATION',
]);

interface Match {
  threat: string;
  frameOnly: boolean;
}
interface CacheEntry {
  expires: number;
  matches: Map<string, Match[]>;
}
interface ApiResponse {
  fullHashes?: {
    fullHash: string;
    fullHashDetails?: { threatType?: string; attributes?: string[] }[];
  }[];
  cacheDuration?: string;
}

/** Google Safe Browsing API v5. Отправляются только первые 4 байта хешей. */
export class SafeBrowsing extends EventEmitter<{ change: [] }> {
  private readonly store = new JsonStore<{ key: string }>('safe-browsing', { key: '' }, (raw, d) => {
    const key = (raw as { key?: unknown } | null)?.key;
    return typeof key === 'string' ? { key } : d;
  });
  private readonly cache = new Map<string, CacheEntry>();
  private key = '';
  private error: string | null = null;
  /** Первая страница ждёт, пока ключ расшифруется, иначе она останется без проверки. */
  private loaded: Promise<void> = Promise.resolve();

  constructor(
    private readonly service: Session,
    readonly lists: DangerLists,
  ) {
    super();
    lists.on('change', () => this.emit('change'));
  }

  /** Ключ на диске зашифрован средствами Windows, читаем его после app.ready. */
  init(): void {
    this.loaded = this.readKey();
  }

  private async readKey(): Promise<void> {
    if (!this.store.data.key) return;
    try {
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(this.store.data.key, 'base64'));
      this.key = result;
      this.emit('change');
    } catch {
      this.error = 'Сохранённый ключ не читается, введите его заново';
    }
  }

  get status(): SafeBrowsingStatus {
    return { hasKey: this.key !== '', error: this.error };
  }

  /** Проверяет ключ настоящим запросом и сохраняет его. Возвращает текст ошибки или null. */
  async setKey(key: string): Promise<string | null> {
    const next = key.trim();
    if (next) {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) return 'Windows не может зашифровать ключ';
      try {
        await this.query(expressions(TEST_URL).map(sha256), next);
      } catch (e) {
        return (e as Error).message;
      }
    }
    this.key = next;
    this.error = null;
    this.cache.clear();
    this.store.data.key = next ? (await safeStorage.encryptStringAsync(next)).toString('base64') : '';
    this.store.save();
    this.emit('change');
    return null;
  }

  /** Тип угрозы или null. При сбое сети страницу не блокируем, но ошибку показываем в настройках. */
  async check(url: string, isFrame: boolean): Promise<string | null> {
    // Списки на этом компьютере отвечают сразу и без сети.
    const known = this.lists.check(url);
    if (known) return known;
    await this.loaded;
    if (!this.key) return null;
    const hashes = expressions(url).map(sha256);
    const now = Date.now();
    const missing = hashes.filter((h) => (this.cache.get(prefix(h))?.expires ?? 0) <= now);
    if (missing.length) {
      try {
        await this.query(missing, this.key);
        this.setError(null);
      } catch (e) {
        this.setError((e as Error).message);
        return null;
      }
    }
    for (const h of hashes) {
      const found = this.cache.get(prefix(h))?.matches.get(h.toString('hex')) ?? [];
      const hit = found.find((m) => isFrame || !m.frameOnly);
      if (hit) return hit.threat;
    }
    return null;
  }

  private setError(error: string | null): void {
    if (this.error === error) return;
    this.error = error;
    this.emit('change');
  }

  private async query(hashes: Buffer[], key: string): Promise<void> {
    const prefixes = [...new Set(hashes.map(prefix))];
    const params = new URLSearchParams({ key, alt: 'json' });
    for (const p of prefixes) params.append('hashPrefixes', Buffer.from(p, 'hex').toString('base64'));

    let res: Response;
    try {
      res = await this.service.fetch(`${ENDPOINT}?${params}`, {
        credentials: 'omit',
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new Error('Нет связи с Google Safe Browsing');
    }
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new Error('Google не принял ключ. Проверьте его и включён ли Safe Browsing API в проекте');
    }
    if (res.status === 429) throw new Error('Превышена квота Google Safe Browsing');
    if (!res.ok) throw new Error(`Google Safe Browsing ответил ошибкой ${res.status}`);

    const body = (await res.json()) as ApiResponse;
    const seconds = parseFloat(body.cacheDuration ?? '300') || 300;
    const expires = Date.now() + Math.min(seconds * 1000, MAX_CACHE_MS);
    if (this.cache.size > MAX_CACHE_ENTRIES) this.cache.clear();
    for (const p of prefixes) this.cache.set(p, { expires, matches: new Map() });
    for (const { fullHash, fullHashDetails = [] } of body.fullHashes ?? []) {
      const hash = Buffer.from(fullHash, 'base64');
      const matches = fullHashDetails
        .filter(
          (d) =>
            THREATS.has(d.threatType ?? '') &&
            // CANARY не для блокировки, незнакомые признаки по документации отбрасываем.
            (d.attributes ?? []).every((a) => a === 'FRAME_ONLY'),
        )
        .map((d) => ({ threat: d.threatType!, frameOnly: Boolean(d.attributes?.length) }));
      if (matches.length) this.cache.get(prefix(hash))?.matches.set(hash.toString('hex'), matches);
    }
  }
}

const prefix = (hash: Buffer): string => hash.subarray(0, 4).toString('hex');
