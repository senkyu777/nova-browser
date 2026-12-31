import type { Session } from 'electron';
import type { LyricLine } from '../shared/music';

const SERVICE = 'https://lrclib.net/api';
/** Второй сервис: только текст, без времени. */
const SECOND = 'https://api.lyrics.ovh/v1';
export const LYRICS_URL = `${SERVICE}/get`;
const WAIT_MS = 10_000;
const LIMIT = 2 * 1024 * 1024;
const KEEP = 40;
/** Другая запись той же песни: слова в ней пойдут не в такт. */
const NEAR_SECONDS = 3;

export interface Track {
  title: string;
  artist: string;
  album: string;
  duration: number;
}

interface Found {
  trackName?: unknown;
  artistName?: unknown;
  plainLyrics?: unknown;
  duration?: unknown;
  instrumental?: unknown;
  hasWordSync?: unknown;
  syncedLyrics?: unknown;
  lyricsfile?: unknown;
}

/** «[01:23.45] строка», внутри бывают метки слов <01:24.00>. */
export function parseLrc(text: string): LyricLine[] {
  const out: LyricLine[] = [];
  const time = (m: string, s: string): number => Number(m) * 60 + Number(s);
  for (const raw of text.split(/\r?\n/)) {
    const marks = [...raw.matchAll(/\[(\d{1,3}):(\d{1,2}(?:\.\d{1,3})?)\]/g)];
    if (!marks.length) continue;
    const body = raw.replace(/^(\s*\[[^\]]*\])+/, '');
    const words = [...body.matchAll(/<(\d{1,3}):(\d{1,2}(?:\.\d{1,3})?)>([^<]*)/g)].map((w) => ({ at: time(w[1]!, w[2]!), text: w[3]! })).filter((w) => w.text.trim());
    const line = body.replace(/<[^>]*>/g, '').trim().slice(0, 300);
    for (const m of marks) out.push({ at: time(m[1]!, m[2]!), text: line, ...(words.length && marks.length === 1 ? { words } : {}) });
  }
  return out.sort((a, b) => a.at - b.at).slice(0, 600);
}

const scalar = (v: string): string => {
  if (v.startsWith("'") && v.endsWith("'") && v.length > 1) return v.slice(1, -1).replaceAll("''", "'");
  if (!v.startsWith('"')) return v;
  try {
    return String(JSON.parse(v));
  } catch {
    return v.slice(1, -1);
  }
};

/** Слова со своим временем из файла LRCLIB. Это YAML, но нужны из него только список words и время. */
export function parseWords(file: string): LyricLine[] {
  const out: LyricLine[] = [];
  let words: { at: number; text: string }[] | null = null;
  let text: string | null = null;
  const close = (): void => {
    if (words?.length) out.push({ at: words[0]!.at, text: words.map((w) => w.text).join('').trim().slice(0, 300), words: words.slice(0, 80) });
    words = null;
    text = null;
  };
  let inside = false;
  for (const raw of file.split(/\r?\n/)) {
    if (/^\S/.test(raw) && !raw.startsWith('- ')) {
      close();
      inside = raw.startsWith('lines:');
      continue;
    }
    if (!inside) continue;
    if (raw.startsWith('- ')) {
      close();
      continue;
    }
    if (/^ {2}words:\s*$/.test(raw)) {
      words = [];
      continue;
    }
    if (!words) continue;
    const word = /^ {2,4}- text: ?(.*)$/.exec(raw);
    if (word) text = scalar(word[1]!);
    const start = /^ {4,6}start_ms: (\d+)$/.exec(raw);
    if (start && text !== null) {
      words.push({ at: Number(start[1]) / 1000, text });
      text = null;
    }
  }
  close();
  return out.slice(0, 600);
}

/** «Песня (Official Video)» и «Песня - 2011 Remaster» ищем как «Песня». */
export const plain = (title: string): string =>
  title
    .replace(/\s*[([][^)\]]*(official|video|audio|lyric|remaster|visuali[sz]er|клип|премьера|feat\.?|ft\.?)[^)\]]*[)\]]/gi, '')
    .replace(/\s+-\s+[^-]*(remaster|version|edit|mix)[^-]*$/i, '')
    .trim() || title;

/** «КиноVEVO» и «Кино - Topic»: так каналы YouTube подписывают исполнителя. */
const singer = (artist: string): string =>
  artist
    .split(/,|;| & | feat\.? | ft\.? /i)[0]!
    .replace(/\s*-\s*topic$|vevo$|\s+official$/i, '')
    .trim();

interface Name {
  title: string;
  artist: string;
}

/** Как могут звать песню. У клипов исполнитель часто стоит в самом названии: «Кино - Группа крови». */
export function names(track: { title: string; artist: string }): Name[] {
  const title = plain(track.title);
  const artist = singer(track.artist);
  const [first, ...rest] = title.split(/\s+[-–—]\s+/);
  const parted = rest.length ? [{ title: rest.join(' - ').replace(/^["«“]|["»”]$/g, ''), artist: singer(first!) }] : [];
  return [...(artist ? [{ title, artist }] : []), ...parted].filter((n) => n.title && n.artist);
}

