import type { Suggestion, UiState } from '../../shared/types';
import { $, h, icon, siteIcon, type IconName } from '../shared/dom';
import { call, command } from './api';
import type { Popovers } from './popovers';

export type PaletteMode = 'all' | 'split' | 'shot';

interface Row {
  icon: IconName;
  image?: string | null;
  /** Для сайтов: буква, если картинки нет. */
  letter?: string;
  title: string;
  side?: string;
  run(): void;
}

type Command = [icon: IconName, title: string, name: string, keys?: string, words?: string];

const COMMANDS: Command[] = [
  ['plus', 'Новая вкладка', 'new-tab', 'Ctrl+T'],
  ['window', 'Вернуть закрытую вкладку', 'restore-tab', 'Ctrl+Shift+T'],
  ['close', 'Закрыть вкладку', 'close-tab', 'Ctrl+W'],
  ['columns', 'Разделить экран', 'split', 'Ctrl+Shift+E', 'две вкладки рядом split'],
  ['columns', 'Поменять половины местами', 'swap-split', '', 'разделение экрана'],
  ['group', 'Добавить вкладку в новую группу', 'new-group'],
  ['side', 'Боковая панель', 'side', 'Ctrl+Shift+B', 'sidebar'],
  ['book', 'Режим чтения', 'reader', 'F9', 'статья reader'],
  ['camera', 'Снимок видимой части', 'shot-visible', '', 'скриншот screenshot'],
  ['camera', 'Снимок всей страницы', 'shot-full', '', 'скриншот screenshot'],
  ['pip', 'Картинка в картинке', 'pip', 'Ctrl+Shift+P', 'видео pip'],
  ['focus', 'Режим фокуса', 'focus-mode', 'Ctrl+Shift+F', 'скрыть панель'],
  ['moon', 'Усыпить неактивные вкладки', 'sleep-others', '', 'память сон'],
  ['find', 'Найти на странице', 'find', 'Ctrl+F'],
  ['star', 'Добавить в закладки или убрать', 'bookmark', 'Ctrl+D'],
  ['star', 'Закладки', 'bookmarks', 'Ctrl+Shift+O'],
  ['history', 'История', 'history', 'Ctrl+H'],
  ['download', 'Загрузки', 'downloads', 'Ctrl+J'],
  ['mute', 'Выключить или включить звук', 'mute'],
  ['sound', 'Громкость вкладок', 'sound', '', 'звук тише громче'],
  ['spark', 'Помощник', 'assistant', 'Ctrl+Shift+A', 'ии ai попросить'],
  ['settings', 'Настройки помощника', 'assistant-settings', '', 'ии ai ключ gemini openrouter'],
  ['window', 'На весь экран', 'fullscreen', 'F11'],
  ['file', 'Напечатать', 'print', 'Ctrl+P'],
  ['puzzle', 'Расширения', 'extensions'],
  ['key', 'Пароли', 'passwords'],
  ['user', 'Аккаунт и синхронизация', 'account'],
  ['folder', 'Перенос из Chrome и Edge', 'import', '', 'импорт закладки пароли история'],
  ['route', 'Прокси в этой вкладке', 'proxy-tab', '', 'vpn warp впн включить выключить'],
  ['route', 'Настройки прокси', 'proxy-settings', '', 'vpn warp впн'],
  ['edit', 'Фон главной страницы', 'customize', '', 'обои картинка фото звёзды настроить'],
  ['info', 'О браузере', 'about', '', 'версия обновление обновить'],
  ['settings', 'Настройки', 'settings', 'Ctrl+,', 'тема стиль'],
  ['reload', 'Обновить без кэша', 'hard-reload', 'Ctrl+F5'],
];

const ICONS: Record<Suggestion['type'], IconName> = {
  search: 'search',
  recent: 'history',
  url: 'globe',
  history: 'history',
  bookmark: 'star',
};

/** Командная строка: команды, открытые вкладки, адреса и поиск в одном поле. */
export class Palette {
  private readonly list = h('div', { class: 'rows', role: 'listbox', 'aria-label': 'Результаты' });
  private readonly input = h('input', { type: 'text', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Команда, вкладка или адрес' });
  /** Передать набранное помощнику. */
  onAsk: (text: string) => void = () => {};
  private mode: PaletteMode = 'all';
  private rows: Row[] = [];
  private selected = 0;
  private request = 0;

  constructor(
    private readonly pops: Popovers,
    private readonly state: () => UiState | null,
  ) {
    $('#cmd-pop').append(h('div', { class: 'line' }, icon('search'), this.input), this.list);
    this.input.addEventListener('input', () => void this.refresh());
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.rows[this.selected]?.run();
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const count = this.rows.length;
      if (count) this.select((this.selected + (e.key === 'ArrowDown' ? 1 : -1) + count) % count);
    });
  }

