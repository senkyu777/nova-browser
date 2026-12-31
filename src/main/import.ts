import { dialog, type BaseWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ImportSource, OldExtension, PasswordFile } from '../shared/types';
import { iconOf, localize, readManifest } from './extensions/manifest';
import type { BookmarkStore, HistoryStore } from './library';
import type { Passwords } from './passwords';

const BROWSERS = {
  chrome: { name: 'Google Chrome', dir: ['Google', 'Chrome', 'User Data'] },
  edge: { name: 'Microsoft Edge', dir: ['Microsoft', 'Edge', 'User Data'] },
} as const;
type BrowserId = keyof typeof BROWSERS;

const HISTORY_ROWS = 8000;
const CSV_LIMIT = 20 * 1024 * 1024;
/** Chromium считает время в микросекундах с 1601 года. */
const EPOCH_MS = 11_644_473_600_000;

const rootOf = (id: BrowserId): string => join(process.env.LOCALAPPDATA ?? '', ...BROWSERS[id].dir);
const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

async function json(path: string): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = JSON.parse(await readFile(path, 'utf8'));
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Перенос из Chrome и Edge. Читает только закладки, историю и список
 * расширений. Базы паролей и cookie Nova не открывает: пароли берутся из файла,
 * который человек сам выгрузил из прежнего браузера.
 */
export class Importer {
  /** Файл с паролями, который предлагаем удалить. */
  private file = '';

  constructor(
    private readonly bookmarks: BookmarkStore,
    private readonly history: HistoryStore,
    private readonly passwords: Passwords,
  ) {}

  async sources(): Promise<ImportSource[]> {
    const out: ImportSource[] = [];
    for (const id of Object.keys(BROWSERS) as BrowserId[]) {
      const root = rootOf(id);
      const names = await readdir(root).catch(() => [] as string[]);
      const profiles: ImportSource['profiles'] = [];
      const state = (await json(join(root, 'Local State')))?.profile as { info_cache?: Record<string, { name?: unknown }> } | undefined;
      for (const dir of names) {
        if (dir !== 'Default' && !/^Profile \d+$/.test(dir)) continue;
        if (!(await exists(join(root, dir, 'Preferences')))) continue;
        const name = state?.info_cache?.[dir]?.name;
        profiles.push({ id: dir, name: typeof name === 'string' && name ? name : dir });
      }
      if (profiles.length) out.push({ id, name: BROWSERS[id].name, profiles });
    }
    return out;
  }

  /** Папка профиля, только из найденных самой Nova. */
  private async folder(browser: string, profile: string): Promise<string | null> {
    const source = (await this.sources()).find((s) => s.id === browser);
    return source?.profiles.some((p) => p.id === profile) ? join(rootOf(source.id), profile) : null;
  }

  async run(browser: string, profile: string, what: { bookmarks: boolean; history: boolean }): Promise<{ ok: boolean; text: string }> {
    const dir = await this.folder(browser, profile);
    if (!dir) return { ok: false, text: 'Профиль не найден' };
    const done: string[] = [];
    const failed: string[] = [];
    if (what.bookmarks) {
      const count = await this.takeBookmarks(dir);
      if (count === null) failed.push('Закладок в этом профиле нет или файл не читается.');
      else done.push(count ? `Новых закладок: ${count}.` : 'Все закладки уже есть в Nova.');
    }
    if (what.history) {
      const count = await this.takeHistory(dir);
      if (count === null) failed.push('История не прочиталась. Закройте прежний браузер и попробуйте ещё раз.');
      else done.push(count ? `Страниц в историю: ${count}.` : 'Вся история уже есть в Nova.');
    }
    return { ok: !failed.length, text: [...done, ...failed].join(' ') };
  }

  private async takeBookmarks(dir: string): Promise<number | null> {
    const roots = (await json(join(dir, 'Bookmarks')))?.roots;
    if (typeof roots !== 'object' || roots === null) return null;
    const have = new Set(this.bookmarks.list().map((b) => b.url));
    const items: Parameters<BookmarkStore['merge']>[0] = [];
    const walk = (node: unknown): void => {
      const n = node as { type?: string; url?: unknown; name?: unknown; date_added?: unknown; children?: unknown } | null;
      if (n?.type === 'url' && typeof n.url === 'string' && /^https?:/i.test(n.url) && !have.has(n.url)) {
        have.add(n.url);
        const time = Math.round(Number(n.date_added) / 1000 - EPOCH_MS);
        items.push({ url: n.url, value: { title: String(n.name ?? ''), favicon: null, time: time > 0 ? time : 0 } });
      }
      if (Array.isArray(n?.children)) n.children.forEach(walk);
    };
    Object.values(roots).forEach(walk);
    if (items.length) this.bookmarks.merge(items);
    return items.length;
  }

