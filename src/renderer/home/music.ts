import type { LyricLine, LyricsState, MusicView, Song } from '../../shared/music';
import { $, h, icon } from '../shared/dom';
import { cssColor } from '../shared/look';
import { still } from '../shared/motion';
import { call, onLevels } from '../shared/page';
import { tint } from './tint';

const NOTES: Record<Exclude<LyricsState, 'ready' | 'off'>, string> = {
  loading: 'Ищу слова…',
  none: 'Слов к этой песне нет',
  error: 'Сервис со словами не ответил',
  blocked: 'Вкладка с музыкой идёт через Tor, VPN или прокси, поэтому слова не ищутся',
};
/** Строка выезжает заранее, чтобы встать на место вместе с голосом. */
const LEAD = 0.42;
/** Слово начинает закрашиваться чуть раньше: иначе кажется, что оно опаздывает. */
const EARLY = 0.1;
/** Проигрыш длиннее этого показывают три точки. */
const GAP = 4;

/** Через столько без движения песня снова занимает всю страницу. */
const IDLE_MS = 4000;
/** Столько видна подсказка, как вернуть поиск. */
const HINT_MS = 2200;
/** Название, исполнитель и полоска времени под обложкой. */
const BELOW = 118;
/** Уже этого обложка стоит над словами, а не сбоку. */
const NARROW = 760;

/**
 * Песня из другой вкладки на всю страницу: обложка, слова и надпись справа. Поиск
 * возвращает любая клавиша или кнопка мыши, кроме боковых. Слова тогда темнеют, а
 * обложка отходит к левому краю. Цвет полос и слов берётся с обложки.
 */
export class Music {
  private readonly root = $('#music');
  private readonly glow = h('div', { class: 'glow', 'aria-hidden': 'true' });
  private readonly bars = h('canvas', { class: 'bars', 'aria-hidden': 'true' });
  private readonly cover = h('div', { class: 'cover' });
  private readonly title = h('b', { class: 'title' });
  private readonly artist = h('span', { class: 'artist' });
  private readonly done = h('i');
  private readonly clock = h('span', {});
  private readonly total = h('span', {});
  private readonly track = h('div', { class: 'time', 'aria-hidden': 'true' }, h('div', { class: 'way' }, this.done), this.clock, this.total);
  private readonly halo = h('div', { class: 'halo', 'aria-hidden': 'true' });
  private readonly card = h('div', { class: 'card' }, h('div', { class: 'art' }, this.halo, this.cover), this.title, this.artist, this.track);
  private readonly hint = h('div', { class: 'hint', 'aria-hidden': 'true' }, 'Чтобы вернуть поиск, нажмите любую клавишу');
  private readonly word = $('h1');
  private stirred = 0;
  /** Песня закрыла страницу: звёзд под ней не видно. */
  covered: (on: boolean) => void = () => {};
  /** Нажатие, которое вернуло поиск, ничего не открывает. */
  private swallow = false;
  private beat = 0;
  private shownBeat = -1;
  private second = -1;
  /** Пришли новые уровни звука. Между ними рисовать нечего. */
  private fresh = false;
  private drawnAt = 0;
  private paint: CanvasGradient | null = null;
  private readonly body = h('div', { class: 'body', 'aria-hidden': 'true' });
  private readonly ask = h('div', { class: 'ask', hidden: true });
  private sleep = 0;
  private mouse = '';
  private view: MusicView | null = null;
  private song: Song | null = null;
  private lines: { line: LyricLine; el: HTMLElement; words: HTMLElement[]; dots: HTMLElement[] }[] = [];
  private roll: HTMLElement | null = null;
  private now = -2;
  private raf = 0;
  private request = 0;
  private levels: Uint8Array = new Uint8Array(0);
  private heardAt = 0;
  private enabled = true;
  private ready = false;

