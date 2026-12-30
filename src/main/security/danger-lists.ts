import { app, type Session } from 'electron';
import { EventEmitter } from 'node:events';
import { readFileSync, statSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DangerList } from '../../shared/types';
import { hostOf } from '../address';
import type { SettingsStore } from '../settings';

/** Списки сами обновляются два раза в сутки, чаще спрашивать незачем. */
const REFRESH_MS = 12 * 60 * 60_000;
const RETRY_MS = 10 * 60_000;

const LISTS: { id: DangerList['id']; threat: string; url: string }[] = [
  { id: 'phishing', threat: 'SOCIAL_ENGINEERING', url: 'https://malware-filter.gitlab.io/malware-filter/phishing-filter-hosts.txt' },
  { id: 'malware', threat: 'MALWARE', url: 'https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-hosts-online.txt' },
];

/**
 * Бесплатные списки опасных сайтов. Лежат на компьютере, поэтому адреса, которые
 * открывает человек, никуда не отправляются.
 */
export class DangerLists extends EventEmitter<{ change: [] }> {
  private readonly hosts = new Map<string, Set<string>>();
  private readonly times = new Map<string, number>();
  private readonly failed = new Set<string>();
  private readonly dir = join(app.getPath('userData'), 'nova', 'danger');

  constructor(
    private readonly settings: SettingsStore,
    private readonly service: Session,
  ) {
    super();
  }

  /** Сохранённые списки читаются до первой вкладки. */
  start(): void {
    for (const { id } of LISTS) {
      try {
        const file = this.file(id);
        this.hosts.set(id, parse(readFileSync(file, 'utf8')));
        this.times.set(id, statSync(file).mtimeMs);
      } catch {
        /* ещё не скачан */
      }
    }
    void this.refresh();
    setInterval(() => void this.refresh(), RETRY_MS).unref();
  }

  get view(): DangerList[] {
    return LISTS.map(({ id }) => ({
      id,
      on: this.settings.data.dangerLists.includes(id),
      count: this.hosts.get(id)?.size ?? 0,
      updatedAt: this.times.get(id) ?? 0,
      failed: this.failed.has(id),
    }));
  }

  get ready(): boolean {
    return this.view.some((l) => l.on && l.count > 0);
  }

  check(url: string): string | null {
    const host = hostOf(url).replace(/^www\./, '');
    const found = LISTS.find(({ id }) => this.settings.data.dangerLists.includes(id) && this.hosts.get(id)?.has(host));
    return found?.threat ?? null;
  }

  async refresh(): Promise<void> {
    await Promise.all(
      LISTS.map(async ({ id, url }) => {
        if (!this.settings.data.dangerLists.includes(id) || Date.now() - (this.times.get(id) ?? 0) < REFRESH_MS) return;
        try {
          const res = await this.service.fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(60_000) });
          const text = res.ok ? await res.text() : '';
          const hosts = parse(text);
          // Пустой ответ или страница с ошибкой не должны затереть прошлую копию.
          if (hosts.size < 50) throw new Error('не похоже на список');
          await mkdir(this.dir, { recursive: true });
          await writeFile(`${this.file(id)}.tmp`, text);
          await rename(`${this.file(id)}.tmp`, this.file(id));
          this.hosts.set(id, hosts);
          this.times.set(id, Date.now());
          this.failed.delete(id);
        } catch {
          this.failed.add(id);
        }
        this.emit('change');
      }),
    );
  }

  private file(id: string): string {
    return join(this.dir, `${id}.txt`);
  }
}

const parse = (text: string): Set<string> =>
  new Set([...text.matchAll(/^0\.0\.0\.0[ \t]+([a-z0-9._-]+)/gim)].map((m) => m[1]!.toLowerCase().replace(/^www\./, '')).filter((host) => host !== '0.0.0.0'));
