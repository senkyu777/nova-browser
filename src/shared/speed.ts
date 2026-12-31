// Готовые наборы «Быстрее», «Баланс» и «Красивее» из знакомства. Это те же настройки, что и в разделах.
import type { Background } from './background';
import { GLASS } from './glass';
import type { Settings } from './types';

export type SpeedName = 'fast' | 'mid' | 'nice';
export const SPEED_NAMES: SpeedName[] = ['fast', 'mid', 'nice'];

export const SPEED_TEXT: Record<SpeedName, { title: string; text: string }> = {
  fast: { title: 'Быстрее', text: 'Ничего лишнего не движется' },
  mid: { title: 'Баланс', text: 'Красиво, но без лишней работы' },
  nice: { title: 'Красивее', text: 'Живые звёзды и музыка в ритме' },
};

/** Своё фото и выбранную картинку наборы не заменяют, меняются только звёзды на них. */
const backgroundFor = (name: SpeedName, b: Background): Background => {
  const stars = name === 'nice';
  if (b.kind === 'photo' || (b.kind === 'preset' && b.preset !== 'aurora')) return { ...b, stars };
  if (name === 'mid') return { ...b, kind: 'preset', preset: 'aurora', stars };
  return { ...b, kind: stars ? 'sky' : 'theme', stars: false };
};

export function speedPatch(name: SpeedName, s: Settings): Partial<Settings> {
  const lively = name !== 'fast';
  return {
    animations: lively,
    splash: lively,
    visualizer: { ...s.visualizer, on: lively },
    sleepAfter: { fast: 10, mid: 30, nice: 120 }[name],
    background: backgroundFor(name, s.background),
    // У остальных стилей стекла нет.
    ...(s.style === 'glass' ? { glass: lively ? GLASS : { clear: 0, blur: 0 } } : {}),
  };
}

/** Какой набор сейчас включён. Пусто: настройки свои. */
export const speedOf = (s: Settings): SpeedName | '' =>
  SPEED_NAMES.find((name) => Object.entries(speedPatch(name, s)).every(([k, v]) => JSON.stringify(s[k as keyof Settings]) === JSON.stringify(v))) ?? '';

/** Видна ли на главной живая звёздная картина. */
export const starsMove = (s: Settings): boolean => s.animations && (s.background.kind === 'sky' || (s.background.kind === 'preset' && s.background.stars) || (s.background.kind === 'photo' && s.background.stars));

/**
 * Сколько процентов одного ядра занимает Nova. Замеры 31.12.2026 на Ryzen 7 7800X3D: среднее
 * двух-трёх проб по пять секунд, все процессы Nova вместе.
 */
export const LOAD = { home: { moving: 8, still: 0.4 }, music: { moving: 10, still: 0.5 } } as const;

/** Память продаётся такими объёмами, а Windows показывает чуть меньше: часть занята видеокартой. */
export const wholeMemory = (gb: number): number => [2, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256].find((n) => gb <= n + 0.2) ?? Math.round(gb);

/** Совет и его причина словами. */
export function adviseSpeed(m: { memory: number; threads: number; battery: boolean }): { name: SpeedName; why: string } {
  const gb = `${wholeMemory(m.memory)} ГБ памяти`;
  const power = m.battery ? 'компьютер работает от батареи' : 'питание от сети';
  if (m.memory <= 8.2) return { name: 'fast', why: m.battery ? `У вас ${gb}, и ${power}` : `У вас ${gb}` };
  if (m.threads <= 4) return { name: 'fast', why: `У вас ${gb}, но процессор небольшой` };
  if (m.battery) return { name: 'mid', why: `У вас ${gb}, но ${power}` };
  if (m.memory >= 15 && m.threads >= 12) return { name: 'nice', why: `У вас ${gb}, быстрый процессор и ${power}` };
  return { name: 'mid', why: `У вас ${gb} и ${power}` };
}