  /** Работает с копией: открытый браузер держит свою базу занятой. */
  private async takeHistory(dir: string): Promise<number | null> {
    const temp = join(tmpdir(), `nova-import-${randomUUID()}`);
    let db: DatabaseSync | null = null;
    try {
      await mkdir(temp);
      await copyFile(join(dir, 'History'), join(temp, 'History'));
      for (const tail of ['-journal', '-wal']) await copyFile(join(dir, `History${tail}`), join(temp, `History${tail}`)).catch(() => {});
      db = new DatabaseSync(join(temp, 'History'));
      const rows = db
        .prepare(
          `SELECT url, title, CAST(last_visit_time / 1000 AS INTEGER) - ${EPOCH_MS} AS time FROM urls
           WHERE hidden = 0 AND last_visit_time > 0 AND url LIKE 'http%' ORDER BY last_visit_time DESC LIMIT ${HISTORY_ROWS}`,
        )
        .all() as { url: string; title: string | null; time: number }[];
      return this.history.include(rows.map((r) => ({ url: r.url, title: r.title ?? '', time: r.time })));
    } catch (e) {
      console.error('Перенос истории:', e instanceof Error ? e.message : 'ошибка');
      return null;
    } finally {
      db?.close();
      await rm(temp, { recursive: true, force: true }).catch(() => {});
    }
  }

  // ---------- Пароли из файла ----------

  /** null: человек передумал выбирать файл. */
  async takePasswords(window: BaseWindow): Promise<PasswordFile | null> {
    const { filePaths } = await dialog.showOpenDialog(window, {
      title: 'Файл с паролями',
      properties: ['openFile'],
      filters: [{ name: 'Пароли из браузера', extensions: ['csv'] }],
    });
    const path = filePaths[0];
    if (!path) return null;
    this.file = '';
    const fail = (text: string): PasswordFile => ({ ok: false, text, file: '' });
    if ((await stat(path)).size > CSV_LIMIT) return fail('Файл слишком большой');
    const [head = [], ...rows] = parseCsv(await readFile(path, 'utf8'));
    const column = (...names: string[]): number => head.findIndex((h) => names.includes(h.trim().toLowerCase()));
    const [url, username, password] = [column('url', 'website'), column('username', 'login'), column('password')];
    if (url < 0 || username < 0 || password < 0) return fail('Это не файл с паролями из Chrome или Edge');
    const r = await this.passwords.include(rows.map((c) => ({ url: c[url] ?? '', username: c[username] ?? '', password: c[password] ?? '' })));
    this.file = path;
    const text = [
      `Добавлено паролей: ${r.added}.`,
      r.same ? `Уже были в Nova: ${r.same}.` : '',
      r.kept ? `Другой пароль уже сохранён в Nova: ${r.kept}, он остался прежним.` : '',
      r.skipped ? `Пропущено: ${r.skipped}. Nova хранит пароли только для сайтов с HTTPS, без приложений и пустых строк.` : '',
    ];
    return { ok: true, text: text.filter(Boolean).join(' '), file: basename(path) };
  }

  /** Удаляет выбранный файл мимо корзины: пароли в нём не зашифрованы. */
  async dropFile(): Promise<string | null> {
    if (!this.file) return 'Файл уже удалён';
    try {
      await rm(this.file);
      this.file = '';
      return null;
    } catch {
      return 'Файл не удалился: он открыт в другой программе или защищён от записи. Удалите его сами';
    }
  }

  // ---------- Расширения ----------

  /** Что стояло в прежнем браузере. Файлы расширений Nova не берёт, их ставит магазин. */
  async extensions(browser: string, profile: string): Promise<OldExtension[]> {
    const dir = await this.folder(browser, profile);
    if (!dir) return [];
    const known: Record<string, { was_installed_by_default?: boolean; location?: number }> = {};
    for (const file of ['Preferences', 'Secure Preferences']) {
      const part = (await json(join(dir, file)))?.extensions as { settings?: object } | undefined;
      Object.assign(known, part?.settings);
    }
    const out: OldExtension[] = [];
    for (const id of await readdir(join(dir, 'Extensions')).catch(() => [] as string[])) {
      if (!/^[a-p]{32}$/.test(id)) continue;
      // Части самого браузера и то, что он поставил сам.
      if (known[id]?.was_installed_by_default || [5, 10].includes(known[id]?.location ?? 0)) continue;
      const versions = await readdir(join(dir, 'Extensions', id)).catch(() => [] as string[]);
      const path = join(dir, 'Extensions', id, versions.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1) ?? '');
      const m = await readManifest(path);
      if (!m || 'theme' in m || 'app' in m) continue;
      const update = String((m as { update_url?: unknown }).update_url ?? '');
      const name = (await localize(path, m, m.name)) || id;
      out.push({ id, name, icon: await iconOf(path, m), store: !update.includes('edge.microsoft.com'), old: m.manifest_version < 3 });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }
}

/** Разбор CSV: кавычки, запятые и переносы строк внутри значений. */
export function parseCsv(source: string): string[][] {
  const text = source.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endRow = (): void => {
    row.push(cell);
    if (row.length > 1 || row[0]) rows.push(row);
    row = [];
    cell = '';
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[++i]!;
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n') endRow();
    else if (c !== '\r' || text[i + 1] !== '\n') cell += c;
  }
  endRow();
  return rows;
}
