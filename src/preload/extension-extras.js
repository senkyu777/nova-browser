/*
 * Дополняет API расширений. scripts/build.mjs вставляет этот текст внутрь preload
 * пакета electron-chrome-extensions, сразу после того как тот добавил свои методы.
 * Выполняется в мире расширения, поэтому без import и типов.
 *
 * Снаружи доступны: chrome, manifest, natives (прежние значения chrome.*),
 * ExtensionEvent и invokeExtension2.
 */
/* global chrome, manifest, natives, ExtensionEvent, invokeExtension2 */
{
  const put = (target, name, value) => Object.defineProperty(target, name, { value, enumerable: true, configurable: true, writable: true });

  // ---------- Копии ----------
  // Библиотека подменяет разделы копиями, а копия теряет живые значения вроде runtime.lastError. Возвращаем родные разделы и дописываем новое в них.
  const changed = {};
  for (const [area, base] of Object.entries(natives)) {
    const own = chrome[area];
    if (!base || !own || own === base) continue;
    changed[area] = Object.keys(own).filter((name) => own[name] !== base[name]);
    for (const name of changed[area]) put(base, name, own[name]);
    put(chrome, area, base);
  }

  // ---------- События: библиотека бросает исключение на hasListener ----------
  const { addListener, removeListener } = ExtensionEvent.prototype;
  Object.assign(ExtensionEvent.prototype, {
    addListener(callback) {
      this.own ??= new Set();
      if (this.own.has(callback)) return;
      this.own.add(callback);
      addListener.call(this, callback);
    },
    removeListener(callback) {
      if (this.own?.delete(callback)) removeListener.call(this, callback);
    },
    hasListener(callback) {
      return this.own?.has(callback) ?? false;
    },
    hasListeners() {
      return (this.own?.size ?? 0) > 0;
    },
  });

  // ---------- Значок, нарисованный самим расширением ----------
  const toPng = async (image) => {
    const canvas = new OffscreenCanvas(image.width, image.height);
    canvas.getContext('2d').putImageData(image, 0, 0);
    const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
    let text = '';
    for (const b of bytes) text += String.fromCharCode(b);
    return `data:image/png;base64,${btoa(text)}`;
  };
  if (chrome.action?.setIcon) {
    const send = invokeExtension2('browserAction.setIcon');
    put(chrome.action, 'setIcon', (details, callback) => {
      const run = async () => {
        const { imageData, ...rest } = details ?? {};
        if (!imageData) return send(rest);
        const one = imageData instanceof ImageData;
        const list = await Promise.all(Object.entries(one ? { [imageData.width]: imageData } : imageData).map(async ([size, image]) => [size, await toPng(image)]));
        return send({ ...rest, imageData: Object.fromEntries(list) });
      };
      const done = run();
      if (typeof callback !== 'function') return done;
      done.then(() => callback(), () => callback());
    });
  }

  // ---------- Чего в Electron нет совсем ----------
  /*
   * Разрешение на такой API расширению выдано, поэтому оно обращается к нему без
   * проверки и падает при запуске. Заглушка молчит на подписках и настройках, а
   * на действие честно отвечает ошибкой. О самом пробеле Nova предупреждает при
   * установке, список в main/extensions/manifest.ts.
   */
  const quiet = () => ({ addListener() {}, removeListener() {}, hasListener: () => false, hasListeners: () => false, addRules: (_r, cb) => cb?.([]), getRules: (_r, cb) => cb?.([]), removeRules: (_r, cb) => cb?.() });
  const names = () => new Proxy(function () {}, { get: (_t, key) => (typeof key === 'string' ? key : undefined) });
  const stub = (area, ready = {}) => {
    const made = { ...ready };
    return new Proxy(made, {
      get(target, key) {
        if (typeof key !== 'string' || key === 'then' || key in target) return target[key];
        if (/^on[A-Z]/.test(key)) target[key] = quiet();
        else if (/^[A-Z]/.test(key)) target[key] = names();
        else {
          target[key] = (...args) => {
            const callback = args.at(-1);
            const read = /^(get|search|query)/.test(key);
            const setup = /^(set|clear|register|unregister|update|configure|remove|reset|enable|disable|has|is|stop|close|detach)/.test(key);
            if (typeof callback === 'function') return void queueMicrotask(() => callback(read ? [] : undefined));
            if (read) return Promise.resolve([]);
            if (setup) return Promise.resolve();
            return Promise.reject(new Error(`chrome.${area}.${key} в Nova не работает`));
          };
        }
        return target[key];
      },
    });
  };
  const answer = (value) => (...args) => {
    const callback = args.at(-1);
    if (typeof callback === 'function') return void queueMicrotask(() => callback(value));
    return Promise.resolve(value);
  };
  const ready = {
    idle: { queryState: answer('active'), getAutoLockDelay: answer(0) },
    tabGroups: { TAB_GROUP_ID_NONE: -1 },
    offscreen: { hasDocument: answer(false) },
    sessions: { MAX_SESSION_RESULTS: 25 },
    identity: { getRedirectURL: (path = '') => `https://${chrome.runtime.id}.chromiumapp.org/${path}` },
  };
  const LACKING = [
    'bookmarks', 'browsingData', 'contentSettings', 'debugger', 'declarativeContent', 'desktopCapture', 'fontSettings', 'gcm', 'history', 'identity', 'idle',
    'instanceID', 'offscreen', 'pageCapture', 'power', 'proxy', 'readingList', 'search', 'sessions', 'sidePanel', 'tabCapture', 'tabGroups', 'tts', 'ttsEngine', 'userScripts',
  ];
  const wanted = new Set((manifest.permissions ?? []).filter((p) => typeof p === 'string'));
  for (const area of LACKING) if (wanted.has(area) && chrome[area] === undefined) put(chrome, area, stub(area, ready[area]));
  if (manifest.omnibox && !chrome.omnibox) put(chrome, 'omnibox', stub('omnibox'));
  if (!wanted.has('webRequest')) delete chrome.webRequest;
  if (chrome.contextMenus && !chrome.contextMenus.ContextType) {
    put(chrome.contextMenus, 'ContextType', names());
    put(chrome.contextMenus, 'ItemType', names());
    put(chrome.contextMenus, 'ACTION_MENU_TOP_LEVEL_LIMIT', 6);
  }

  // ---------- browser ----------
  /*
   * Chromium даёт расширениям ещё и объект browser, отдельный от chrome. Библиотека
   * дополняет только chrome, а многие расширения берут browser и падают: в нём нет
   * commands, contextMenus, windows и tabs.create.
   */
  const other = globalThis.browser;
  if (other && other !== chrome) {
    for (const area of Object.keys(chrome)) {
      const own = chrome[area];
      const theirs = other[area];
      if (theirs === undefined || theirs === null) {
        put(other, area, own);
        continue;
      }
      if (theirs !== own) for (const name of changed[area] ?? []) put(theirs, name, own[name]);
    }
  }
}
