import { components } from 'electron';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import type { DrmView } from '../shared/types';

/**
 * Widevine: без него Spotify и видеосервисы не играют. Модуль Google скачивает
 * сам Electron из сборки castLabs. Окно его не ждёт: открытые страницы видят
 * модуль сразу, как только он появился.
 */
export class Drm extends EventEmitter<{ change: [] }> {
  private status: DrmView['status'] = 'loading';
  private version = '';
  /** Рабочую подпись castLabs кладёт рядом с программой scripts/vmp.cjs. */
  private readonly signed = existsSync(`${process.execPath}.sig`);

  async start(): Promise<void> {
    try {
      await components.whenReady();
      this.version = components.status()[components.WIDEVINE_CDM_ID]?.version ?? '';
      this.status = 'ready';
    } catch (e) {
      console.error('Widevine:', e);
      this.status = 'failed';
    }
    this.emit('change');
  }

  view(): DrmView {
    return { status: this.status, version: this.version, signed: this.signed };
  }
}
