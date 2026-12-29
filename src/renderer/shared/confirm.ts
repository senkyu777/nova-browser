import { h } from './dom';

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
    keep.addEventListener('click', () => dialog.close());
    go.addEventListener('click', () => {
      answer = true;
      dialog.close();
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(answer);
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}
