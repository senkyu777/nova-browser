import { AI_PROVIDERS, type AiProvider } from '../../shared/types';
import { h } from '../shared/dom';
import { call } from '../shared/page';
import { choice, keyForm, note, section, type Child, type Page } from './ui';

const INFO: Record<AiProvider, { title: string; hint: string; where: string; warning: string }> = {
  gemini: {
    title: 'Google Gemini',
    hint: 'Быстрый. Работает не во всех странах.',
    where: 'Ключ создаётся на aistudio.google.com в разделе «API keys», карта не нужна.',
    warning: 'На бесплатном тарифе Google может использовать просьбы для улучшения своих продуктов.',
  },
  openrouter: {
    title: 'OpenRouter',
    hint: 'Сам выбирает свободную бесплатную модель. Подойдёт, если Gemini недоступен.',
    where: 'Ключ создаётся на openrouter.ai в разделе «Keys», карта не нужна. Платные модели Nova не вызывает.',
    warning: 'Просьбу обрабатывает владелец бесплатной модели, он может её сохранить.',
  },
};

let busy = false;
let said = '';

export function assistant(page: Page): Child[] {
  const { provider, keys } = page.view.ai;
  const info = INFO[provider];
  const pick = (id: AiProvider): void => {
    said = '';
    void call('update', { aiProvider: id });
  };
  return [
    section(
      'Помощник ИИ',
      h('p', {}, 'Выполняет просьбы словами: «выключи звук на этой вкладке», «закрой вкладки с YouTube», «сделай тему темнее». Открывается значком в панели или клавишами Ctrl+Shift+A.'),
      h(
        'div',
        { class: 'levels', role: 'radiogroup', 'aria-label': 'Кто отвечает' },
        ...AI_PROVIDERS.map((id) => choice(provider === id, () => pick(id), [h('b', {}, INFO[id].title), h('span', {}, INFO[id].hint)])),
      ),
      h('h3', {}, `Ключ ${info.title}`),
      h('p', {}, info.where),
      keyForm({
        label: `Ключ ${info.title}`,
        saved: keys[provider],
        busy,
        save: (key) => {
          busy = true;
          said = 'Проверяю ключ…';
          page.render();
          void call<string | null>('aiKey', provider, key).then((problem) => {
            busy = false;
            said = problem ?? (key ? 'Ключ работает и сохранён.' : 'Ключ удалён.');
            return page.refresh();
          });
        },
      }),
      note(said),
      note('Ключ хранится только на этом компьютере, его шифрует Windows.'),
    ),
    section(
      'Что он может',
      h(
        'ul',
        { class: 'plain' },
        h('li', {}, 'Звук и громкость вкладок, поиск нужной вкладки, группы, сон.'),
        h('li', {}, 'Открыть сайт или поиск, сменить тему, выполнить обычную команду браузера.'),
        h('li', {}, 'Закрыть вкладки и удалить историю, кэш или cookie. Перед этим он всегда спросит.'),
      ),
      h('p', { class: 'note' }, `Других действий у него нет. ИИ получает только текст вашей просьбы: ни адресов, ни названий вкладок Nova не отправляет. ${info.warning}`),
    ),
  ];
}
