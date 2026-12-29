import { app } from 'electron';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const stores = new Set<JsonStore<unknown>>();

/** Данные в JSON-файле: чтение при старте, отложенная атомарная запись. */
export class JsonStore<T> {
  data: T;
  /** Прочитан ли файл при запуске. false, если его не было или он повреждён. */
  readonly intact: boolean;
  private readonly file: string;
  private timer: NodeJS.Timeout | null = null;

  constructor(name: string, defaults: T, revive: (raw: unknown, defaults: T) => T) {
    this.file = join(app.getPath('userData'), 'nova', `${name}.json`);
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch (e) {
      // Повреждённый файл сохраняем рядом, чтобы данные можно было достать.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        try {
          renameSync(this.file, `${this.file}.broken`);
        } catch {
          /* файл недоступен, продолжаем со значениями по умолчанию */
        }
      }
    }
    this.intact = raw !== undefined;
    this.data = raw === undefined ? defaults : revive(raw, defaults);
    stores.add(this as JsonStore<unknown>);
  }

  save(): void {
    this.timer ??= setTimeout(() => this.flush(), 400);
  }

  flush(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = null;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data));
      renameSync(`${this.file}.tmp`, this.file);
    } catch (e) {
      console.error(`Не удалось сохранить ${this.file}`, e);
    }
  }
}

export function flushStores(): void {
  for (const s of stores) s.flush();
}

export const reviveArray = <T>(raw: unknown, defaults: T[]): T[] =>
  Array.isArray(raw) ? (raw as T[]) : defaults;
