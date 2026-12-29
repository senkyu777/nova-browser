import type { Session } from 'electron';
import type { PermissionKind } from '../../shared/types';
import { hostOf } from '../address';
import type { SettingsStore } from '../settings';
import type { TabManager } from '../tabs';

/** Безопасные возможности, для которых браузеры не показывают вопрос. */
const ALWAYS = new Set([
  'fullscreen',
  'automatic-fullscreen',
  'pointerLock',
  'keyboardLock',
  'clipboard-sanitized-write',
  'screen-wake-lock',
  'mediaKeySystem',
  'persistent-storage',
  'background-fetch',
  'background-sync',
  'speaker-selection',
]);

const ASK: Record<string, PermissionKind> = {
  geolocation: 'geolocation',
  'geolocation-approximate': 'geolocation',
  notifications: 'notifications',
  'clipboard-read': 'clipboard',
  'local-network': 'localNetwork',
  'local-network-access': 'localNetwork',
  openExternal: 'external',
};

/** Что открывается без вопроса, если переключатель «Запрос доступа» выключен. */
const DEVICES: PermissionKind[] = ['camera', 'microphone', 'geolocation'];

const mediaKinds = (types: readonly string[] | undefined): PermissionKind[] => {
  const kinds: PermissionKind[] = [];
  if (types?.includes('video')) kinds.push('camera');
  if (types?.includes('audio')) kinds.push('microphone');
  return kinds;
};

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

export function installPermissions(session: Session, settings: SettingsStore, tabs: TabManager): void {
  const decided = (origin: string, kinds: PermissionKind[]): boolean | null => {
    if (!kinds.length) return false;
    const saved = kinds.map(
      (k) =>
        settings.permission(origin, k) ??
        (!settings.data.protection.permissions && DEVICES.includes(k) ? 'allow' : undefined),
    );
    if (saved.includes('block')) return false;
    return saved.every((d) => d === 'allow') ? true : null;
  };

  session.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
    if (ALWAYS.has(permission)) return true;
    if (permission === 'storage-access' || permission === 'top-level-storage-access') {
      return !settings.isOn('cookies', hostOf(wc?.getURL() ?? requestingOrigin));
    }
    const origin = originOf(requestingOrigin);
    if (!/^https?:/.test(origin)) return false;
    const type = details.mediaType;
    const kinds =
      permission === 'media' ? mediaKinds(type ? [type] : []) : ASK[permission] ? [ASK[permission]] : [];
    return decided(origin, kinds) === true;
  });

  session.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (ALWAYS.has(permission)) return callback(true);
    // Звук вкладки нужен визуализеру в панели. Какой именно, решает main/visualizer.ts, сайтам захват закрыт.
    if (permission === 'display-capture') return callback(wc.getURL() === 'nova://chrome/' && details.isMainFrame);
    const tab = tabs.byContents(wc.id);
    const origin = originOf(details.requestingUrl || wc.getURL());
    if (!tab || !/^https?:/.test(origin)) return callback(false);
    if (permission === 'storage-access' || permission === 'top-level-storage-access') {
      return callback(!settings.isOn('cookies', hostOf(wc.getURL())));
    }
    const kinds =
      permission === 'media'
        ? mediaKinds('mediaTypes' in details ? details.mediaTypes : undefined)
        : ASK[permission]
          ? [ASK[permission]]
          : [];
    // Всё незнакомое (USB, HID, MIDI, захват экрана и прочее) запрещено.
    if (!kinds.length) return callback(false);

    const external = kinds[0] === 'external';
    if (external && !tabs.hadGesture(tab)) return callback(false);
    const answer = (allow: boolean): void => {
      // Вкладку с камерой или микрофоном не усыпляем.
      if (allow && permission === 'media') tab.busy = true;
      callback(allow);
    };
    const known = external ? null : decided(origin, kinds);
    if (known !== null) return answer(known);

    tabs.ask(tab, {
      site: hostOf(origin),
      kinds,
      detail: external && 'externalURL' in details ? (details.externalURL ?? null) : null,
      answer: (allow, remember) => {
        if (remember && !external) {
          for (const k of kinds) settings.setPermission(origin, k, allow ? 'allow' : 'block');
        }
        answer(allow);
      },
    });
  });

  // USB, HID и последовательные порты недоступны сайтам ни при каких настройках.
  session.setDevicePermissionHandler(() => false);
}
