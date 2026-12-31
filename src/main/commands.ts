import { Menu, clipboard, type WebContents } from 'electron';
import { errorTarget, isErrorPage, isReaderPage } from './address';
import type { Browser } from './browser';
import type { Tab } from './tabs';
import { pictureInPicture, screenshot, toggleReader } from './tools';

/** Новая вкладка: курсор сразу в адресной строке. */
export function newTab(b: Browser, options: Parameters<Browser['tabs']['create']>[0] = {}): void {
  b.tabs.create(options);
  // В режиме фокуса адресной строки нет: курсор остаётся в поиске на странице.
  if (b.shell.focusMode) return;
  b.shell.focusPanel();
  b.sendPanel('focus-address', 'new');
}

/** Все действия браузера в одном месте: их вызывают клавиши, меню и панель. */
export function runCommand(b: Browser, name: string, arg?: number): void {
  const tab = b.tabs.active;
  if (!tab) return;
  const nav = tab.wc.navigationHistory;
  switch (name) {
    case 'new-tab':
      newTab(b);
      break;
    case 'close-tab':
      b.tabs.close(arg ?? tab.id);
      break;
    case 'restore-tab':
      b.tabs.restoreClosed();
      break;
    case 'next-tab':
      b.tabs.cycle(1);
      break;
    case 'prev-tab':
      b.tabs.cycle(-1);
      break;
    case 'select-tab': {
      const target = arg === 9 ? b.tabs.list.at(-1) : b.tabs.list[(arg ?? 1) - 1];
      if (target) b.tabs.activate(target.id);
      break;
    }
    case 'palette':
    case 'screenshot':
      openPalette(b, name === 'palette' ? 'all' : 'shot');
      break;
    case 'split':
      if (b.tabs.visible.length > 1) b.tabs.unsplit();
      else openPalette(b, 'split');
      break;
    case 'swap-split':
      b.tabs.swapHalves();
      break;
    case 'new-group':
      b.sendPanel('edit-group', b.tabs.newGroup(tab.id));
      break;
    case 'side':
      b.showSide(b.shell.section ? '' : 'tabs');
      break;
    case 'focus-mode':
      b.shell.setFocusMode(!b.shell.focusMode);
      b.touch();
      break;
    case 'translate':
      void b.translator.toggle(tab);
      break;
    case 'reader':
      void toggleReader(b, tab);
      break;
    case 'pip':
      void pictureInPicture(b, tab);
      break;
    case 'shot-visible':
    case 'shot-full':
      void screenshot(b, tab, name === 'shot-full');
      break;
    case 'sleep-others':
      void sleepOthers(b);
      break;
    case 'focus-address':
      // В режиме фокуса адресной строки нет, её заменяет командная.
      if (b.shell.focusMode) {
        openPalette(b, 'all');
        break;
      }
      b.shell.focusPanel();
      b.sendPanel('focus-address');
      break;
    case 'back':
      if (nav.canGoBack()) nav.goBack();
      break;
    case 'forward':
      if (nav.canGoForward()) nav.goForward();
      break;
    case 'reload':
      b.tabs.reload(tab);
      break;
    case 'hard-reload':
      b.tabs.reload(tab, true);
      break;
    case 'stop':
      tab.wc.stop();
      break;
    case 'home':
      b.tabs.load(tab, b.tabs.homeUrl());
      break;
    case 'bookmark':
      b.toggleBookmark();
      break;
    case 'find':
      b.openFind();
      break;
    case 'zoom-in':
      b.zoom(tab, 1);
      break;
    case 'zoom-out':
      b.zoom(tab, -1);
      break;
    case 'zoom-reset':
      b.zoom(tab, 0);
      break;
    case 'fullscreen':
      b.shell.win.setFullScreen(!b.shell.win.isFullScreen());
      break;
    case 'print':
      tab.wc.print();
      break;
    case 'devtools':
      tab.wc.toggleDevTools();
      break;
    case 'mute':
      b.tabs.setMuted(tab, !tab.wc.isAudioMuted());
      break;
    case 'sound':
      openSound(b, tab.id);
      break;
    case 'history':
    case 'bookmarks':
    case 'downloads':
    case 'settings':
      b.openInternal(name);
      break;
    case 'customize': {
      const url = 'nova://home/#customize';
      if (tab.wc.getURL().startsWith('nova://home')) b.tabs.load(tab, url);
      else b.tabs.create({ url });
      break;
    }
    case 'proxy-settings':
      b.openInternal('settings', 'proxy');
      break;
    case 'proxy-tab':
      if (b.proxy.exits.length) b.proxy.setTab(tab, b.proxy.uses(tab) ? 'off' : 'on');
      else b.openInternal('settings', 'proxy');
      break;
    case 'account':
    case 'passwords':
    case 'extensions':
    case 'import':
    case 'about':
    case 'protection':
      b.openInternal('settings', name);
      break;
    case 'quit':
      b.shell.win.close();
      break;
  }
}

