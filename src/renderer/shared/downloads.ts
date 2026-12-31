import { extOf, kindOf, type DownloadKind, type DownloadView } from '../../shared/downloads';
import { h, icon, type IconName } from './dom';
import { cssColor } from './look';

export interface DownloadApi {
  action(id: number, action: string): unknown;
  picture(id: number): Promise<{ url: string; photo: boolean } | null>;
}

const ICON: Record<DownloadKind, IconName> = { image: 'image', video: 'play', audio: 'sound', text: 'file', archive: 'folder', app: 'window', other: 'file' };
/** Сколько замеров скорости помнит график. */
const SAMPLES = 60;

function size(bytes: number): string {
  const units = ['Б', 'КБ', 'МБ', 'ГБ'];
  const i = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log2(Math.max(1, bytes)) / 10)));
  return `${(bytes / 1024 ** i).toLocaleString('ru', { maximumFractionDigits: i ? 1 : 0 })} ${units[i]}`;
}

export function leftLabel(seconds: number): string {
  if (!Number.isFinite(seconds)) return '';
  if (seconds < 60) return `ещё ${Math.max(1, Math.round(seconds))} с`;
  if (seconds < 3600) return `ещё ${Math.round(seconds / 60)} мин`;
  return `ещё ${Math.floor(seconds / 3600)} ч ${Math.round((seconds % 3600) / 60)} мин`;
}

