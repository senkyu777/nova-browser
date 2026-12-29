export interface VisualizerSettings {
  on: boolean;
  /** Цвет темы, радуга или свой цвет #rrggbb. */
  color: string;
  /** Высота самых высоких полос, пиксели. */
  height: number;
  /** Чувствительность, проценты. */
  power: number;
}

export const VISUALIZER: VisualizerSettings = { on: true, color: 'theme', height: 18, power: 100 };
export const VISUALIZER_LIMITS = { height: [6, 32], power: [30, 200] } as const;

export function cleanVisualizer(raw: unknown): VisualizerSettings {
  const v = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<Record<keyof VisualizerSettings, unknown>>;
  const pick = (k: 'height' | 'power'): number => {
    const [min, max] = VISUALIZER_LIMITS[k];
    const n = v[k];
    return typeof n === 'number' && Number.isFinite(n) ? Math.round(Math.max(min, Math.min(max, n))) : VISUALIZER[k];
  };
  const color = String(v.color ?? '').toLowerCase();
  return {
    on: typeof v.on === 'boolean' ? v.on : VISUALIZER.on,
    color: color === 'rainbow' || /^#[0-9a-f]{6}$/.test(color) ? color : VISUALIZER.color,
    height: pick('height'),
    power: pick('power'),
  };
}