  constructor() {
    this.root.append(this.glow, this.bars, this.body, this.card, this.ask, this.hint);
    onLevels((levels) => {
      this.levels = levels;
      this.fresh = true;
      this.heardAt = performance.now();
    });
    addEventListener('resize', () => {
      this.arrange();
      this.place(false);
    });
    addEventListener('pointermove', (e) => {
      // Chromium присылает движение и тогда, когда под неподвижной мышью сменилась страница.
      const at = `${e.screenX} ${e.screenY}`;
      if (at !== this.mouse && this.mouse) this.stir();
      this.mouse = at;
    });
    addEventListener('keydown', () => this.wake(), { capture: true });
    addEventListener(
      'pointerdown',
      (e) => {
        // Боковые кнопки листают страницы.
        if (e.button > 2) return;
        const idle = document.documentElement.classList.contains('idle');
        this.swallow = idle && !(e.target as Element).closest('.ask');
        if (idle && !this.swallow) return;
        this.wake();
      },
      { capture: true },
    );
    for (const event of ['mousedown', 'mouseup', 'click', 'auxclick', 'contextmenu'] as const) {
      addEventListener(
        event,
        (e) => {
          if (!this.swallow || e.button > 2) return;
          e.preventDefault();
          e.stopPropagation();
        },
        { capture: true },
      );
    }
  }

  /** Мышь двинулась. Поиск на месте: он останется ещё немного. Поиска нет: виден курсор и подсказка. */
  private stir(): void {
    const { classList } = document.documentElement;
    if (!classList.contains('idle')) return this.wake();
    classList.add('stirred');
    clearTimeout(this.stirred);
    this.stirred = window.setTimeout(() => classList.remove('stirred'), HINT_MS);
  }

  /** Нажали клавишу или кнопку мыши: поиск возвращается. */
  private wake(): void {
    document.documentElement.classList.remove('idle', 'stirred');
    this.covered(false);
    clearTimeout(this.sleep);
    if (this.song) this.sleep = window.setTimeout(() => this.doze(), IDLE_MS);
  }

  private doze(): void {
    // Человек набирает запрос или настраивает страницу: убирать поиск из-под рук нельзя.
    if ($<HTMLInputElement>('#query').value || !$('#recent').hidden || !$('#customize-panel').hidden || document.querySelector('dialog')) return this.wake();
    document.documentElement.classList.toggle('idle', this.song !== null);
    this.covered(this.song !== null);
  }

