import type { Session, WebContents } from 'electron';
import { getDomain } from 'tldts';
import { errorTarget, hostOf, isLocalHost, isReaderPage } from '../address';
import { withHints, withUserAgent } from '../identity';
import type { ProxyManager } from '../proxy';
import type { SettingsStore } from '../settings';
import type { TabManager } from '../tabs';
import type { Adblock } from './adblock';
import type { LostRequests } from './broken-loads';
import type { SafeBrowsing } from './safe-browsing';
import type { TwitchQuality } from '../twitch';

/** Что странице с диска можно загружать с диска. */
const FILE_PARTS = new Set(['mainFrame', 'stylesheet', 'script', 'image', 'font', 'media']);
const isWeb = (url: string): boolean => /^(https?|wss?):/i.test(url);

const siteOf = (url: string): string => {
  const host = hostOf(url);
  return getDomain(host, { allowPrivateDomains: true }) ?? host;
};

/** Адрес страницы верхнего уровня, от имени которой идёт запрос. */
function topUrlOf(d: { webContents?: WebContents; initiatorOrigin?: string; referrer?: string }): string {
  try {
    const url = d.webContents?.getURL() ?? '';
    if (isWeb(url)) return url;
    // Картинки в режиме чтения подчиняются тем же правилам, что и на самом сайте.
    if (isReaderPage(url)) return errorTarget(url);
  } catch {
    /* вкладка уже закрыта */
  }
  // У service worker своей вкладки нет, известно только, с какого он сайта.
  return [d.initiatorOrigin, d.referrer].find((u) => u && isWeb(u)) ?? '';
}

export function isThirdParty(url: string, topUrl: string): boolean {
  return topUrl !== '' && siteOf(url) !== siteOf(topUrl);
}

/** Единственное место, где подключаются обработчики webRequest. */
export function installRequestFilter(
  session: Session,
  settings: SettingsStore,
  adblock: Adblock,
  safeBrowsing: SafeBrowsing,
  tabs: TabManager,
  proxy: ProxyManager,
  lost: LostRequests,
  twitch: TwitchQuality,
): void {
  const { webRequest } = session;

  webRequest.onBeforeRequest((details, callback) => {
    const { url, resourceType } = details;
    // Подпись castLabs требует fuse, с которым страница с диска может читать соседние файлы.
    // Обычные браузеры этого не разрешают, и Nova тоже: скачанный .html не прочтёт ваши документы.
    if (url.startsWith('file:') && !FILE_PARTS.has(resourceType)) return callback({ cancel: true });
    if (!isWeb(url)) return callback({});
    const host = hostOf(url);
    const tab = details.webContentsId ? tabs.byContents(details.webContentsId) : undefined;
    if (tab) lost.start(details.webContentsId!, details.id, resourceType, host);

    if (resourceType === 'mainFrame' && tab && tabs.checkRoute(tab, details.id, url, details.method) === 'stop') {
      return callback({ cancel: true });
    }

    if (resourceType === 'mainFrame' && tab && url.startsWith('http:')) {
      const upgradable =
        details.method === 'GET' &&
        settings.isOn('https', host) &&
        !isLocalHost(host) &&
        !tabs.httpAllowed.has(host);
      if (upgradable) {
        const secure = url.replace(/^http:/i, 'https:').replace(/^(https:\/\/[^/]+):80(?=\/|$)/, '$1');
        tabs.beginUpgrade(tab, host, url);
        return callback({ redirectURL: secure });
      }
    }

    if (resourceType === 'mainFrame' && tab) {
      proxy.watch(tab, url, details.method);
      twitch.prepare(url);
    }
    // Вкладка, которая сама идёт через другую страну, и так получает всё, что там разрешено.
    if (tab && details.method === 'GET' && twitch.wants(url) && !proxy.uses(tab)) {
      void twitch.better(url).then((redirectURL) => callback(redirectURL ? { redirectURL } : {}));
      return;
    }

    const isFrame = resourceType === 'mainFrame' || resourceType === 'subFrame';
    const rest = (): void => {
      if (resourceType === 'mainFrame') return callback({});
      const top = topUrlOf(details);
      if (!top || !adblock.covers(top)) return callback({});
      const result = adblock.check(details, top);
      if (result.cancel || result.redirectURL) {
        adblock.count();
        if (tab) tabs.countBlocked(tab);
      }
      callback(result);
    };

    if (isFrame && settings.isOn('safeBrowsing', host) && !isLocalHost(host) && !tabs.dangerAllowed.has(host)) {
      void safeBrowsing.check(url, resourceType === 'subFrame').then((threat) => {
        if (!threat) return rest();
        if (tab) {
          if (resourceType === 'mainFrame') tab.threat = { url, type: threat };
          else tabs.countBlocked(tab);
        }
        callback({ cancel: true });
      });
      return;
    }
    rest();
  });

  webRequest.onBeforeSendHeaders((details, callback) => {
    const mainFrame = details.resourceType === 'mainFrame';
    const top = mainFrame ? '' : topUrlOf(details);
    const signed = withUserAgent(top || details.url, details.requestHeaders);
    const hinted = mainFrame || details.resourceType === 'subFrame' ? withHints(details.url, signed ?? details.requestHeaders) : null;
    const full = hinted ?? signed;
    if (!isThirdParty(details.url, top) || !settings.isOn('cookies', hostOf(top))) {
      return callback(full ? { requestHeaders: full } : {});
    }
    const requestHeaders = full ?? { ...details.requestHeaders };
    for (const name of Object.keys(requestHeaders)) {
      if (name.toLowerCase() === 'cookie') delete requestHeaders[name];
    }
    callback({ requestHeaders });
  });


  webRequest.onHeadersReceived((details, callback) => {
    if (!isWeb(details.url)) return callback({});
    if (details.resourceType === 'mainFrame' && details.webContentsId) {
      const tab = tabs.byContents(details.webContentsId);
      if (tab) proxy.unwatch(tab);
    }
    const top = topUrlOf(details);
    const mainFrame = details.resourceType === 'mainFrame';
    let headers = details.responseHeaders;
    let changed = false;

    if (!mainFrame && isThirdParty(details.url, top) && settings.isOn('cookies', hostOf(top))) {
      headers = Object.fromEntries(
        Object.entries(headers ?? {}).filter(([name]) => name.toLowerCase() !== 'set-cookie'),
      );
      changed = true;
    }
    const pageHost = hostOf(mainFrame ? details.url : top);
    if (pageHost && adblock.covers(mainFrame ? details.url : top)) {
      const filtered = adblock.headers({ ...details, responseHeaders: headers }, mainFrame ? details.url : top);
      if (filtered) {
        headers = filtered;
        changed = true;
      }
    }
    callback(changed ? { responseHeaders: headers } : {});
  });

  webRequest.onCompleted((d) => {
    if (d.webContentsId) lost.end(d.webContentsId, d.id, d.resourceType, hostOf(d.url), '', d.statusCode);
  });
  webRequest.onErrorOccurred((d) => {
    if (d.webContentsId) lost.end(d.webContentsId, d.id, d.resourceType, hostOf(d.url), d.error);
  });
}
