import { contextBridge } from 'electron';

/**
 * Вход через Google на сайтах со старой библиотекой gapi.auth2, например на ArtStation.
 * Окно Google кладёт ответ в своё localStorage, а скрытая рамка Google на сайте ждёт события storage.
 * Chromium разделяет хранилища рамки и окна, событие не доходит, и сайт решает, что вход не закончен.
 * Разделение защищает от слежки, поэтому не выключаем его, а сообщаем рамке об ответе сами.
 * Обе страницы принадлежат accounts.google.com: сайт и главный процесс ответа не видят.
 */
const ANSWER = 'oauth2_ar::';

/** Рамка Google на странице, открывшей это окно. Чужие рамки браузер прочитать не даст. */
function receiver(): Window | null {
  const site = window.opener as Window | null;
  for (let i = 0; site && i < site.frames.length; i++) {
    try {
      const frame = site.frames[i]!;
      if (frame.location.origin === origin && frame.location.pathname === '/o/oauth2/iframe') return frame;
    } catch {
      /* рамка другого сайта */
    }
  }
  return null;
}

if (origin === 'https://accounts.google.com' && window === window.top && receiver()) {
  /** Ответы прошлых входов тоже могут лежать в хранилище, их не повторяем. */
  const sent = new Map<string, string>();
  const answers = (): [string, string][] => Object.entries(localStorage).filter(([key]) => key.startsWith(ANSWER));
  for (const [key, value] of answers()) sent.set(key, value);

  const send = (key: string, newValue: string): void => {
    if (!key.startsWith(ANSWER) || sent.get(key) === newValue) return;
    sent.set(key, newValue);
    receiver()?.dispatchEvent(new StorageEvent('storage', { key, newValue, url: location.href }));
  };
  contextBridge.executeInMainWorld({ func: hook, args: [send] });
  // Запись без setItem: успеваем до закрытия окна.
  addEventListener('pagehide', () => answers().forEach(([key, value]) => send(key, value)));
}

/** Выполняется в мире страницы, поэтому не может ссылаться ни на что снаружи. */
function hook(send: (key: string, value: string) => void): void {
  const local = localStorage;
  Storage.prototype.setItem = new Proxy(Storage.prototype.setItem, {
    apply(target, self, args) {
      Reflect.apply(target, self, args);
      if (self === local) send(String(args[0]), String(args[1]));
    },
  });
}
