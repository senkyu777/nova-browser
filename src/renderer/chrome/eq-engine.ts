import { EQ_BANDS, EQ_FLAT, type EqSound } from '../../shared/eq';
import type { TabInfo } from '../../shared/types';
import { call } from './api';
import { grab } from './capture';

/** Плавность перемен, секунды: без неё ползунок щёлкал бы. */
const SMOOTH = 0.03;
/** Вкладка звучит, а в захвате столько времени ровный ноль: звук закрыт. */
const SILENT_MS = 4000;
const TICK_MS = 250;
/**
 * Сколько энергии приходится на октаву в сведённой музыке, дБ. К этому наклону
 * подтягивает «Умный баланс», но только наполовину: характер песни остаётся.
 */
const USUAL = [-6, 0, -1, -3, -5, -7, -9.5, -12, -16, -24];
const SMART_SHARE = 0.5;
const SMART_LIMIT = 5;

/** Полосы одной ширины в октаву. */
const Q = 1.41;

export function filters(ctx: BaseAudioContext): BiquadFilterNode[] {
  return EQ_BANDS.map((frequency, i) => {
    const type = i === 0 ? 'lowshelf' : i === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking';
    // У полок частота это середина склона, поэтому она сдвинута к соседней полосе.
    return new BiquadFilterNode(ctx, { type, frequency: type === 'lowshelf' ? 45 : type === 'highshelf' ? 11_500 : frequency, Q, gain: 0 });
  });
}

export const bassFilter = (ctx: BaseAudioContext): BiquadFilterNode => new BiquadFilterNode(ctx, { type: 'lowshelf', frequency: 90, gain: 0 });
export const bassGain = (s: EqSound): number => (s.bass / 100) * 9;

/** Звук одной вкладки: захват, обработка и вывод. */
class Chain {
  readonly after: AnalyserNode;
  private readonly before: AnalyserNode;
  private readonly source: MediaStreamAudioSourceNode;
  private readonly pre: GainNode;
  private readonly bass: BiquadFilterNode;
  private readonly bands: BiquadFilterNode[];
  private readonly same: GainNode[];
  private readonly cross: GainNode[];
  private readonly night: DynamicsCompressorNode;
  private readonly lift: GainNode;
  private readonly out: GainNode;
  /** Средний уровень октав, дБ. */
  private usual: number[] | null = null;
  private smart: number[] = EQ_BANDS.map(() => 0);
  private readonly spectrum: Float32Array<ArrayBuffer>;
  private readonly wave: Float32Array<ArrayBuffer>;
  private silentFor = 0;
  sound: EqSound = EQ_FLAT;
  private bypass = false;

  constructor(
    private readonly ctx: AudioContext,
    private readonly stream: MediaStream,
  ) {
    this.source = ctx.createMediaStreamSource(stream);
    this.before = new AnalyserNode(ctx, { fftSize: 4096, smoothingTimeConstant: 0 });
    this.after = new AnalyserNode(ctx, { fftSize: 4096, smoothingTimeConstant: 0.75, minDecibels: -90, maxDecibels: -15 });
    this.spectrum = new Float32Array(this.before.frequencyBinCount);
    this.wave = new Float32Array(this.before.fftSize);
    this.pre = new GainNode(ctx);
    this.bass = bassFilter(ctx);
    this.bands = filters(ctx);
    const split = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
    const merge = new ChannelMergerNode(ctx, { numberOfInputs: 2 });
    this.same = [0, 1].map((c) => {
      const g = new GainNode(ctx);
      split.connect(g, c).connect(merge, 0, c);
      return g;
    });
    this.cross = [0, 1].map((c) => {
      const g = new GainNode(ctx, { gain: 0 });
      split.connect(g, c).connect(merge, 0, 1 - c);
      return g;
    });
    this.night = new DynamicsCompressorNode(ctx, { threshold: 0, ratio: 1, knee: 12, attack: 0.01, release: 0.25 });
    this.lift = new GainNode(ctx);
    // Последний рубеж: громкий бас не хрипит, а упирается в ограничитель.
    const limit = new DynamicsCompressorNode(ctx, { threshold: -1.5, ratio: 20, knee: 0, attack: 0.001, release: 0.12 });
    this.out = new GainNode(ctx, { gain: 0 });

    this.source.connect(this.before);
    // Моно-захват раскладывается на оба канала.
    this.pre.channelCount = 2;
    this.pre.channelCountMode = 'explicit';
    const path: AudioNode[] = [this.source, this.pre, this.bass, ...this.bands, split];
    path.reduce((a, b) => a.connect(b));
    merge.connect(this.night).connect(this.lift).connect(limit).connect(this.after);
    limit.connect(this.out).connect(ctx.destination);
  }

  set(sound: EqSound, muted: boolean): void {
    this.sound = sound;
    this.to(this.out.gain, muted ? 0 : 1);
    this.apply();
  }

  /** Послушать, как было без эквалайзера. */
  compare(on: boolean): void {
    this.bypass = on;
    this.apply();
  }

  private to(p: AudioParam, value: number, time = SMOOTH): void {
    p.setTargetAtTime(value, this.ctx.currentTime, time);
  }

