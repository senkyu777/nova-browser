import type { Extension, Session, WebContents } from 'electron';
import { hostsOf, matches, type Manifest } from './manifest';

/* Внутреннее устройство electron-chrome-extensions, без которого проверку не встроить. */
interface Listener {
  type: 'frame' | 'service-worker';
  extensionId: string;
  host?: WebContents;
}
interface IpcEvent {
  type: 'frame' | 'service-worker';
  senderFrame?: { url: string } | null;
  serviceWorker?: { scope: string };
}
export interface Router {
  listeners: Map<string, Listener[]>;
  onExtensionMessage(event: IpcEvent, id: string | undefined, name: string, ...args: unknown[]): Promise<unknown>;
  addListener(listener: Listener, id: string, name: string): void;
  sendEvent(id: string | undefined, name: string, ...args: unknown[]): void;
}
interface TabDetails {
  id: number;
  url?: string;
  title?: string;
  favIconUrl?: string;
}
interface CookieDetails {
  domain: string;
  path: string;
  secure: boolean;
}

/** Каким разрешением открывается каждая группа методов. */
const NEEDS: Record<string, string[]> = {
  cookies: ['cookies'],
  notifications: ['notifications'],
  webNavigation: ['webNavigation'],
  contextMenus: ['contextMenus', 'menus'],
};

const isTab = (v: unknown): v is TabDetails => typeof v === 'object' && v !== null && 'windowId' in v && 'url' in v;

/**
 * Библиотека выполняет запросы расширений, не сверяясь с их разрешениями:
 * любое расширение могло бы прочитать все cookie. Здесь стоят те же
 * ограничения, что и в Chrome, поэтому список перед установкой честный.
 */
export function guardRouter(router: Router, session: Session, tabUrl: (id: number) => string): { grant(id: string, tab: number): void } {
  /** Расширение, на значок которого нажали -> вкладка и её адрес в этот момент. */
  const active = new Map<string, { tab: number; url: string }>();
  const has = (e: Extension, ...names: string[]): boolean => {
    const { permissions } = e.manifest as Manifest;
    return names.some((n) => permissions?.includes(n));
  };
  const reaches = (e: Extension, url: string): boolean => matches(hostsOf(e.manifest as Manifest), url);
  const seesCookie = (e: Extension, c: CookieDetails): boolean =>
    reaches(e, `${c.secure ? 'https' : 'http'}://${c.domain.replace(/^\./, '')}${c.path}`);
  const seesTab = (e: Extension, t: TabDetails): boolean => {
    const open = active.get(e.id);
    return has(e, 'tabs') || reaches(e, t.url ?? '') || (has(e, 'activeTab') && open?.tab === t.id && open.url === t.url);
  };

  /** Убирает адреса и названия вкладок, которых расширению видеть не положено. */
  const clean = (e: Extension, v: unknown): unknown => {
    if (Array.isArray(v)) return v.map((x) => clean(e, x));
    if (isTab(v)) {
      if (seesTab(e, v)) return v;
      const { url: _url, title: _title, favIconUrl: _icon, ...rest } = v;
      return rest;
    }
    if (typeof v === 'object' && v !== null && Array.isArray((v as { tabs?: unknown }).tabs)) {
      return { ...v, tabs: clean(e, (v as { tabs: unknown }).tabs) };
    }
    return v;
  };

  const from = (event: IpcEvent, id: string): boolean => {
    const source = event.type === 'frame' ? event.senderFrame?.url : event.serviceWorker?.scope;
    return source?.startsWith(`chrome-extension://${id}/`) ?? false;
  };

  const call = router.onExtensionMessage.bind(router);
  router.onExtensionMessage = async (event, id, name, ...args) => {
    const e = id ? session.extensions.getExtension(id) : null;
    if (!e || !from(event, e.id)) throw new Error('Нет доступа');
    const [area = ''] = name.split('.');
    const needs = NEEDS[area];
    if (needs && !has(e, ...needs)) throw new Error(`Нужно разрешение ${needs[0]}`);

    // Окно у Nova одно, закрыть его может только человек.
    if (name === 'windows.remove') return undefined;
    for (const a of args) {
      const urls = [(a as { url?: unknown } | null)?.url].flat().filter((u): u is string => typeof u === 'string');
      const opens = /^(tabs|windows)\.(create|update)$/.test(name);
      if (opens && urls.some((u) => /^[a-z][\w+.-]*:/i.test(u) && !/^(https?:|about:blank$)/i.test(u) && !u.startsWith(`chrome-extension://${e.id}/`))) {
        throw new Error('Этот адрес расширению открыть нельзя');
      }
    }
    if (name === 'tabs.insertCSS' && !reaches(e, tabUrl(Number(args[0])))) throw new Error('Нет доступа к этому сайту');
    if (/^cookies\.(get|set|remove)$/.test(name) && !reaches(e, String((args[0] as { url?: string })?.url))) {
      throw new Error('Нет доступа к cookie этого сайта');
    }
    if (name === 'permissions.request') {
      const m = e.manifest as Manifest;
      const allowed = [...hostsOf(m), ...(m.optional_host_permissions ?? [])];
      const origins = (args[0] as { origins?: string[] } | null)?.origins ?? [];
      if (!origins.every((o) => allowed.includes(o))) throw new Error('Сайт не указан в manifest.json');
    }

    const result = await call(event, id, name, ...args);
    if (name === 'cookies.getAll') return (result as CookieDetails[]).filter((c) => seesCookie(e, c));
    return clean(e, result);
  };

  const listen = router.addListener.bind(router);
  router.addListener = (listener, id, name) => {
    if (listener.type === 'frame' && !listener.host?.getURL().startsWith(`chrome-extension://${id}/`)) return;
    listen(listener, id, name);
  };

  const send = router.sendEvent.bind(router);
  router.sendEvent = (target, name, ...args) => {
    const [area = ''] = name.split('.');
    const needs = NEEDS[area];
    const ids = target ? [target] : [...new Set((router.listeners.get(name) ?? []).map((l) => l.extensionId))];
    for (const id of ids) {
      const e = session.extensions.getExtension(id);
      if (!e || (needs && !has(e, ...needs))) continue;
      if (name === 'cookies.onChanged' && !seesCookie(e, (args[0] as { cookie: CookieDetails }).cookie)) continue;
      const tab = args.find(isTab);
      // Человек сам нажал на пункт расширения: оно видит эту вкладку.
      if (tab && /\.onClicked$/.test(name)) active.set(id, { tab: tab.id, url: tab.url ?? '' });
      const hidden = tab !== undefined && !seesTab(e, tab);
      send(id, name, ...args.map((a) => (name === 'tabs.onUpdated' && hidden && !isTab(a) ? withoutAddress(a) : clean(e, a))));
    }
  };

  return { grant: (id, tab) => void active.set(id, { tab, url: tabUrl(tab) }) };
}

function withoutAddress(v: unknown): unknown {
  if (typeof v !== 'object' || v === null) return v;
  const { url: _url, title: _title, favIconUrl: _icon, ...rest } = v as Record<string, unknown>;
  return rest;
}
