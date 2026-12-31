import type { Session } from 'electron';
import { join } from 'node:path';
import type { SettingsStore } from './settings';

/** Скрипт на страницах, который есть там, только пока нужен: в каждой рамке он стоит времени. */
export function scriptWhile(sessions: Session[], settings: SettingsStore, name: string, wanted: () => boolean): void {
  const ids = new Map<Session, string>();
  const sync = (): void => {
    const on = wanted();
    for (const s of sessions) {
      const id = ids.get(s);
      if (on && !id) ids.set(s, s.registerPreloadScript({ type: 'frame', filePath: join(__dirname, '..', 'preload', name) }));
      if (!on && id) {
        s.unregisterPreloadScript(id);
        ids.delete(s);
      }
    }
  };
  settings.on('change', sync);
  sync();
}