  private apply(): void {
    const s = this.bypass ? EQ_FLAT : this.sound;
    const gains = s.gains.map((g, i) => g + (s.smart ? this.smart[i]! : 0));
    gains.forEach((g, i) => this.to(this.bands[i]!.gain, g, s.smart ? 0.4 : SMOOTH));
    this.to(this.bass.gain, bassGain(s));
    // Запас под самую высокую полосу: иначе ограничитель давил бы всё подряд.
    const top = Math.max(0, ...gains) + bassGain(s) * 0.6;
    this.to(this.pre.gain, 10 ** ((-top * 0.45) / 20));
    const w = s.width / 100;
    for (const g of this.same) this.to(g.gain, (1 + w) / 2);
    for (const g of this.cross) this.to(g.gain, (1 - w) / 2);
    this.to(this.night.threshold, s.night ? -36 : 0);
    this.to(this.night.ratio, s.night ? 5 : 1);
    // Компрессор Chromium сам прибавляет громкость, здесь остаток.
    this.to(this.lift.gain, s.night ? 1.1 : 1);
  }

  /** Раз в четверть секунды. false: в захвате ровный ноль слишком долго. */
  tick(audible: boolean): boolean {
    this.before.getFloatTimeDomainData(this.wave);
    const dead = this.wave.every((v) => v === 0);
    this.silentFor = dead && audible ? this.silentFor + TICK_MS : 0;
    if (!dead && this.sound.smart) this.learn();
    return this.silentFor < SILENT_MS;
  }

  private learn(): void {
    this.before.getFloatFrequencyData(this.spectrum);
    const bin = this.ctx.sampleRate / this.before.fftSize;
    const now = EQ_BANDS.map((f) => {
      let power = 0;
      const to = Math.min(this.spectrum.length - 1, (f * Math.SQRT2) / bin);
      for (let k = Math.max(1, Math.floor(f / Math.SQRT2 / bin)); k <= to; k++) power += 10 ** (this.spectrum[k]! / 10);
      return 10 * Math.log10(power + 1e-12);
    });
    if (Math.max(...now) < -65) return;
    const old = this.usual;
    this.usual = old ? now.map((v, i) => old[i]! + (v - old[i]!) * 0.06) : now;
    const off = this.usual.map((v, i) => v - USUAL[i]!);
    // Общая громкость не считается, важен только наклон. Края слышны слабее.
    const middle = off.slice(1, 9).reduce((a, b) => a + b, 0) / 8;
    this.smart = off.map((v, i) => {
      const share = i === 0 || i === 9 ? SMART_SHARE / 2 : SMART_SHARE;
      return Math.max(-SMART_LIMIT, Math.min(SMART_LIMIT, (middle - v) * share));
    });
    this.apply();
  }

  /** Что сейчас добавляет «Умный баланс». */
  get added(): number[] {
    return this.sound.smart && !this.bypass ? this.smart : EQ_BANDS.map(() => 0);
  }

  close(): void {
    this.source.disconnect();
    this.out.disconnect();
    for (const t of this.stream.getTracks()) t.stop();
  }
}

/** Держит по цепочке на каждую вкладку с эквалайзером. */
export class EqEngine {
  private ctx: AudioContext | null = null;
  private readonly chains = new Map<number, { source: number; chain: Chain | null }>();
  private tabs: TabInfo[] = [];
  private timer = 0;

  update(tabs: TabInfo[]): void {
    this.tabs = tabs;
    const wanted = new Map(tabs.filter((t) => t.eq?.source).map((t) => [t.id, t]));
    for (const [id, own] of this.chains) if (wanted.get(id)?.eq!.source !== own.source) this.drop(id);
    for (const t of wanted.values()) {
      const own = this.chains.get(t.id);
      if (own) own.chain?.set(t.eq!.sound, t.muted);
      else void this.start(t.id, t.eq!.source);
    }
    if (!this.chains.size) {
      clearInterval(this.timer);
      this.timer = 0;
      void this.ctx?.close();
      this.ctx = null;
    }
  }

  private async start(id: number, source: number): Promise<void> {
    const own: { source: number; chain: Chain | null } = { source, chain: null };
    this.chains.set(id, own);
    const stream = await grab(id, false);
    // Пока ждали, эквалайзер выключили или вкладку закрыли.
    if (this.chains.get(id) !== own) return stream?.getTracks().forEach((t) => t.stop());
    if (!stream) return void call('eqSilent', id);
    this.ctx ??= new AudioContext({ latencyHint: 'interactive' });
    void this.ctx.resume();
    own.chain = new Chain(this.ctx, stream);
    const t = this.tabs.find((x) => x.id === id);
    if (t?.eq) own.chain.set(t.eq.sound, t.muted);
    this.timer ||= window.setInterval(() => this.tick(), TICK_MS);
  }

  private tick(): void {
    for (const [id, { chain }] of this.chains) {
      const tab = this.tabs.find((t) => t.id === id);
      if (chain && !chain.tick(tab?.audible === true && !tab.muted && tab.volume > 0)) {
        this.drop(id);
        void call('eqSilent', id);
      }
    }
  }

  private drop(id: number): void {
    this.chains.get(id)?.chain?.close();
    this.chains.delete(id);
  }

  /** Звук меняется сразу, пока двигают точку, а запоминается, когда отпустят. */
  preview(id: number, sound: EqSound): void {
    this.chains.get(id)?.chain?.set(sound, this.tabs.find((t) => t.id === id)?.muted ?? false);
  }

  compare(id: number, on: boolean): void {
    this.chains.get(id)?.chain?.compare(on);
  }

  chain(id: number): Pick<Chain, 'after' | 'added'> | null {
    return this.chains.get(id)?.chain ?? null;
  }
}
