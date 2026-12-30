import type { UpdateView } from '../../shared/types';
import { $, h } from '../shared/dom';
import { call } from './api';

/** Дольше заставка ответа не ждёт: проверка закончится в фоне. */
const LIMIT_MS = 3000;
/** Чтобы ответ успели прочитать. */
const READ_MS = 700;
/** Вопрос об обновлении без ответа не держит браузер вечно. */
const ASK_MS = 20_000;

/** Проверка обновлений внизу заставки. */
export class LaunchCheck {
  private view: UpdateView | null = null;
  private asked = 0;
  private readonly began = performance.now();
  private answeredAt = 0;
  private wake = (): void => {};
  /** «Обновить сейчас» нажато: заставка остаётся до перезапуска. */
  private going = false;

  constructor(private readonly later: () => void) {}

  update(view: UpdateView): void {
    this.view = view;
    const { status } = view;
    if (!this.answeredAt && ['latest', 'available'].includes(status)) this.answeredAt = performance.now();
    this.draw();
    this.wake();
  }

  /** Ждёт ли заставка ответа человека: случайная клавиша её не закроет. */
  get asking(): boolean {
    return this.asked > 0;
  }

  /** Заставка отыграла своё. Обещание выполнится, когда ей можно уходить. */
  async settled(): Promise<void> {
    for (;;) {
      const wait = this.left();
      if (wait <= 0) return;
      await new Promise<void>((done) => {
        const timer = setTimeout(done, wait);
        this.wake = () => {
          clearTimeout(timer);
          done();
        };
      });
    }
  }

  private left(): number {
    const now = performance.now();
    if (this.going) return 1000;
    switch (this.view?.status) {
      case 'checking':
        return LIMIT_MS - (now - this.began);
      case 'latest':
        return READ_MS - (now - this.answeredAt);
      case 'available':
        // Ответ пришёл, когда заставка уже собралась уходить: о версии напомнит точка на меню.
        return this.asked ? ASK_MS - (now - this.asked) : 0;
      default:
        return 0;
    }
  }

  private draw(): void {
    // Заставка уже ушла или выключена: о новой версии напомнит точка на меню.
    const box = document.querySelector<HTMLElement>('#launch');
    const { view } = this;
    if (!view || view.status === 'off' || !box) return;
    const { status, version, progress, error } = view;
    box.hidden = false;
    box.classList.toggle('busy', ['checking', 'downloading'].includes(status));
    if (status === 'available' && error) this.going = false;
    const text: Partial<Record<UpdateView['status'], string>> = {
      checking: 'Проверяю обновления…',
      latest: 'Установлена последняя версия',
      available: error || `Доступна версия ${version}`,
      downloading: `Скачиваю версию ${version}: ${progress}%`,
      ready: 'Устанавливаю, Nova сейчас откроется снова',
    };
    // Ошибка проверки человеку при запуске не нужна: она видна в разделе «О Nova».
    $('#launch .status').textContent = text[status] ?? '';
    const bar = $<HTMLElement>('#launch .bar');
    bar.hidden = status !== 'downloading';
    bar.setAttribute('aria-valuenow', String(progress));
    bar.style.setProperty('--done', String(progress / 100));

    const actions = $('#launch .actions');
    const kind = status === 'available' ? 'ask' : status === 'downloading' ? 'hide' : '';
    if (actions.dataset.kind === kind) return;
    actions.dataset.kind = kind;
    const later = (text: string): HTMLElement => h('button', { class: 'btn', onclick: () => this.dismiss() }, text);
    if (kind === 'ask') {
      this.asked = performance.now();
      const now = h('button', { class: 'btn primary', onclick: () => this.accept() }, 'Обновить сейчас');
      actions.replaceChildren(now, later('Позже'));
      void call('updateAsk');
      now.focus({ preventScroll: true });
    } else actions.replaceChildren(...(kind === 'hide' ? [later('Продолжить в фоне')] : []));
  }

  private accept(): void {
    this.going = true;
    void call('updateNow');
  }

  private dismiss(): void {
    this.going = false;
    this.asked = 0;
    this.later();
  }
}
