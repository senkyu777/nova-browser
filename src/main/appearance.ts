import { nativeTheme } from 'electron';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { glassCss, glassOf } from '../shared/glass';
import { STYLES, type StyleName } from '../shared/styles';
import { THEMES, cleanPalette, colorsOf, isPalette, nightOf, themeCss, type Palette, type Theme } from '../shared/theme';
import type { SettingsStore } from './settings';

const MAX_THEMES = 100;
/** Анимации выключены в Windows: Nova тоже показывает всё без движения. */
const CALM = '@media (prefers-reduced-motion: reduce){*,*::before,*::after{animation:none!important;transition:none!important}}\n';
/** Просили показывать анимации всё равно. Признак читает shared/motion.ts. */
const OWN_MOTION = ':root{--own-motion:1}\n';
/** Прозрачность выключена в Windows: стекло становится сплошным, но форма, блик и пружины остаются. */
const SOLID = ':root{--glass-tint:var(--surface);--glass-filter:none}\n';
/** Рабочий стол под окном не виден: панели достаётся свой мягкий свет, иначе стеклу нечего преломлять. */
const LIGHTS =
  '#panel{background:radial-gradient(46% 122% at 10% -30%,color-mix(in srgb,var(--accent) 34%,transparent),transparent),' +
  'radial-gradient(44% 130% at 80% -40%,color-mix(in srgb,var(--accent) 26%,transparent),transparent)}\n';

/** Цвета, которые нужны окну и вкладкам вне HTML. */
export interface NativeLook {
  bg: string;
  splash: string;
  symbol: string;
  /** Доля цвета темы поверх размытого рабочего стола, 0: окно непрозрачное. */
  acrylic: number;
  /** Меню стеклянные, под них нужен снимок страницы. */
  glass: boolean;
  /** Под вкладками свой мягкий свет, кнопки окна не должны его закрывать. */
  lights: boolean;
}

/** Оформление: действующая тема и стиль, их CSS и свои темы пользователя. */
export class Appearance extends EventEmitter<{ change: [] }> {
  private last = '';

  constructor(private readonly settings: SettingsStore) {
    super();
    this.apply();
    settings.on('change', () => this.apply());
    // «Эффекты прозрачности» могли переключить в Windows, пока Nova открыта.
    nativeTheme.on('updated', () => this.apply());
  }

  /** Стекло прозрачное: выбран Glass, и Windows не просит убрать прозрачность (или в Nova решили иначе). */
  private get clear(): boolean {
    const { style, ownGlass } = this.settings.data;
    return style === 'glass' && (ownGlass || !nativeTheme.prefersReducedTransparency);
  }

  get theme(): Theme {
    const { theme, customThemes } = this.settings.data;
    return [...THEMES, ...customThemes].find((t) => t.id === theme) ?? THEMES[0]!;
  }

  /** Меняется вместе с оформлением: по нему страницы узнают, что пора обновить look.css. */
  get key(): string {
    const { style, glass, ownMotion } = this.settings.data;
    const { prefersReducedTransparency: flat } = nativeTheme;
    const extra = (style === 'glass' ? `-${glass.clear}-${glass.blur}${this.clear ? '' : '-solid'}${flat ? '-flat' : ''}` : '') + (ownMotion ? '-motion' : '');
    return `${style}-${Object.values(this.theme.palette).join('').replaceAll('#', '')}${extra}`;
  }

  /** Тёмная ли тема Nova. У цветных и своих тем это решает яркость фона. */
  get dark(): boolean {
    return colorsOf(this.theme.palette).dark;
  }
  /** Просят ли у сайтов тёмное оформление (prefers-color-scheme). */
  get sitesDark(): boolean {
    const { siteTheme } = this.settings.data;
    return siteTheme === 'browser' ? this.dark : siteTheme === 'dark';
  }

  private apply(): void {
    // Меняется сразу во всех вкладках. Вслед за сайтами идут и системные меню.
    const source = this.sitesDark ? 'dark' : 'light';
    if (nativeTheme.themeSource !== source) nativeTheme.themeSource = source;
    const key = `${this.key} ${source}`;
    if (key === this.last) return;
    this.last = key;
    this.emit('change');
  }

