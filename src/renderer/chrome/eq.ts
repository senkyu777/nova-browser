import { EQ_BANDS, EQ_FLAT, EQ_LIMIT, EQ_PRESETS, cleanEq, sameEq, type EqSound } from '../../shared/eq';
import type { TabInfo, UiState } from '../../shared/types';
import { $, h, icon, slider, toggle } from '../shared/dom';
import { cssColor } from '../shared/look';
import { call } from './api';
import { bassFilter, bassGain, filters, type EqEngine } from './eq-engine';
import { place, type Popovers } from './popovers';

const W = 392;
const H = 168;
const [LOW, HIGH] = [22, 21_000];
/** Поля сверху и снизу, чтобы крайняя точка не обрезалась. */
const PAD = 12;
const X = (f: number): number => (Math.log(f / LOW) / Math.log(HIGH / LOW)) * W;
const Y = (db: number): number => H / 2 - (Math.max(-EQ_LIMIT - 1, Math.min(EQ_LIMIT + 1, db)) / EQ_LIMIT) * (H / 2 - PAD);
const POINTS = 160;
const AT = Float32Array.from({ length: POINTS }, (_, i) => LOW * (HIGH / LOW) ** (i / (POINTS - 1)));
const hz = (f: number): string => (f < 1000 ? String(f) : `${f / 1000}к`);
const db = (v: number): string => `${v > 0 ? '+' : ''}${v.toLocaleString('ru')} дБ`;

/** Кнопка и окно эквалайзера. */
export class EqPanel {
  private readonly button = $('#eq');
  private readonly pop = $('#eq-pop');
  private readonly math = new OfflineAudioContext(1, 1, 48_000);
  private readonly shape = [bassFilter(this.math), ...filters(this.math)];
  private canvas: HTMLCanvasElement | null = null;
  private points: HTMLElement[] = [];
  private tip: HTMLElement | null = null;
  private picks: { el: HTMLElement; sound: EqSound }[] = [];
  private sound: EqSound = EQ_FLAT;
  private tab: TabInfo | null = null;
  private drawn = '';
  private raf = 0;
  private naming = false;

  constructor(
    private readonly engine: EqEngine,
    private readonly pops: Popovers,
    private readonly state: () => UiState | null,
  ) {
    this.button.append(h('span', { class: 'lamp' }));
    this.button.addEventListener('click', () => this.open());
  }

  open(): void {
    const s = this.state();
    if (!s) return;
    if (this.pops.current === 'eq-pop') return this.pops.close();
    this.drawn = '';
    this.naming = false;
    this.render(s);
    this.pops.open('eq-pop');
    place(this.pop, this.button);
    this.pop.querySelector<HTMLElement>('.switch')?.focus({ preventScroll: true });
    cancelAnimationFrame(this.raf);
    this.loop();
  }

  update(s: UiState): void {
    const tab = s.tabs.find((t) => t.id === s.activeId);
    const { classList } = this.button;
    classList.toggle('on', tab?.eq != null);
    classList.toggle('bound', !!tab?.eq?.site);
    this.button.title = !tab?.eq
      ? 'Эквалайзер: на этой вкладке выключен'
      : tab.eq.site
        ? `Эквалайзер включён и привязан к сайту ${tab.eq.site}`
        : 'Эквалайзер включён только на этой вкладке';
    this.button.setAttribute('aria-label', this.button.title);
    if (this.pops.current !== 'eq-pop') return;
    if (this.tab?.id !== s.activeId) this.pops.close();
    else this.render(s);
  }

