import type { LyricLine, LyricsState, MusicView, Song } from '../../shared/music';
import { $, h, icon } from '../shared/dom';
import { cssColor } from '../shared/look';
import { call, onLevels } from '../shared/page';

const NOTES: Record<Exclude<LyricsState, 'ready' | 'off'>, string> = {
  loading: 'Ищу слова…',
  none: 'Слов к этой песне нет',
  error: 'Сервис со словами не ответил',
  blocked: 'Вкладка с музыкой идёт через Tor, VPN или прокси, поэтому слова не ищутся',
};
/** Строка загорается чуть раньше голоса: иначе кажется, что она опаздывает. */
const EARLY = 0.15;

/** Песня из другой вкладки: обложка, название и слова, которые сейчас поют. */
export class Music {
  private readonly root = $('#music');
  private readonly bars = h('canvas', { class: 'bars', 'aria-hidden': 'true' });
  private readonly cover = h('div', { class: 'cover' });
  private readonly title = h('b', { class: 'title' });
  private readonly artist = h('span', { class: 'artist' });
  private readonly body = h('div', { class: 'body' });
  private view: MusicView | null = null;
  private song: Song | null = null;
  private lines: { line: LyricLine; el: HTMLElement; words: HTMLElement[] }[] = [];
  private roll: HTMLElement | null = null;
  private now = -2;
  private raf = 0;
  private request = 0;
  private levels: Uint8Array = new Uint8Array(0);
  private heardAt = 0;
  private enabled = true;
  private ready = false;

  constructor() {
    this.root.append(this.bars, this.cover, h('div', { class: 'about' }, this.title, this.artist, this.body));
    onLevels((levels) => {
      this.levels = levels;
      this.heardAt = performance.now();
    });
    addEventListener('resize', () => this.place(false));
  }

  /** ready: заставка уже ушла, место надписи свободно. */
  setup(enabled: boolean, ready: boolean): void {
    this.enabled = enabled;
    this.ready = ready;
    void this.load();
  }

  async load(): Promise<void> {
    const mine = ++this.request;
    const view = this.enabled && this.ready ? await call<MusicView | null>('music', this.song ? (this.view?.rev ?? -1) : -1) : null;
    if (mine !== this.request) return;
    this.view = view;
    if (view?.song) this.draw(view.song);
    const on = view !== null && this.song !== null;
    if (!on) this.song = null;
    this.root.hidden = !on;
    document.documentElement.classList.toggle('music', on);
    this.root.classList.toggle('paused', view?.paused === true);
    if (on && !this.raf) {
      this.now = -2;
      this.place(false);
      this.next();
    }
    if (!on) this.stop();
  }

  private draw(song: Song): void {
    const old = this.song;
    this.song = song;
    this.title.textContent = song.title;
    this.artist.textContent = song.artist;
    if (!old || old.art !== song.art || !this.cover.firstChild) this.cover.replaceChildren(song.art ? h('img', { src: song.art, alt: '', draggable: 'false' }) : icon('sound'));
    this.lines = [];
    this.roll = null;
    this.now = -2;
    if (song.state === 'ready') {
      this.lines = song.lines.map((line) => {
        const words = (line.words ?? []).map((w) => h('span', { class: 'word' }, w.text));
        return { line, words, el: h('p', { class: 'line' }, ...(words.length ? words : [line.text || '♪'])) };
      });
      this.roll = h('div', { class: 'roll' }, ...this.lines.map((l) => l.el));
      this.body.replaceChildren(h('div', { class: 'lyrics', 'aria-hidden': 'true' }, this.roll));
      this.place(false);
    } else if (song.state === 'off') {
      this.body.replaceChildren(
        h('button', { class: 'btn', type: 'button', onclick: () => void call('lyricsOn') }, 'Показывать слова песен'),
        h('small', {}, 'Название и исполнитель будут уходить на lrclib.net. Выключить можно в настройках, раздел «Звук».'),
      );
    } else this.body.replaceChildren(h('small', {}, NOTES[song.state]));
  }

  private time(): number {
    const { view } = this;
    if (!view) return 0;
    return view.position + (view.paused ? 0 : ((Date.now() - view.at) / 1000) * view.rate);
  }

  private next(): void {
    this.raf = requestAnimationFrame(() => {
      this.frame();
      if (this.raf) this.next();
    });
  }

  private stop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private frame(): void {
    this.place(true);
    this.drawBars();
  }

  /** Текущая строка встаёт посередине, спетые слова загораются. */
  private place(smooth: boolean): void {
    const { roll, lines } = this;
    if (!roll) return;
    const t = this.time() + EARLY;
    let now = -1;
    while (now + 1 < lines.length && lines[now + 1]!.line.at <= t) now++;
    if (now !== this.now || !smooth) {
      lines[this.now]?.el.classList.remove('now');
      lines[now]?.el.classList.add('now');
      this.now = now;
      const el = lines[Math.max(0, now)]?.el;
      const box = roll.parentElement!;
      roll.classList.toggle('jump', !smooth);
      if (el) roll.style.transform = `translateY(${Math.round(box.clientHeight / 2 - el.offsetTop - el.offsetHeight / 2)}px)`;
    }
    const current = lines[now];
    current?.words.forEach((el, i) => el.classList.toggle('sung', current.line.words![i]!.at <= t));
  }

  private drawBars(): void {
    const { bars, levels } = this;
    const dpr = devicePixelRatio;
    const [w, hgt] = [Math.round(bars.clientWidth * dpr), Math.round(bars.clientHeight * dpr)];
    if (!w || !hgt) return;
    if (bars.width !== w || bars.height !== hgt) [bars.width, bars.height] = [w, hgt];
    const c = bars.getContext('2d')!;
    c.clearRect(0, 0, w, hgt);
    // Панель перестала присылать звук: полосы опускаются сами.
    const fade = Math.max(0, 1 - (performance.now() - this.heardAt) / 500);
    if (!fade || !levels.length) return;
    const step = 9 * dpr;
    const count = Math.floor(w / step);
    c.fillStyle = cssColor('--accent');
    c.beginPath();
    for (let i = 0; i < count; i++) {
      // Середина: басы, к краям частоты растут.
      const at = (Math.abs(i - (count - 1) / 2) / (count / 2)) * (levels.length - 1);
      const k = Math.min(levels.length - 2, Math.floor(at));
      const level = (levels[k]! + (levels[k + 1]! - levels[k]!) * (at - k)) / 255;
      const tall = Math.max(0, level * fade * hgt * 0.9);
      if (tall > 1) c.roundRect(i * step + 2 * dpr, hgt - tall, 5 * dpr, tall + 4 * dpr, 2.5 * dpr);
    }
    c.fill();
  }
}
