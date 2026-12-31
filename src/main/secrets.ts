import { safeStorage } from 'electron';
import { JsonStore } from './store';

/**
 * Ключи и токены. На диске они зашифрованы средствами Windows (DPAPI), то есть
 * читаются только под той же учётной записью. В интерфейс не передаются.
 */
export class SecretStore {
  private readonly store = new JsonStore<Record<string, string>>('secrets', {}, (raw, d) =>
    typeof raw === 'object' && raw !== null
      ? Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string'))
      : d,
  );
  private readonly open = new Map<string, string>();

  has(name: string): boolean {
    return Boolean(this.store.data[name]);
  }

  /** keep: false не оставляет значение в памяти. */
  async get(name: string, keep = true): Promise<string> {
    const known = this.open.get(name);
    if (known !== undefined) return known;
    const saved = this.store.data[name];
    if (!saved) return '';
    try {
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(saved, 'base64'));
      if (keep) this.open.set(name, result);
      return result;
    } catch {
      return '';
    }
  }

  /** Пустое значение удаляет секрет. */
  async set(name: string, value: string, keep = true): Promise<void> {
    if (!value) {
      this.open.delete(name);
      delete this.store.data[name];
    } else {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('Windows не может зашифровать данные');
      this.store.data[name] = (await safeStorage.encryptStringAsync(value)).toString('base64');
      if (keep) this.open.set(name, value);
    }
    this.store.save();
  }
}
