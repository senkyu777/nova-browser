import type { Session } from 'electron';
import { AI_PROVIDERS, type AiMessage, type AiProvider, type AiView } from '../shared/types';
import type { SecretStore } from './secrets';
import type { SettingsStore } from './settings';

const TIMEOUT_MS = 40_000;

interface Request {
  url: string;
  headers: Record<string, string>;
  body?: object;
}
interface Provider {
  name: string;
  /** Модели по порядку: следующая нужна, если предыдущую убрали. */
  models: string[];
  /** Запрос, который проверяет ключ и ничего не тратит. */
  check(key: string): Request;
  ask(key: string, model: string, system: string, messages: AiMessage[]): Request;
  read(answer: Answer): string;
}
interface Answer {
  candidates?: { content?: { parts?: { text?: string }[] } }[];
  promptFeedback?: { blockReason?: string };
  choices?: { message?: { content?: string | null } }[];
  error?: { message?: string; code?: number | string };
}

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/models';
const ROUTER = 'https://openrouter.ai/api/v1';

/** Только бесплатное: у Gemini модели с бесплатным тарифом, у OpenRouter маршрут, где платных моделей нет. */
const PROVIDERS: Record<AiProvider, Provider> = {
  gemini: {
    name: 'Gemini',
    models: ['gemini-3.5-flash-lite', 'gemini-flash-latest'],
    check: (key) => ({ url: `${GEMINI}?pageSize=1`, headers: { 'x-goog-api-key': key } }),
    ask: (key, model, system, messages) => ({
      url: `${GEMINI}/${model}:generateContent`,
      headers: { 'x-goog-api-key': key },
      body: {
        systemInstruction: { parts: [{ text: system }] },
        contents: messages.map((m) => ({ role: m.role, parts: [{ text: m.text }] })),
        generationConfig: { responseMimeType: 'application/json' },
      },
    }),
    read: (a) => (a.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join(''),
  },
  openrouter: {
    name: 'OpenRouter',
    models: ['openrouter/free'],
    check: (key) => ({ url: `${ROUTER}/key`, headers: { authorization: `Bearer ${key}` } }),
    ask: (key, model, system, messages) => ({
      url: `${ROUTER}/chat/completions`,
      headers: { authorization: `Bearer ${key}` },
      body: {
        model,
        messages: [{ role: 'system', content: system }, ...messages.map((m) => ({ role: m.role === 'model' ? 'assistant' : 'user', content: m.text }))],
        response_format: { type: 'json_object' },
      },
    }),
    read: (a) => a.choices?.[0]?.message?.content ?? '',
  },
};

class MissingModel extends Error {}

/** Связь с бесплатными ИИ. Запросы уходят, только когда человек сам о чём-то попросил. */
export class Ai {
  constructor(
    private readonly service: Session,
    private readonly secrets: SecretStore,
    private readonly settings: SettingsStore,
  ) {}

  private get id(): AiProvider {
    return this.settings.data.aiProvider;
  }

  view(): AiView {
    return { provider: this.id, keys: Object.fromEntries(AI_PROVIDERS.map((p) => [p, this.secrets.has(p)])) as AiView['keys'] };
  }

  get ready(): boolean {
    return this.secrets.has(this.id);
  }

  /** Проверяет ключ и сохраняет его. Возвращает текст ошибки или null. */
  async setKey(id: AiProvider, key: string): Promise<string | null> {
    const next = key.trim();
    try {
      if (next) await this.send(PROVIDERS[id], PROVIDERS[id].check(next));
      await this.secrets.set(id, next);
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  }

  /** Ответ модели. Он недоверенный: из него берут только один объект JSON и проверяют каждое поле. */
  async ask(system: string, messages: AiMessage[]): Promise<Record<string, unknown>> {
    const provider = PROVIDERS[this.id];
    const key = await this.secrets.get(this.id);
    if (!key) throw new Error('Сначала введите ключ в настройках помощника');
    for (const model of provider.models) {
      let answer: Answer;
      try {
        answer = await this.send(provider, provider.ask(key, model, system, messages));
      } catch (e) {
        if (e instanceof MissingModel) continue;
        throw e;
      }
      if (answer.promptFeedback?.blockReason) throw new Error(`${provider.name} отклонил эту просьбу. Скажите иначе`);
      const text = provider.read(answer);
      try {
        const raw: unknown = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
        if (typeof raw === 'object' && raw !== null) return raw as Record<string, unknown>;
      } catch {
        /* сообщение ниже */
      }
      throw new Error(`${provider.name} ответил непонятно. Попробуйте ещё раз`);
    }
    throw new Error(`${provider.name} больше не предлагает эту модель, нужно обновить Nova`);
  }

  private async send({ name }: Provider, { url, headers, body }: Request): Promise<Answer> {
    let res: Response;
    try {
      res = await this.service.fetch(url, {
        method: body ? 'POST' : 'GET',
        headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        credentials: 'omit',
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new Error(`Нет связи с ${name}`);
    }
    const answer = (await res.json().catch(() => ({}))) as Answer;
    // OpenRouter сообщает о сбое модели и внутри ответа 200.
    const status = res.ok ? Number(answer.error?.code ?? 200) : res.status;
    if (status === 200) return answer;
    const message = answer.error?.message ?? '';
    if (/location is not supported/i.test(message)) throw new Error(`${name} недоступен в вашей стране. Выберите другого помощника в настройках`);
    if (/api key/i.test(message) || status === 401 || status === 403) throw new Error(`${name} не принял ключ. Проверьте, что он скопирован целиком`);
    if (status === 404) throw new MissingModel(`${name} не нашёл нужную модель`);
    if (status === 429) throw new Error(`Бесплатный лимит ${name} исчерпан. Попробуйте через минуту или завтра`);
    if (status >= 500) throw new Error(`${name} сейчас перегружен. Попробуйте ещё раз чуть позже`);
    throw new Error(`${name} ответил ошибкой ${status}`);
  }
}
