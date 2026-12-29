import type { AssistantReply } from '../../shared/types';
import { $, h, icon } from '../shared/dom';
import { call, command } from './api';
import type { Popovers } from './popovers';

const EXAMPLES = ['Выключи звук на этой вкладке', 'Закрой вкладки с YouTube', 'Сделай тему темнее', 'Сделай звук вдвое тише'];

/** Помощник: просьба словами, ответ и вопрос перед тем, что нельзя сделать молча. */
export class AssistantPop {
  private readonly input = h('input', { type: 'text', spellcheck: 'false', autocomplete: 'off', maxlength: 500, placeholder: 'Что сделать?', 'aria-label': 'Просьба к помощнику' });
  private readonly log = h('div', { class: 'log', role: 'log', 'aria-live': 'polite' });
  private busy = false;

  constructor(private readonly pops: Popovers) {
    const form = h(
      'form',
      {
        class: 'line',
        onsubmit: (e: Event) => {
          e.preventDefault();
          void this.send(this.input.value);
        },
      },
      icon('spark'),
      this.input,
      h('button', { class: 'ib', title: 'Выполнить (Enter)', 'aria-label': 'Выполнить' }, icon('forward')),
    );
    $('#ai-pop').append(form, this.log);
    this.examples();
  }

  open(text = ''): void {
    if (this.pops.current === 'ai-pop' && !text) return this.pops.close();
    this.pops.open('ai-pop');
    this.input.focus();
    if (text) void this.send(text);
  }

  private examples(): void {
    this.log.replaceChildren(
      h('div', { class: 'chips' }, ...EXAMPLES.map((e) => h('button', { class: 'btn', onclick: () => void this.send(e) }, e))),
    );
  }

  private async send(value: string): Promise<void> {
    const text = value.trim();
    if (!text || this.busy) return;
    this.busy = true;
    this.input.value = '';
    const answer = h('div', { class: 'answer wait' }, 'Думаю…');
    this.log.replaceChildren(h('div', { class: 'said' }, text), answer);
    let reply: AssistantReply;
    try {
      reply = await call<AssistantReply>('assistant', text);
    } catch {
      reply = { text: 'Не получилось. Попробуйте ещё раз.', bad: true };
    }
    this.busy = false;
    this.show(reply);
    // Окно помощника могли закрыть, а вопрос всё равно нужно увидеть.
    if (this.pops.current !== 'ai-pop' && (reply.ask || reply.bad)) this.pops.open('ai-pop');
  }

  private show(r: AssistantReply): void {
    const then = (run: () => Promise<AssistantReply>) => () => void run().then((next) => this.show(next));
    const said = this.log.querySelector('.said');
    const buttons = r.ask
      ? [
          h('button', { class: 'btn primary', onclick: then(() => call('assistantAnswer', r.ask!.id, true)) }, r.ask.yes),
          h('button', { class: 'btn', onclick: then(() => call('assistantAnswer', r.ask!.id, false)) }, 'Не надо'),
        ]
      : r.needKey
        ? [
            h('button', {
              class: 'btn primary',
              onclick: () => {
                this.pops.close();
                command('assistant-settings');
              },
            }, 'Открыть настройки помощника'),
          ]
        : r.undo
          ? [h('button', { class: 'btn', onclick: then(() => call('assistantUndo')) }, 'Вернуть прежнюю тему')]
          : [];
    this.log.replaceChildren(
      ...(said ? [said] : []),
      ...(r.text ? [h('div', { class: r.bad ? 'answer bad' : 'answer' }, r.text)] : []),
      ...(r.ask
        ? [
            h(
              'div',
              { class: 'confirm', role: 'alert' },
              h('b', {}, r.ask.title),
              r.ask.list.length ? h('ul', {}, ...r.ask.list.map((t) => h('li', {}, t))) : null,
              r.ask.note ? h('div', {}, r.ask.note) : null,
              h('div', { class: 'actions' }, ...buttons),
            ),
          ]
        : buttons.length
          ? [h('div', { class: 'actions' }, ...buttons)]
          : []),
    );
    this.input.focus();
  }
}