const host = (url: string): string => {
  try {
    const u = new URL(url.replace(/^blob:/, ''));
    return u.hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

interface Row {
  root: HTMLElement;
  face: HTMLElement;
  name: HTMLButtonElement;
  hint: HTMLElement;
  fill: HTMLElement;
  track: HTMLElement;
  graph: HTMLCanvasElement | null;
  tools: HTMLElement;
  kind: string;
  speeds: number[];
  pictured: boolean;
}

/**
 * Строки загрузок для страницы и для окна у кнопки. Строка живёт, пока файл в списке,
 * и меняется на месте: иначе кнопка исчезала бы из-под мыши при каждом новом килобайте.
 */
export class DownloadRows {
  private readonly rows = new Map<number, Row>();
  missing = new Set<number>();

  constructor(
    private readonly api: DownloadApi,
    private readonly graphs: boolean,
  ) {}

  /** Забывает строки, которых в списке больше нет. */
  keep(ids: Set<number>): void {
    for (const id of this.rows.keys()) if (!ids.has(id)) this.rows.delete(id);
  }

  row(d: DownloadView): HTMLElement {
    let r = this.rows.get(d.id);
    if (!r) this.rows.set(d.id, (r = this.build(d)));
    this.paint(r, d);
    return r.root;
  }

  private build(d: DownloadView): Row {
    const face = h('span', { class: 'dl-face', 'aria-hidden': 'true' });
    const name = h('button', { class: 'dl-name', onclick: () => void this.api.action(d.id, 'open') });
    const hint = h('div', { class: 'dl-hint' });
    const fill = h('i', {});
    const track = h('div', { class: 'dl-track', role: 'progressbar', 'aria-label': `Загрузка ${d.name}`, 'aria-valuemin': 0, 'aria-valuemax': 100 }, fill);
    const graph = this.graphs ? h('canvas', { class: 'dl-graph', 'aria-hidden': 'true' }) : null;
    const tools = h('div', { class: 'dl-tools' });
    const root = h('div', { class: 'dl', 'data-id': d.id }, graph, face, h('div', { class: 'dl-text' }, name, hint, track), tools);
    return { root, face, name, hint, fill, track, graph, tools, kind: '', speeds: [], pictured: false };
  }

  private paint(r: Row, d: DownloadView): void {
    const gone = d.state === 'done' && this.missing.has(d.id);
    const active = d.state === 'progress' || d.state === 'paused';
    if (r.name.textContent !== d.name) r.name.textContent = r.name.title = d.name;
    const hint = this.hint(d, gone);
    if (r.hint.textContent !== hint) r.hint.textContent = hint;
    const share = d.total ? Math.min(1, d.received / d.total) : 0;
    r.fill.style.transform = d.total ? `scaleX(${share})` : '';
    r.track.classList.toggle('unknown', active && !d.total && d.state === 'progress');
    if (d.total) r.track.setAttribute('aria-valuenow', String(Math.round(share * 100)));
    else r.track.removeAttribute('aria-valuenow');
    if (d.state === 'progress') {
      r.speeds.push(d.speed);
      if (r.speeds.length > SAMPLES) r.speeds.shift();
      this.chart(r);
    }

    const kind = `${d.state} ${gone} ${d.again}`;
    if (kind !== r.kind) {
      r.kind = kind;
      r.root.dataset.state = gone ? 'gone' : d.state;
      r.name.disabled = d.state !== 'done' || gone;
      const button = (name: IconName, label: string, action: string): HTMLElement =>
        h('button', { class: 'ib', title: label, 'aria-label': `${label}: ${d.name}`, onclick: () => void this.api.action(d.id, action) }, icon(name));
      r.tools.replaceChildren(
        ...(d.state === 'progress' ? [button('pause', 'Приостановить', 'pause')] : []),
        ...(d.state === 'paused' ? [button('play', 'Продолжить', 'resume')] : []),
        ...(d.again ? [button('reload', 'Скачать ещё раз', 'again')] : []),
        ...(d.state === 'done' && !gone ? [button('folder', 'Показать в папке', 'folder'), button('trash', 'Удалить файл в корзину', 'trash')] : []),
        active ? button('close', 'Отменить', 'cancel') : button('close', 'Убрать из списка', 'remove'),
      );
      if (!r.pictured) this.plain(r, d);
    }
    if (d.state === 'done' && !gone && !r.pictured) {
      r.pictured = true;
      void this.api.picture(d.id).then((p) => {
        if (!p) return;
        r.face.classList.toggle('photo', p.photo);
        r.face.replaceChildren(h('img', { src: p.url, alt: '', draggable: 'false' }));
      });
    }
  }

  private plain(r: Row, d: DownloadView): void {
    const ext = extOf(d.name);
    r.face.replaceChildren(icon(d.state === 'blocked' ? 'warn' : ICON[kindOf(d.name)]), ...(ext && ext.length <= 5 ? [h('b', {}, ext)] : []));
  }

  private hint(d: DownloadView, gone: boolean): string {
    const from = host(d.url);
    const amount = d.total ? `${size(d.received)} из ${size(d.total)}` : size(d.received);
    const parts: Record<DownloadView['state'], string[]> = {
      progress: [amount, d.speed ? `${size(d.speed)}/с` : '', d.speed && d.total ? leftLabel((d.total - d.received) / d.speed) : ''],
      paused: [d.cut ? 'Связь прервалась' : 'Приостановлено', amount],
      done: gone ? ['Файл удалён или перемещён', from] : [size(d.received), from],
      cancelled: ['Отменено', from],
      failed: ['Не удалось загрузить', from],
      blocked: ['Остановлено: возможно, файл опасен. По данным Google Safe Browsing'],
    };
    return parts[d.state].filter(Boolean).join(' · ');
  }

  /** Скорость за последнюю минуту, бледно под строкой. */
  private chart(r: Row): void {
    const c = r.graph;
    if (!c || !c.clientWidth) return;
    const dpr = devicePixelRatio;
    const [w, tall] = [Math.round(c.clientWidth * dpr), Math.round(c.clientHeight * dpr)];
    if (c.width !== w || c.height !== tall) [c.width, c.height] = [w, tall];
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, w, tall);
    const top = Math.max(1, ...r.speeds) * 1.15;
    g.beginPath();
    g.moveTo(0, tall);
    const step = w / Math.max(1, r.speeds.length - 1);
    r.speeds.forEach((v, i) => g.lineTo(i * step, tall - (v / top) * tall));
    g.lineTo(w, tall);
    g.fillStyle = cssColor('--accent');
    g.globalAlpha = 0.14;
    g.fill();
  }
}
