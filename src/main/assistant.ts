import { THEMES } from '../shared/theme';
import type { AiMessage, AssistantReply, Settings } from '../shared/types';
import { hostOf, toUrl } from './address';
import type { Browser } from './browser';
import { runCommand } from './commands';
import { addressOf, type Tab } from './tabs';
import { suggestTheme } from './theme-ai';

const MAX_ACTIONS = 5;
const MEMORY = 6;

/** Команды браузера, которые можно доверить помощнику: обратимые и без доступа к данным. */
const COMMANDS: Record<string, string> = {
  'new-tab': 'Новая вкладка открыта',
  'restore-tab': 'Закрытая вкладка возвращена',
  back: 'Вернулся на страницу назад',
  forward: 'Перешёл на страницу вперёд',
  home: 'Открыта домашняя страница',
  reload: 'Страница обновляется',
  reader: 'Режим чтения переключён',
  pip: 'Видео в отдельном окне',
  side: 'Боковая панель переключена',
  'focus-mode': 'Режим фокуса переключён',
  bookmark: 'Закладка изменена',
  find: 'Открыт поиск по странице',
  'zoom-in': 'Масштаб увеличен',
  'zoom-out': 'Масштаб уменьшен',
  'zoom-reset': 'Масштаб снова 100%',
  fullscreen: 'Полный экран переключён',
  'shot-visible': 'Снимок сделан',
  'shot-full': 'Делаю снимок всей страницы',
  history: 'Открыта история',
  bookmarks: 'Открыты закладки',
  downloads: 'Открыты загрузки',
  settings: 'Открыты настройки',
};

const DATA: Record<string, { ask: string; done: string }> = {
  history: { ask: 'Удалить всю историю посещений', done: 'История удалена' },
  searches: { ask: 'Удалить историю поиска', done: 'История поиска удалена' },
  cache: { ask: 'Очистить кэш', done: 'Кэш очищен' },
  cookies: { ask: 'Удалить cookie и данные сайтов: вы выйдете из всех аккаунтов', done: 'Cookie и данные сайтов удалены' },
};

const SYSTEM = `You turn a request to a desktop web browser called Nova into actions. The request is in any language, mostly Russian.
Answer with one JSON object and nothing else: {"actions": [action, ...], "reply": string}
Only these actions exist, never invent others:
{"do":"mute","tabs":T} and {"do":"unmute","tabs":T}
{"do":"volume","tabs":T,"percent":0-100}
{"do":"close","tabs":T}
{"do":"activate","tabs":T}
{"do":"sleep","tabs":T}
{"do":"group","tabs":T,"name":string}
{"do":"open","text":string} opens a new tab: text is a web address, or a search query
{"do":"theme","request":string} changes the colours of the browser, request is what the user wants, in their words
{"do":"standard-theme","id":${THEMES.map((t) => `"${t.id}"`).join('|')}} only if the user names one of these themes
{"do":"command","name":${Object.keys(COMMANDS).map((c) => `"${c}"`).join('|')}} for the current tab or window
{"do":"clear","what":${Object.keys(DATA).map((c) => `"${c}"`).join('|')}}
T says which tabs: "current", "others" (all but the current one), "all", "sounding" (playing sound now), or a list of words to look for in tab titles and site names.
You cannot see the tabs. For a site or a service give its domain word in Latin letters, and other spellings if they are common: ютуб -> ["youtube"], вк -> ["vk.com"].
Do what is asked and nothing extra, at most ${MAX_ACTIONS} actions. If the request needs something that is not in the list, or is only a question, return no actions and say so in reply.
reply: one short sentence in the language of the user.`;

type Which = 'current' | 'others' | 'all' | 'sounding' | string[];
type Action =
  | { do: 'mute' | 'unmute' | 'close' | 'activate' | 'sleep'; tabs: Which }
  | { do: 'volume'; tabs: Which; percent: number }
  | { do: 'group'; tabs: Which; name: string }
  | { do: 'open' | 'theme'; text: string }
  | { do: 'standard-theme'; id: string }
  | { do: 'command'; name: string }
  | { do: 'clear'; what: string };

const text = (v: unknown, max = 300): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function which(v: unknown): Which | null {
  if (v === 'current' || v === 'others' || v === 'all' || v === 'sounding') return v;
  const words = (Array.isArray(v) ? v : [v]).map((w) => text(w, 60).toLowerCase()).filter((w) => w.length > 1);
  return words.length ? words.slice(0, 8) : null;
}