function openPalette(b: Browser, mode: 'all' | 'split' | 'shot'): void {
  // Сначала растягиваем панель: в полноэкранном режиме она скрыта.
  b.shell.setOverlay(true);
  b.shell.focusPanel();
  b.sendPanel('palette', mode);
}

export function openSound(b: Browser, id: number): void {
  b.shell.setOverlay(true);
  b.shell.focusPanel();
  b.sendPanel('sound', id);
}

/** Когда просили усыпить вкладки, а нечего. */
const NO_SLEEP = 'Усыплять нечего: вкладки видны, играют или в них набран текст';

async function sleepOthers(b: Browser): Promise<void> {
  const count = await b.tabs.sleepAll(b.tabs.list);
  b.say(count ? `Усыплено вкладок: ${count}` : NO_SLEEP);
}

/**
 * Клавиши сравниваются по физическому коду (KeyT), а не по букве, поэтому
 * работают и в русской раскладке.
 */
function shortcut(i: Electron.Input): [string, number?] | null {
  const ctrl = i.control && !i.alt && !i.meta;
  if (ctrl && !i.shift) {
    const digit = /^Digit([1-9])$/.exec(i.code);
    if (digit) return ['select-tab', Number(digit[1])];
    const plain: Record<string, string> = {
      KeyT: 'new-tab',
      KeyW: 'close-tab',
      F4: 'close-tab',
      KeyL: 'focus-address',
      KeyK: 'palette',
      KeyR: 'reload',
      F5: 'hard-reload',
      KeyD: 'bookmark',
      KeyF: 'find',
      KeyH: 'history',
      KeyJ: 'downloads',
      KeyP: 'print',
      Tab: 'next-tab',
      PageDown: 'next-tab',
      PageUp: 'prev-tab',
      Equal: 'zoom-in',
      NumpadAdd: 'zoom-in',
      Minus: 'zoom-out',
      NumpadSubtract: 'zoom-out',
      Digit0: 'zoom-reset',
      Numpad0: 'zoom-reset',
      Comma: 'settings',
    };
    return plain[i.code] ? [plain[i.code]!] : null;
  }
  if (ctrl && i.shift) {
    const shifted: Record<string, string> = {
      KeyT: 'restore-tab',
      KeyR: 'hard-reload',
      KeyI: 'devtools',
      KeyO: 'bookmarks',
      KeyS: 'screenshot',
      KeyB: 'side',
      KeyE: 'split',
      KeyF: 'focus-mode',
      KeyP: 'pip',
      Tab: 'prev-tab',
      Equal: 'zoom-in',
    };
    return shifted[i.code] ? [shifted[i.code]!] : null;
  }
  if (i.alt && !i.control && !i.shift && !i.meta) {
    const alt: Record<string, string> = {
      ArrowLeft: 'back',
      ArrowRight: 'forward',
      Home: 'home',
      KeyD: 'focus-address',
    };
    return alt[i.code] ? [alt[i.code]!] : null;
  }
  if (!i.control && !i.alt && !i.shift && !i.meta) {
    const bare: Record<string, string> = { F5: 'reload', F6: 'focus-address', F9: 'reader', F11: 'fullscreen', F12: 'devtools' };
    return bare[i.code] ? [bare[i.code]!] : null;
  }
  return null;
}

/** Нельзя повторять при удержании клавиши. */
const ONCE = new Set(['new-tab', 'close-tab', 'restore-tab', 'bookmark', 'fullscreen', 'devtools', 'print', 'palette', 'screenshot', 'side', 'split', 'focus-mode', 'pip', 'reader']);

export function attachShortcuts(b: Browser, wc: WebContents): void {
  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    const hit = shortcut(input);
    if (!hit) return;
    e.preventDefault();
    if (input.isAutoRepeat && ONCE.has(hit[0])) return;
    runCommand(b, hit[0], hit[1]);
  });
}

/** Esc на странице останавливает её загрузку. Сама страница нажатие тоже получает. */
export function attachStop(tab: Tab): void {
  const { wc } = tab;
  wc.on('before-input-event', (_e, i) => {
    if (i.type === 'keyDown' && i.key === 'Escape' && !i.control && !i.alt && !i.shift && !i.meta && wc.isLoadingMainFrame()) wc.stop();
  });
}

