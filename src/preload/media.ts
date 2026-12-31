import { contextBridge, ipcRenderer } from 'electron';

/**
 * Что звучит на странице: музыка или плеер с видео. Плееры видно только в мире страницы:
 * многие сайты с музыкой, например Spotify, держат их вне документа.
 */
if (/^(https?|blob|about):$/.test(location.protocol) && origin !== 'https://accounts.google.com') {
  contextBridge.executeInMainWorld({ func: hook, args: [(state: string) => ipcRenderer.send('nova:media', state)] });
}

/** Выполняется в мире страницы до её кода, поэтому не может ссылаться ни на что снаружи. */
function hook(send: (state: string) => void): void {
  const { stringify } = JSON;
  const media = HTMLMediaElement.prototype;
  const session = 'mediaSession' in navigator ? navigator.mediaSession : null;
  /** Гудок сообщения или голосовое короче песни. */
  const SHORT = 30;
  const EVERY_MS = 4000;
  /** Здесь картинка в плеере только сопровождает песню. */
  const musicOnly = location.hostname === 'music.youtube.com';
  const spotify = location.hostname === 'open.spotify.com';

  const known = new WeakSet<HTMLMediaElement>();
  const playing = new Set<HTMLMediaElement>();
  /** Последний плеер с музыкой: по нему видно место и на паузе. */
  let song: HTMLMediaElement | null = null;
  /** Место, которое сайт сам сообщил системе. */
  let told: { position: number; duration: number; rate: number; at: number } | null = null;
  let clock = { seconds: NaN, at: 0 };
  let stopped = false;
  let sent = '';
  let sentAt = 0;
  let timer = 0;

  const kindOf = (el: HTMLMediaElement): 'music' | 'video' | '' => {
    // Живой поток: звонок или трансляция экрана.
    if (el.muted || !el.volume || el.srcObject) return '';
    if (!musicOnly && el instanceof HTMLVideoElement && el.videoWidth && el.isConnected) {
      const { width, height } = el.getBoundingClientRect();
      if (width >= 120 && height >= 68) return 'video';
    }
    // У радио длительность бесконечная, у ещё не загруженного плеера NaN.
    return el.duration >= SHORT ? 'music' : '';
  };

  /** Spotify показывает время только на самой странице: «1:23». */
  const seconds = (id: string): number => {
    const parts = document.querySelector(`[data-testid="${id}"]`)?.textContent?.trim().split(':').map(Number) ?? [];
    return parts.length > 1 ? parts.reduce((sum, n) => sum * 60 + n, 0) : NaN;
  };
  const tick = (): void => {
    const now = seconds('playback-position');
    if (Number.isNaN(now)) return;
    const at = Date.now();
    // На странице целые секунды, настоящее место от нуля до секунды впереди. Держим самую позднюю догадку.
    const guess = clock.seconds + (at - clock.at) / 1000;
    if (clock.seconds >= 0 && now <= guess && now > guess - 1.3) return;
    const jump = !(clock.seconds >= 0) || Math.abs(now - guess) > 0.12;
    clock = { seconds: now, at };
    if (jump) soon();
  };

  const place = (paused: boolean): { position: number; duration: number; rate: number } => {
    const now = Date.now();
    const passed = (at: number, rate: number): number => (paused ? 0 : ((now - at) / 1000) * rate);
    const own = song && Number.isFinite(song.duration) ? song.duration : 0;
    // Время самого плеера точнее, если он играет именно этот трек, а не склейку из нескольких.
    if (song && own && (told ? Math.abs(own - told.duration) < 3 : !spotify)) return { position: song.currentTime, duration: own, rate: song.playbackRate };
    if (told) return { position: told.position + passed(told.at, told.rate), duration: told.duration, rate: told.rate };
    if (clock.seconds >= 0) return { position: clock.seconds + passed(clock.at, 1), duration: seconds('playback-duration') || 0, rate: 1 };
    return { position: song?.currentTime ?? 0, duration: own, rate: song?.playbackRate ?? 1 };
  };

  /** На паузе место стоит, а после неё идёт с того же числа. */
  const hold = (stop: boolean): void => {
    if (stop === stopped) return;
    stopped = stop;
    const now = Date.now();
    if (told) told = { ...told, position: told.position + (stop ? ((now - told.at) / 1000) * told.rate : 0), at: now };
    clock = { ...clock, seconds: clock.seconds + (stop ? (now - clock.at) / 1000 : 0), at: now };
  };

  const report = (): void => {
    timer = 0;
    const meta = session?.metadata ?? null;
    let kind: 'music' | 'video' | '' = '';
    let heard = false;
    for (const el of playing) {
      const k = kindOf(el);
      if (k === 'music') {
        song = el;
        kind ||= k;
      } else if (k === 'video') {
        // Немой ролик рядом с песней: звука в нём нет, хотя он и не выключен.
        heard ||= (el as unknown as { webkitAudioDecodedByteCount?: number }).webkitAudioDecodedByteCount !== 0;
        if (heard || !kind) kind = k;
      }
    }
    if (kind === 'video' && !heard && [...playing].some((el) => kindOf(el) === 'music')) kind = 'music';
    // Звук может идти и без плеера, через Web Audio. Музыкой его считаем, если сайт назвал песню.
    if (!kind && !playing.size && session?.playbackState === 'playing' && meta?.title) kind = 'music';
    const paused = kind === '';
    const about = { kind, music: song !== null, title: meta?.title ?? '', artist: meta?.artist ?? '', album: meta?.album ?? '', art: (meta?.artwork ?? []).map(({ src, sizes }) => ({ src, sizes })) };
    const key = stringify(about);
    // О страницах без музыки сообщаем, только когда что-то поменялось.
    if (!song && kind !== 'music' && (sent ? key === sent : !kind)) return;
    sent = key;
    sentAt = Date.now();
    send(stringify({ ...about, paused, at: sentAt, ...place(paused) }));
  };
  const soon = (): void => void (timer ||= window.setTimeout(report, 60));

  const watch = (el: HTMLMediaElement): void => {
    if (known.has(el)) return;
    known.add(el);
    const on = (types: string[], run: () => void): void => types.forEach((t) => el.addEventListener(t, run));
    on(['playing'], () => {
      playing.add(el);
      hold(false);
      soon();
    });
    on(['pause', 'ended', 'emptied'], () => {
      if (!playing.delete(el)) return;
      if (!playing.size) hold(true);
      soon();
    });
    on(['seeked', 'ratechange', 'durationchange', 'volumechange', 'resize'], () => {
      if (playing.has(el) || el === song) soon();
    });
    on(['timeupdate'], () => {
      if (spotify) tick();
      if (playing.has(el) && Date.now() - sentAt > EVERY_MS) soon();
    });
    if (!el.paused) {
      playing.add(el);
      soon();
    }
  };

  // Proxy сохраняет имя и вид встроенной функции: проверки сайтов не замечают разницы.
  const after = <F extends (...a: never[]) => unknown>(f: F, run: (self: unknown, args: unknown[]) => void): F =>
    new Proxy(f, {
      apply(target, self, args) {
        const result: unknown = Reflect.apply(target, self, args);
        run(self, args);
        return result;
      },
    });
  media.play = after(media.play, (el) => void (el instanceof HTMLMediaElement && watch(el)));
  addEventListener('playing', (e) => {
    if (!(e.target instanceof HTMLMediaElement) || known.has(e.target)) return;
    watch(e.target);
  }, true);

  if (!session) return;
  const own = MediaSession.prototype;
  for (const name of ['metadata', 'playbackState'] as const) {
    const field = Object.getOwnPropertyDescriptor(own, name);
    if (!field?.set) continue;
    Object.defineProperty(own, name, {
      ...field,
      set: after(field.set as (v: never) => void, () => {
        // Место прошлой песни к новой не относится.
        if (name === 'metadata' && told && Date.now() - told.at > 1000) told = null;
        soon();
      }),
    });
  }
  own.setPositionState = after(own.setPositionState, (_s, [raw]) => {
    const state = raw as MediaPositionState | undefined;
    const jump = !told || Math.abs(told.position + ((Date.now() - told.at) / 1000) * told.rate - (state?.position ?? 0)) > 1.5;
    told = state?.duration ? { position: state.position ?? 0, duration: state.duration, rate: state.playbackRate ?? 1, at: Date.now() } : null;
    if (jump) soon();
  });
}