  /** Размеры и места для обоих состояний. Сам переход делает CSS. */
  arrange(): void {
    const { style } = document.documentElement;
    const [w, tall] = [innerWidth, innerHeight];
    const narrow = w < NARROW;
    const size = Math.round(Math.max(96, narrow ? Math.min(w * 0.34, tall * 0.28) : Math.min(w * 0.3, tall * 0.46, 440)));
    // Рядом с поиском шириной 600 обложке остаётся только поле слева.
    const room = (w - 600) / 2 - 56;
    const side = !narrow && room >= 110;
    const k = Math.min(0.9, (side ? room : 92) / size);
    const [left, top] = narrow ? [w * 0.06, tall * 0.07] : [w * 0.08, (tall - size - BELOW) / 2];
    const goal = side ? [28, (tall - (size + BELOW) * k) / 2] : [20, tall - (size + BELOW) * k - 14];
    const word = $('h1');
    const fit = Math.min(0.62, ((narrow ? 0.4 : 0.15) * w) / Math.max(1, word.offsetWidth));
    const vars = {
      '--size': `${size}px`,
      '--left': `${Math.round(left)}px`,
      '--top': `${Math.round(top)}px`,
      '--go-x': `${Math.round(goal[0]! - left)}px`,
      '--go-y': `${Math.round(goal[1]! - top)}px`,
      '--go-k': k.toFixed(3),
      '--word-k': fit.toFixed(3),
      // Середина надписи встаёт на середину страницы, в узком окне напротив обложки.
      '--word-y': `${Math.round((narrow ? top + size / 2 : tall / 2) - (word.offsetTop + word.offsetHeight / 2))}px`,
    };
    for (const [name, value] of Object.entries(vars)) style.setProperty(name, value);
    document.documentElement.classList.toggle('slim', narrow);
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
    const { classList } = document.documentElement;
    if (on !== classList.contains('music')) {
      classList.toggle('music', on);
      if (on) this.arrange();
      this.wake();
    }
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
    if (!old || old.art !== song.art || !this.cover.firstChild) {
      this.cover.replaceChildren(song.art ? h('img', { src: song.art, alt: '', draggable: 'false' }) : icon('sound'));
      void this.colour(song.art);
    }
    this.lines = [];
    this.roll = null;
    this.now = -2;
    if (song.state === 'ready') {
      const first = song.lines[0]!;
      const all = song.timed && first.at > GAP + 1 && first.text ? [{ at: 0, text: '' }, ...song.lines] : song.lines;
      this.lines = all.map((line, i) => {
        const words = (line.words ?? []).map((w) => h('span', { class: 'word' }, w.text));
        const dots = !line.text && (all[i + 1]?.at ?? 0) - line.at > GAP ? [h('i'), h('i'), h('i')] : [];
        const inside = words.length ? words : dots.length ? dots : [line.text || '♪'];
        return { line, words, dots, el: h('p', { class: dots.length ? 'line gap' : 'line' }, ...inside) };
      });
      this.roll = h('div', { class: 'roll' }, ...this.lines.map((l) => l.el));
      this.body.replaceChildren(h('div', { class: 'lyrics' }, this.roll));
      this.place(false);
    } else {
      // Слов нет: их место занимает название.
      const note = song.state === 'off' ? '' : NOTES[song.state];
      this.body.replaceChildren(h('div', { class: 'wordless' }, h('b', {}, song.title), h('span', {}, song.artist), h('small', {}, note)));
    }
    this.root.classList.toggle('silent', song.state !== 'ready');
    this.root.classList.toggle('loose', song.state === 'ready' && !song.timed);
    this.ask.hidden = song.state !== 'off' && !song.more;
    this.ask.replaceChildren();
    if (song.state === 'off') {
      this.ask.append(
        h('button', { class: 'btn', type: 'button', onclick: () => void call('lyricsOn') }, 'Показывать слова песен'),
        h('small', {}, 'Название и исполнитель будут уходить на lrclib.net, а если там слов нет, на lyrics.ovh. Выключить можно в настройках, раздел «Звук».'),
      );
    } else if (song.more) {
      this.ask.append(
        h('button', { class: 'btn', type: 'button', onclick: () => void call('lyricsMore') }, 'Поискать ещё'),
        h('small', {}, 'Если слов нет в LRCLIB, Nova будет спрашивать lyrics.ovh. Туда уйдут название и исполнитель.'),
      );
    }
  }

  /** Полосы, слова и свечение берут цвет с обложки. Без неё остаётся цвет темы. */
  private async colour(art: string | null): Promise<void> {
    const got = art ? await tint(art) : null;
    if (this.song?.art !== art) return;
    const { style } = document.documentElement;
    for (const [name, value] of [['--song', got?.color], ['--song-text', got?.text]] as const) {
      if (value) style.setProperty(name, value);
      else style.removeProperty(name);
    }
    this.glow.replaceChildren(...(got ? [got.glow] : []));
    this.paint = null;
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
    this.progress();
    const now = performance.now();
    if (!this.fresh && now - this.drawnAt < 60) return;
    this.fresh = false;
    this.drawnAt = now;
    this.pulse();
    this.drawBars();
  }

  private progress(): void {
    const { duration = 0 } = this.view ?? {};
    const t = Math.max(0, Math.min(duration, this.time()));
    const now = Math.floor(t * 4);
    if (now === this.second) return;
    this.second = now;
    this.track.classList.toggle('none', !duration);
    if (!duration) return;
    this.done.style.transform = `scaleX(${(t / duration).toFixed(4)})`;
    const say = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    if (this.clock.textContent !== say(t)) this.clock.textContent = say(t);
    if (this.total.textContent !== say(duration)) this.total.textContent = say(duration);
  }

  /** Обложка и надпись чуть подрагивают вместе с басами. */
  private pulse(): void {
    const heard = performance.now() - this.heardAt < 300 && !still();
    let bass = 0;
    if (heard) for (let i = 0; i < 6; i++) bass += (this.levels[i] ?? 0) / 255 / 6;
    this.beat += (bass - this.beat) * (bass > this.beat ? 0.5 : 0.12);
    if (Math.abs(this.beat - this.shownBeat) < 0.012) return;
    this.shownBeat = this.beat;
    this.cover.style.scale = (1 + this.beat * 0.025).toFixed(4);
    this.halo.style.opacity = (0.25 + this.beat * 0.6).toFixed(3);
    this.word.style.setProperty('--beat', this.beat.toFixed(3));
  }

