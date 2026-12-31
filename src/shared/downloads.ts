import type { DownloadInfo } from './types';

export const DOWNLOAD_KINDS = {
  image: { title: 'Картинки', ext: 'png jpg jpeg gif webp avif bmp svg ico heic tif tiff psd' },
  video: { title: 'Видео', ext: 'mp4 mkv webm mov avi m4v wmv ts' },
  audio: { title: 'Музыка', ext: 'mp3 flac wav ogg m4a aac opus wma' },
  text: { title: 'Документы', ext: 'pdf doc docx xls xlsx ppt pptx odt ods txt rtf csv md epub fb2 html htm json xml' },
  archive: { title: 'Архивы', ext: 'zip rar 7z tar gz bz2 xz zst iso img' },
  app: { title: 'Программы', ext: 'exe msi msix appx apk bat cmd ps1 jar dmg deb' },
} as const;
export type DownloadKind = keyof typeof DOWNLOAD_KINDS | 'other';

const BY_EXT = new Map(Object.entries(DOWNLOAD_KINDS).flatMap(([kind, k]) => k.ext.split(' ').map((e) => [e, kind as DownloadKind] as const)));

export const extOf = (name: string): string => /\.([^.\\/]{1,8})$/.exec(name)?.[1]?.toLowerCase() ?? '';
export const kindOf = (name: string): DownloadKind => BY_EXT.get(extOf(name)) ?? 'other';

/** Загрузка вместе с тем, что известно только сейчас. */
export interface DownloadView extends DownloadInfo {
  /** Байт в секунду, 0: не качается. */
  speed: number;
  /** Можно ли скачать ещё раз. */
  again: boolean;
}
