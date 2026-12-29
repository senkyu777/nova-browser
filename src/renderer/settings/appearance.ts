import {
  PALETTE_KEYS,
  PALETTE_LABELS,
  THEMES,
  colorsOf,
  contrast,
  paletteNotes,
  themeVars,
  type Palette,
  type Theme,
} from '../../shared/theme';
import { STYLES, STYLE_NAMES, type StyleName } from '../../shared/styles';
import { SITE_THEMES, type AiMessage, type AiTheme } from '../../shared/types';
import { confirmDialog } from '../shared/confirm';
import { GLASS_LIMITS, glassOf } from '../../shared/glass';
import { SITE_THEME_LABELS } from '../../shared/labels';
import { h, slider, toggle } from '../shared/dom';
import { call } from '../shared/page';
import { button, choice, group, iconButton, keyForm, note, row, section, trash, type Child, type Page } from './ui';

/** Тема, которую сейчас создают или меняют. Живёт, пока открыта страница настроек. */
let draft: { id: string | null; name: string; palette: Palette } | null = null;
let chat: AiMessage[] = [];
let busy = false;
const notes = { theme: '', ai: '', key: '' };

/** Маленький макет браузера в цветах темы. */
function preview(palette: Palette): HTMLElement {
  const style = Object.entries(themeVars(palette))
    .map(([k, v]) => `${k}:${v}`)
    .join(';');
  return h(
    'span',
    { class: 'mock', style, 'aria-hidden': 'true' },
    h('span', { class: 'mock-tabs' }, h('i'), h('i')),
    h('span', { class: 'mock-bar' }),
    h('span', { class: 'mock-page' }, h('b', {}, 'Nova'), h('span', { class: 'mock-search' }), h('span', { class: 'mock-stars' })),
  );
}

function themeCard(t: Theme, page: Page, own: boolean): HTMLElement {
  const chosen = page.view.settings.theme === t.id;
  const card = choice(chosen, () => void call('update', { theme: t.id }), [preview(t.palette), h('b', {}, t.name)], 'theme');
  if (!own) return card;
  return h(
    'div',
    { class: 'own' },
    card,
    h(
      'div',
      { class: 'own-actions' },
      iconButton('edit', `Изменить тему ${t.name}`, () => {
        draft = { id: t.id, name: t.name, palette: { ...t.palette } };
        chat = [];
        page.render();
        document.querySelector('#editor')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }),
      iconButton('download', `Сохранить тему ${t.name} в файл`, () => void call('exportTheme', t.id)),
      trash(`Удалить тему ${t.name}`, () => {
        void confirmDialog({
          title: `Удалить тему «${t.name}»?`,
          text: 'Вернуть её можно будет только из сохранённого файла.',
          keep: 'Отмена',
          go: 'Удалить',
        }).then((ok) => (ok ? call('removeTheme', t.id) : undefined));
      }),
    ),
  );
}

export function themes(page: Page): Child[] {
  const { customThemes, theme } = page.view.settings;
  const active = [...THEMES, ...customThemes].find((t) => t.id === theme) ?? THEMES[0]!;
  return [
    section(
      'Тема',
      h(
        'div',
        { class: 'levels', role: 'radiogroup', 'aria-label': 'Тема' },
        ...THEMES.map((t) => themeCard(t, page, false)),
        ...customThemes.map((t) => themeCard(t, page, true)),
      ),
      h(
        'div',
        { class: 'form' },
        button('Создать свою тему', () => {
          draft = { id: null, name: '', palette: { ...active.palette } };
          chat = [];
          page.render();
          document.querySelector('#editor')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
        }),
        button('Загрузить из файла', () => {
          void call<string | null>('importTheme').then((problem) => {
            notes.theme = problem ?? '';
            void page.refresh();
          });
        }),
      ),
      note(notes.theme, true),
    ),
    draft ? editor(page, draft) : null,
  ];
}

/** Пока ползунок движется, меняется только эта страница, остальное обновится, когда его отпустят. */
function glassSliders(page: Page): HTMLElement {
  const { glass, theme, customThemes } = page.view.settings;
  const palette = ([...THEMES, ...customThemes].find((t) => t.id === theme) ?? THEMES[0]!).palette;
  const now = { ...glass };
  const { style } = document.documentElement;
  const one = (key: 'clear' | 'blur', label: string, unit: string): HTMLElement =>
    slider(
      { label, value: glass[key], min: GLASS_LIMITS[key][0], max: GLASS_LIMITS[key][1], unit },
      (v) => {
        now[key] = v;
        for (const [name, value] of Object.entries(glassOf(palette, now).vars)) style.setProperty(name, value);
      },
      () => {
        const names = Object.keys(glassOf(palette, now).vars);
        addEventListener('nova-look', () => names.forEach((name) => style.removeProperty(name)), { once: true });
        void call('update', { glass: now });
      },
    );
  return h(
    'div',
    { class: 'sliders' },
    one('clear', 'Прозрачность', '%'),
    one('blur', 'Размытие', ''),
    note('Самое прозрачное стекло всё равно немного затемняет или осветляет фон: так текст читается на любой картинке.'),
  );
}

