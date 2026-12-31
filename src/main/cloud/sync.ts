import type { SyncKind } from '../../shared/types';
import { JsonStore } from '../store';
import type { VaultKeys } from './crypto';
import { merge3 } from './merge';
import type { Supabase } from './supabase';

const PAGE = 500;
const BATCH = 200;
const CLEARED = '@cleared';

export interface Item {
  value: unknown;
  /** Когда запись появилась. 0, если неизвестно: тогда при первом входе главнее облако. */
  time: number;
}

/** Откуда синхронизация берёт записи одного вида и куда их кладёт. */
export interface Source {
  read(): Map<string, Item>;
  /** value: null означает удаление. */
  write(items: { key: string; value: unknown; time: number }[]): void;
  /** Пропала ли запись потому, что её удалил человек. */
  deletes: boolean;
  /** Одна запись хранит много разных правок: одновременные нужно объединять, а не выбирать одну. */
  joint?: boolean;
  /** false: файл с данными не прочитался, сравнивать с ним нельзя. */
  intact: boolean;
}

interface Known {
  kind: SyncKind;
  time: number;
  hash: string;
  dirty?: boolean;
  deleted?: boolean;
}

interface State {
  cursor: number;
  /** Виды данных, у которых первое объединение с облаком уже прошло. */
  merged: SyncKind[];
  known: Record<string, Known>;
  /** Значения из облака, с которых начались здешние правки. Только для объединяемых записей. */
  base: Record<string, string>;
  /** Историю очистили в это время, облако об этом ещё не знает. */
  cleared: number;
}

interface Row {
  id: string;
  kind: SyncKind;
  data: string;
  time: number;
  rev: number;
}

const EMPTY = (): State => ({ cursor: 0, merged: [], known: {}, base: {}, cleared: 0 });
const aad = (r: { id: string; kind: string; time: number }): string => `${r.kind}|${r.id}|${r.time}`;

/**
 * Сравнивает местные данные с тем, что было при прошлой синхронизации, и
 * обменивается с облаком только изменениями. Побеждает более позднее.
 */
export class Sync {
  private readonly store = new JsonStore<State>('sync', EMPTY(), (raw, d) => ({ ...d, ...(raw as Partial<State>) }));

  constructor(
    private readonly cloud: Supabase,
    private readonly sources: Record<SyncKind, Source>,
    private readonly kinds: () => SyncKind[],
  ) {
    for (const kind of Object.keys(sources) as SyncKind[]) {
      if (!sources[kind].intact && Object.values(this.state.known).some((k) => k.kind === kind)) this.restart(kind);
    }
  }

  /** Сколько записей пришло из облака, пока Nova запущена. */
  taken: Partial<Record<SyncKind, number>> = {};

  private get state(): State {
    return this.store.data;
  }

  /** Другой аккаунт или выход. */
  reset(): void {
    this.taken = {};
    this.store.data = EMPTY();
    this.store.save();
  }

  /** Вид данных снова объединяется с облаком, как при первом входе. */
  restart(kind: SyncKind): void {
    const { known } = this.state;
    for (const id of Object.keys(known)) {
      if (known[id]!.kind !== kind) continue;
      delete known[id];
      delete this.state.base[id];
    }
    this.state.merged = this.state.merged.filter((k) => k !== kind);
    this.state.cursor = 0;
    this.store.save();
  }

  // ---------- История: удаления приходят событиями, старое просто забывается ----------

  forgetHistory(keys: VaultKeys, urls: string[]): void {
    for (const url of urls) {
      const id = keys.id('history', url);
      const k = this.state.known[id];
      if (k) this.state.known[id] = { kind: 'history', time: Math.max(Date.now(), k.time + 1), hash: '', dirty: true, deleted: true };
    }
    this.store.save();
  }

  clearHistory(): void {
    const { known } = this.state;
    for (const id of Object.keys(known)) if (known[id]!.kind === 'history') delete known[id];
    this.state.cleared = Date.now();
    this.store.save();
  }