/** Что прислала модель, проверяется целиком: незнакомое действие или поле не выполняется. */
function readAction(raw: unknown): Action | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const a = raw as Record<string, unknown>;
  switch (a.do) {
    case 'mute':
    case 'unmute':
    case 'close':
    case 'activate':
    case 'sleep': {
      const tabs = which(a.tabs);
      return tabs && { do: a.do, tabs };
    }
    case 'volume': {
      const tabs = which(a.tabs);
      const percent = Number(a.percent);
      return tabs && Number.isFinite(percent) ? { do: 'volume', tabs, percent: Math.round(Math.max(0, Math.min(100, percent))) } : null;
    }
    case 'group': {
      const tabs = which(a.tabs);
      return tabs && { do: 'group', tabs, name: text(a.name, 40) };
    }
    case 'open':
      return text(a.text) ? { do: 'open', text: text(a.text, 2000) } : null;
    case 'theme':
      return text(a.request) ? { do: 'theme', text: text(a.request) } : null;
    case 'standard-theme':
      return THEMES.some((t) => t.id === a.id) ? { do: 'standard-theme', id: String(a.id) } : null;
    case 'command':
      return Object.hasOwn(COMMANDS, String(a.name)) ? { do: 'command', name: String(a.name) } : null;
    case 'clear':
      return Object.hasOwn(DATA, String(a.what)) ? { do: 'clear', what: String(a.what) } : null;
    default:
      return null;
  }
}

/** Действия, которые ждут согласия. Закроются именно те вкладки, которые человек увидел в вопросе. */
interface Pending {
  id: number;
  tabs: number[];
  clear: string[];
}

/** Помощник: понимает просьбу и выполняет её действиями из списка выше. Других у него нет. */
export class Assistant {
  private talk: AiMessage[] = [];
  private pending: Pending | null = null;
  private nextId = 1;
  private busy = false;
  private before: Pick<Settings, 'theme' | 'customThemes'> | null = null;

  constructor(private readonly b: Browser) {}

  async run(input: string): Promise<AssistantReply> {
    const request = input.trim().slice(0, 500);
    const { ai } = this.b;
    if (!ai.ready) return { text: 'Помощнику нужен бесплатный ключ.', needKey: true };
    if (!request || this.busy) return { text: 'Подождите, выполняю прошлую просьбу.', bad: true };
    this.busy = true;
    this.pending = null;
    this.before = null;
    try {
      const raw = await ai.ask(SYSTEM, [...this.talk, { role: 'user', text: request }]);
      const listed = Array.isArray(raw.actions) ? raw.actions.slice(0, MAX_ACTIONS) : [];
      const actions = listed.map(readAction).filter((a) => a !== null);
      this.talk = [...this.talk, { role: 'user' as const, text: request }, { role: 'model' as const, text: JSON.stringify({ actions, reply: '' }) }].slice(-MEMORY);
      if (!actions.length) return { text: listed.length ? 'Такого я не умею.' : text(raw.reply, 400) || 'Такого я не умею.' };
      return await this.perform(actions);
    } catch (e) {
      return { text: (e as Error).message, bad: true };
    } finally {
      this.busy = false;
    }
  }

  private async perform(actions: Action[]): Promise<AssistantReply> {
    // Кого касается просьба, решаем сразу: после первого же действия текущая вкладка может стать другой.
    const plan = actions.map((action) => ({ action, tabs: 'tabs' in action ? this.pick(action.tabs) : [] }));
    const done: string[] = [];
    const closing = new Set<Tab>();
    const clear = new Set<string>();
    for (const { action, tabs } of plan) {
      if (action.do === 'clear') clear.add(action.what);
      else if (action.do === 'close' && tabs.length) for (const t of tabs) closing.add(t);
      else done.push(await this.one(action, tabs));
    }
    const said = done.join('. ');
    const undo = this.before !== null;
    if (!closing.size && !clear.size) return { text: `${said}.`, undo };
    const id = this.nextId++;
    this.pending = { id, tabs: [...closing].map((t) => t.id), clear: [...clear] };
    return {
      text: said ? `${said}.` : '',
      undo,
      ask: {
        id,
        title: [closing.size ? `Закрыть вкладки: ${closing.size}` : '', ...[...clear].map((c) => DATA[c]!.ask)].filter(Boolean).join('. ') + '?',
        list: [...closing].map((t) => t.title),
        note: clear.size ? 'Вернуть удалённое будет нельзя.' : '',
        yes: clear.size ? (closing.size ? 'Закрыть и удалить' : 'Удалить') : 'Закрыть',
      },
    };
  }