  /** Текущая строка встаёт посередине, спетые слова закрашиваются слева направо. */
  private place(smooth: boolean): void {
    const { roll, lines } = this;
    if (!roll) return;
    const t = this.time() + EARLY;
    if (this.song?.timed === false) return this.drift(t);
    let now = -1;
    while (now + 1 < lines.length && lines[now + 1]!.line.at <= t + LEAD - EARLY) now++;
    if (now !== this.now || !smooth) {
      lines.forEach(({ el }, i) => {
        el.classList.toggle('now', i === now);
        el.classList.toggle('near', Math.abs(i - Math.max(0, now)) === 1);
        el.classList.toggle('past', i < now);
      });
      this.now = now;
      const el = lines[Math.max(0, now)]?.el;
      const box = roll.parentElement!;
      roll.classList.toggle('jump', !smooth);
      if (el) roll.style.transform = `translateY(${Math.round(box.clientHeight / 2 - el.offsetTop - el.offsetHeight / 2)}px)`;
    }
    const current = lines[now];
    if (!current) return;
    const next = lines[now + 1]?.line.at ?? Infinity;
    const share = (from: number, to: number): string => Math.max(0, Math.min(1, (t - from) / Math.max(0.05, to - from))).toFixed(2);
    const fill = (el: HTMLElement, p: string): void => {
      if (el.dataset.p === p) return;
      el.dataset.p = p;
      el.style.setProperty('--p', p);
    };
    current.words.forEach((el, i) => {
      const { at } = current.line.words![i]!;
      // Конца у слова нет: оно тянется до следующего, но не дольше полутора секунд.
      fill(el, share(at, Math.min(at + 1.5, current.line.words![i + 1]?.at ?? next)));
    });
    current.dots.forEach((el, i) => {
      const part = (next - current.line.at) / 3;
      fill(el, share(current.line.at + part * i, current.line.at + part * (i + 1)));
    });
  }

  /** У текста нет времени: он просто медленно едет вверх. */
  private drift(t: number): void {
    const { roll, lines } = this;
    if (!roll || !lines.length) return;
    let i = 0;
    while (i + 1 < lines.length && lines[i + 1]!.line.at <= t) i++;
    const [a, b] = [lines[i]!, lines[i + 1] ?? lines[i]!];
    const k = b === a ? 0 : Math.max(0, Math.min(1, (t - a.line.at) / Math.max(0.1, b.line.at - a.line.at)));
    const middle = ({ el }: { el: HTMLElement }): number => el.offsetTop + el.offsetHeight / 2;
    roll.classList.add('jump');
    roll.style.transform = `translateY(${(roll.parentElement!.clientHeight / 2 - middle(a) - (middle(b) - middle(a)) * k).toFixed(1)}px)`;
  }

  private drawBars(): void {
    const { bars, levels } = this;
    const dpr = devicePixelRatio;
    const [w, hgt] = [Math.round(bars.clientWidth * dpr), Math.round(bars.clientHeight * dpr)];
    if (!w || !hgt) return;
    if (bars.width !== w || bars.height !== hgt) [bars.width, bars.height, this.paint] = [w, hgt, null];
    const c = bars.getContext('2d')!;
    if (!this.paint) {
      const color = cssColor('--song') || cssColor('--accent');
      this.paint = c.createLinearGradient(0, 0, 0, hgt);
      this.paint.addColorStop(0, `color-mix(in srgb, ${color}, white 35%)`);
      this.paint.addColorStop(0.55, color);
      this.paint.addColorStop(1, `color-mix(in srgb, ${color}, transparent 55%)`);
    }
    c.clearRect(0, 0, w, hgt);
    // Панель перестала присылать звук: полосы опускаются сами.
    const fade = Math.max(0, 1 - (performance.now() - this.heardAt) / 500);
    if (!fade || !levels.length) return;
    const step = 9 * dpr;
    const count = Math.floor(w / step);
    c.fillStyle = this.paint;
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
