import { contextBridge, ipcRenderer } from 'electron';

/**
 * Громкость вкладки. Своей ручки у Chromium нет, только «выключить звук», поэтому
 * умножаем громкость самих плееров и Web Audio. Сайт видит те числа, которые поставил сам.
 */
// Страницу входа Google не трогаем. origin, а не адрес: у пустых рамок внутри неё своего адреса нет.
if (/^(https?|blob|about):$/.test(location.protocol) && origin !== 'https://accounts.google.com') {
  let set: ((level: number) => void) | null = null;
  ipcRenderer.on('nova:volume', (_e, level: number) => set?.(level));
  contextBridge.executeInMainWorld({ func: hook, args: [(ready: (level: number) => void) => void (set = ready)] });
  ipcRenderer.send('nova:volume');
}

/** Выполняется в мире страницы до её кода, поэтому не может ссылаться ни на что снаружи. */
function hook(give: (set: (level: number) => void) => void): void {
  const media = HTMLMediaElement.prototype;
  const volume = Object.getOwnPropertyDescriptor(media, 'volume');
  if (!volume?.get || !volume.set) return;
  const { get, set } = volume as { get(): number; set(v: number): void };
  const { apply } = Reflect;
  let level = 1;
  /** Громкость, которую выбрал сайт. */
  const chosen = new WeakMap<HTMLMediaElement, number>();
  /** Плееры, звук которых идёт дальше через Web Audio: там его уже убавит узел громкости. */
  const routed = new WeakSet<HTMLMediaElement>();
  let players: WeakRef<HTMLMediaElement>[] = [];

  const tune = (el: HTMLMediaElement): void => apply(set, el, [(chosen.get(el) ?? 1) * (routed.has(el) ? 1 : level)]);
  const track = (el: HTMLMediaElement): void => {
    if (chosen.has(el)) return;
    chosen.set(el, apply(get, el, []));
    players.push(new WeakRef(el));
    if (level !== 1) tune(el);
  };
  // Proxy сохраняет имя и вид встроенной функции: проверки сайтов не замечают разницы.
  const wrap = <F extends (...a: never[]) => unknown>(f: F, run: (self: never, args: unknown[], native: () => unknown) => unknown): F =>
    new Proxy(f, { apply: (target, self, args) => run(self as never, args, () => apply(target, self, args)) });

  Object.defineProperty(media, 'volume', {
    ...volume,
    get: wrap(get, (el: HTMLMediaElement, _a, native) => chosen.get(el) ?? native()),
    set: wrap(set, (el: HTMLMediaElement, [value], native) => {
      const v = Number(value);
      // Неверное значение: пусть ошибку покажет сам Chromium.
      if (!(el instanceof HTMLMediaElement) || !(v >= 0 && v <= 1)) return native();
      track(el);
      chosen.set(el, v);
      return tune(el);
    }),
  });
  // Плеер может играть, не попав на страницу: так устроен Spotify.
  media.play = wrap(media.play, (el: HTMLMediaElement, _a, native) => {
    if (el instanceof HTMLMediaElement) track(el);
    return native();
  });
  for (const type of ['loadstart', 'play']) {
    addEventListener(type, (e) => void (e.target instanceof HTMLMediaElement && track(e.target)), true);
  }

  // Web Audio: перед выходом контекста стоит общий узел громкости.
  const { connect, disconnect } = AudioNode.prototype;
  const gains = new WeakMap<AudioNode, GainNode>();
  let outputs: WeakRef<GainNode>[] = [];
  const live = (to: unknown): to is AudioDestinationNode => to instanceof AudioDestinationNode && to.context instanceof AudioContext;
  const gainOf = (to: AudioDestinationNode): GainNode => {
    let node = gains.get(to);
    if (!node) {
      node = new GainNode(to.context, { gain: level });
      gains.set(to, node);
      outputs.push(new WeakRef(node));
      apply(connect, node, [to]);
    }
    return node;
  };
  AudioNode.prototype.connect = wrap(connect as never, (from: AudioNode, args, native) => {
    if (!live(args[0]) || from.context !== args[0].context) return native();
    apply(connect, from, [gainOf(args[0]), ...args.slice(1)] as never);
    return args[0];
  });
  AudioNode.prototype.disconnect = wrap(disconnect as never, (from: AudioNode, args, native) => {
    const node = live(args[0]) ? gains.get(args[0]) : undefined;
    return node ? apply(disconnect, from, [node, ...args.slice(1)] as never) : native();
  });
  const route = (el: unknown): void => {
    if (!(el instanceof HTMLMediaElement)) return;
    track(el);
    routed.add(el);
    tune(el);
  };
  AudioContext.prototype.createMediaElementSource = wrap(AudioContext.prototype.createMediaElementSource, (_c, [el], native) => {
    const node = native();
    route(el);
    return node;
  });
  window.MediaElementAudioSourceNode = new Proxy(MediaElementAudioSourceNode, {
    construct(target, args, self) {
      const node = Reflect.construct(target, args, self) as object;
      route((args[1] as MediaElementAudioSourceOptions | undefined)?.mediaElement);
      return node;
    },
  });

  give((next) => {
    // Совсем ноль сайт принял бы за свою настройку: событие volumechange перестало бы приходить.
    level = Math.max(1e-4, Math.min(1, next));
    for (const el of document.querySelectorAll<HTMLMediaElement>('video, audio')) track(el);
    players = players.filter((ref) => ref.deref());
    for (const ref of players) tune(ref.deref()!);
    outputs = outputs.filter((ref) => ref.deref());
    for (const ref of outputs) {
      const { gain, context } = ref.deref()!;
      gain.setTargetAtTime(level, context.currentTime, 0.015);
    }
  });
}
