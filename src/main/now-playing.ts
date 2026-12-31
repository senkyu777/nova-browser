import { ipcMain, type WebContents, type WebFrameMain } from 'electron';
import type { LyricsState, MusicView, Song } from '../shared/music';
import type { Browser } from './browser';
import { Lyrics, LYRICS_URL } from './lyrics';
import { loadPicture } from './site-icon';
import type { Tab } from './tabs';

/** Обложка на главной показывается размером до 148 точек, на экране с масштабом 200% это 296. */
const ART_SIDE = 300;

interface Report {
  kind: 'music' | 'video' | '';
  /** На странице звучала музыка, сейчас она может стоять на паузе. */
  music: boolean;
  title: string;
  artist: string;
  album: string;
  art: string;
  paused: boolean;
  position: number;
  duration: number;
  rate: number;
  at: number;
}

const cleanText = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, max) : '';

/** Самая маленькая из достаточно больших обложек. */
function pickArt(raw: unknown): string {
  const all = (Array.isArray(raw) ? raw.slice(0, 20) : [])
    .map((a: { src?: unknown; sizes?: unknown } | null) => ({ src: String(a?.src ?? ''), side: Number.parseInt(String(a?.sizes ?? ''), 10) || 0 }))
    .filter((a) => /^(https?:\/\/|data:image\/)/i.test(a.src))
    .sort((a, b) => a.side - b.side);
  return (all.find((a) => a.side >= ART_SIDE) ?? all.at(-1))?.src ?? '';
}

/** Сообщение пришло со страницы сайта, верить ему нельзя. */
function clean(raw: unknown): Report | null {
  if (typeof raw !== 'string' || raw.length > 3_000_000) return null;
  try {
    const r = JSON.parse(raw) as Partial<Record<keyof Report, unknown>>;
    const num = (v: unknown, max: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(max, v)) : 0);
    const now = Date.now();
    return {
      kind: r.kind === 'music' || r.kind === 'video' ? r.kind : '',
      music: r.music === true,
      title: cleanText(r.title, 200),
      artist: cleanText(r.artist, 200),
      album: cleanText(r.album, 200),
      art: pickArt(r.art),
      paused: r.paused === true,
      position: num(r.position, 360_000),
      duration: num(r.duration, 360_000),
      rate: num(r.rate, 16) || 1,
      at: Math.abs(num(r.at, 1e15) - now) < 5000 ? num(r.at, 1e15) : now,
    };
  } catch {
    return null;
  }
}

/** Что звучит во вкладках: по нему панель решает, рисовать ли визуализер, а главная показывает песню. */
export class NowPlaying {
  private readonly pages = new WeakMap<WebContents, Map<WebFrameMain, Report>>();
  private readonly lyrics: Lyrics;
  private song: (Song & { key: string }) | null = null;
  private rev = 0;

  constructor(private readonly b: Browser) {
    this.lyrics = new Lyrics(b.service);
    ipcMain.on('nova:media', (e, raw: unknown) => {
      const report = clean(raw);
      const frame = e.senderFrame;
      if (!report || !frame || !b.tabs.byContents(e.sender.id)) return;
      let frames = this.pages.get(e.sender);
      if (!frames) {
        this.pages.set(e.sender, (frames = new Map()));
        this.follow(e.sender);
      }
      const before = frames.get(frame)?.kind;
      frames.set(frame, report);
      if (before !== report.kind) b.touch();
      this.changed();
    });
  }

  private readonly followed = new WeakSet<WebContents>();

  /** Страница сменилась или закрылась: песня с прошлой больше не звучит. */
  private follow(wc: WebContents): void {
    if (this.followed.has(wc)) return;
    this.followed.add(wc);
    wc.on('did-frame-navigate', (_e, _url, _code, _text, main, processId, routingId) => {
      const frames = this.pages.get(wc);
      if (!frames) return;
      if (main) frames.clear();
      else for (const f of frames.keys()) if (f.isDestroyed() || (f.processId === processId && f.routingId === routingId)) frames.delete(f);
      this.changed();
    });
    wc.once('destroyed', () => {
      this.pages.delete(wc);
      this.changed();
    });
  }

  private reports(tab: Tab): Report[] {
    if (tab.wc.isDestroyed()) return [];
    const frames = this.pages.get(tab.wc);
    if (!frames) return [];
    for (const frame of frames.keys()) if (frame.isDestroyed()) frames.delete(frame);
    return [...frames.values()];
  }