const bare = (text: unknown): string => String(text ?? '').toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}\p{N}]+/gu, '');
/** Поиск по словам приносит и чужие песни: название и исполнитель должны совпасть. */
const same = (f: Found, n: Name): boolean => {
  const near = (a: string, b: string): boolean => a !== '' && b !== '' && (a.includes(b) || b.includes(a));
  return near(bare(f.trackName), bare(n.title)) && near(bare(f.artistName), bare(n.artist));
};

/** Текст без времени: строки расходятся по песне равномерно, длинным достаётся больше. */
export function spread(text: string, duration: number): LyricLine[] {
  const rows = text.split(/\r?\n/).map((l) => l.trim().slice(0, 300)).filter(Boolean).slice(0, 300);
  const weight = rows.map((l) => 12 + l.length);
  const total = weight.reduce((a, b) => a + b, 0);
  const [from, long] = [duration * 0.06, duration * 0.88];
  let done = 0;
  return rows.map((l, i) => {
    const at = from + (done / total) * long;
    done += weight[i]!;
    return { at, text: l };
  });
}

export interface Words {
  lines: LyricLine[];
  /** false: время строк примерное. */
  timed: boolean;
}

/**
 * Слова песен. Сначала LRCLIB, у него есть время строк. more: если там пусто, спросить
 * lyrics.ovh, там только текст. Уходят название и исполнитель, в LRCLIB ещё альбом и
 * длительность, без cookie и адреса страницы.
 */
export class Lyrics {
  private readonly kept = new Map<string, Words>();

  constructor(private readonly service: Session) {}

  /** Пустой список: слов нет. Ошибка: сервис не ответил. length: длительность у нового трека известна не сразу. */
  async find(track: Omit<Track, 'duration'>, length: () => Promise<number>, more: boolean): Promise<Words> {
    const all = names(track);
    if (!all.length) return { lines: [], timed: false };
    const fail: unknown[] = [];
    const quiet = (p: Promise<unknown>): Promise<unknown> => p.catch((e: unknown) => (fail.push(e), null));
    // Поиск начинается сразу, пока длительность ещё не пришла.
    const early = quiet(this.ask('search', { track_name: all[0]!.title, artist_name: all[0]!.artist }));
    const duration = await length();
    const key = JSON.stringify([track.title, track.artist, Math.round(duration), more]);
    const old = this.kept.get(key);
    if (old) return old;

    const exact = track.album && duration ? quiet(this.ask('get', { track_name: track.title, artist_name: track.artist, album_name: track.album, duration: String(Math.round(duration)) })) : null;
    const seen: Found[] = [];
    const best = (list: unknown): LyricLine[] => {
      const fresh = (Array.isArray(list) ? (list as Found[]) : []).filter((f) => typeof f === 'object' && f !== null);
      seen.push(...fresh);
      const fit = fresh.filter((f) => !duration || Math.abs(Number(f.duration) - duration) <= NEAR_SECONDS);
      for (const f of [...fit.filter((x) => x.hasWordSync === true), ...fit]) {
        const lines = this.read(f);
        if (lines.length) return lines;
      }
      return [];
    };
    let lines = this.read((await exact) as Found | null);
    if (!lines.length) lines = best(await early);
    for (const n of all) {
      if (lines.length) break;
      const list = await quiet(this.ask('search', { q: `${n.artist} ${n.title}` }));
      lines = best(Array.isArray(list) ? (list as Found[]).filter((f) => same(f, n)) : null);
    }
    let found: Words = { lines, timed: true };
    if (!lines.length) {
      // Запись другой длины: время не подойдёт, а текст тот же.
      const text = seen.map((f) => f.plainLyrics).find((t): t is string => typeof t === 'string' && t.trim() !== '') ?? (more ? await this.second(all, quiet) : '');
      found = { lines: spread(text, duration || 210), timed: false };
    }
    // Сервис не ответил: в следующий раз спросим ещё раз.
    if (!found.lines.length && fail.length) throw fail[0];
    this.kept.set(key, found);
    if (this.kept.size > KEEP) this.kept.delete(this.kept.keys().next().value!);
    return found;
  }

  private async second(all: Name[], quiet: (p: Promise<unknown>) => Promise<unknown>): Promise<string> {
    for (const n of all) {
      const reply = (await quiet(this.load(`${SECOND}/${encodeURIComponent(n.artist)}/${encodeURIComponent(n.title)}`))) as { lyrics?: unknown } | null;
      // Первой строкой сервис иногда пишет, чья это песня.
      if (typeof reply?.lyrics === 'string' && reply.lyrics.trim()) return reply.lyrics.replace(/^Paroles de la chanson .*\r?\n/, '');
    }
    return '';
  }

  private read(found: Found | null): LyricLine[] {
    if (!found || found.instrumental === true) return [];
    const words = found.hasWordSync === true && typeof found.lyricsfile === 'string' ? parseWords(found.lyricsfile) : [];
    return words.length ? words : typeof found.syncedLyrics === 'string' ? parseLrc(found.syncedLyrics) : [];
  }

  private ask(what: string, query: Record<string, string>): Promise<unknown> {
    return this.load(`${SERVICE}/${what}?${new URLSearchParams(query)}`);
  }

  private async load(url: string): Promise<unknown> {
    const res = await this.service.fetch(url, {
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(WAIT_MS),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(String(res.status));
    const text = await res.text();
    if (text.length > LIMIT) throw new Error('слишком большой ответ');
    return JSON.parse(text);
  }
}
