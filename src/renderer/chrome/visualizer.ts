import type { VisualizerSettings } from '../../shared/visualizer';
import { BANDS, Contour } from '../shared/contour';
import { still } from '../shared/motion';
import { call } from './api';
import { SIZE, Spectrum } from './spectrum';
import type { TabStrip } from './tabstrip';

const LOW = 45;
const HIGH = 11_000;
/** Сколько децибел умещается в высоту полосы. */
const RANGE = 36;
const QUIET = -78;
/** Музыка к высоким частотам тише, без поправки правые полосы стояли бы на месте. */
const TILT = 3;
/** Вкладка звучит, а захват отдаёт тишину: звук закрыт от записи. */
const SEALED_MS = 4000;

/** Рисунок вокруг звучащей вкладки. Звук приходит из захвата вкладки, наружу отсюда ничего не играет. */
export class Visualizer {
  private readonly canvas = document.createElement('canvas');
  private readonly contour = new Contour(this.canvas);
  private settings: VisualizerSettings | null = null;
  private run = 0;
  private sound: Spectrum | null = null;
  private readonly levels = new Float32Array(BANDS);
  /** Самое громкое за последние секунды: тихая музыка движется так же, как громкая. */
  private loudest = QUIET;
  private last = 0;
  private heardAt = 0;
  /** Звук взять нельзя: вместо ритма спокойное дыхание. */
  private sealed = false;
  private raf = 0;
  /** Выбранная вкладка в Glass сливается с панелью, и контур у неё другой. */
  private readonly watch = new MutationObserver(() => this.fit());
  private moving = true;
  private sharedAt = 0;
  /** Открыта главная страница: ей нужны полосы для рисунка под словами песни. */
  share = false;

  constructor(private readonly strip: TabStrip) {
    this.canvas.className = 'viz';
    this.canvas.setAttribute('aria-hidden', 'true');
    new ResizeObserver(() => this.fit()).observe(this.canvas);
    addEventListener('nova-look', () => this.fit());
    addEventListener('nova-sound', (e) => void this.listen((e as CustomEvent<number>).detail));
  }

  setup(settings: VisualizerSettings): void {
    const before = this.settings;
    this.settings = settings;
    if (before && JSON.stringify(before) !== JSON.stringify(settings)) this.fit();
  }

  private async listen(tab: number): Promise<void> {
    this.stop();
    const run = this.run;
    if (!tab || still()) return;
    let stream: MediaStream | null = null;
    try {
      // Обработка голоса портит музыку, а без latency буфер вчетверо длиннее.
      const audio: MediaTrackConstraints & { latency: number } = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, latency: 0.01 };
      stream = await navigator.mediaDevices.getDisplayMedia({ audio, video: false });
    } catch {
      /* ниже: дыхание вместо ритма */
    }
    if (run !== this.run) return stream?.getTracks().forEach((t) => t.stop());
    this.sealed = !stream;
    if (stream) this.sound = new Spectrum(stream);
    this.show(tab);
    this.heardAt = this.last = performance.now();
    this.next();
  }

  private show(tab: number): void {
    const root = this.strip.tab(tab);
    root?.querySelector('.aura')?.after(this.canvas);
    root?.classList.add('playing');
    if (root) this.watch.observe(root, { attributes: true, attributeFilter: ['class', 'aria-selected'] });
    this.fit();
  }

  private stop(): void {
    this.run++;
    this.watch.disconnect();
    cancelAnimationFrame(this.raf);
    this.sound?.close();
    this.sound = null;
    this.levels.fill(0);
    this.contour.reset();
    this.moving = true;
    this.loudest = QUIET;
    this.canvas.closest('.tab')?.classList.remove('playing');
  }

  private fit(): void {
    if (this.settings && this.canvas.isConnected) this.contour.fit(this.settings);
  }

  private next(): void {
    this.raf = requestAnimationFrame((now) => this.frame(now));
  }

  private frame(now: number): void {
    const { settings, levels } = this;
    if (!settings) return;
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const loud = this.sealed ? this.breathe(now) : this.measure(settings.power / 100, dt);
    if (loud) this.heardAt = now;
    else if (now - this.heardAt > SEALED_MS) this.sealed = true;
    // Пауза в музыке: слушаем дальше, чтобы не опоздать к первой ноте, но рисовать нечего.
    const moving = loud || levels.some((v) => v > 0.01);
    if (moving || this.moving) this.contour.draw(levels, dt);
    this.moving = moving;
    if (this.share && moving && now - this.sharedAt > 32) {
      this.sharedAt = now;
      void call('levels', Uint8Array.from(levels, (v) => v * 255));
    }
    this.next();
  }

  /** Спектр в высоты полос. Подъём сразу, спад плавный. false: тишина. */
  private measure(power: number, dt: number): boolean {
    const { sound, levels } = this;
    const fall = Math.exp(-dt * 9);
    if (!sound?.read()) {
      for (let i = 0; i < BANDS; i++) levels[i]! *= fall;
      return false;
    }
    const spectrum = sound.db;
    const bin = sound.rate / SIZE;
    const at = (i: number): number => LOW * (HIGH / LOW) ** (i / BANDS);
    const heard: number[] = [];
    let top = -Infinity;
    for (let i = 0; i < BANDS; i++) {
      const [from, to] = [at(i) / bin, at(i + 1) / bin];
      let db = -Infinity;
      if (to - from < 1.5) {
        // Внизу на полосу приходится меньше одного отсчёта: берём значение между соседними.
        const mid = (from + to) / 2;
        const k = Math.floor(mid);
        db = spectrum[k]! + (spectrum[k + 1]! - spectrum[k]!) * (mid - k);
      } else for (let k = Math.floor(from); k <= to; k++) db = Math.max(db, spectrum[k]!);
      db += TILT * Math.log2(at(i) / LOW) * 0.8;
      if (!Number.isFinite(db)) db = -200;
      heard.push(db);
      top = Math.max(top, db);
    }
    this.loudest = Math.max(QUIET, top, this.loudest - 5 * dt);
    for (let i = 0; i < BANDS; i++) {
      const share = Math.max(0, Math.min(1, (heard[i]! - this.loudest + RANGE) / RANGE));
      levels[i] = Math.max(Math.min(1, share ** 1.6 * power), levels[i]! * fall);
    }
    return top > QUIET;
  }

  private breathe(now: number): boolean {
    const { levels } = this;
    const t = now / 1000;
    for (let i = 0; i < levels.length; i++) {
      levels[i] = 0.24 + 0.14 * Math.sin(t * 1.9 - i * 0.32) + 0.06 * Math.sin(t * 0.8 + i * 0.7);
    }
    return true;
  }
}