  /** Во вкладке играет музыка, а не плеер с видео. */
  music(tab: Tab): boolean {
    const all = this.reports(tab);
    return all.some((r) => r.kind === 'music') && !all.some((r) => r.kind === 'video');
  }

  private current(): { tab: Tab; report: Report } | null {
    const all = this.b.tabs.list.flatMap((tab) => {
      const reports = this.reports(tab);
      return reports.some((r) => r.kind === 'video') ? [] : reports.filter((r) => r.music).map((report) => ({ tab, report }));
    });
    const fresh = (a: { report: Report }, b: { report: Report }): number => Number(a.report.paused) - Number(b.report.paused) || b.report.at - a.report.at;
    return all.sort(fresh)[0] ?? null;
  }

  /** Главной странице есть что показать. */
  changed(): void {
    const now = this.b.settings.data.homeMusic ? this.current() : null;
    if (!now && !this.song) return;
    if (now) this.take(now.tab, now.report);
    else this.song = null;
    this.b.sendPages('music', 'home');
  }

  private take(tab: Tab, r: Report): void {
    const title = r.title || cleanText(tab.wc.getTitle(), 200);
    const key = JSON.stringify([tab.wc.id, title, r.artist, r.art]);
    if (this.song?.key === key) {
      // Альбом и длительность приходят позже названия, а разрешение искать слова человек даёт потом.
      if (this.song.state === 'off' || this.song.state === 'blocked') void this.words(tab, r);
      return;
    }
    const song = (this.song = { key, title, artist: r.artist, art: null, state: 'off' as LyricsState, lines: [], timed: true, more: false });
    this.rev++;
    if (r.art) {
      void loadPicture(r.art, tab.wc.session).then((art) => {
        if (art && this.song === song) this.update({ art });
      });
    }
    void this.words(tab, r);
  }

  /** Человек разрешил второй сервис: ищем слова этой песни ещё раз. */
  again(): void {
    const now = this.current();
    if (now && this.song) void this.words(now.tab, now.report);
  }

  private async words(tab: Tab, r: Report): Promise<void> {
    const song = this.song!;
    if (!this.b.settings.data.lyrics) return this.state('off');
    // Запрос идёт напрямую. Если сама вкладка идёт через Tor, VPN или прокси, он выдал бы настоящий адрес.
    if (!this.b.direct(tab, LYRICS_URL)) return this.state('blocked');
    if (!r.title) return this.state('none');
    this.state('loading');
    try {
      // Длительность у нового трека появляется не сразу, а без неё легко взять слова от другой записи.
      const length = async (): Promise<number> => {
        let { duration } = r;
        for (let i = 0; i < 30 && !duration && this.song === song; i++) {
          await new Promise((done) => setTimeout(done, 100));
          duration = this.current()?.report.duration ?? 0;
        }
        return duration;
      };
      const { lines, timed } = await this.lyrics.find(r, length, this.b.settings.data.lyricsMore);
      if (this.song === song) this.update({ lines, timed, state: lines.length ? 'ready' : 'none' });
    } catch {
      if (this.song === song) this.state('error');
    }
  }

  private state(state: LyricsState): void {
    if (this.song?.state !== state) this.update({ state });
  }

  private update(patch: Partial<Song>): void {
    Object.assign(this.song!, patch);
    this.rev++;
    this.b.sendPages('music', 'home');
  }

  /** Полосы спектра от панели: рисунок под словами. */
  levels(raw: unknown): void {
    const tab = this.b.tabs.active;
    if (!(raw instanceof Uint8Array) || raw.length > 64 || !tab || tab.wc.isDestroyed()) return;
    if (tab.wc.getURL().startsWith('nova://home/')) tab.wc.send('nova:levels', raw);
  }

  /** known: какую песню страница уже знает. Обложку и слова второй раз не посылаем. */
  view(known: number): MusicView | null {
    const now = this.b.settings.data.homeMusic ? this.current() : null;
    if (!now || !this.song) return null;
    const { paused, position, duration, rate, at } = now.report;
    const { title, artist, art, state, lines, timed } = this.song;
    const more = state === 'none' && !this.b.settings.data.lyricsMore;
    return { rev: this.rev, paused, position, duration, rate, at, song: known === this.rev ? null : { title, artist, art, state, lines, timed, more } };
  }
}
