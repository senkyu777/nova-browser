import { ipcRenderer } from 'electron';

interface Login {
  username: string;
  password: string;
}

const ask = (method: string, ...args: unknown[]): Promise<Login | null> => ipcRenderer.invoke('nova:form', method, ...args);

const usable = (i: HTMLInputElement): boolean =>
  !i.disabled && !i.readOnly && i.checkVisibility({ opacityProperty: true, visibilityProperty: true });
const inputs = (root: ParentNode): HTMLInputElement[] => [...root.querySelectorAll('input')].filter(usable);
const isPassword = (i: HTMLInputElement): boolean => i.type === 'password';
const isNew = (i: HTMLInputElement): boolean => /new-password|one-time-code/.test(i.autocomplete);
const isName = (i: HTMLInputElement): boolean => /^(text|email|tel)$/.test(i.type);
const saysName = (i: HTMLInputElement): boolean => isName(i) && /\busername\b/.test(i.autocomplete);

/** Поле логина: помеченное сайтом или ближайшее перед паролем. */
function nameField(all: HTMLInputElement[], password: HTMLInputElement | undefined): HTMLInputElement | undefined {
  const marked = all.find(saysName);
  if (marked || !password) return marked;
  return all.slice(0, all.indexOf(password)).findLast(isName);
}

const rootOf = (i: HTMLInputElement): ParentNode => i.form ?? (i.getRootNode() as Document | ShadowRoot);

function put(input: HTMLInputElement | undefined, value: string): void {
  if (!input || input.value === value) return;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Формы входа: подстановка сохранённого и сообщение о введённом пароле. */
export function watchForms(): void {
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  if (location.protocol !== 'https:' && !(local && location.protocol === 'http:')) return;
  try {
    if (window.top?.location.origin !== location.origin) return;
  } catch {
    return;
  }

  const filled = new WeakSet<HTMLInputElement>();
  /** Последнее поле, где вводили пароль: сайт мог переключить его на «показать». */
  let typed: HTMLInputElement | null = null;

  const target = (e: Event): HTMLInputElement | null => {
    const el = e.composedPath()[0];
    return el instanceof HTMLInputElement ? el : null;
  };

  // ---------- Подстановка ----------

  const offer = async (e: Event): Promise<void> => {
    const input = target(e);
    if (!e.isTrusted || !input || filled.has(input) || !usable(input)) return;
    const all = inputs(rootOf(input));
    const password = isPassword(input) ? input : all.find(isPassword);
    const name = nameField(all, password);
    if (input !== password && input !== name) return;
    if (all.some((i) => isPassword(i) && isNew(i)) || password?.value) return;
    const login = await ask('fill', name?.value.trim() ?? '');
    if (!login || password?.value) return;
    for (const i of [password, name]) if (i) filled.add(i);
    put(name, login.username);
    put(password, login.password);
  };
  addEventListener('focusin', (e) => void offer(e), true);
  addEventListener('click', (e) => void offer(e), true);

  ipcRenderer.on('nova:fill', (_e, login: Login) => {
    const all = inputs(document);
    const password = all.find((i) => isPassword(i) && !isNew(i)) ?? all.find(isPassword);
    put(nameField(all, password), login.username);
    put(password, login.password);
  });

  // ---------- Новый пароль ----------

  let polling = 0;
  const report = (): boolean => {
    const has = inputs(document).some(isPassword) || Boolean(typed?.isConnected && usable(typed));
    if (!has) void ask('state', false);
    return has;
  };
  const watchResult = (): void => {
    clearInterval(polling);
    let left = 16;
    polling = window.setInterval(() => {
      if (!report() || --left <= 0) clearInterval(polling);
    }, 500);
  };

  const capture = (from: ParentNode): void => {
    const all = inputs(from);
    const passwords = all.filter((i) => (isPassword(i) || i === typed) && i.value);
    const name = nameField(all, passwords[0])?.value.trim() ?? '';
    if (!passwords.length) {
      if (name) void ask('name', name);
      return;
    }
    // Старый, новый и повтор: нужен тот, что введён дважды.
    const values = passwords.map((i) => i.value);
    const password =
      values.find((v, i) => values.indexOf(v) !== i) ?? passwords.find(isNew)?.value ?? values[0]!;
    void ask('login', name, password);
    watchResult();
  };

  addEventListener(
    'input',
    (e) => {
      const input = target(e);
      if (input && isPassword(input)) typed = input;
    },
    true,
  );
  addEventListener('submit', (e) => e.target instanceof HTMLFormElement && capture(e.target), true);
  addEventListener(
    'keydown',
    (e) => {
      const input = target(e);
      if (e.isTrusted && e.key === 'Enter' && input) capture(rootOf(input));
    },
    true,
  );
  addEventListener(
    'click',
    (e) => {
      if (!e.isTrusted) return;
      const button = e.composedPath().find((n) => n instanceof Element && n.matches('button, [role=button], input[type=submit]'));
      if (button instanceof Element) capture(button.closest('form') ?? (button.getRootNode() as Document | ShadowRoot));
    },
    true,
  );

  if (window.top !== window) return;
  const start = (): void => void setTimeout(report, 700);
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', start);
  else start();
}
