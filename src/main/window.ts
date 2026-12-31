import { BaseWindow, WebContentsView, screen, type Session, type WebContents } from 'electron';
import { join } from 'node:path';
import type { NativeLook } from './appearance';
import { JsonStore } from './store';
import { mix } from '../shared/theme';
import { SIDE_SECTIONS, type SideSection } from '../shared/types';
import type { Tab, TabManager } from './tabs';

const TABS_HEIGHT = 42;
const PANEL_HEIGHT = 90;
const BAR_HEIGHT = 44;
/** Полоска вместо панели в режиме фокуса. */
const FOCUS_HEIGHT = 36;
const SIDE_WIDTH = 300;
/** Боковую панель от страницы отделяет только тонкая линия. */
const SIDE_LINE = 1;
const GAP = 8;
/** Сколько раз за минуту поднимать упавшую часть интерфейса. */
const REVIVE_LIMIT = 3;

interface Saved {
  bounds: Electron.Rectangle | null;
  maximized: boolean;
  side: SideSection | '';
}

const ISOLATED: Electron.WebPreferences = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webSecurity: true,
};

/** После сбоя часть интерфейса загружается заново: без панели браузером нельзя управлять. */
function reviveAfterCrash(wc: WebContents): void {
  let recent: number[] = [];
  wc.on('render-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit') return;
    const now = Date.now();
    recent = recent.filter((t) => now - t < 60_000);
    if (recent.length >= REVIVE_LIMIT) return;
    recent.push(now);
    setImmediate(() => {
      if (!wc.isDestroyed()) wc.reload();
    });
  });
}

/**
 * Окно браузера. Верхняя панель лежит поверх страниц в прозрачном
 * WebContentsView: обычно она занимает только верх окна, а для меню, подсказок
 * и заставки временно растягивается на всё окно.
 */
export class BrowserWindowShell {
  readonly win: BaseWindow;
  readonly panel: WebContentsView;
  private overlay = true;
  /** Меню уже закрыто, но ещё тает: панель пока остаётся во всё окно. */
  private folding: NodeJS.Timeout | null = null;
  private bar = false;
  private pageFullscreen = false;
  private splash = true;
  /** Заставка тает, вместе с ней проступают кнопки окна. */
  private fade: { began: number; ms: number } | null = null;
  private shown: Tab | null = null;
  private onScreen: Tab[] = [];
  focusMode = false;
  /** Запуск закончен: загруженная заново панель показывается без заставки. */
  started = false;
  /** Боковая панель и граница между половинами создаются, когда понадобятся. */
  side: WebContentsView | null = null;
  divider: WebContentsView | null = null;
  /** Страница поверх всего окна: знакомство при первом запуске. */
  private cover: WebContentsView | null = null;
  private dragging = false;
  private material: 'none' | 'acrylic' = 'none';
  private readonly saved = new JsonStore<Saved>('window', { bounds: null, maximized: false, side: '' }, (raw, d) => ({
    ...d,
    ...(raw as Partial<Saved> | null),
  }));

