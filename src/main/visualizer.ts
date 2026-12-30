import type { Browser } from './browser';
import type { Tab } from './tabs';

/**
 * Решает, звук какой вкладки показывает панель, и отдаёт его только ей. Нужна музыка: у плееров с видео рисунка нет. Захват идёт,
 * лишь пока вкладка звучит, а панель видно: в тишине и в свёрнутом окне его нет.
 */
export class Visualizer {
  private tab = 0;
  private sent = '';

  constructor(private readonly b: Browser) {
    const { win, panel } = b.shell;
    for (const event of ['minimize', 'restore', 'show', 'hide'] as const) win.on(event as 'show', () => this.update());
    b.web.setDisplayMediaRequestHandler((request, give) => {
      const own = panel.webContents.mainFrame;
      const { frame } = request;
      const tab = b.tabs.byId(this.tab);
      // Сайтам захват закрыт ещё в permissions.ts, здесь вторая проверка.
      const allowed = frame !== null && frame.processId === own.processId && frame.routingId === own.routingId;
      if (!allowed || request.videoRequested || !tab || tab.wc.isDestroyed()) return give({});
      // enableLocalEcho: вкладка продолжает звучать сама, второй раз звук никто не играет.
      give({ audio: tab.wc.mainFrame, enableLocalEcho: true });
    });
  }

  /** Панель загрузилась заново и ничего не помнит. */
  reset(): void {
    this.sent = '';
    this.update();
  }

  update(): void {
    const { shell, settings } = this.b;
    if (shell.win.isDestroyed()) return;
    const tab = this.choose();
    this.tab = tab?.id ?? 0;
    // Уснувшая или перенесённая вкладка получает новое содержимое, захватывать нужно его.
    const key = tab ? `${tab.id} ${tab.wc.id} ${settings.data.ownMotion}` : '';
    if (key === this.sent) return;
    this.sent = key;
    // Захват Chromium разрешает только по действию человека, а здесь его начинает сама Nova: отсюда второй аргумент.
    void shell.panel.webContents.executeJavaScript(`dispatchEvent(new CustomEvent('nova-sound',{detail:${this.tab}}))`, true).catch(() => {});
  }

  private choose(): Tab | null {
    const { shell, settings, tabs } = this.b;
    const { visualizer, animations } = settings.data;
    if (!visualizer.on || !animations || shell.splashing || !shell.stripShown) return null;
    const heard = (t: Tab | undefined): t is Tab =>
      t !== undefined && t.volume > 0 && !t.wc.isDestroyed() && t.sounding && this.b.playing.music(t) && !t.wc.isAudioMuted() && !tabs.groups.get(t.group)?.collapsed;
    return [tabs.active, tabs.byId(this.tab), ...tabs.list].find(heard) ?? null;
  }
}