  /** Сначала ищем по адресу сайта: в заголовке «youtube» бывает и у чужих страниц. */
  private pick(which: Which): Tab[] {
    const { list, active } = this.b.tabs;
    if (which === 'all') return [...list];
    if (which === 'current') return active ? [active] : [];
    if (which === 'others') return list.filter((t) => t !== active);
    if (which === 'sounding') return list.filter((t) => t.wc.isCurrentlyAudible());
    const has = (s: string): boolean => which.some((w) => s.toLowerCase().includes(w));
    const sites = list.filter((t) => has(hostOf(addressOf(t))));
    return sites.length ? sites : list.filter((t) => has(t.title));
  }

  private async one(a: Exclude<Action, { do: 'clear' }>, tabs: Tab[]): Promise<string> {
    const { b } = this;
    if ('tabs' in a && !tabs.length) return a.tabs === 'sounding' ? 'Ни одна вкладка сейчас не звучит' : 'Таких вкладок нет';
    const which = tabs.length === 1 ? `«${tabs[0]!.title}»` : `вкладок: ${tabs.length}`;
    switch (a.do) {
      case 'mute':
      case 'unmute':
        for (const t of tabs) b.tabs.setMuted(t, a.do === 'mute');
        return `${a.do === 'mute' ? 'Звук выключен' : 'Звук включён'}, ${which}`;
      case 'volume':
        for (const t of tabs) b.tabs.setVolume(t, a.percent);
        return `Громкость ${a.percent}%, ${which}`;
      case 'activate':
        b.tabs.activate(tabs[0]!.id);
        return `Открыта вкладка «${tabs[0]!.title}»`;
      case 'sleep': {
        const count = tabs.filter((t) => b.tabs.sleep(t)).length;
        return count ? `Усыплено вкладок: ${count}` : 'Усыплять нечего: вкладки видны, играют звук или в них набран текст';
      }
      case 'group': {
        const id = b.tabs.newGroup(tabs[0]!.id);
        for (const t of tabs.slice(1)) b.tabs.setGroup(t.id, id);
        b.tabs.editGroup(id, { name: a.name });
        return `В группе «${a.name || 'без названия'}» вкладок: ${tabs.length}`;
      }
      case 'open': {
        const url = toUrl(a.text);
        const web = url && /^https?:/i.test(url) ? url : null;
        b.tabs.create({ url: web ?? b.search(a.text) });
        return web ? `Открываю ${hostOf(web)}` : `Ищу «${a.text}»`;
      }
      case 'standard-theme':
        this.remember();
        b.settings.update({ theme: a.id });
        return `Тема «${THEMES.find((t) => t.id === a.id)!.name}» включена`;
      case 'theme': {
        const { palette } = b.appearance.theme;
        const next = await suggestTheme(b.ai, [{ role: 'user', text: `${a.text}\n\nCurrent palette: ${JSON.stringify(palette)}` }]);
        if ('error' in next) return next.error;
        this.remember();
        const problem = b.appearance.save(null, next.name, next.palette);
        if (problem) this.before = null;
        return problem ?? `Тема «${next.name}» включена и сохранена`;
      }
      case 'command':
        runCommand(b, a.name);
        return COMMANDS[a.name]!;
      case 'close':
        return '';
    }
  }

  private remember(): void {
    const { theme, customThemes } = this.b.settings.data;
    this.before ??= { theme, customThemes };
  }

  /** Возвращает тему, которая была до последней просьбы. */
  undo(): AssistantReply {
    if (!this.before) return { text: 'Возвращать нечего.' };
    this.b.settings.update(this.before);
    this.before = null;
    return { text: 'Прежняя тема возвращена.' };
  }

  async confirm(id: number, yes: boolean): Promise<AssistantReply> {
    const { pending, b } = this;
    if (pending?.id !== id) return { text: 'Этот вопрос уже устарел.' };
    this.pending = null;
    if (!yes) return { text: 'Ничего не изменилось.' };
    const done: string[] = [];
    for (const what of pending.clear) {
      await b.clearData(what);
      done.push(DATA[what]!.done);
    }
    const tabs = pending.tabs.filter((t) => b.tabs.byId(t));
    for (const t of tabs) b.tabs.close(t);
    if (pending.tabs.length) done.push(`Закрыто вкладок: ${tabs.length}. Вернуть: Ctrl+Shift+T`);
    return { text: `${done.join('. ')}.` };
  }
}