let siteNote = '';

export function siteThemes(page: Page): HTMLElement {
  const { siteTheme, darkenSites, darkenExcept } = page.view.settings;
  const site = h('input', { class: 'field', placeholder: 'example.com', 'aria-label': 'Сайт без затемнения' });
  const add = (e: Event): void => {
    e.preventDefault();
    void call<string | null>('darkenSite', site.value, false).then((problem) => {
      siteNote = problem ?? '';
      if (!problem) site.value = '';
      page.render();
    });
  };
  return section(
    'Тема сайтов',
    h(
      'div',
      { class: 'levels', role: 'radiogroup', 'aria-label': 'Тема сайтов' },
      ...SITE_THEMES.map((t) =>
        choice(siteTheme === t, () => void call('update', { siteTheme: t }), [h('b', {}, SITE_THEME_LABELS[t].title), h('span', {}, SITE_THEME_LABELS[t].hint)]),
      ),
    ),
    group(
      row(
        'Затемнять сайты без тёмной темы',
        'Когда у сайтов включена тёмная тема. Меняются фон и текст, фото и видео остаются как есть.',
        toggle(darkenSites, 'Затемнять сайты без тёмной темы', (on) => void call('update', { darkenSites: on })),
      ),
    ),
    ...(darkenSites
      ? [
          h('h3', {}, 'Не затемнять'),
          h('p', {}, 'Если затемнение испортило сайт, добавьте его сюда или нажмите на щит в адресной строке.'),
          h('form', { class: 'form', onsubmit: add }, site, h('button', { class: 'btn' }, 'Добавить')),
          note(siteNote, true),
          darkenExcept.length
            ? group(...[...darkenExcept].sort().map((s) => row(s, '', trash(`Снова затемнять ${s}`, () => void call('darkenSite', s, true)))))
            : null,
        ]
      : []),
  );
}

export function homePage(): HTMLElement {
  return section(
    'Главная страница',
    h('p', {}, 'Звёздное небо, цвет темы, готовая картинка или своё фото.'),
    button('Настроить фон', () => void call('customize')),
  );
}

export function styles(page: Page): Child[] {
  const { style, theme } = page.view.settings;
  const card = (s: StyleName): HTMLElement =>
    choice(style === s, () => void call('style', s), [h('b', {}, STYLES[s].title), h('span', {}, STYLES[s].hint)]);
  const standard = style === 'standard' && theme === THEMES[0]!.id;
  const reset = button('Сбросить до стандартного браузера', () => void call('resetLook'));
  reset.disabled = standard;
  return [
    section(
      'Стиль',
      h('p', {}, 'Стиль меняет форму, шрифты и эффекты. Цвета остаются от темы.'),
      h('div', { class: 'levels', role: 'radiogroup', 'aria-label': 'Стиль' }, ...STYLE_NAMES.map(card)),
      style === 'glass' ? glassSliders(page) : null,
      reset,
      note(standard ? 'Сейчас включён исходный вид Nova.' : 'Вернутся тёмная тема и стиль «Стандарт». Свои темы и остальные настройки сохранятся.'),
    ),
  ];
}

function editor(page: Page, d: NonNullable<typeof draft>): HTMLElement {
  const name = h('input', { class: 'field', value: d.name, placeholder: 'Название темы', 'aria-label': 'Название темы' });
  name.addEventListener('input', () => (d.name = name.value));
  const look = h('div', { class: 'draft-look' });
  const report = h('div', { role: 'status' });
  const paint = (): void => {
    look.replaceChildren(preview(d.palette));
    report.replaceChildren(...contrastReport(d.palette));
  };
  const colors = PALETTE_KEYS.map((k) => {
    const input = h('input', { type: 'color', value: d.palette[k], 'aria-label': PALETTE_LABELS[k] });
    input.addEventListener('input', () => {
      d.palette[k] = input.value;
      paint();
    });
    return h('label', { class: 'color' }, input, PALETTE_LABELS[k]);
  });
  paint();

  const save = async (): Promise<void> => {
    notes.theme = (await call<string | null>('saveTheme', d.id, d.name, d.palette)) ?? '';
    if (!notes.theme) draft = null;
    await page.refresh();
  };
  const el = section(
    d.id ? 'Изменить тему' : 'Своя тема',
    h('div', { class: 'draft' }, look, h('div', { class: 'draft-side' }, h('div', { class: 'colors' }, ...colors), report)),
    assistant(page, d),
    h(
      'div',
      { class: 'form', style: 'margin-top:20px' },
      name,
      button('Сохранить и включить', () => void save(), 'primary'),
      button('Отмена', () => {
        draft = null;
        notes.theme = '';
        page.render();
      }),
    ),
  );
  el.id = 'editor';
  return el;
}

