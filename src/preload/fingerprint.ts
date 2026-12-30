import { contextBridge, ipcRenderer } from 'electron';

if (/^https?:$/.test(location.protocol)) {
  const seed = ipcRenderer.sendSync('nova:fingerprint', location.href, window === window.top) as number;
  if (seed) contextBridge.executeInMainWorld({ func: disguise, args: [seed] });
}

/** Выполняется в самой странице до её скриптов, поэтому ни на что снаружи не ссылается. */
function disguise(seed: number): void {
  /** Одинаковые вопросы сайта всегда получают одинаковые ответы: разнобой выдал бы защиту. */
  const noise = (n: number): number => {
    let x = (seed ^ Math.imul(n + 1, 0x9e3779b1)) >>> 0;
    x = Math.imul(x ^ (x >>> 15), 0x85ebca6b) >>> 0;
    return (x ^ (x >>> 13)) >>> 0;
  };
  type Fn = (this: unknown, ...args: unknown[]) => unknown;
  /** Proxy сохраняет имя и длину функции, а её текст остаётся «[native code]». */
  const wrap = (owner: object | undefined, name: string, run: (call: () => unknown, self: never, args: never[]) => unknown): void => {
    const own = owner && Object.getOwnPropertyDescriptor(owner, name);
    if (!own?.value || !own.configurable) return;
    Object.defineProperty(owner, name, {
      ...own,
      value: new Proxy(own.value as Fn, { apply: (fn, self, args) => run(() => Reflect.apply(fn, self, args), self as never, args as never[]) }),
    });
  };
  const constant = (owner: object, name: string, value: number): void => {
    const own = Object.getOwnPropertyDescriptor(owner, name);
    if (own?.get && own.configurable) Object.defineProperty(owner, name, { ...own, get: new Proxy(own.get, { apply: (fn, self, args) => (Reflect.apply(fn, self, args), value) }) });
  };

  // Меняется младший бит примерно каждой тридцатой точки: глазу не видно.
  const stain = (data: Uint8ClampedArray | Uint8Array): void => {
    const step = 4 * (23 + (noise(0) % 17));
    for (let i = 4 * (noise(1) % 7); i < data.length; i += step) if (data[i + 3]) data[i + (noise(i) % 3)]! ^= 1;
  };
  const LIMIT = 16_000_000;
  const read = CanvasRenderingContext2D.prototype.getImageData as Fn;
  const write = CanvasRenderingContext2D.prototype.putImageData as Fn;
  const context = HTMLCanvasElement.prototype.getContext as Fn;
  /** Копия рисунка с искажениями. Сам рисунок на странице не меняем. */
  const copyOf = (canvas: HTMLCanvasElement): HTMLCanvasElement | null => {
    const { width, height } = canvas;
    if (!width || !height || width * height > LIMIT) return null;
    const copy = document.createElement('canvas');
    copy.width = width;
    copy.height = height;
    const c = context.call(copy, '2d') as CanvasRenderingContext2D | null;
    if (!c) return null;
    c.drawImage(canvas, 0, 0);
    const image = read.call(c, 0, 0, width, height) as ImageData;
    stain(image.data);
    write.call(c, image, 0, 0);
    return copy;
  };
  for (const name of ['toDataURL', 'toBlob'] as const) {
    const plain = HTMLCanvasElement.prototype[name] as unknown as Fn;
    wrap(HTMLCanvasElement.prototype, name, (call, self: HTMLCanvasElement, args) => {
      let copy: HTMLCanvasElement | null = null;
      try {
        copy = copyOf(self);
      } catch {
        /* рисунок с чужими картинками: ошибку вернёт сам браузер */
      }
      return copy ? Reflect.apply(plain, copy, args) : call();
    });
  }
  const pixels = (call: () => unknown): unknown => {
    const image = call() as ImageData;
    if (image.data instanceof Uint8ClampedArray && image.data.length <= LIMIT * 4) stain(image.data);
    return image;
  };
  wrap(CanvasRenderingContext2D.prototype, 'getImageData', pixels);
  wrap(globalThis.OffscreenCanvasRenderingContext2D?.prototype, 'getImageData', pixels);

  // Точное название видеокарты заменяем общим.
  for (const gl of [globalThis.WebGLRenderingContext, globalThis.WebGL2RenderingContext]) {
    wrap(gl?.prototype, 'getParameter', (call, _self, args) => {
      const answer = call();
      if (typeof answer !== 'string') return answer;
      return (args[0] as number) === 0x9245 ? 'Google Inc.' : (args[0] as number) === 0x9246 ? 'ANGLE (Direct3D11)' : answer;
    });
    wrap(gl?.prototype, 'readPixels', (call, _self, args) => {
      const answer = call();
      const out = args[6] as unknown;
      if (out instanceof Uint8Array && out.length <= LIMIT * 4) stain(out);
      return answer;
    });
  }

  // Звук: отклонение в миллион раз тише самого сигнала.
  const done = new WeakSet<object>();
  const hiss = (data: Float32Array): void => {
    if (done.has(data)) return;
    done.add(data);
    const by = 1 + ((noise(2) % 1000) - 500) * 1e-9;
    for (let i = noise(3) % 50; i < data.length; i += 50) data[i]! *= by;
  };
  wrap(globalThis.AudioBuffer?.prototype, 'getChannelData', (call) => {
    const data = call() as Float32Array;
    hiss(data);
    return data;
  });
  for (const name of ['getFloatFrequencyData', 'getFloatTimeDomainData']) {
    wrap(globalThis.AnalyserNode?.prototype, name, (call, _self, args) => {
      call();
      const data = args[0] as Float32Array;
      const by = 1 + ((noise(4) % 1000) - 500) * 1e-9;
      for (let i = 0; i < data.length; i += 20) data[i]! *= by;
    });
  }

  // Самые частые значения вместо точных.
  constant(Navigator.prototype, 'hardwareConcurrency', 8);
  constant(Navigator.prototype, 'deviceMemory', 8);
}