  // ---------- Сравнение ----------

  /** Запоминает время правки сразу, даже если до синхронизации ещё далеко. У истории время своё. */
  note(keys: VaultKeys): void {
    this.scan(keys, this.kinds().filter((k) => k !== 'history'));
  }

  /** Отмечает изменённое с прошлого раза. */
  private scan(keys: VaultKeys, kinds = this.kinds()): void {
    const { known, merged } = this.state;
    for (const kind of kinds) {
      const source = this.sources[kind];
      const joined = merged.includes(kind);
      const seen = new Set<string>();
      for (const [key, { value, time }] of source.read()) {
        const id = keys.id(kind, key);
        seen.add(id);
        const k = known[id];
        const hash = keys.hash(JSON.stringify(value));
        if (k && !k.deleted && k.hash === hash) continue;
        const last = k?.time ?? 0;
        const changed = kind === 'history' ? Math.max(time, last) : k || joined ? Math.max(Date.now(), last + 1) : time;
        known[id] = { kind, time: changed, hash, dirty: true };
      }
      if (!source.deletes || !joined) continue;
      for (const [id, k] of Object.entries(known)) {
        if (k.kind !== kind || k.deleted || seen.has(id)) continue;
        known[id] = { kind, time: Math.max(Date.now(), k.time + 1), hash: '', dirty: true, deleted: true };
      }
    }
    this.store.save();
  }

  // ---------- Обмен ----------

  /** Возвращает число записей, которые не удалось расшифровать. */
  async run(keys: VaultKeys, userId: string): Promise<number> {
    const kinds = this.kinds();
    this.scan(keys);
    const bad = await this.pull(keys, kinds);
    await this.push(keys, userId);
    this.state.merged = [...new Set([...this.state.merged, ...kinds])];
    this.store.save();
    return bad;
  }

  private async pull(keys: VaultKeys, kinds: SyncKind[]): Promise<number> {
    let bad = 0;
    for (;;) {
      const rows = await this.cloud.table<Row[]>(
        'GET',
        `nova_items?select=id,kind,data,time,rev&rev=gt.${this.state.cursor}&order=rev.asc&limit=${PAGE}`,
      );
      if (!rows.length) return bad;
      // Пока шёл запрос, человек мог что-то изменить.
      this.scan(keys);
      bad += this.apply(keys, rows.filter((r) => kinds.includes(r.kind)));
      this.state.cursor = rows.at(-1)!.rev;
      this.store.save();
    }
  }

