import { app } from 'electron';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { SettingsStore } from './settings';
import type { SavedTabs, TabManager } from './tabs';

const file = (): string => join(app.getPath('userData'), 'nova', 'restart.json');

/** Пауза между записями открытых вкладок на диск. */
const KEEP_MS = 5000;

/**
 * Вкладки на диске. Без настройки «Открывать прошлые вкладки» они лежат там
 * только на время перезапуска после обновления.
 */
export function saveTabs(tabs: SavedTabs): void {
  try {
    mkdirSync(dirname(file()), { recursive: true });
    writeFileSync(file(), JSON.stringify(tabs));
  } catch (e) {
    console.error('Вкладки не сохранились:', e);
  }
}

/** Пока настройка включена, список вкладок на диске свежий: он пережил бы и сбой, и выключение компьютера. */
export function keepTabs(tabs: TabManager, settings: SettingsStore): { flush(): void } {
  let timer: NodeJS.Timeout | null = null;
  let on = settings.data.restoreTabs;
  const flush = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (settings.data.restoreTabs) saveTabs(tabs.snapshot());
  };
  const later = (): void => {
    if (settings.data.restoreTabs) timer ??= setTimeout(flush, KEEP_MS);
  };
  tabs.on('change', later);
  settings.on('change', () => {
    if (on && !settings.data.restoreTabs) rmSync(file(), { force: true });
    on = settings.data.restoreTabs;
    later();
  });
  later();
  return { flush };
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
