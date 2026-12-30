import type { PagePrefs } from '../../shared/types';
import { Backdrop, paintStars, someStars } from './backdrop';
import { setLook } from './look';
import { pauseWhenHidden } from './motion';

interface PageApi {
  call(method: string, ...args: unknown[]): Promise<unknown>;
  on(listener: (topic: string) => void): void;
  onLevels(listener: (levels: Uint8Array) => void): void;
}

const api = (window as unknown as { nova: PageApi }).nova;

export const call = <T = void>(method: string, ...args: unknown[]): Promise<T> =>
  api.call(method, ...args) as Promise<T>;
export const onChange = (listener: (topic: string) => void): void => api.on(listener);
/** Полосы спектра музыки, 0–255, примерно тридцать раз в секунду. */
export const onLevels = (listener: (levels: Uint8Array) => void): void => api.onLevels(listener);

let underlay: { backdrop: Backdrop; sky: HTMLCanvasElement } | null = null;

/** В стиле Glass под карточками виден фон главной страницы. */
function showUnderlay(prefs: PagePrefs): void {
  if (!prefs.glass) {
    underlay?.backdrop.root.remove();
    underlay = null;
    document.documentElement.classList.remove('picture');
    document.documentElement.style.removeProperty('--star');
    return;
  }
  if (!underlay) {
    const backdrop = new Backdrop();
    const sky = document.createElement('canvas');
    backdrop.root.append(sky);
    // Списки бывают длинными: там стеклом становится весь фон, а не каждая карточка.
    backdrop.root.classList.toggle('sheet', location.hostname !== 'settings');
    const stars = someStars(60);
    new ResizeObserver(() => paintStars(sky, stars)).observe(sky);
    addEventListener('nova-look', () => paintStars(sky, stars));
    underlay = { backdrop, sky };
  }
  const { background: b } = prefs;
  underlay.backdrop.show(b);
  underlay.sky.hidden = !(b.kind === 'sky' || (b.stars && b.kind !== 'theme'));
}

/** Внутренние страницы, у которых под содержимым есть место для фона. */
const ROOMY = ['settings', 'history', 'bookmarks', 'downloads', 'search'];

/** Применяет настройку анимаций и следит за её изменением. */
export function watchPrefs(apply?: (p: PagePrefs) => void): void {
  const load = async (): Promise<void> => {
    const prefs = await call<PagePrefs>('prefs');
    document.documentElement.classList.toggle('no-motion', !prefs.animations);
    setLook(prefs.look);
    if (ROOMY.includes(location.hostname)) showUnderlay(prefs);
    apply?.(prefs);
  };
  pauseWhenHidden();
  void load();
  onChange((topic) => {
    if (topic === 'settings') void load();
  });
}

const DAY = 24 * 60 * 60 * 1000;

export function dayLabel(time: number): string {
  const start = new Date().setHours(0, 0, 0, 0);
  if (time >= start) return 'Сегодня';
  if (time >= start - DAY) return 'Вчера';
  return new Date(time).toLocaleDateString('ru', { day: 'numeric', month: 'long', year: 'numeric' });
}

export const timeLabel = (time: number): string =>
  new Date(time).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });

export function sizeLabel(bytes: number): string {
  const units = ['Б', 'КБ', 'МБ', 'ГБ'];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toLocaleString('ru', { maximumFractionDigits: i ? 1 : 0 })} ${units[i]}`;
}
