import { TITLE, TITLE_FONTS, TITLE_LENGTH, type HomeTitle, type TitleFont } from '../../shared/title';
import { LIMITS, PRESETS, SKY, hasPicture, pictureUrl, type Background } from '../../shared/background';
import { $, h, icon, slider, toggle } from '../shared/dom';
import { still } from '../shared/motion';
import { call } from '../shared/page';

const CLOSE_MS = 160;

/** Длинная сторона сохранённой копии: хватает для монитора 4K, а файл остаётся небольшим. */
const LONGEST = 3200;

/** Уменьшает картинку и перекодирует в WebP. Заодно из неё пропадают место съёмки и прочие сведения. */
async function shrink(file: File): Promise<ArrayBuffer> {
  const image = await createImageBitmap(file);
  const scale = Math.min(1, LONGEST / Math.max(image.width, image.height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
  const g = canvas.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  return (await canvas.convertToBlob({ type: 'image/webp', quality: 0.86 })).arrayBuffer();
}

/** Кнопка «Настроить» и панель с фонами. Изменения видны сразу. */
export class Customize {
  private readonly button = $('#customize');
  private readonly panel = $('#customize-panel');
  private readonly file = h('input', { type: 'file', accept: 'image/*', hidden: true });
  private now: Background = { ...SKY };
  private title: HomeTitle = { ...TITLE };
  private saving = 0;
  private problem = '';
  private busy = false;
  private leaving = 0;

  constructor(
    private readonly preview: (b: Background) => void,
    private readonly previewTitle: (t: HomeTitle) => void,
  ) {
    document.body.append(this.file);
    this.button.addEventListener('click', () => (this.shown ? this.close() : this.open()));
    this.file.addEventListener('change', () => void this.take());
    addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.shown) this.close();
    });
    const asked = (): void => {
      if (location.hash === '#customize') this.open();
    };
    addEventListener('hashchange', asked);
    asked();
  }

  update(b: Background, title: HomeTitle): void {
    const same = JSON.stringify([b, title.font]) === JSON.stringify([this.now, this.title.font]);
    this.now = { ...b };
    // Пока надпись набирают, она новее сохранённой.
    if (!this.saving) this.title = { ...title };
    if (!same && !this.panel.hidden) this.render();
  }

  private get shown(): boolean {
    return !this.panel.hidden && !this.leaving;
  }

  private open(): void {
    clearTimeout(this.leaving);
    this.leaving = 0;
    this.panel.classList.remove('closing');
    this.panel.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
    this.render();
    // Плитки появляются по очереди. Перерисовка после выбора создаёт новые, уже без анимации.
    if (!still()) {
      [...this.panel.querySelectorAll('.tile')].forEach((el, i) =>
        el.animate([{ opacity: 0, transform: 'translateY(10px) scale(0.94)' }, { opacity: 1, transform: 'none' }], {
          duration: 220,
          delay: 40 + i * 28,
          easing: 'cubic-bezier(0.22, 0.8, 0.3, 1)',
          fill: 'backwards',
        }),
      );
    }
    this.panel.querySelector<HTMLElement>('[aria-checked=true]')?.focus({ preventScroll: true });
  }

  private close(): void {
    this.panel.classList.add('closing');
    this.leaving = window.setTimeout(() => {
      this.leaving = 0;
      this.panel.hidden = true;
      this.panel.classList.remove('closing');
    }, still() ? 0 : CLOSE_MS);
    this.button.setAttribute('aria-expanded', 'false');
    this.button.focus();
    if (location.hash) history.replaceState(null, '', location.pathname);
  }

  private set(patch: Partial<Background>): void {
    this.now = { ...this.now, ...patch };
    this.problem = '';
    this.preview(this.now);
    this.render();
    void call('background', patch);
  }

  private async take(): Promise<void> {
    const file = this.file.files?.[0];
    this.file.value = '';
    if (!file || this.busy) return;
    this.busy = true;
    this.problem = '';
    this.render();
    try {
      this.problem = (await call<string | null>('backgroundPhoto', await shrink(file))) ?? '';
    } catch {
      this.problem = 'Не получилось открыть картинку. Подойдут JPG, PNG, WebP, AVIF, GIF и BMP.';
    }
    this.busy = false;
    this.render();
  }

  private tile(on: boolean, name: string, pick: () => void, look: Partial<CSSStyleDeclaration>, kind = ''): HTMLElement {
    const thumb = h('span', { class: `thumb ${kind}` });
    Object.assign(thumb.style, look);
    return h(
      'button',
      { class: 'tile', type: 'button', role: 'radio', 'aria-checked': String(on), onclick: pick },
      thumb,
      h('span', { class: 'tick', 'aria-hidden': 'true' }, icon('check')),
      h('span', { class: 'name' }, name),
    );
  }

  private setTitle(patch: Partial<HomeTitle>): void {
    this.title = { ...this.title, ...patch };
    this.previewTitle(this.title);
    clearTimeout(this.saving);
    this.saving = window.setTimeout(() => {
      void call('homeTitle', this.title).finally(() => (this.saving = 0));
    }, 250);
  }

  private titlePart(): HTMLElement[] {
    const text = h('input', { class: 'field', value: this.title.text, placeholder: 'Nova', maxlength: TITLE_LENGTH, spellcheck: 'false', 'aria-label': 'Текст надписи' });
    text.addEventListener('input', () => this.setTitle({ text: text.value }));
    return [
      h('h3', {}, 'Надпись'),
      text,
      h(
        'div',
        { class: 'fonts', role: 'radiogroup', 'aria-label': 'Шрифт надписи' },
        ...(Object.keys(TITLE_FONTS) as TitleFont[]).map((id) => {
          const { name, family, weight } = TITLE_FONTS[id];
          const el = h(
            'button',
            {
              class: 'font',
              type: 'button',
              role: 'radio',
              'aria-checked': String(this.title.font === id),
              onclick: () => {
                this.setTitle({ font: id });
                this.render();
              },
            },
            name,
          );
          if (family) el.style.fontFamily = `'${family}', var(--font)`;
          el.style.fontWeight = String(weight);
          return el;
        }),
      ),
      h('h3', {}, 'Фон'),
    ];
  }

  private range(label: string, key: keyof typeof LIMITS, unit: string): HTMLElement {
    const [min, max] = LIMITS[key];
    return slider(
      { label, value: this.now[key], min, max, unit },
      (v) => {
        this.now[key] = v;
        this.preview(this.now);
      },
      (v) => void call('background', { [key]: v }),
    );
  }

  private render(): void {
    const b = this.now;
    const focus = document.activeElement?.closest('#customize-panel') ? document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent : null;
    const photo = b.photo ? { backgroundImage: `url("${pictureUrl({ ...b, kind: 'photo' })}")` } : {};
    const standard = JSON.stringify({ ...b, photo: '', preset: '' }) === JSON.stringify({ ...SKY, photo: '', preset: '' });
    const { scrollTop } = this.panel;
    this.panel.replaceChildren(
      h(
        'div',
        { class: 'panel-head' },
        h('h2', {}, 'Главная страница'),
        h('button', { class: 'round', type: 'button', 'aria-label': 'Закрыть', title: 'Закрыть', onclick: () => this.close() }, icon('close')),
      ),
      ...this.titlePart(),
      h(
        'div',
        { class: 'tiles', role: 'radiogroup', 'aria-label': 'Фон' },
        this.tile(b.kind === 'sky', 'Звёздное небо', () => this.set({ kind: 'sky' }), {}, 'sky'),
        this.tile(b.kind === 'theme', 'Цвет темы', () => this.set({ kind: 'theme' }), {}, 'plain'),
        ...Object.entries(PRESETS).map(([id, name]) =>
          this.tile(b.kind === 'preset' && b.preset === id, name, () => this.set({ kind: 'preset', preset: id }), {
            backgroundImage: `url("/shared/backgrounds/${id}.svg")`,
          }),
        ),
        this.tile(b.kind === 'photo', 'Своё фото', () => (b.photo ? this.set({ kind: 'photo' }) : this.file.click()), photo, b.photo ? '' : 'empty'),
      ),
      h(
        'div',
        { class: 'panel-row' },
        h('button', { class: 'btn', type: 'button', disabled: this.busy, onclick: () => this.file.click() }, this.busy ? 'Сохраняю…' : b.photo ? 'Другое фото' : 'Выбрать фото'),
        b.photo ? h('button', { class: 'btn quiet', type: 'button', onclick: () => void call('backgroundForget') }, 'Удалить фото') : null,
      ),
      ...(this.problem ? [h('p', { class: 'problem', role: 'alert' }, this.problem)] : []),
      ...(hasPicture(b)
        ? [
            this.range('Затемнение', 'dim', '%'),
            this.range('Размытие', 'blur', ''),
            ...(b.kind === 'photo'
              ? [this.range('Масштаб', 'zoom', '%'), this.range('Положение по горизонтали', 'x', '%'), this.range('Положение по вертикали', 'y', '%')]
              : []),
            h('div', { class: 'panel-row spread' }, h('span', {}, 'Звёзды поверх картинки'), toggle(b.stars, 'Звёзды поверх картинки', (on) => this.set({ stars: on }))),
          ]
        : []),
      h(
        'button',
        { class: 'btn', type: 'button', disabled: standard, onclick: () => this.set({ ...SKY, photo: b.photo, preset: b.preset }) },
        'Вернуть стандартный фон',
      ),
    );
    this.panel.scrollTop = scrollTop;
    if (focus) [...this.panel.querySelectorAll<HTMLElement>('button,input')].find((el) => (el.getAttribute('aria-label') ?? el.textContent) === focus)?.focus({ preventScroll: true });
  }
}