function contrastReport(p: Palette): HTMLElement[] {
  const c = colorsOf(p);
  const ratio = (a: string, b: string): string => `${contrast(a, b).toLocaleString('ru', { maximumFractionDigits: 1 })} : 1`;
  const fixed = paletteNotes(p);
  return [
    h('p', { class: 'note' }, `Контраст текста ${ratio(c.text, c.surface)}, акцента ${ratio(c.accent, c.surface)}. Норма: не меньше 4,5 : 1.`),
    h(
      'p',
      { class: 'note' },
      fixed.length ? `Чтобы всё читалось, Nova сама поправит: ${fixed.join(', ')}. Макет показывает итог.` : 'Все цвета читаются без поправок.',
    ),
  ];
}

// ---------- Помощник ----------

function assistant(page: Page, d: NonNullable<typeof draft>): HTMLElement {
  const ready = page.view.geminiKey;
  const input = h('input', {
    class: 'field',
    placeholder: chat.length ? 'Что изменить? Например: теплее и темнее' : 'Например: ночной Токио после дождя',
    'aria-label': 'Описание темы',
    maxlength: 500,
  });
  const ask = async (text: string): Promise<void> => {
    if (!text.trim() || busy) return;
    busy = true;
    notes.ai = '';
    // Помощник дорабатывает то, что сейчас на экране, с учётом ручных правок.
    const turn: AiMessage = { role: 'user', text: `${text.trim()}\n\nCurrent palette: ${JSON.stringify(d.palette)}` };
    page.render();
    const answer = await call<AiTheme | { error: string }>('aiTheme', [...chat, turn]);
    busy = false;
    if ('error' in answer) {
      notes.ai = answer.error;
      page.render();
      return;
    }
    chat = [...chat, turn, { role: 'model' as const, text: JSON.stringify(answer) }].slice(-12);
    if (draft === d) {
      d.palette = answer.palette;
      if (!d.id) d.name = answer.name;
    }
    page.render();
  };
  const last = chat.at(-1);
  const reply = last ? (JSON.parse(last.text) as AiTheme).reply : '';
  return h(
    'div',
    {},
    h('h3', {}, 'Помощник ИИ'),
    ready
      ? h(
          'form',
          {
            class: 'form',
            onsubmit: (e: Event) => {
              e.preventDefault();
              const text = input.value;
              input.value = input.defaultValue;
              void ask(text).catch(() => (busy = false));
            },
          },
          input,
          h('button', { class: 'btn', disabled: busy }, busy ? 'Подбираю цвета…' : chat.length ? 'Доработать' : 'Предложить'),
        )
      : null,
    note(reply),
    note(notes.ai, true),
    ready
      ? h('p', { class: 'note' }, 'Описание уходит в Google Gemini. На бесплатном тарифе Google может использовать его для улучшения своих продуктов, поэтому не пишите личного.')
      : h('p', {}, 'Опишите тему словами, и ИИ предложит палитру. Нужен бесплатный ключ Gemini API: создайте его на aistudio.google.com в разделе «API keys».'),
    ready ? h('details', {}, h('summary', {}, 'Ключ Gemini API'), keyBlock(page, ready)) : keyBlock(page, ready),
  );
}

let keyBusy = false;
function keyBlock(page: Page, saved: boolean): HTMLElement {
  return h(
    'div',
    {},
    keyForm({
      label: 'Ключ Gemini API',
      saved,
      busy: keyBusy,
      save: (key) => {
        keyBusy = true;
        notes.key = 'Проверяю ключ…';
        page.render();
        void call<string | null>('geminiKey', key).then((problem) => {
          keyBusy = false;
          notes.key = problem ?? (key ? 'Ключ работает и сохранён.' : 'Ключ удалён.');
          return page.refresh();
        });
      },
    }),
    note(notes.key),
  );
}
