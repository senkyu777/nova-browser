import type { VisualizerSettings } from '../../shared/visualizer';
import { cssColor } from '../shared/look';
import { still } from '../shared/motion';
import type { TabStrip } from './tabstrip';

const BAR = 3;
const GAP = 3;
const LOW = 45;
const HIGH = 11_000;
/** Сколько децибел умещается в высоту полосы. */
const RANGE = 36;
const QUIET = -78;
/** Музыка к высоким частотам тише, без поправки правые полосы стояли бы на месте. */
const TILT = 3;
/** Вкладка звучит, а захват отдаёт тишину: звук закрыт от записи. */
const SEALED_MS = 4000;

/** Полосы внизу звучащей вкладки. Звук приходит из захвата вкладки, наружу отсюда ничего не играет. */
export class Visualizer {
  private readonly canvas = document.createElement('canvas');
  private readonly ctx = this.canvas.getContext('2d')!;
  private settings: VisualizerSettings | null = null;
  private run = 0;
  private stream: MediaStream | null = null;
  private audio: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private spectrum = new Float32Array(0);
  private levels: number[] = [];
  /** Самое громкое за последние секунды: тихая музыка движется так же, как громкая. */
  private loudest = QUIET;
  private last = 0;
  private heardAt = 0;
  /** Звук взять нельзя: вместо ритма спокойное дыхание. */
  private sealed = false;
  private paint: CanvasGradient | string = '';
  private glow = '';
  private raf = 0;
  private moving = true;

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
    if (before && (before.color !== settings.color || before.height !== settings.height)) this.fit();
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
    if (stream) {
      this.stream = stream;
      // Без устройства вывода: анализ ничего не играет и не ждёт колонок.
      this.audio = new AudioContext({ latencyHint: 0, sinkId: { type: 'none' } } as AudioContextOptions);
      this.analyser = new AnalyserNode(this.audio, { fftSize: 1024, smoothingTimeConstant: 0 });
      this.spectrum = new Float32Array(this.analyser.frequencyBinCount);
      new MediaStreamAudioSourceNode(this.audio, { mediaStream: stream }).connect(this.analyser);
      void this.audio.resume();
    }
    this.show(tab);
    this.heardAt = this.last = performance.now();
    this.next();
  }

  private show(tab: number): void {
    const root = this.strip.tab(tab);
    root?.querySelector('.aura')?.after(this.canvas);
    root?.classList.add('playing');
    this.fit();
  }

  private stop(): void {
    this.run++;
    cancelAnimationFrame(this.raf);
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.audio?.close();
    this.stream = this.audio = this.analyser = null;
    this.levels = [];
    this.moving = true;
    this.loudest = QUIET;
    this.canvas.closest('.tab')?.classList.remove('playing');
  }

  private fit(): void {
    const { canvas, ctx, settings } = this;
    const dpr = devicePixelRatio;
    const [width, height] = [Math.round(canvas.clientWidth * dpr), Math.round(canvas.clientHeight * dpr)];
    if (!width || !height || !settings) return;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      this.levels = [];
    }
    const accent = settings.color.startsWith('#') ? settings.color : cssColor('--accent');
    if (settings.color === 'rainbow') {
      const rainbow = ctx.createLinearGradient(0, 0, width, 0);
      for (const [at, hue] of [[0, 330], [0.25, 280], [0.5, 220], [0.75, 170], [1, 130]] as const) rainbow.addColorStop(at, `oklch(0.75 0.16 ${hue})`);
      this.paint = rainbow;
      this.glow = 'oklch(0.7 0.15 250)';
    } else {
      // Кверху полосы бледнеют: название вкладки над ними должно читаться.
      const rise = ctx.createLinearGradient(0, height, 0, height - settings.height * dpr);
      rise.addColorStop(0, accent);
      rise.addColorStop(1, `color-mix(in srgb, ${accent} 45%, transparent)`);
      this.paint = rise;
      this.glow = accent;
    }
  }

  private next(): void {
    this.raf = requestAnimationFrame((now) => this.frame(now));
  }

  private frame(now: number): void {
    const { canvas, settings } = this;
    if (!settings) return;
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const dpr = devicePixelRatio;
    const inner = canvas.clientWidth - 20;
    const count = Math.max(4, Math.floor((inner + GAP) / (BAR + GAP)));
    const half = Math.ceil(count / 2);
    if (this.levels.length !== half) this.levels = new Array<number>(half).fill(0);
    const loud = this.sealed ? this.breathe(now) : this.measure(half, settings.power / 100, dt);
    if (loud) this.heardAt = now;
    else if (now - this.heardAt > SEALED_MS) this.sealed = true;
    // Пауза в музыке: слушаем дальше, чтобы не опоздать к первой ноте, но рисовать нечего.
    const moving = loud || this.levels.some((v) => v > 0.01);
    if (moving || this.moving) this.draw(count, half, dpr, settings.height);
    this.moving = moving;
    this.next();
  }

  /** Спектр в высоты полос. Подъём сразу, спад плавный. false: тишина. */
  private measure(half: number, power: number, dt: number): boolean {
    const { analyser, audio, spectrum, levels } = this;
    if (!analyser || !audio) return false;
    analyser.getFloatFrequencyData(spectrum);
    const bin = audio.sampleRate / analyser.fftSize;
    const at = (i: number): number => LOW * (HIGH / LOW) ** (i / half);
    const heard: number[] = [];
    let top = -Infinity;
    for (let i = 0; i < half; i++) {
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
    const fall = Math.exp(-dt * 9);
    for (let i = 0; i < half; i++) {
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

  /** Середина: басы, к краям частоты растут. */
  private draw(count: number, half: number, dpr: number, height: number): void {
    const { canvas, ctx, levels } = this;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const total = count * (BAR + GAP) - GAP;
    const left = (canvas.clientWidth - total) / 2;
    const bars = new Path2D();
    for (let i = 0; i < count; i++) {
      const side = i < count / 2 ? count / 2 - 1 - i : i - count / 2;
      const level = levels[Math.min(half - 1, Math.max(0, Math.round(side)))]!;
      const size = Math.max(2, level * height);
      bars.roundRect((left + i * (BAR + GAP)) * dpr, canvas.height - (size + 1) * dpr, BAR * dpr, size * dpr, 1.5 * dpr);
    }
    ctx.shadowColor = this.glow;
    ctx.shadowBlur = 7 * dpr;
    ctx.fillStyle = this.paint;
    ctx.fill(bars);
  }
}