  native(): NativeLook {
    const c = colorsOf(this.theme.palette);
    const { style, glass } = this.settings.data;
    // Без «Эффектов прозрачности» Windows вместо рабочего стола красит окно серым, поэтому тогда оно в цвете темы.
    const desktop = STYLES[style].acrylic && !nativeTheme.prefersReducedTransparency;
    return {
      bg: c.bg,
      splash: nightOf(this.theme.palette).bg,
      symbol: c.text2,
      acrylic: desktop ? this.tint(glassOf(this.theme.palette, glass).window) : 0,
      glass: this.clear,
      lights: style === 'glass',
    };
  }

  /** Windows красит размытый рабочий стол под тему сайтов. Если она другая, краски окна нужно больше. */
  private tint(share: number): number {
    return this.sitesDark === this.dark ? share : Math.max(share, 0.9);
  }

  /** look.css: переменные темы и правила стиля. */
  async css(): Promise<string> {
    const { style, glass, ownMotion } = this.settings.data;
    const rules = await readFile(join(__dirname, '..', 'renderer', 'shared', 'styles', `${style}.css`), 'utf8');
    const flat = style === 'glass' && nativeTheme.prefersReducedTransparency;
    return (
      (ownMotion ? OWN_MOTION : CALM) +
      themeCss(this.theme.palette) +
      (style === 'glass' ? glassCss(this.theme.palette, glass) : '') +
      rules +
      (flat ? LIGHTS : '') +
      (style === 'glass' && !this.clear ? SOLID : '')
    );
  }

  /** Создаёт тему или меняет свою уже сохранённую и сразу включает её. */
  save(id: string | null, name: string, palette: unknown): string | null {
    const title = name.trim().slice(0, 40);
    if (!title) return 'Введите название темы';
    if (!isPalette(palette)) return 'В теме не хватает цветов';
    const list = this.settings.data.customThemes;
    const own = list.some((t) => t.id === id);
    if (!own && list.length >= MAX_THEMES) return `Можно сохранить не больше ${MAX_THEMES} тем`;
    const theme: Theme = { id: own ? id! : randomUUID(), name: title, palette: cleanPalette(palette) };
    const customThemes = own ? list.map((t) => (t.id === id ? theme : t)) : [...list, theme];
    this.settings.update({ customThemes, theme: theme.id });
    return null;
  }

  remove(id: string): void {
    const { customThemes, theme } = this.settings.data;
    this.settings.update({
      customThemes: customThemes.filter((t) => t.id !== id),
      ...(theme === id ? { theme: THEMES[0]!.id } : {}),
    });
  }

  setStyle(style: string): void {
    // Glass выбирают ради стекла: рисуем его и тогда, когда в Windows «Эффекты прозрачности» выключены. Отключается там же, в настройках.
    if (Object.hasOwn(STYLES, style)) this.settings.update({ style: style as StyleName, ...(style === 'glass' ? { ownGlass: true } : {}) });
  }

  /** Исходный вид Nova. Свои темы остаются в списке. */
  reset(): void {
    this.settings.update({ theme: THEMES[0]!.id, style: 'standard' });
  }
}

interface ThemeFile {
  format: 'nova-theme';
  version: 1;
  name: string;
  palette: Palette;
}

export const themeToFile = (t: Theme): string =>
  JSON.stringify({ format: 'nova-theme', version: 1, name: t.name, palette: t.palette } satisfies ThemeFile, null, 2);

export function themeFromFile(text: string): { name: string; palette: Palette } | null {
  try {
    const raw = JSON.parse(text) as Partial<ThemeFile> | null;
    if (raw?.format !== 'nova-theme' || !isPalette(raw.palette)) return null;
    return { name: String(raw.name ?? '').trim().slice(0, 40) || 'Импортированная тема', palette: cleanPalette(raw.palette) };
  } catch {
    return null;
  }
}
