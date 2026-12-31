import { VISUALIZER_LABELS, VISUALIZER_LIMITS, VISUALIZER_STYLES, type VisualizerSettings } from '../../shared/visualizer';
import { BANDS, Contour } from '../shared/contour';
import { h, slider, toggle } from '../shared/dom';
import { still } from '../shared/motion';
import { call } from '../shared/page';
import { choice, note, row, section, type Child, type Page } from './ui';

/** Образец вкладки под выдуманную музыку. Рисует, только пока его видно. */
class Preview {
  readonly root: HTMLElement;
  private readonly contour: Contour;
  private readonly levels = new Float32Array(BANDS);
  private settings: VisualizerSettings | null = null;
  private raf = 0;
  private last = 0;

  constructor() {
    const canvas = h('canvas', { 'aria-hidden': 'true' });
    this.root = h('div', { class: 'viz-preview', role: 'img', 'aria-label': 'Предпросмотр визуализера' }, h('div', { class: 'viz-tab' }, canvas, h('span', {}, 'Любимая песня')));
    this.contour = new Contour(canvas);
    new ResizeObserver(() => this.fit()).observe(canvas);
    new IntersectionObserver(([e]) => (e!.isIntersecting ? this.play() : this.stop())).observe(this.root);
    addEventListener('nova-look', () => this.fit());
  }

  setup(settings: VisualizerSettings): void {
    this.settings = settings;
    this.fit();
  }

  private fit(): void {
    if (!this.settings || !this.root.isConnected) return;
    this.contour.fit(this.settings);
    if (!this.raf) this.frame(performance.now(), 0);
  }

  private play(): void {
    this.stop();
    this.last = performance.now();
    if (still()) return this.frame(this.last, 0);
    const next = (now: number): void => {
      this.raf = requestAnimationFrame(next);
      this.frame(now, Math.min(0.1, (now - this.last) / 1000));
      this.last = now;
    };
    this.raf = requestAnimationFrame(next);
  }

  private stop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /** Два удара в секунду и мелодия поверх них. */
  private frame(now: number, dt: number): void {
    if (!this.settings) return;
    const t = now / 1000;
    const kick = Math.exp(-((t * 2) % 1) * 5);
    for (let i = 0; i < BANDS; i++) {
      const way = i / BANDS;
      const tune = 0.5 + 0.5 * Math.sin(t * (2.1 + way * 5) + i * 1.7);
      this.levels[i] = Math.min(1, (kick * (1 - way) ** 2 + tune * 0.55 * (0.4 + 0.6 * way)) * (this.settings.power / 100));
    }
    this.contour.draw(this.levels, dt);
  }
}
let preview: Preview | null = null;

/** Песня, которая играет в другой вкладке, на главной странице. */
function homeMusic(page: Page): HTMLElement {
  const { homeMusic: on, lyrics, lyricsMore } = page.view.settings;
  const flag = (key: 'homeMusic' | 'lyrics' | 'lyricsMore', value: boolean, title: string, hint: string): HTMLElement =>
    row(title, hint, toggle(value, title, (next) => void call('update', { [key]: next })));
  return section(
    'Музыка на главной',
    h('p', {}, 'Пока в другой вкладке играет музыка, на главной странице вместо надписи видны обложка, название и слова песни.'),
    h(
      'div',
      { class: 'group' },
      flag('homeMusic', on, 'Показывать песню на главной', 'Видео, звонки и короткие звуки не считаются музыкой.'),
      on && flag('lyrics', lyrics, 'Искать слова песен', 'Название, исполнитель, альбом и длительность уходят в открытый сервис lrclib.net, без cookie и адреса страницы. Для вкладок с Tor, VPN и прокси слова не ищутся.'),
      on && lyrics && flag('lyricsMore', lyricsMore, 'Если слов нет, искать на lyrics.ovh', 'Туда уходят только название и исполнитель. У этих слов нет времени, поэтому они листаются примерно.'),
    ),
  );
}

