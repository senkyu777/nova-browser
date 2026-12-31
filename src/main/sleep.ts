import type { WebContents } from 'electron';

const PROBE_MS = 1500;

/** Почему вкладку нельзя усыпить: страница потеряла бы то, что делает сейчас. */
export type Awake = '' | 'pip' | 'call' | 'play' | 'form' | 'silent';

export const AWAKE_TEXT: Record<Exclude<Awake, ''>, string> = {
  pip: 'видео открыто в отдельном окне',
  call: 'идёт звонок или трансляция',
  play: 'играет видео',
  form: 'на странице есть набранный текст или выбранный файл',
  silent: 'страница не отвечает',
};

/** Выполняется в каждом кадре страницы, поэтому не может ссылаться ни на что снаружи. */
function look(typed: boolean, soon: boolean): string {
  const shown = (el: Element): boolean => el.getClientRects().length > 0;
  const media = [...document.querySelectorAll<HTMLMediaElement>('video, audio')];
  const popup = (window as { documentPictureInPicture?: { window: unknown } }).documentPictureInPicture;
  if (document.pictureInPictureElement || popup?.window) return 'pip';
  if (media.some((m) => m.srcObject instanceof MediaStream && m.srcObject.getTracks().some((t) => t.readyState === 'live'))) return 'call';
  const plays = (m: HTMLMediaElement): boolean => {
    if (m.ended || (m.readyState < 3 && !(soon && m.currentTime > 0))) return false;
    // Немой повторяющийся ролик: украшение вместо картинки, а не просмотр.
    if (m instanceof HTMLVideoElement && m.muted && m.loop) return false;
    // Видео без звуковой дорожки в фоновой вкладке останавливает сам Chromium: его смотрели и продолжат.
    const silent = m instanceof HTMLVideoElement && (m as { webkitAudioDecodedByteCount?: number }).webkitAudioDecodedByteCount === 0;
    // Вкладку только что оставили: видео или песня на паузе ещё нужны.
    return !m.paused || ((silent || soon) && m.currentTime > 0);
  };
  if (media.some(plays)) return 'play';
  for (const el of document.querySelectorAll<HTMLInputElement>('input[type=file]')) if (el.files?.length) return 'form';
  if (!typed) return '';
  const fields = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    'textarea, input:not([type]), input:is([type=text], [type=email], [type=tel], [type=url], [type=number], [type=password], [type=date])',
  );
  for (const el of fields) {
    // Строка поиска после поиска остаётся заполненной, терять в ней нечего.
    const search = /search|combobox/.test(el.getAttribute('role') ?? '') || el.closest('[role=search], form[action*=search i]') || /^(q|query|search.*)$/i.test(el.name);
    if (!search && el.value.trim() && !el.disabled && !el.readOnly && shown(el)) return 'form';
  }
  for (const el of document.querySelectorAll<HTMLElement>('[contenteditable=""], [contenteditable=true], [contenteditable=plaintext-only]')) {
    if (el.textContent?.trim() && shown(el)) return 'form';
  }
  return '';
}

/** Смотрит на саму страницу и на все кадры внутри неё: плееры часто лежат в чужом кадре. */
export async function awake(wc: WebContents, typed: boolean, soon = false): Promise<Awake> {
  const code = `(${look.toString()})(${typed}, ${soon})`;
  const frames = wc.mainFrame.framesInSubtree.filter((f) => /^https?:/.test(f.url));
  const late = new Promise<Awake>((r) => setTimeout(() => r('silent'), PROBE_MS).unref());
  const answers = Promise.all(frames.map((f) => (f.executeJavaScript(code) as Promise<Awake>).catch((): Awake => (f === wc.mainFrame ? 'silent' : ''))));
  return Promise.race([late, answers.then((all) => all.find(Boolean) ?? '')]);
}

/**
 * Место прокрутки вместе с историей хранит и сам Chromium, но страницы, которые дорисовывают
 * себя после загрузки, сначала короче, чем были. Ждём, пока они вырастут.
 */
export function backTo(y: number): string {
  return `(() => {
    const y = ${Math.round(y)}, end = Date.now() + 6000;
    let moved = false;
    const stop = () => (moved = true);
    for (const t of ['wheel', 'keydown', 'pointerdown', 'touchstart']) addEventListener(t, stop, { once: true, passive: true, capture: true });
    const step = () => {
      if (moved || Math.abs(scrollY - y) < 4) return;
      if (document.documentElement.scrollHeight - innerHeight >= y - 4) return scrollTo({ top: y, behavior: 'instant' });
      if (Date.now() < end) setTimeout(step, 150);
    };
    step();
  })()`;
}
