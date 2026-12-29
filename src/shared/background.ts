// Фон главной страницы. Своё фото лежит в данных браузера, здесь только его номер.

export type BackgroundKind = 'sky' | 'theme' | 'preset' | 'photo';

export interface Background {
  kind: BackgroundKind;
  /** Имя готового фона из PRESETS. */
  preset: string;
  /** Номер сохранённой копии фото, пустой, если фото нет. */
  photo: string;
  /** Затемнение и размытие картинки: проценты и пиксели. */
  dim: number;
  blur: number;
  /** Какая часть картинки видна, в процентах, и увеличение. */
  x: number;
  y: number;
  zoom: number;
  stars: boolean;
}

export const SKY: Background = { kind: 'sky', preset: 'aurora', photo: '', dim: 0, blur: 0, x: 50, y: 50, zoom: 100, stars: false };

/** Картинки рисует scripts/backgrounds.mjs. */
export const PRESETS: Record<string, string> = {
  aurora: 'Сияние',
  nebula: 'Туманность',
  mountains: 'Закат в горах',
  ocean: 'Океан',
  dunes: 'Дюны',
  mist: 'Туман',
};

export const LIMITS = { dim: [0, 80], blur: [0, 40], x: [0, 100], y: [0, 100], zoom: [100, 300] } as const;

export function cleanBackground(raw: unknown): Background {
  const v = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<Record<keyof Background, unknown>>;
  const out = { ...SKY };
  if (typeof v.preset === 'string' && Object.hasOwn(PRESETS, v.preset)) out.preset = v.preset;
  if (typeof v.photo === 'string' && /^[\w-]{0,40}$/.test(v.photo)) out.photo = v.photo;
  for (const k of ['dim', 'blur', 'x', 'y', 'zoom'] as const) {
    const [min, max] = LIMITS[k];
    if (typeof v[k] === 'number' && Number.isFinite(v[k])) out[k] = Math.round(Math.max(min, Math.min(max, v[k])));
  }
  if (typeof v.stars === 'boolean') out.stars = v.stars;
  if (v.kind === 'theme' || v.kind === 'preset' || (v.kind === 'photo' && out.photo)) out.kind = v.kind;
  return out;
}

export const hasPicture = (b: Background): boolean => b.kind === 'preset' || b.kind === 'photo';

/** Адрес картинки на внутренних страницах. */
export const pictureUrl = (b: Background): string =>
  b.kind === 'preset' ? `/shared/backgrounds/${b.preset}.svg` : b.kind === 'photo' ? `/shared/photo?${b.photo}` : '';
