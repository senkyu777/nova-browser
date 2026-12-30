import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import type { TabManager } from '../tabs';
import { isExtensionId } from './crx';
import type { Extensions } from './manager';

export const STORE = 'https://chromewebstore.google.com';

/**
 * Кнопки «Установить» и «Удалить» на странице Chrome Web Store. Страница
 * получает API из preload пакета electron-chrome-web-store. Его серверная часть
 * не используется: она узнаёт магазин по началу адреса и удаляет папку, имя
 * которой прислала страница.
 */
export function serveStorePage(extensions: Extensions, tabs: TabManager): void {
  const handle = (channel: string, run: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, (event, ...args) => {
      const frame = event.senderFrame;
      const tab = tabs.byContents(event.sender.id);
      if (!tab || frame?.origin !== STORE || frame !== tab.wc.mainFrame) return undefined;
      return run(event, ...args);
    });
  };
  const info = (id: string): object | null => {
    const e = extensions.find(id);
    if (!e) return null;
    return {
      id: e.id,
      name: e.name,
      shortName: e.name,
      version: e.version,
      description: e.description,
      enabled: e.enabled,
      installType: e.source === 'store' ? 'normal' : 'development',
      type: 'extension',
      isApp: false,
      mayDisable: true,
      offlineEnabled: false,
      homepageUrl: '',
      optionsUrl: '',
      updateUrl: '',
      icons: [],
      permissions: [],
      hostPermissions: [],
    };
  };

  handle('chromeWebstore.beginInstall', async (event, details) => {
    const id = (details as { id?: unknown } | null)?.id;
    if (!isExtensionId(id)) return { result: 'invalid_id' };
    const problem = await extensions.installFromStore(id);
    if (problem === 'cancelled') return { result: 'user_cancelled' };
    if (problem) {
      void extensions.failed(problem);
      return { result: 'install_error', message: problem };
    }
    setTimeout(() => {
      const frame = event.senderFrame;
      if (frame && !frame.isDestroyed()) frame.send('chrome.management.onInstalled', info(id));
    });
    return { result: 'success' };
  });
  handle('chromeWebstore.getExtensionStatus', (_e, id, manifest) => {
    const own = isExtensionId(id) ? extensions.find(id) : undefined;
    if (own) return own.enabled ? 'enabled' : 'disabled';
    try {
      const { manifest_version } = JSON.parse(String(manifest)) as { manifest_version?: number };
      if (manifest_version !== undefined && manifest_version < 3) return 'deprecated_manifest_version';
    } catch {
      /* описания нет, решит сама установка */
    }
    return 'installable';
  });
  handle('chromeWebstore.getFullChromeVersion', () => ({ version_number: process.versions.chrome, app_name: 'Nova' }));
  handle('chrome.management.getAll', () => extensions.list().map((e) => info(e.id)));
  handle('chrome.management.setEnabled', async (_e, id, on) => {
    if (isExtensionId(id)) await extensions.setEnabled(id, on === true);
    return true;
  });
  handle('chrome.management.uninstall', async (event, id) => {
    if (!isExtensionId(id) || !(await extensions.askRemove(id))) return 'user_cancelled';
    event.sender.send('chrome.management.onUninstalled', id);
    return 'success';
  });

  const constants: Record<string, unknown> = {
    'chromeWebstore.completeInstall': 'success',
    'chromeWebstore.install': 'success',
    'chromeWebstore.enableAppLauncher': true,
    'chromeWebstore.getIsLauncherEnabled': true,
    'chromeWebstore.getBrowserLogin': '',
    'chromeWebstore.getStoreLogin': '',
    'chromeWebstore.setStoreLogin': true,
    'chromeWebstore.getReferrerChain': 'EgIIAA==',
    'chromeWebstore.getMV2DeprecationStatus': 'soft_disable',
    'chromeWebstore.getWebGLStatus': 'webgl_allowed',
    'chromeWebstore.isInIncognitoMode': false,
    'chromeWebstore.isPendingCustodianApproval': false,
  };
  for (const [channel, value] of Object.entries(constants)) handle(channel, () => value);
}
