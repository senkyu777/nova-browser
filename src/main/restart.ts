import { app } from 'electron';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { SavedTabs } from './tabs';

const file = (): string => join(app.getPath('userData'), 'nova', 'restart.json');

/** Вкладки хранятся на диске только на время перезапуска после обновления. */
export function saveTabs(tabs: SavedTabs): void {
  try {
    mkdirSync(dirname(file()), { recursive: true });
    writeFileSync(file(), JSON.stringify(tabs));
  } catch (e) {
    console.error('Вкладки не сохранились:', e);
  }
}

export function takeTabs(): SavedTabs | null {
  let saved: SavedTabs | null = null;
  try {
    const raw = JSON.parse(readFileSync(file(), 'utf8')) as SavedTabs;
    const whole = Array.isArray(raw.tabs) && Array.isArray(raw.groups) && raw.tabs.every((t) => Array.isArray(t.entries) && t.entries.length);
    if (whole) saved = raw;
  } catch {
    /* обычный запуск, файла нет */
  }
  rmSync(file(), { force: true });
  return saved;
}
