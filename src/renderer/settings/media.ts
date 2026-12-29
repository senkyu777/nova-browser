import { h } from '../shared/dom';
import { note, row, section, type Child, type Page } from './ui';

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

export const media = (page: Page): Child[] => [drm(page)];
