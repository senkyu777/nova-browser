/** Есть в Chromium, но ещё не описан в типах TypeScript. */
declare class MediaStreamTrackProcessor {
  constructor(init: { track: MediaStreamTrack });
  readonly readable: ReadableStream<AudioData>;
}

export const SIZE = 1024;
/** Столько без новых данных: звука нет. */
const STALE_MS = 120;

/**
 * Спектр звука вкладки. Данные приходят прямо из захвата, без Web Audio: его
 * буферы добавляли около 30 мс, и рисунок заметно отставал от ударов.
 */
export class Spectrum {
  rate = 48_000;
  /** Громкость частот в децибелах, SIZE / 2 отсчётов. */
  readonly db = new Float32Array(SIZE / 2);
  private readonly ring = new Float32Array(SIZE);
  private at = 0;
  private fresh = 0;
  private closed = false;
  private part = new Float32Array(0);
  private readonly re = new Float64Array(SIZE);
  private readonly im = new Float64Array(SIZE);
  private readonly window = new Float64Array(SIZE);
  private readonly cos = new Float64Array(SIZE / 2);
  private readonly sin = new Float64Array(SIZE / 2);
  private readonly reader: ReadableStreamDefaultReader<AudioData>;

  constructor(private readonly stream: MediaStream) {
    const peak = SIZE * 0.8;
    for (let i = 0; i < SIZE; i++) {
      // Окно сдвинуто к свежему краю: новый удар виден сразу, а не когда дойдёт до середины.
      this.window[i] = i < peak ? Math.sin(((i / peak) * Math.PI) / 2) ** 2 : Math.cos((((i - peak) / (SIZE - peak)) * Math.PI) / 2) ** 2;
    }
    for (let i = 0; i < SIZE / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / SIZE);
      this.sin[i] = Math.sin((2 * Math.PI * i) / SIZE);
    }
    this.reader = new MediaStreamTrackProcessor({ track: stream.getAudioTracks()[0]! }).readable.getReader();
    void this.pump().catch(() => {});
  }

  close(): void {
    this.closed = true;
    void this.reader.cancel().catch(() => {});
    for (const t of this.stream.getTracks()) t.stop();
  }

  private async pump(): Promise<void> {
    while (!this.closed) {
      const { value, done } = await this.reader.read();
      if (done) return;
      const { numberOfFrames: n, numberOfChannels: channels } = value;
      this.rate = value.sampleRate;
      if (this.part.length !== n) this.part = new Float32Array(n);
      const { ring, part } = this;
      for (let c = 0; c < Math.min(2, channels); c++) {
        value.copyTo(part, { planeIndex: c, format: 'f32-planar' });
        const share = channels > 1 ? 0.5 : 1;
        for (let i = Math.max(0, n - SIZE); i < n; i++) {
          const k = (this.at + i) % SIZE;
          ring[k] = (c ? ring[k]! : 0) + part[i]! * share;
        }
      }
      value.close();
      this.at = (this.at + n) % SIZE;
      this.fresh = performance.now();
    }
  }

  /** Пересчитывает db. false: звука нет. */
  read(): boolean {
    const { ring, re, im, window, cos, sin, db } = this;
    if (performance.now() - this.fresh > STALE_MS) return false;
    let loud = false;
    for (let i = 0, j = 0; i < SIZE; i++) {
      const v = ring[(this.at + i) % SIZE]!;
      if (v !== 0) loud = true;
      re[j] = v * window[i]!;
      im[j] = 0;
      // Следующий номер в порядке, который нужен быстрому преобразованию Фурье.
      let bit = SIZE >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j |= bit;
    }
    if (!loud) return false;
    for (let len = 2; len <= SIZE; len <<= 1) {
      const half = len >> 1;
      const step = SIZE / len;
      for (let from = 0; from < SIZE; from += len) {
        for (let k = 0; k < half; k++) {
          const [c, s] = [cos[k * step]!, sin[k * step]!];
          const [a, b] = [from + k, from + k + half];
          const x = re[b]! * c + im[b]! * s;
          const y = im[b]! * c - re[b]! * s;
          re[b] = re[a]! - x;
          im[b] = im[a]! - y;
          re[a] = re[a]! + x;
          im[a] = im[a]! + y;
        }
      }
    }
    for (let i = 0; i < SIZE / 2; i++) db[i] = 10 * Math.log10((re[i]! ** 2 + im[i]! ** 2) / SIZE ** 2 + 1e-20);
    return true;
  }
}
