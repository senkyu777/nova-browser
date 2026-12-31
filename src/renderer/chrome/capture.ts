import { call } from './api';

let ready: ((stream: MediaStream | null) => void) | null = null;
let queue: Promise<unknown> = Promise.resolve();

addEventListener('nova-grab', () => {
  const give = ready;
  ready = null;
  if (!give) return;
  // Обработка голоса портит музыку, а без latency буфер вчетверо длиннее.
  const audio: MediaTrackConstraints & { latency: number } = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2, latency: 0.01 };
  navigator.mediaDevices.getDisplayMedia({ audio, video: false }).then(give, () => give(null));
});

/**
 * Звук вкладки. echo: она продолжает звучать сама, иначе её слышно только через панель.
 * Просьбы идут по одной: main отвечает на ту, что назвали последней.
 */
export function grab(tab: number, echo: boolean): Promise<MediaStream | null> {
  const mine = queue.then(async () => {
    const stream = new Promise<MediaStream | null>((done) => {
      ready = done;
      setTimeout(() => done(null), 5000);
    });
    if (await call<boolean>('grab', tab, echo)) return stream;
    ready = null;
    return null;
  });
  queue = mine.catch(() => {});
  return mine;
}