export function attachContextMenu(b: Browser, tab: Tab): void {
  tab.wc.on('context-menu', (_e, p) => {
    const { wc } = tab;
    const items: Electron.MenuItemConstructorOptions[] = [];
    const web = /^https?:/i.test(p.linkURL);
    const separator = (): void => {
      if (items.length && items.at(-1)!.type !== 'separator') items.push({ type: 'separator' });
    };
    if (web) {
      const index = b.tabs.list.indexOf(tab) + 1;
      items.push(
        {
          label: 'Открыть ссылку в новой вкладке',
          click: () => b.tabs.create({ url: p.linkURL, index, group: tab.group, background: true, route: b.tabs.passed(tab) }),
        },
        { label: 'Открыть ссылку рядом', click: () => b.tabs.openBeside(0, p.linkURL) },
        { label: 'Копировать адрес ссылки', click: () => clipboard.writeText(p.linkURL) },
        { label: 'Скачать по ссылке', click: () => wc.downloadURL(p.linkURL) },
      );
      separator();
    }
    if (p.mediaType === 'image' && p.srcURL) {
      items.push(
        { label: 'Копировать картинку', click: () => wc.copyImageAt(p.x, p.y) },
        { label: 'Сохранить картинку', click: () => wc.downloadURL(p.srcURL) },
      );
      separator();
    }
    if (p.mediaType === 'video') {
      items.push({ label: 'Картинка в картинке', click: () => void pictureInPicture(b, tab) });
      separator();
    }
    const text = p.selectionText.trim();
    if (p.isEditable) {
      items.push(
        { label: 'Отменить', role: 'undo', enabled: p.editFlags.canUndo },
        { type: 'separator' },
        { label: 'Вырезать', role: 'cut', enabled: p.editFlags.canCut },
        { label: 'Копировать', role: 'copy', enabled: p.editFlags.canCopy },
        {
          label: 'Вставить',
          enabled: p.editFlags.canPaste,
          click: () => {
            // Вставку во фрейм страница не заметит, поэтому отмечаем её сами.
            tab.typed = true;
            tab.wc.paste();
          },
        },
        { label: 'Выделить всё', role: 'selectAll' },
      );
      separator();
    } else if (text) {
      const short = text.length > 30 ? `${text.slice(0, 30)}…` : text;
      items.push(
        { label: 'Копировать', role: 'copy' },
        {
          label: `Искать «${short.replaceAll('&', '&&')}»`,
          click: () =>
            b.tabs.create({ url: b.search(text), index: b.tabs.list.indexOf(tab) + 1, route: b.tabs.passed(tab) }),
        },
      );
      separator();
    }
    if (!web && !text && !p.isEditable && p.mediaType === 'none') {
      const nav = wc.navigationHistory;
      items.push(
        { label: 'Назад', enabled: nav.canGoBack(), click: () => nav.goBack() },
        { label: 'Вперёд', enabled: nav.canGoForward(), click: () => nav.goForward() },
        { label: 'Обновить', click: () => b.tabs.reload(tab) },
      );
      separator();
      if (/^https?:/.test(wc.getURL())) {
        items.push(
          { label: b.translator.view(tab)?.status === 'on' ? 'Показать оригинал' : 'Перевести страницу', click: () => runCommand(b, 'translate') },
          ...(tab.readable ? [{ label: 'Режим чтения', click: () => void toggleReader(b, tab) }] : []),
          { label: 'Снимок страницы', click: () => runCommand(b, 'screenshot') },
          { label: 'Напечатать', click: () => wc.print() },
        );
      }
    }
    const extra = b.extensions.menu(wc, p);
    if (extra.length) {
      separator();
      items.push(...(extra as unknown as Electron.MenuItemConstructorOptions[]));
      separator();
    }
    if (!wc.getURL().startsWith('nova:')) {
      items.push({ label: 'Просмотреть код', click: () => wc.inspectElement(p.x, p.y) });
    }
    if (items.at(-1)?.type === 'separator') items.pop();
    if (items.length) Menu.buildFromTemplate(items).popup({ window: b.shell.win });
  });
}

/** Адрес для показа: у страниц ошибок это адрес, который не открылся. */
export function displayUrl(url: string): string {
  if (isErrorPage(url) || isReaderPage(url)) return errorTarget(url);
  if (!url || url.startsWith('nova://home')) return '';
  return url;
}
