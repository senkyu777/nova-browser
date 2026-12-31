/** Середины полос эквалайзера, Гц. */
export const EQ_BANDS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export const EQ_LIMIT = 12;

export interface EqSound {
  /** Прибавка в каждой полосе, дБ. */
  gains: number[];
  /** Усиление низа, 0–100. */
  bass: number;
  /** Ширина сцены: 0 моно, 100 как в записи, 200 шире. */
  width: number;
  /** Сам подравнивает звучание под то, что играет. */
  smart: boolean;
  /** Тихое громче, громкое тише. */
  night: boolean;
}

export interface EqPreset {
  name: string;
  sound: EqSound;
}

export interface EqSettings {
  /** Последний настроенный звук: с него начинает следующая вкладка. */
  last: EqSound;
  /** Сайты, где эквалайзер включается сам. */
  sites: Record<string, EqSound>;
  mine: EqPreset[];
}

export const MINE_LIMIT = 12;

const sound = (gains: number[], more: Partial<EqSound> = {}): EqSound => ({ gains, bass: 0, width: 100, smart: false, night: false, ...more });

export const EQ_FLAT = sound([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

export const EQ_PRESETS: EqPreset[] = [
  { name: 'Ровно', sound: EQ_FLAT },
  { name: 'Больше баса', sound: sound([5, 5, 3.5, 1, 0, 0, 0, 0, 0.5, 1], { bass: 35 }) },
  { name: 'Электроника', sound: sound([4, 4, 1.5, 0, -1.5, 0, 1, 2, 3.5, 4], { bass: 20, width: 130 }) },
  { name: 'Хип-хоп', sound: sound([5, 4.5, 2, 1.5, -1, -0.5, 1, 0.5, 2, 2.5], { bass: 30 }) },
  { name: 'Рок', sound: sound([3, 2.5, 1.5, 0, -1, -0.5, 1, 2.5, 3, 2.5], { width: 115 }) },
  { name: 'Вокал', sound: sound([-3, -2, -1, 0.5, 2, 3.5, 3.5, 2.5, 1, 0]) },
  { name: 'Кино', sound: sound([3, 3, 1, 0, 0.5, 2, 2.5, 1.5, 1.5, 1], { bass: 15, width: 140 }) },
  { name: 'Ноутбук', sound: sound([-6, -3, 3, 3, 1.5, 0, 0.5, 1.5, 2, 2]) },
  { name: 'Ночь', sound: sound([-4, -3, -1.5, 0, 1, 1.5, 1.5, 1, 0, -1], { night: true }) },
];

const between = (v: unknown, min: number, max: number, spare: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : spare;

/** Приводит к порядку то, что пришло из файла или окна. */
export function cleanEq(raw: unknown): EqSound {
  const v = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<Record<keyof EqSound, unknown>>;
  const gains = Array.isArray(v.gains) ? (v.gains as unknown[]) : [];
  return {
    gains: EQ_BANDS.map((_, i) => Math.round(between(gains[i], -EQ_LIMIT, EQ_LIMIT, 0) * 10) / 10),
    bass: Math.round(between(v.bass, 0, 100, 0)),
    width: Math.round(between(v.width, 0, 200, 100)),
    smart: v.smart === true,
    night: v.night === true,
  };
}

export function cleanEqSettings(raw: unknown): EqSettings {
  const v = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const sites = typeof v.sites === 'object' && v.sites !== null ? Object.entries(v.sites) : [];
  const mine = Array.isArray(v.mine) ? (v.mine as unknown[]) : [];
  return {
    last: cleanEq(v.last),
    sites: Object.fromEntries(sites.filter(([site]) => site).map(([site, s]) => [site, cleanEq(s)])),
    mine: mine
      .filter((m): m is EqPreset => typeof m === 'object' && m !== null && typeof (m as EqPreset).name === 'string' && (m as EqPreset).name.trim() !== '')
      .slice(0, MINE_LIMIT)
      .map((m) => ({ name: m.name.trim().slice(0, 24), sound: cleanEq(m.sound) })),
  };
}

export const sameEq = (a: EqSound, b: EqSound): boolean => JSON.stringify(cleanEq(a)) === JSON.stringify(cleanEq(b));

/** Что панель знает об эквалайзере вкладки. */
export interface TabEq {
  sound: EqSound;
  /** Сайт, для которого он включается сам. Пусто: только на этой вкладке. */
  site: string;
  /** Меняется вместе с содержимым вкладки: захватывать звук надо заново. */
  source: number;
}