  constructor(
    private readonly tabs: TabManager,
    private look: NativeLook,
    private readonly web: Session,
  ) {
    this.win = new BaseWindow({
      ...this.initialBounds(),
      minWidth: 560,
      minHeight: 420,
      show: false,
      title: 'Nova',
      backgroundColor: look.splash,
      titleBarStyle: 'hidden',
      // На время заставки кнопки окна сливаются с фоном.
      titleBarOverlay: { color: look.splash, symbolColor: look.splash, height: TABS_HEIGHT - 2 },
    });
    if (this.saved.data.maximized) this.win.maximize();

    this.panel = new WebContentsView({
      webPreferences: {
        preload: join(__dirname, '..', 'preload', 'chrome.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    });
    this.panel.setBackgroundColor('#00000000');
    this.win.contentView.addChildView(this.panel);
    reviveAfterCrash(this.panel.webContents);
    this.panel.webContents.on('will-navigate', (e) => e.preventDefault());
    this.panel.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

    // Развёрнутому окну Windows добавляет пару пикселей уже после «maximize», без события окна.
    this.win.contentView.on('bounds-changed', () => this.layout());
    for (const event of ['resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'] as const) {
      this.win.on(event as 'resize', () => this.layout());
    }
    this.win.on('leave-full-screen', () => {
      if (!this.pageFullscreen) return;
      // Окно вышло из полного экрана не по команде страницы: сообщаем ей об этом.
      this.pageFullscreen = false;
      void this.shown?.wc.executeJavaScript('document.exitFullscreen?.()').catch(() => {});
      this.layout();
    });
    this.win.on('close', () => {
      this.saved.data = { ...this.saved.data, bounds: this.win.getNormalBounds(), maximized: this.win.isMaximized() };
      this.saved.save();
    });

    tabs.on('created', (tab) => {
      tab.view.setVisible(false);
      this.win.contentView.addChildView(tab.view, 0);
    });
    tabs.on('activated', (tab) => this.show(tab));
    tabs.on('removed', (tab) => {
      if (this.shown === tab) this.shown = null;
      this.onScreen = this.onScreen.filter((t) => t !== tab);
      this.win.contentView.removeChildView(tab.view);
    });
    tabs.on('swapped', (tab, old) => {
      this.win.contentView.removeChildView(old);
      tab.view.setVisible(false);
      this.win.contentView.addChildView(tab.view, 0);
    });
    tabs.on('arrange', () => this.layout());
    if (this.section) this.openSide(this.section);
    tabs.on('fullscreen', (tab, on) => {
      if (tab !== this.shown) return;
      this.pageFullscreen = on;
      this.win.setFullScreen(on);
      this.layout();
    });
  }

  private initialBounds(): Partial<Electron.Rectangle> {
    const { bounds } = this.saved.data;
    if (bounds) {
      // Монитор, на котором было окно, могли отключить.
      const { workArea } = screen.getDisplayMatching(bounds);
      const visible =
        bounds.x < workArea.x + workArea.width - 100 &&
        bounds.x + bounds.width > workArea.x + 100 &&
        bounds.y >= workArea.y - 10 &&
        bounds.y < workArea.y + workArea.height - 60;
      if (visible) return bounds;
    }
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    return { width: Math.min(1280, width - 80), height: Math.min(820, height - 60) };
  }

  /**
   * Показывает окно, только когда первый кадр уже нарисован. Иначе на долю
   * секунды виден пустой серый прямоугольник.
   */
  async showWhenPainted(): Promise<void> {
    this.win.setOpacity(0);
    this.win.show();
    const painted = this.panel.webContents.executeJavaScript(
      // Отметку ставит prepareSplash: заставка готова или убрана.
      `new Promise((r) => {
        let n = 2;
        const next = () => ('ready' in document.documentElement.dataset && !n-- ? r(1) : requestAnimationFrame(next));
        next();
      })`,
    );
    await Promise.race([painted, new Promise((r) => setTimeout(r, 1000))]);
    this.win.setOpacity(1);
  }

  /** На экране заставка: любая клавиша её пропускает. */
  get splashing(): boolean {
    return this.splash;
  }

  /** Заставка уходит за ms: окно под ней уже в цветах темы, кнопки окна проявляются вместе с панелью. */
  revealControls(ms: number): void {
    if (!this.splash) return;
    this.splash = false;
    this.fade = ms > 0 ? { began: Date.now(), ms: Math.min(ms, 1000) } : null;
    this.setLook(this.look);
  }

  /** Кнопки рисует Windows, поэтому плавный переход для них считаем сами. */
  private paintControls(): void {
    if (this.win.isDestroyed()) return;
    const { look, fade } = this;
    // В Glass фон кнопок прозрачный: под ними видна сама тающая заставка.
    const share = fade && !look.acrylic ? Math.min(1, (Date.now() - fade.began) / fade.ms) : 1;
    const color = look.acrylic || (look.lights && share === 1) ? '#00000000' : mix(look.splash, look.bg, share);
    if (share < 1) setTimeout(() => this.paintControls(), 32);
    else this.fade = null;
    this.win.setTitleBarOverlay({ color, symbolColor: mix(look.splash, look.symbol, share), height: (this.focusMode ? FOCUS_HEIGHT : TABS_HEIGHT) - 2 });
  }

  // ---------- Боковая панель ----------

  get section(): SideSection | '' {
    const { side } = this.saved.data;
    return SIDE_SECTIONS.includes(side as SideSection) ? side : '';
  }

  openSide(section: SideSection | ''): void {
    this.saved.data.side = section;
    this.saved.save();
    if (section && !this.side) {
      this.side = new WebContentsView({ webPreferences: { ...ISOLATED, session: this.web } });
      this.side.setBackgroundColor(this.look.acrylic ? '#00000000' : this.look.bg);
      this.win.contentView.addChildView(this.side, 0);
      const { webContents: wc } = this.side;
      reviveAfterCrash(wc);
      wc.on('will-navigate', (e) => e.preventDefault());
      wc.setWindowOpenHandler(() => ({ action: 'deny' }));
      void wc.loadURL('nova://side/');
    }
    this.layout();
  }

  // ---------- Страница поверх всего окна ----------

  createCover(url: string): WebContentsView {
    const view = new WebContentsView({ webPreferences: { ...ISOLATED, session: this.web } });
    view.setBackgroundColor(this.look.splash);
    view.setVisible(false);
    // Пока идёт заставка, страница грузится под ней.
    this.win.contentView.addChildView(view, 0);
    const { webContents: wc } = view;
    reviveAfterCrash(wc);
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    void wc.loadURL(url);
    return view;
  }

  /** Пока страница открыта, вкладки и панель под ней скрыты и ничего не рисуют. */
  setCover(view: WebContentsView | null): void {
    if (view === this.cover) return;
    if (this.cover) this.win.contentView.removeChildView(this.cover);
    this.cover = view;
    if (view) this.win.contentView.addChildView(view);
    this.setLook(this.look);
    this.layout();
    view?.webContents.focus();
  }

  // ---------- Разделение экрана ----------

  private showDivider(): WebContentsView {
    if (this.divider) return this.divider;
    this.divider = new WebContentsView({
      webPreferences: { ...ISOLATED, preload: join(__dirname, '..', 'preload', 'chrome.js') },
    });
    this.divider.setBackgroundColor('#00000000');
    // Выше страниц, но ниже панели с её меню.
    this.win.contentView.addChildView(this.divider, this.win.contentView.children.indexOf(this.panel));
    reviveAfterCrash(this.divider.webContents);
    this.divider.webContents.on('will-navigate', (e) => e.preventDefault());
    this.divider.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    void this.divider.webContents.loadURL('nova://chrome/divider.html');
    return this.divider;
  }

  /** Пока границу тянут, она занимает всю область страниц и ловит указатель над ними. */
  drag(phase: string): void {
    this.dragging = phase === 'start' || (phase === 'move' && this.dragging);
    if (phase === 'reset') return this.tabs.setRatio(0.5);
    if (phase === 'move' && this.dragging) {
      const { x, width } = this.area();
      this.tabs.setRatio((screen.getCursorScreenPoint().x - this.win.getContentBounds().x - x) / width);
    } else this.layout();
  }

  setFocusMode(on: boolean): void {
    this.focusMode = on;
    this.setLook(this.look);
  }

  /** Цвета окна из темы. */
  setLook(look: NativeLook): void {
    this.look = look;
    if (this.splash || this.win.isDestroyed()) return;
    // Формат #AARRGGBB: тема остаётся тонировкой поверх размытого рабочего стола.
    const color = look.acrylic ? `#${Math.round(look.acrylic * 255).toString(16).padStart(2, '0')}${look.bg.slice(1)}` : look.bg;
    const material = look.acrylic ? 'acrylic' : 'none';
    if (material !== this.material) this.win.setBackgroundMaterial(material);
    this.material = material;
    this.win.setBackgroundColor(look.acrylic ? '#00000000' : color);
    this.win.contentView.setBackgroundColor(color);
    this.paintControls();
    this.side?.setBackgroundColor(look.acrylic ? '#00000000' : look.bg);
    this.cover?.setBackgroundColor(look.acrylic ? '#00000000' : look.bg);
    this.layout();
  }

  /** Растянуть панель на всё окно для меню или вернуть обратно. */
  setOverlay(on: boolean, ms = 0): void {
    if (this.overlay === on) return;
    this.overlay = on;
    if (this.folding) clearTimeout(this.folding);
    this.folding = null;
    if (!on && ms > 0) {
      this.folding = setTimeout(() => {
        this.folding = null;
        this.layout();
      }, Math.min(ms, 400));
    }
    this.layout();
    if (on && this.look.glass && !this.splash) void this.sendPages();
  }

  /**
   * Снимки видимых страниц для стеклянных меню. Панель лежит в отдельном слое и
   * размыть страницу под собой не может, а её снимок может. Он живёт, пока открыто меню.
   */
  private async sendPages(): Promise<void> {
    const views = [...this.onScreen.map((t) => t.view), ...(this.side && this.sideShown ? [this.side] : [])];
    const shots = await Promise.all(
      views.map(async (view) => {
        const image = await view.webContents.capturePage().catch(() => null);
        if (!image || image.isEmpty()) return null;
        const bounds = view.getBounds();
        // Под размытием хватает половинного размера.
        const small = image.resize({ width: Math.max(1, Math.round(bounds.width / 2)), quality: 'good' });
        return { ...bounds, url: `data:image/jpeg;base64,${small.toJPEG(80).toString('base64')}` };
      }),
    );
    if (this.overlay && !this.win.isDestroyed()) this.panel.webContents.send('nova:panel', 'pages', shots.filter((s) => s !== null));
  }

  /** Полоса под адресной строкой: поиск по странице или сообщение. */
  setBar(on: boolean): void {
    if (this.bar === on) return;
    this.bar = on;
    this.layout();
  }

  private show(tab: Tab): void {
    if (this.pageFullscreen && this.shown !== tab) {
      this.pageFullscreen = false;
      this.win.setFullScreen(false);
    }
    this.shown = tab;
    this.layout();
    if (!this.overlay) tab.wc.focus();
  }

  private get full(): boolean {
    return this.win.isFullScreen() || this.pageFullscreen;
  }
  private get top(): number {
    return (this.focusMode ? FOCUS_HEIGHT : PANEL_HEIGHT) + (this.bar ? BAR_HEIGHT : 0);
  }
  /** Полосу вкладок сейчас видно. */
  get stripShown(): boolean {
    return !this.full && !this.focusMode && !this.cover && !this.win.isMinimized() && this.win.isVisible();
  }
  private get sideShown(): boolean {
    return this.section !== '' && !this.full && !this.focusMode;
  }

  /** Место для страниц. */
  private area(): Electron.Rectangle {
    const { width, height } = this.win.getContentBounds();
    if (this.full) return { x: 0, y: 0, width, height };
    // Страница идёт от края до края окна. Тянуть окно это не мешает: его края Windows ловит снаружи.
    const x = this.sideShown ? SIDE_WIDTH + SIDE_LINE : 0;
    return { x, y: this.top, width: Math.max(0, width - x), height: Math.max(0, height - this.top) };
  }

  layout(): void {
    if (this.win.isDestroyed()) return;
    const { width, height } = this.win.getContentBounds();
    if (this.cover) {
      this.cover.setBounds({ x: 0, y: 0, width, height });
      this.cover.setVisible(true);
      for (const view of [this.panel, this.side, this.divider, ...this.onScreen.map((t) => t.view)]) view?.setVisible(false);
      this.onScreen = [];
      return;
    }
    const { full, top } = this;
    const tall = this.overlay || this.folding !== null;
    this.panel.setVisible(!full || tall);
    this.panel.setBounds({ x: 0, y: 0, width, height: tall ? height : Math.min(top, height) });

    const area = this.area();
    if (this.side) {
      this.side.setVisible(this.sideShown);
      this.side.setBounds({ x: 0, y: top, width: SIDE_WIDTH, height: area.height });
    }

    // Видео на весь экран занимает его целиком, даже если экран разделён.
    const tabs = this.pageFullscreen && this.shown ? [this.shown] : this.tabs.visible;
    const [left, right] = tabs;
    const first = right ? Math.round((area.width - GAP) * (this.tabs.split?.ratio ?? 0.5)) : area.width;
    if (left) left.view.setBounds({ ...area, width: first });
    if (right) right.view.setBounds({ ...area, x: area.x + first + GAP, width: Math.max(0, area.width - first - GAP) });
    for (const t of tabs) t.view.setVisible(true);
    // Прежние страницы прячем последними, чтобы не мелькал фон окна.
    for (const t of this.onScreen) if (!tabs.includes(t)) t.view.setVisible(false);
    this.onScreen = tabs;

    if (right) this.showDivider().setBounds(this.dragging ? area : { ...area, x: area.x + first, width: GAP });
    this.divider?.setVisible(right !== undefined);
  }

  focusPanel(): void {
    this.panel.webContents.focus();
  }
  focusPage(): void {
    if (this.cover) return this.cover.webContents.focus();
    this.tabs.active?.wc.focus();
  }
}