  open(mode: PaletteMode): void {
    // Повторное нажатие закрывает.
    if (this.pops.current === 'cmd-pop' && this.mode === mode) return this.pops.close();
    this.mode = mode;
    this.input.value = '';
    this.input.placeholder =
      mode === 'split' ? 'Что открыть рядом с этой вкладкой?' : mode === 'shot' ? 'Что снять?' : 'Команда, вкладка, сайт или запрос';
    this.pops.open('cmd-pop');
    this.input.focus();
    void this.refresh();
  }

  private act(run: () => void): () => void {
    return () => {
      this.pops.close();
      run();
    };
  }

  private async refresh(): Promise<void> {
    const id = ++this.request;
    const text = this.input.value.trim();
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const fits = (...parts: (string | undefined)[]): boolean => {
      const all = parts.join(' ').toLowerCase();
      return words.every((w) => all.includes(w));
    };
    const s = this.state();
    if (!s) return;

    const { mode } = this;
    const commands = COMMANDS.filter(([, , name]) => {
      if (mode === 'shot') return name.startsWith('shot-');
      return mode === 'all' && (name !== 'swap-split' || s.split) && (name !== 'restore-tab' || s.canRestore);
    })
      .filter(([, title, , , extra]) => fits(title, extra))
      .map(([ico, title, name, keys]): Row => ({ icon: ico, title, side: keys ?? '', run: this.act(() => command(name)) }));
    const tabs = (mode === 'shot' ? [] : s.tabs)
      .filter((t) => t.id !== s.activeId && fits(t.title))
      .slice(0, mode === 'split' ? 30 : 6)
      .map(
        (t): Row => ({
          icon: 'globe',
          image: t.favicon,
          letter: t.letter,
          title: t.title,
          side: mode === 'split' ? '' : 'Открытая вкладка',
          run: this.act(() => void call(mode === 'split' ? 'beside' : 'activate', t.id)),
        }),
      );
    if (mode === 'split' && fits('Новая вкладка')) {
      tabs.unshift({ icon: 'plus', title: 'Новая вкладка', run: this.act(() => void call('beside', 0)) });
    }

    let sites: Row[] = [];
    if (mode === 'all' && text) {
      sites = (await call<Suggestion[]>('suggest', text)).slice(0, 5).map((x) => ({
        icon: ICONS[x.type],
        title: x.title,
        side: x.type === 'history' || x.type === 'bookmark' ? x.value.replace(/^https?:\/\/(www\.)?/, '') : '',
        run: this.act(() => void call('navigate', x.value)),
      }));
      if (id !== this.request) return;
    }
    this.rows = [...commands.slice(0, text ? 6 : 40), ...tabs, ...sites];
    if (mode === 'all' && words.length > 1) this.rows.push({ icon: 'spark', title: `Попросить помощника: ${text}`, run: this.act(() => this.onAsk(text)) });
    // Введён адрес: он важнее совпавших команд.
    if (/^\S+\.\S+$/.test(text)) this.rows = [...sites, ...tabs, ...commands.slice(0, 6)];
    this.paint();
  }

  private paint(): void {
    this.list.replaceChildren(
      ...this.rows.map((r, i) =>
        h(
          'button',
          { class: 'row', role: 'option', tabindex: -1, onpointerdown: (e: Event) => e.preventDefault(), onpointermove: () => this.select(i, false), onclick: r.run },
          r.letter !== undefined ? siteIcon(r.image ?? null, r.letter) : r.image ? h('img', { src: r.image, alt: '' }) : icon(r.icon),
          h('span', { class: 'grow' }, r.title),
          h('span', { class: 'side' }, r.side ?? ''),
        ),
      ),
      ...(this.rows.length ? [] : [h('p', {}, 'Ничего не нашлось')]),
    );
    this.select(0);
  }

  private select(index: number, scroll = true): void {
    this.selected = index;
    [...this.list.children].forEach((el, i) => {
      el.classList.toggle('sel', i === index);
      el.setAttribute('aria-selected', String(i === index));
      if (i === index && scroll) el.scrollIntoView({ block: 'nearest' });
    });
  }
}
