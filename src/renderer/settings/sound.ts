import type { SiteSound } from '../../shared/types';
import { h, slider } from '../shared/dom';
import { call } from '../shared/page';
import { group, iconButton, section, trash, type Page } from './ui';

/** Общая громкость и сайты, для которых громкость запомнили. */
export function sound(page: Page): HTMLElement[] {
  const { volume, siteVolumes } = page.view.settings;
  const sites = Object.entries(siteVolumes).sort(([a], [b]) => a.localeCompare(b));
  const save = (site: string, next: SiteSound | null): void => void call('siteVolume', site, next);
  return [
    section(
      'Громкость браузера',
      h('p', {}, 'Действует на все вкладки сразу. Громкость отдельной вкладки меняется правым щелчком по ней.'),
      h('div', { class: 'sliders' }, slider({ label: 'Общая громкость', value: volume, min: 0, max: 100, unit: '%' }, (v) => void call('masterVolume', v), (v) => void call('update', { volume: v }))),
    ),
    section(
      'Громкость сайтов',
      h('p', {}, sites.length ? 'Включается сама, когда вы открываете сайт.' : 'Сайтов пока нет. Нажмите правой кнопкой по вкладке, выберите громкость и включите «Запомнить для этого сайта».'),
      sites.length
        ? group(
            ...sites.map(([site, s]) =>
              h(
                'div',
                { class: 'item site-volume' },
                iconButton(s.muted ? 'mute' : 'sound', `${s.muted ? 'Включить' : 'Выключить'} звук на ${site}`, () => save(site, { ...s, muted: !s.muted })),
                slider({ label: site, value: s.volume, min: 0, max: 100, unit: '%' }, () => {}, (v) => save(site, { volume: v, muted: s.muted && !v })),
                trash(`Забыть громкость ${site}`, () => save(site, null)),
              ),
            ),
          )
        : null,
    ),
  ];
}
