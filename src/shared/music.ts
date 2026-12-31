/** Строка песни. Время в секундах от начала. */
export interface LyricLine {
  at: number;
  text: string;
  /** Есть не у всех песен: когда начинается каждое слово. */
  words?: { at: number; text: string }[];
}

/**
 * off: человек ещё не разрешил их искать. blocked: вкладка идёт через Tor, VPN или прокси.
 * none: слов нет. error: сервис не ответил.
 */
export type LyricsState = 'off' | 'blocked' | 'loading' | 'none' | 'error' | 'ready';

export interface Song {
  title: string;
  artist: string;
  /** Обложка в виде data URL. */
  art: string | null;
  state: LyricsState;
  lines: LyricLine[];
  /** false: у текста нет времени, строки расставлены примерно. */
  timed: boolean;
  /** Слов нет, но можно спросить второй сервис: человек ещё не разрешал. */
  more: boolean;
}

export interface MusicView {
  /** Растёт, когда меняется сама песня, её обложка или слова. */
  rev: number;
  paused: boolean;
  /** Место в песне на момент at. */
  position: number;
  duration: number;
  rate: number;
  at: number;
  /** null: у страницы уже есть эта песня. */
  song: Song | null;
}
