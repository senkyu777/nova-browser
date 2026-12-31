export const VISUALIZER_STYLES = ['wave', 'bars', 'pulse', 'particles', 'rainbow', 'bottom', 'top', 'classic', 'drops'] as const;
export type VisualizerStyle = (typeof VISUALIZER_STYLES)[number];

export const VISUALIZER_LABELS: Record<VisualizerStyle, { title: string; hint: string }> = {
  wave: { title: 'Волна', hint: 'Линия бежит по контуру вкладки' },
  bars: { title: 'Столбики', hint: 'Стоят вокруг вкладки' },
  pulse: { title: 'Неоновый пульс', hint: 'Контур вспыхивает на ударах' },
  particles: { title: 'Частицы', hint: 'Искры летят по контуру' },
  rainbow: { title: 'Радуга', hint: 'Цвета бегут по кругу' },
  bottom: { title: 'Свечение снизу', hint: 'Мягкий свет под названием' },
  top: { title: 'Свечение сверху', hint: 'Мягкий свет стекает вниз' },
  classic: { title: 'Полосы снизу', hint: 'Растут от нижнего края' },
  drops: { title: 'Полосы сверху', hint: 'Растут от верхнего края' },
};

export interface VisualizerSettings {
  on: boolean;
  style: VisualizerStyle;
  /** Цвет темы, радуга или свой цвет #rrggbb. */
  color: string;
  /** Проценты. */
  brightness: number;
  /** Насколько далеко рисунок отходит от края вкладки, пиксели. */
  height: number;
  /** Чувствительность, проценты. */
  power: number;
}

export const VISUALIZER: VisualizerSettings = { on: true, style: 'wave', color: 'theme', brightness: 90, height: 18, power: 100 };
export const VISUALIZER_LIMITS = { brightness: [20, 100], height: [6, 32], power: [30, 200] } as const;

export function cleanVisualizer(raw: unknown): VisualizerSettings {
  const v = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<Record<keyof VisualizerSettings, unknown>>;
  const pick = (k: keyof typeof VISUALIZER_LIMITS): number => {
    const [min, max] = VISUALIZER_LIMITS[k];
    const n = v[k];
    return typeof n === 'number' && Number.isFinite(n) ? Math.round(Math.max(min, Math.min(max, n))) : VISUALIZER[k];
  };
  const color = String(v.color ?? '').toLowerCase();
  return {
    on: typeof v.on === 'boolean' ? v.on : VISUALIZER.on,
    style: VISUALIZER_STYLES.find((s) => s === v.style) ?? VISUALIZER.style,
    color: color === 'rainbow' || /^#[0-9a-f]{6}$/.test(color) ? color : VISUALIZER.color,
    brightness: pick('brightness'),
    height: pick('height'),
    power: pick('power'),
  };
}
