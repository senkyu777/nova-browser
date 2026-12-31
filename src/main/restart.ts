import { app } from 'electron';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { SettingsStore } from './settings';
import { ENGINES } from './address';
import type { SavedTabs, TabManager } from './tabs';

const file = (): string => join(app.getPath('userData'), 'nova', 'restart.json');

/** Пауза между записями открытых вкладок на диск. */
const KEEP_MS = 5000;

/**
 * Вкладки на диске. Без настройки «Открывать прошлые вкладки» все они лежат там
 * только на время перезапуска после обновления, а в остальное время одни закреплённые.
 */
function saveTabs(tabs: SavedTabs): void {
  try {
    mkdirSync(dirname(file()), { recursive: true });
    writeFileSync(file(), JSON.stringify(tabs));
  } catch (e) {
    console.error('Вкладки не сохранились:', e);
  }
}

/** Перед перезапуском ради обновления запоминаем все вкладки, даже если настройка выключена. */
export function saveForRestart(tabs: TabManager): void {
  restarting = true;
  saveTabs(tabs.snapshot(true));
}
let restarting = false;

/**
 * Список вкладок на диске всегда свежий: он пережил бы и сбой, и выключение компьютера.
 * Без настройки «Открывать прошлые вкладки» в нём только закреплённые.
 */
export function keepTabs(tabs: TabManager, settings: SettingsStore): { flush(): void } {
  let timer: NodeJS.Timeout | null = null;
  const flush = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (restarting) return;
    const saved = tabs.snapshot(settings.data.restoreTabs);
    if (saved.tabs.length) saveTabs(saved);
    else rmSync(file(), { force: true });
  };
  const later = (): void => {
    timer ??= setTimeout(flush, KEEP_MS);
  };
  tabs.on('change', later);
  settings.on('change', later);
  flush();
  return { flush };
}

/** Страницы результатов Nova Search больше нет: вкладка с ней откроет тот же запрос в Google. */
function modern(e: Electron.NavigationEntry): Electron.NavigationEntry {
  if (!e.url.startsWith('nova://search/')) return e;
  return { url: ENGINES[0]!.url.replace('%s', () => encodeURIComponent(new URL(e.url).searchParams.get('q') ?? '')), title: e.title };
}

export function takeTabs(): SavedTabs | null {
  let saved: SavedTabs | null = null;
  try {
    const raw = JSON.parse(readFileSync(file(), 'utf8')) as SavedTabs;
    const whole = Array.isArray(raw.tabs) && Array.isArray(raw.groups) && raw.tabs.every((t) => Array.isArray(t.entries) && t.entries.length);
    if (whole) saved = { ...raw, tabs: raw.tabs.map((t) => ({ ...t, entries: t.entries.map(modern) })) };
  } catch {
    /* обычный запуск, файла нет */
  }
  rmSync(file(), { force: true });
  return saved;
}