  private apply(keys: VaultKeys, rows: Row[]): number {
    const { known } = this.state;
    /** ours: значение из облака, к которому добавились здешние правки. */
    const batches = new Map<SyncKind, { id: string; key: string; value: unknown; time: number; ours?: string }[]>();
    let bad = 0;
    for (const row of rows) {
      const mine = known[row.id];
      const joint = this.sources[row.kind].joint === true && mine?.dirty === true && !mine.deleted && row.id in this.state.base;
      if (mine && !joint && (row.time < mine.time || (row.time === mine.time && !mine.dirty))) continue;
      const text = keys.unseal(row.data, aad(row));
      if (text === null) {
        bad++;
        continue;
      }
      const { k, v } = JSON.parse(text) as { k: string; v: unknown };
      let value = v;
      // У удалённых записей ключа нет: находим его среди своих данных.
      const key = value === null ? this.keyOf(keys, row) : k;
      if (key === null) {
        known[row.id] = { kind: row.kind, time: row.time, hash: '', deleted: true };
        continue;
      }
      if (row.kind === 'history') {
        if (key === CLEARED) {
          for (const [id, h] of Object.entries(known)) if (h.kind === 'history' && h.time < row.time) delete known[id];
        } else if (row.time < this.state.cleared) continue;
      }
      let ours: string | undefined;
      if (joint && value !== null) {
        value = merge3(JSON.parse(this.state.base[row.id]!), this.sources[row.kind].read().get(key)?.value, value, mine!.time > row.time);
        // Здешние правки в облако ещё не попали: запись останется в очереди на отправку.
        if (JSON.stringify(value) !== JSON.stringify(v)) ours = JSON.stringify(v);
      } else if (mine && (row.time < mine.time || (row.time === mine.time && !mine.dirty))) continue;
      if (!batches.has(row.kind)) batches.set(row.kind, []);
      batches.get(row.kind)!.push({ id: row.id, key, value, time: row.time, ...(ours === undefined ? {} : { ours }) });
    }
    // Темы раньше настроек: настройка может ссылаться на новую тему.
    for (const kind of ['theme', 'setting', 'bookmark', 'password', 'history', 'extension'] as const) {
      const items = batches.get(kind);
      if (!items) continue;
      this.sources[kind].write(items);
      this.taken[kind] = (this.taken[kind] ?? 0) + items.filter((i) => i.value !== null).length;
      // Хеш считаем по тому, что получилось: иначе устройства бесконечно поправляли бы друг друга.
      const now = this.sources[kind].read();
      for (const { id, key, value, time, ours } of items) {
        const saved = now.get(key);
        if (saved && this.sources[kind].joint) this.state.base[id] = ours ?? JSON.stringify(saved.value);
        if (saved && ours !== undefined) known[id] = { kind, time: Math.max(Date.now(), time + 1), hash: keys.hash(JSON.stringify(saved.value)), dirty: true };
        else if (saved) known[id] = { kind, time, hash: keys.hash(JSON.stringify(saved.value)) };
        else if (value === null) known[id] = { kind, time, hash: '', deleted: true };
        else delete known[id];
      }
    }
    return bad;
  }

  private keyOf(keys: VaultKeys, row: Row): string | null {
    for (const key of this.sources[row.kind].read().keys()) if (keys.id(row.kind, key) === row.id) return key;
    return null;
  }

  private async push(keys: VaultKeys, user_id: string): Promise<void> {
    const upsert = (rows: object[]): Promise<null> =>
      this.cloud.table('POST', 'nova_items?on_conflict=user_id,id', rows, 'resolution=merge-duplicates,return=minimal');
    const pack = (id: string, kind: SyncKind, time: number, k: string, v: unknown): object => ({
      user_id,
      id,
      kind,
      time,
      data: keys.seal(JSON.stringify({ k, v }), aad({ id, kind, time })),
    });

    const { cleared } = this.state;
    if (cleared && this.kinds().includes('history')) {
      await this.cloud.table('DELETE', `nova_items?kind=eq.history&time=lt.${cleared}`, undefined, 'return=minimal');
      await upsert([pack(keys.id('history', CLEARED), 'history', cleared, CLEARED, cleared)]);
      if (this.state.cleared === cleared) this.state.cleared = 0;
    }

    this.scan(keys);
    const { known } = this.state;
    const local = new Map<string, { key: string; value: unknown }>();
    for (const kind of this.kinds()) {
      for (const [key, { value }] of this.sources[kind].read()) local.set(keys.id(kind, key), { key, value });
    }
    const rows: { entry: Known; id: string; row: object; value?: unknown }[] = [];
    for (const [id, entry] of Object.entries(known)) {
      if (!entry.dirty || !this.kinds().includes(entry.kind)) continue;
      const item = local.get(id);
      if (entry.deleted) rows.push({ entry, id, row: pack(id, entry.kind, entry.time, '', null) });
      else if (item) rows.push({ entry, id, row: pack(id, entry.kind, entry.time, item.key, item.value), value: item.value });
      else delete known[id];
    }
    for (let i = 0; i < rows.length; i += BATCH) {
      const part = rows.slice(i, i + BATCH);
      await upsert(part.map((r) => r.row));
      // Если запись успела измениться ещё раз, в known уже другой объект.
      for (const { entry, id, value } of part) {
        delete entry.dirty;
        if (this.sources[entry.kind].joint) this.state.base[id] = JSON.stringify(value);
      }
      this.store.save();
    }
  }
}