  private render(s: UiState): void {
    const tab = s.tabs.find((t) => t.id === s.activeId)!;
    const others = s.tabs.filter((t) => t.eq && t !== tab);
    const key = JSON.stringify([tab.id, tab.title, tab.site, tab.eq, s.eq.mine, this.naming, others.map((t) => [t.id, t.title])]);
    if (key === this.drawn) return;
    this.drawn = key;
    this.tab = tab;
    this.sound = tab.eq?.sound ?? s.eq.last;
    const focused = (document.activeElement as HTMLElement | null)?.dataset.key;
    const scroll = this.pop.scrollTop;

    this.canvas = h('canvas', { 'aria-hidden': 'true' });
    this.points = EQ_BANDS.map((f, i) => this.point(f, i));
    this.tip = h('span', { class: 'tip', 'aria-hidden': 'true' });
    const level = (key: 'bass' | 'width', label: string, max: number): HTMLElement =>
      slider(
        { label, value: this.sound[key], min: 0, max, unit: '%' },
        (v) => this.hear({ ...this.sound, [key]: v }),
        () => this.keep(),
      );
    const flag = (key: 'smart' | 'night', label: string, hint: string): HTMLElement => {
      const el = toggle(this.sound[key], label, (on) => this.choose({ ...this.sound, [key]: on }));
      el.dataset.key = key;
      return h('div', { class: 'row flat' }, h('div', { class: 'grow' }, label, h('small', {}, hint)), el);
    };
    const main = toggle(tab.eq !== null, 'Эквалайзер на этой вкладке', (on) => void call('eq', tab.id, on ? true : null));
    main.dataset.key = 'main';
    const bind = toggle(!!tab.eq?.site, `Всегда включать на ${tab.site}`, (on) => void call('eqBind', tab.id, on));
    bind.dataset.key = 'bind';
    const compare = h('button', { class: 'btn quiet', title: 'Держите нажатой, чтобы услышать звук без эквалайзера' }, 'Сравнить');
    const listen = (on: boolean) => (): void => {
      this.engine.compare(tab.id, on);
      compare.classList.toggle('held', on);
    };
    compare.addEventListener('pointerdown', (e) => {
      compare.setPointerCapture(e.pointerId);
      listen(true)();
    });
    for (const event of ['pointerup', 'pointercancel', 'keyup', 'blur'] as const) compare.addEventListener(event, listen(false));
    compare.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') listen(true)();
    });

    this.pop.classList.toggle('idle', !tab.eq);
    this.pop.replaceChildren(
      h('div', { class: 'eq-head' }, h('div', { class: 'grow' }, h('h2', {}, 'Эквалайзер'), h('small', {}, tab.title)), main),
      h('div', { class: 'graph', style: `width:${W}px;height:${H}px` }, this.canvas, ...this.points, this.tip),
      h('div', { class: 'scale', 'aria-hidden': 'true' }, ...EQ_BANDS.map((f) => h('span', { style: `left:${X(f)}px` }, hz(f)))),
      this.presets(s),
      h('div', { class: 'knobs' }, level('bass', 'Глубина баса', 100), level('width', 'Ширина звука', 200)),
      flag('smart', 'Умный баланс', 'Слушает музыку и сам подравнивает глухое и резкое'),
      flag('night', 'Ночной режим', 'Тихое становится громче, громкое тише'),
      ...(tab.site ? [h('div', { class: 'row flat' }, h('div', { class: 'grow' }, 'Привязать к сайту', h('small', {}, `Включать на ${tab.site} всегда`)), bind)] : []),
      h(
        'div',
        { class: 'eq-foot' },
        h('button', { class: 'btn quiet', onclick: () => this.choose(EQ_FLAT) }, 'Сбросить'),
        compare,
        h('button', { class: 'btn quiet', onclick: () => this.name(true) }, 'Сохранить свой'),
      ),
      ...(others.length ? [h('p', {}, 'Ещё включён на вкладках'), ...others.map((t) => this.other(t))] : []),
    );
    this.pop.scrollTop = scroll;
    if (this.naming) this.pop.querySelector('input.field')?.scrollIntoView({ block: 'nearest' });
    if (focused) this.pop.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    this.paint();
  }

  private other(t: TabInfo): HTMLElement {
    const label = `Выключить эквалайзер на вкладке ${t.title}`;
    return h(
      'div',
      { class: 'row flat other' },
      h('div', { class: 'grow' }, t.title),
      h('button', { class: 'ib', title: 'Выключить', 'aria-label': label, onclick: () => void call('eq', t.id, null) }, icon('close')),
    );
  }

  private presets(s: UiState): HTMLElement {
    const chip = (name: string, sound: EqSound, mine: boolean): HTMLElement => {
      const on = sameEq(sound, this.sound);
      const el = h('button', { class: on ? 'pick on' : 'pick', 'aria-pressed': on, 'data-key': `p-${name}`, onclick: () => this.choose(sound) }, name);
      this.picks.push({ el, sound });
      if (!mine) return el;
      const label = `Удалить набор ${name}`;
      return h('span', { class: 'own' }, el, h('button', { class: 'drop', title: label, 'aria-label': label, onclick: () => void call('eqForget', name) }, icon('close')));
    };
    this.picks = [];
    const box = h('div', { class: 'picks' }, ...EQ_PRESETS.map((p) => chip(p.name, p.sound, false)), ...s.eq.mine.map((p) => chip(p.name, p.sound, true)));
    if (!this.naming) return box;
    const input = h('input', { class: 'field', type: 'text', maxlength: 24, placeholder: 'Название набора', 'aria-label': 'Название набора', 'data-key': 'name' });
    const save = (): void => {
      if (!input.value.trim()) return input.focus();
      void call('eqKeep', input.value, this.sound);
      this.name(false);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') save();
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      this.name(false);
    });
    setTimeout(() => input.focus(), 0);
    return h('div', {}, box, h('div', { class: 'naming' }, input, h('button', { class: 'btn primary', onclick: save }, 'Сохранить')));
  }

  private name(on: boolean): void {
    this.naming = on;
    const s = this.state();
    if (s) this.render(s);
  }

  /** Слышно сразу, запоминается в keep(). */
  private hear(sound: EqSound): void {
    this.sound = cleanEq(sound);
    for (const { el, sound: own } of this.picks) {
      const on = sameEq(own, this.sound);
      el.classList.toggle('on', on);
      el.setAttribute('aria-pressed', String(on));
    }
    if (this.tab) this.engine.preview(this.tab.id, this.sound);
    this.paint();
  }

  private keep(): void {
    if (this.tab) void call('eq', this.tab.id, this.sound);
  }

  private choose(sound: EqSound): void {
    this.hear(sound);
    this.keep();
  }

  private point(f: number, i: number): HTMLElement {
    const el = h('span', {
      class: 'point',
      role: 'slider',
      tabindex: 0,
      'data-key': `b${i}`,
      'aria-label': `${f} герц`,
      'aria-orientation': 'vertical',
      'aria-valuemin': -EQ_LIMIT,
      'aria-valuemax': EQ_LIMIT,
      style: `left:${X(f)}px`,
    });
    const put = (v: number): void => {
      const gains = [...this.sound.gains];
      gains[i] = Math.max(-EQ_LIMIT, Math.min(EQ_LIMIT, Math.round(v * 2) / 2));
      this.hear({ ...this.sound, gains });
    };
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      el.focus({ preventScroll: true });
      el.setPointerCapture(e.pointerId);
      const [from, y] = [this.sound.gains[i]!, e.clientY];
      const move = (m: PointerEvent): void => put(from + ((y - m.clientY) / (H / 2 - PAD)) * EQ_LIMIT);
      const end = (): void => {
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', end);
        el.removeEventListener('pointercancel', end);
        el.classList.remove('held');
        if (this.sound.gains[i] !== from) this.keep();
      };
      el.classList.add('held');
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', end);
      el.addEventListener('pointercancel', end);
    });
    el.addEventListener('dblclick', () => {
      put(0);
      this.keep();
    });
    const nudge = (step: number): void => {
      put(this.sound.gains[i]! + step);
      this.keep();
    };
    el.addEventListener('keydown', (e) => {
      const step = { ArrowUp: 0.5, ArrowRight: 0.5, ArrowDown: -0.5, ArrowLeft: -0.5, PageUp: 3, PageDown: -3 }[e.key];
      if (step === undefined && e.key !== 'Home') return;
      e.preventDefault();
      nudge(step ?? -this.sound.gains[i]!);
    });
    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        nudge(-Math.sign(e.deltaY) * 0.5);
      },
      { passive: false },
    );
    return el;
  }

  private loop(): void {
    this.raf = requestAnimationFrame(() => {
      if (this.pops.current !== 'eq-pop') return;
      this.paint();
      this.loop();
    });
  }

  /** Кривая, точки и живой спектр того, что слышно. */
  private paint(): void {
    const { canvas } = this;
    if (!canvas || !this.tab) return;
    const dpr = devicePixelRatio;
    const [w, tall] = [Math.round(W * dpr), Math.round(H * dpr)];
    if (canvas.width !== w || canvas.height !== tall) [canvas.width, canvas.height] = [w, tall];
    const g = canvas.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const [accent, text] = [cssColor('--accent'), cssColor('--text')];

    g.strokeStyle = text;
    g.lineWidth = 1;
    for (const line of [-EQ_LIMIT, -6, 0, 6, EQ_LIMIT]) {
      g.globalAlpha = line ? 0.07 : 0.18;
      g.beginPath();
      g.moveTo(0, Math.round(Y(line)) + 0.5);
      g.lineTo(W, Math.round(Y(line)) + 0.5);
      g.stroke();
    }

    const chain = this.engine.chain(this.tab.id);
    if (chain) {
      const { after } = chain;
      const data = new Uint8Array(after.frequencyBinCount);
      after.getByteFrequencyData(data);
      const bin = after.context.sampleRate / after.fftSize;
      g.beginPath();
      g.moveTo(0, H);
      for (let x = 0; x <= W; x += 3) {
        const f = LOW * (HIGH / LOW) ** (x / W);
        const next = LOW * (HIGH / LOW) ** ((x + 3) / W);
        const at = f / bin;
        const low = Math.floor(at);
        // Внизу на шаг меньше одного отсчёта: берём значение между соседними.
        let v = data[low]! + ((data[low + 1] ?? 0) - data[low]!) * (at - low);
        for (let k = low + 1; k < next / bin; k++) v = Math.max(v, data[k] ?? 0);
        g.lineTo(x, H - (v / 255) * H * 0.86);
      }
      g.lineTo(W, H);
      g.fillStyle = accent;
      g.globalAlpha = 0.28;
      g.fill();
    }

    const added = chain?.added ?? EQ_BANDS.map(() => 0);
    this.shape[0]!.gain.value = bassGain(this.sound);
    this.sound.gains.forEach((v, i) => (this.shape[i + 1]!.gain.value = v + added[i]!));
    const sum = new Float32Array(POINTS);
    const [mag, phase] = [new Float32Array(POINTS), new Float32Array(POINTS)];
    for (const f of this.shape) {
      f.getFrequencyResponse(AT, mag, phase);
      for (let i = 0; i < POINTS; i++) sum[i]! += 20 * Math.log10(mag[i]!);
    }
    const line = new Path2D();
    sum.forEach((v, i) => line[i ? 'lineTo' : 'moveTo'](X(AT[i]!), Y(v)));
    const area = new Path2D(line);
    area.lineTo(W, Y(0));
    area.lineTo(0, Y(0));
    g.fillStyle = g.strokeStyle = this.tab.eq ? accent : text;
    g.globalAlpha = 0.12;
    g.fill(area);
    g.globalAlpha = this.tab.eq ? 1 : 0.45;
    g.lineWidth = 2;
    g.lineJoin = 'round';
    g.stroke(line);
    g.globalAlpha = 1;

    let shown = -1;
    this.points.forEach((el, i) => {
      const v = this.sound.gains[i]!;
      el.style.top = `${Y(v)}px`;
      el.setAttribute('aria-valuenow', String(v));
      el.setAttribute('aria-valuetext', db(v));
      if (el.matches('.held') || (shown < 0 && el.matches(':hover, :focus-visible'))) shown = i;
    });
    const tip = this.tip!;
    tip.hidden = shown < 0;
    if (shown < 0) return;
    const v = this.sound.gains[shown]!;
    tip.textContent = `${hz(EQ_BANDS[shown]!)} Гц  ${db(v)}`;
    tip.style.left = `${Math.max(48, Math.min(W - 48, X(EQ_BANDS[shown]!)))}px`;
    tip.style.top = `${v > 5 ? Y(v) + 14 : Y(v) - 36}px`;
  }
}
