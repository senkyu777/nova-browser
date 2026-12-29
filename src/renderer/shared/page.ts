import type { PagePrefs } from '../../shared/types';
import { setLook } from './look';

interface PageApi {
  call(method: string, ...args: unknown[]): Promise<unknown>;
  on(listener: (topic: string) => void): void;
}

const api = (window as unknown as { nova: PageApi }).nova;

export const call = <T = void>(method: string, ...args: unknown[]): Promise<T> =>
  api.call(method, ...args) as Promise<T>;
export const onChange = (listener: (topic: string) => void): void => api.on(listener);

/** Применяет настройку анимаций и следит за её изменением. */
export function watchPrefs(apply?: (p: PagePrefs) => void): void {
  const load = async (): Promise<void> => {
    const prefs = await call<PagePrefs>('prefs');
    document.documentElement.classList.toggle('no-motion', !prefs.animations);
    setLook(prefs.look);
    apply?.(prefs);
  };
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
