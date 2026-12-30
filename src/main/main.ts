import { Menu, app } from 'electron';
import { Browser } from './browser';
import { cleanUserAgent } from './identity';
import { registerNovaScheme } from './protocol';
import { keepTabs, takeTabs } from './restart';
import { flushStores } from './store';

// Отдельный профиль для разработки и проверок, только в несобранной версии.
if (!app.isPackaged && process.env.NOVA_PROFILE) app.setPath('userData', process.env.NOVA_PROFILE);

// Песочница включается для всех процессов до запуска.
app.enableSandbox();

/*
 * FedCM: вход через Google, окно которого рисует сам Chrome. В Electron этого окна
 * нет, но сайтам он объявлен, поэтому вход сразу обрывался (ArtStation отвечала
 * «Something went wrong»). Без FedCM сайты открывают обычное окно Google.
 */
app.commandLine.appendSwitch('disable-features', [app.commandLine.getSwitchValue('disable-features'), 'FedCm'].filter(Boolean).join(','));
registerNovaScheme();

Menu.setApplicationMenu(null);
cleanUserAgent();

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
    browser?.proxy.bench.stop();
    browser?.proxy.tor.stop();
    browser?.proxy.vpn.stop();
    flushStores();
  });

  void app.whenReady().then(async () => {
    browser = new Browser();
    const { shell, tabs } = browser;
    void browser.adblock.load();
    void browser.drm.start();
    // Расширения готовы раньше первой страницы: иначе она откроется без них.
    for (const exit of browser.proxy.exits) if (exit !== 'tor' && exit !== 'vpn') await browser.extensions.openExit(exit);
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
    const { splash, animations } = browser.settings.data;
    // Заставка покажет ответ, а без неё проверка пройдёт позже и незаметно.
    if (splash && animations) void browser.updates.check();
    browser.sendPanel('start');
    // Не мешаем первым вкладкам загрузиться.
    setTimeout(() => browser?.proxy.warmTor(), 2500).unref();
  });
}
