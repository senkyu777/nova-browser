import type { Browser } from './browser';

/**
 * Отдаёт звук вкладок панели Nova и никому больше. Панель просит его по одному:
 * называет вкладку, а Chromium потом спрашивает, что именно отдать.
 */
export class Capture {
  private wanted: { tab: number; echo: boolean } | null = null;

  constructor(private readonly b: Browser) {
    const { panel } = b.shell;
    b.web.setDisplayMediaRequestHandler((request, give) => {
      const own = panel.webContents.mainFrame;
      const { frame } = request;
      const { wanted } = this;
      this.wanted = null;
      const tab = wanted ? b.tabs.byId(wanted.tab) : undefined;
      // Сайтам захват закрыт ещё в permissions.ts, здесь вторая проверка.
      const allowed = frame !== null && frame.processId === own.processId && frame.routingId === own.routingId;
      if (!allowed || request.videoRequested || !wanted || !tab || tab.wc.isDestroyed()) return give({});
      // echo: вкладка продолжает звучать сама. Без него её звук играет только панель.
      give({ audio: tab.wc.mainFrame, enableLocalEcho: wanted.echo });
    });
  }

  /** Захват Chromium разрешает только по действию человека, а здесь его начинает звук: событие отправляется с этой отметкой. */
  grab(id: number, echo: boolean): boolean {
    const tab = this.b.tabs.byId(id);
    if (!tab || tab.asleep || tab.wc.isDestroyed()) return false;
    this.wanted = { tab: id, echo };
    void this.b.shell.panel.webContents.executeJavaScript(`dispatchEvent(new CustomEvent('nova-grab'))`, true).catch(() => {});
    return true;
  }
}
