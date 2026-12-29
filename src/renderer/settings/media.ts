import { VISUALIZER_LIMITS, type VisualizerSettings } from '../../shared/visualizer';
import { h, slider, toggle } from '../shared/dom';
import { call } from '../shared/page';
import { choice, note, row, section, type Child, type Page } from './ui';

/** Полосы в ритм музыки на звучащей вкладке. */
function visualizer(page: Page): HTMLElement {
  const { visualizer: v, animations } = page.view.settings;
  const save = (patch: Partial<VisualizerSettings>): void => void call('update', { visualizer: { ...page.view.settings.visualizer, ...patch } });
  const own = v.color.startsWith('#');
  const color = h('input', { type: 'color', value: own ? v.color : '#ff5fa2', 'aria-label': 'Свой цвет визуализера' });
  color.addEventListener('change', () => save({ color: color.value }));
  const one = (key: 'height' | 'power', label: string, unit: string): HTMLElement =>
    slider({ label, value: v[key], min: VISUALIZER_LIMITS[key][0], max: VISUALIZER_LIMITS[key][1], unit }, () => {}, (n) => save({ [key]: n }));
  return section(
    'Визуализер',
    h('p', {}, 'Черта под вкладкой, где играет музыка, движется в ритм. Если звук идёт из другой вкладки, полосы появятся под ней.'),
    h('div', { class: 'group' }, row('Показывать визуализер', 'Работает, только пока что-то звучит и окно не свёрнуто.', toggle(v.on, 'Показывать визуализер', (on) => save({ on })))),
    v.on && !animations ? note('В разделе «Оформление» выключены анимации, поэтому сейчас его не видно.', true) : null,
    ...(v.on
      ? [
          h('h3', {}, 'Цвет'),
          h(
            'div',
            { class: 'levels', role: 'radiogroup', 'aria-label': 'Цвет визуализера' },
            choice(v.color === 'theme', () => save({ color: 'theme' }), [h('b', {}, 'Как у темы'), h('span', {}, 'Меняется вместе с ней')]),
            choice(v.color === 'rainbow', () => save({ color: 'rainbow' }), [h('b', {}, 'Радуга'), h('span', {}, 'От розового к зелёному')]),
            choice(own, () => save({ color: color.value }), [h('b', {}, 'Свой цвет'), h('span', {}, own ? v.color : 'Выберите ниже')]),
          ),
          own ? h('label', { class: 'color' }, color, 'Цвет полос') : null,
          h('div', { class: 'sliders', style: 'margin-top:18px' }, one('height', 'Высота', ' px'), one('power', 'Чувствительность', '%')),
        ]
      : []),
    note('Звук вкладки разбирается на этом компьютере и никуда не записывается. Если сайт закрыл его от записи, вместо ритма будет спокойное дыхание.'),
  );
}

/** Защищённая музыка и видео: что с модулем Widevine. */
function drm(page: Page): HTMLElement {
  const { status, version, signed } = page.view.drm;
  const text = {
    loading: 'Загружается. Обычно это занимает несколько секунд после первого запуска.',
    ready: `Работает, версия ${version}.`,
    failed: 'Не загрузился. Проверьте интернет и перезапустите Nova.',
  }[status];
  return section(
    'Защищённая музыка и видео',
    h('p', {}, 'Spotify и видеосервисы шифруют записи. Их расшифровывает модуль Widevine от Google, Nova загружает и обновляет его сама.'),
    h('div', { class: 'group' }, row('Модуль Widevine', text, h('span'))),
    status === 'ready' && !signed
      ? note('У этой сборки Nova нет рабочей подписи castLabs: сайты с проверкой, например Spotify, могут отказаться играть. Как её получить, написано в README.', true)
      : null,
  );
}

export const media = (page: Page): Child[] => [visualizer(page), drm(page)];
