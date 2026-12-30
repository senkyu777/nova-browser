import type { Session } from 'electron';
import type { LyricLine } from '../shared/music';

const SERVICE = 'https://lrclib.net/api';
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

/** Слова песен из открытого сервиса LRCLIB. Уходят название, исполнитель, альбом и длительность, без cookie и адреса страницы. */
export class Lyrics {
  private readonly kept = new Map<string, LyricLine[]>();

  constructor(private readonly service: Session) {}

  /** Пустой список: слов со временем нет. Ошибка: сервис не ответил. */
  async find(track: Track): Promise<LyricLine[]> {
    const key = JSON.stringify([track.title, track.artist, Math.round(track.duration)]);
    const old = this.kept.get(key);
    if (old) return old;
    const artist = track.artist.split(/,|;| & | feat\.? | ft\.? /i)[0]!.trim();
    const exact = track.album && track.duration ? await this.ask('get', { track_name: track.title, artist_name: track.artist, album_name: track.album, duration: String(Math.round(track.duration)) }) : null;
    let lines = this.read(exact as Found | null);
    if (!lines.length) {
      const list = await this.ask('search', { track_name: plain(track.title), artist_name: artist });
      const fit = (Array.isArray(list) ? (list as Found[]) : []).filter((f) => !track.duration || Math.abs(Number(f?.duration) - track.duration) <= NEAR_SECONDS);
      for (const f of [...fit.filter((x) => x.hasWordSync === true), ...fit]) if ((lines = this.read(f)).length) break;
    }
    this.kept.set(key, lines);
    if (this.kept.size > KEEP) this.kept.delete(this.kept.keys().next().value!);
    return lines;
  }

  private read(found: Found | null): LyricLine[] {
    if (!found || found.instrumental === true) return [];
    const words = found.hasWordSync === true && typeof found.lyricsfile === 'string' ? parseWords(found.lyricsfile) : [];
    return words.length ? words : typeof found.syncedLyrics === 'string' ? parseLrc(found.syncedLyrics) : [];
  }

  private async ask(what: string, query: Record<string, string>): Promise<unknown> {
    const res = await this.service.fetch(`${SERVICE}/${what}?${new URLSearchParams(query)}`, {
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
