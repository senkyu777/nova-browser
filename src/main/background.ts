import { app } from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { cleanBackground, type Background } from '../shared/background';
import type { SettingsStore } from './settings';

const LIMIT = 30 * 1024 * 1024;

/** Фон главной страницы. Копия фото лежит рядом с настройками, исходный файл больше не нужен. */
export class HomeBackground {
  private readonly file = join(app.getPath('userData'), 'nova', 'background.webp');

  constructor(private readonly settings: SettingsStore) {}

  get data(): Background {
    return this.settings.data.background;
  }

  set(patch: Partial<Background>): void {
    // Номер фото меняется только вместе с самим файлом.
    this.settings.update({ background: cleanBackground({ ...this.data, ...patch, photo: this.data.photo }) });
  }

  /** Картинку уменьшает и перекодирует сама страница, сюда приходит готовый WebP. */
  async savePhoto(body: unknown): Promise<string | null> {
    const bytes = body instanceof ArrayBuffer ? Buffer.from(body) : body instanceof Uint8Array ? Buffer.from(body) : null;
    const webp = bytes?.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP';
    if (!bytes || !webp || bytes.length > LIMIT) return 'Не получилось сохранить картинку';
    try {
      await mkdir(dirname(this.file), { recursive: true });
      await writeFile(`${this.file}.tmp`, bytes);
      await rename(`${this.file}.tmp`, this.file);
    } catch {
      return 'Не получилось сохранить картинку. Проверьте, есть ли место на диске';
    }
    const { dim, stars } = this.data;
    this.settings.update({ background: cleanBackground({ kind: 'photo', photo: randomUUID(), dim, stars }) });
    return null;
  }

  async removePhoto(): Promise<void> {
    const { data } = this;
    this.settings.update({ background: cleanBackground({ ...data, photo: '', kind: data.kind === 'photo' ? 'sky' : data.kind }) });
    await rm(this.file, { force: true }).catch(() => {});
  }

  /** Номер в адресе случайный, поэтому посторонний сайт не сможет показать у себя это фото. */
  async read(id: string): Promise<Uint8Array<ArrayBuffer> | null> {
    if (!id || id !== this.data.photo) return null;
    return new Uint8Array(await readFile(this.file));
  }
}