/** Рисунок в ритм музыки на звучащей вкладке. */
function visualizer(page: Page): HTMLElement {
  const { visualizer: v, animations } = page.view.settings;
  const save = (patch: Partial<VisualizerSettings>): void => void call('update', { visualizer: { ...page.view.settings.visualizer, ...patch } });
  const own = v.color.startsWith('#');
  const color = h('input', { type: 'color', value: own ? v.color : '#ff5fa2', 'aria-label': 'Свой цвет визуализера' });
  color.addEventListener('change', () => save({ color: color.value }));
  const one = (key: 'brightness' | 'height' | 'power', label: string, unit: string): HTMLElement =>
    slider({ label, value: v[key], min: VISUALIZER_LIMITS[key][0], max: VISUALIZER_LIMITS[key][1], unit }, (n) => sample.setup({ ...v, [key]: n }), (n) => save({ [key]: n }));
  const sample = (preview ??= new Preview());
  sample.setup(v);
  return section(
    'Визуализер',
    h('p', {}, 'Контур вкладки, где играет музыка, движется в ритм. У плееров с видео его нет. Если звук идёт из другой вкладки, рисунок появится вокруг неё.'),
    h('div', { class: 'group' }, row('Показывать визуализер', 'Работает, только пока что-то звучит и окно не свёрнуто.', toggle(v.on, 'Показывать визуализер', (on) => save({ on })))),
    v.on && !animations ? note('В разделе «Внешний вид» выключены анимации, поэтому сейчас его не видно.', true) : null,
    ...(v.on
      ? [
          sample.root,
          h('h3', {}, 'Стиль'),
          h(
            'div',
            { class: 'levels', role: 'radiogroup', 'aria-label': 'Стиль визуализера' },
            ...VISUALIZER_STYLES.map((s) => choice(v.style === s, () => save({ style: s }), [h('b', {}, VISUALIZER_LABELS[s].title), h('span', {}, VISUALIZER_LABELS[s].hint)])),
          ),
          h('h3', {}, 'Цвет'),
          v.style === 'rainbow' ? note('У стиля «Радуга» цвета свои, этот выбор подействует на остальные стили.') : null,
          h(
            'div',
            { class: 'levels', role: 'radiogroup', 'aria-label': 'Цвет визуализера' },
            choice(v.color === 'theme', () => save({ color: 'theme' }), [h('b', {}, 'Как у темы'), h('span', {}, 'Меняется вместе с ней')]),
            choice(v.color === 'rainbow', () => save({ color: 'rainbow' }), [h('b', {}, 'Радуга'), h('span', {}, 'От розового к зелёному')]),
            choice(own, () => save({ color: color.value }), [h('b', {}, 'Свой цвет'), h('span', {}, own ? v.color : 'Выберите ниже')]),
          ),
          own ? h('label', { class: 'color' }, color, 'Цвет рисунка') : null,
          h('div', { class: 'sliders', style: 'margin-top:18px' }, one('brightness', 'Яркость', '%'), one('height', 'Высота', ' px'), one('power', 'Чувствительность', '%')),
        ]
      : []),
    note('Звук вкладки разбирается на этом компьютере и никуда не записывается. Если сайт закрыл его от записи, вместо ритма будет спокойное дыхание.'),
  );
}

/** Защищённая музыка и видео: что с модулем Widevine. */
function drm(page: Page): HTMLElement {
  const { status, version, signed } = page.view.drm;
  const text = {
    loading: 'Загружается. Обычно это занимает несколько секунд после первого запуска.',
    ready: `Работает, версия ${version}.`,
    failed: 'Не загрузился. Проверьте интернет и перезапустите Nova.',
  }[status];
  return section(
    'Защищённая музыка и видео',
    h('p', {}, 'Spotify и видеосервисы шифруют записи. Их расшифровывает модуль Widevine от Google, Nova загружает и обновляет его сама.'),
    h('div', { class: 'group' }, row('Модуль Widevine', text, h('span'))),
    status === 'ready' && !signed
      ? note('У этой сборки Nova нет рабочей подписи castLabs: сайты с проверкой, например Spotify, могут отказаться играть. Как её получить, написано в README.', true)
      : null,
  );
}

export const media = (page: Page): Child[] => [visualizer(page), homeMusic(page), drm(page)];
