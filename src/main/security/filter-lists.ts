import { adsAndTrackingLists } from '@ghostery/adblocker';

const UBO = adsAndTrackingLists.filter((u) => u.includes('/ublock-origin/') || u.includes('/peter-lowe/'));

/** Откуда берутся фильтры. Основные списки скачиваются у их авторов. */
export const LISTS: { id: string; name: string; urls: string[] }[] = [
  { id: 'easylist', name: 'EasyList', urls: ['https://easylist.to/easylist/easylist.txt'] },
  { id: 'easyprivacy', name: 'EasyPrivacy', urls: ['https://easylist.to/easylist/easyprivacy.txt'] },
  // Реклама на русских и украинских сайтах.
  { id: 'ruadlist', name: 'RU AdList', urls: ['https://easylist-downloads.adblockplus.org/ruadlist.txt'] },
  // YouTube и сайты, которые борются с блокировщиками.
  { id: 'ublock', name: 'uBlock Origin', urls: UBO },
];

/** Файлы списков, где только трекеры: EasyPrivacy, такой же список uBlock Origin и его исключения для сломанных сайтов. */
export const TRACKERS = new RegExp(`[\\\\/](easyprivacy-0|ublock-(${UBO.flatMap((u, i) => (/privacy|unbreak/.test(u) ? [i] : [])).join('|')}))\\.txt$`);

/** Скрипты-заглушки, на которые ссылаются фильтры uBlock Origin. */
export const RESOURCES = `${UBO[0]!.split('/assets/')[0]}/assets/ublock-origin/resources.json`;

export interface FilterJob {
  texts: string[];
  /** Списки только с трекерами и куда сохранить собранное из них. */
  trackers: string[];
  light: string;
  resources: string;
  out: string;
}
