import { Menu, app } from 'electron';
import { Browser } from './browser';
import { registerNovaScheme } from './protocol';
import { keepTabs, takeTabs } from './restart';
import { flushStores } from './store';

// Отдельный профиль для разработки и проверок, только в несобранной версии.
if (!app.isPackaged && process.env.NOVA_PROFILE) app.setPath('userData', process.env.NOVA_PROFILE);

// Песочница включается для всех процессов до запуска.
app.enableSandbox();
registerNovaScheme();

Menu.setApplicationMenu(null);
// Обычная строка Chromium: многие сайты не пускают неизвестные браузеры.
// Полную версию Chrome тоже не сообщает: 156.0.0.0 вместо 156.0.8078.109.
app.userAgentFallback = app.userAgentFallback
  .replace(/\s(?:Electron|Nova|nova-browser)\/\S+/g, '')
  .replace(/Chrome\/(\d+)[\d.]*/, 'Chrome/$1.0.0.0');

const urlFromArgs = (argv: string[]): string | undefined =>
  argv.slice(1).find((a) => /^https?:\/\//i.test(a));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let browser: Browser | null = null;

  app.on('second-instance', (_e, argv) => {
    if (!browser) return;
    const { win } = browser.shell;
    if (win.isMinimized()) win.restore();
    win.focus();
    const url = urlFromArgs(argv);
    if (url) browser.tabs.create({ url });
  });

  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    browser?.proxy.tor.stop();
    flushStores();
  });

  void app.whenReady().then(async () => {
    browser = new Browser();
    const { shell, tabs } = browser;
    void browser.adblock.load();
    void browser.drm.start();
    // Расширения готовы раньше первой страницы: иначе она откроется без них.
    for (const exit of browser.proxy.exits) if (exit !== 'tor') await browser.extensions.openExit(exit);
    await browser.extensions.start();


    shell.win.on('closed', () => tabs.dispose());

    const url = urlFromArgs(process.argv);
    const saved = takeTabs();
    const restored = saved !== null && tabs.restore(saved);
    if (url || !restored) tabs.create(url ? { url } : {});
    const kept = keepTabs(tabs, browser.settings);
    shell.win.on('close', () => {
      kept.flush();
      flushStores();
    });
    shell.layout();
    await shell.panel.webContents.loadURL('nova://chrome/');
    await shell.showWhenPainted();
    shell.started = true;
    browser.sendPanel('start');
  });
}
