import { h } from './dom';
import { still } from './motion';

const CLOSE_MS = 150;

export interface ConfirmOptions {
  title: string;
  text?: string;
  list?: string[];
  /** Безопасный вариант, выбран по умолчанию. */
  keep: string;
  go: string;
}

export function confirmDialog(o: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const keep = h('button', { class: 'btn primary', autofocus: true }, o.keep);
    const go = h('button', { class: 'btn' }, o.go);
    const dialog = h(
      'dialog',
      { 'aria-label': o.title },
      h('h2', {}, o.title),
      o.text ? h('p', {}, o.text) : null,
      o.list ? h('ul', {}, ...o.list.map((x) => h('li', {}, x))) : null,
      h('div', { class: 'actions' }, go, keep),
    );
    let answer = false;
    const shut = (): void => {
      if (dialog.classList.contains('closing')) return;
      dialog.classList.add('closing');
      setTimeout(() => dialog.close(), still() ? 0 : CLOSE_MS);
    };
    keep.addEventListener('click', shut);
    go.addEventListener('click', () => {
      // Второе нажатие, пока окно тает, ответ уже не меняет.
      answer ||= !dialog.classList.contains('closing');
      shut();
    });
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      shut();
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(answer);
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}
