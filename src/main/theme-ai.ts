import type { Session } from 'electron';
import type { AiMessage, AiTheme } from '../shared/types';
import { PALETTE_KEYS, cleanPalette, isPalette } from '../shared/theme';
import type { SecretStore } from './secrets';

const API = 'https://generativelanguage.googleapis.com/v1beta/models';
/** Модели с бесплатным тарифом. Вторая нужна, если Google уберёт первую. */
const MODELS = ['gemini-3.5-flash-lite', 'gemini-flash-latest'];
const TIMEOUT_MS = 40_000;
const SECRET = 'gemini';

const SYSTEM = `You design colour themes for a desktop web browser. The user describes a mood, object or place, or asks to change your previous palette.
Answer with one JSON object and nothing else:
{"name": string, "reply": string, "palette": {"bg": hex, "surface": hex, "text": hex, "accent": hex, "sky": hex, "star": hex}}
Every hex is "#rrggbb". Meaning of the colours:
bg: window background. surface: cards, menus and the address bar, close to bg in lightness. text: main text, contrast with bg and surface at least 7:1.
accent: buttons, links and glow, contrast with bg and surface at least 4.5:1. sky: soft light in the centre of the start page, between bg and accent, still dark on dark themes and light on light themes.
star: small stars on the start page, clearly visible on bg.
Choose a dark or a light theme by the description, dark if it is unclear. On follow-up requests change only what the user asks for and keep the rest.
name: 1-3 words. reply: one or two short sentences about the palette. Write name and reply in the language of the user.`;

interface ApiAnswer {
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  error?: { message?: string; status?: string };
}

/** Помощник тем на бесплатном тарифе Gemini API. Запросы уходят только по кнопке. */
export class ThemeAssistant {
  constructor(
    private readonly service: Session,
    private readonly secrets: SecretStore,
  ) {}

  get hasKey(): boolean {
    return this.secrets.has(SECRET);
  }

  /** Проверяет ключ запросом списка моделей и сохраняет его. Возвращает текст ошибки или null. */
  async setKey(key: string): Promise<string | null> {
    const next = key.trim();
    try {
      if (next) await this.request('?pageSize=1', next);
      await this.secrets.set(SECRET, next);
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  }

  async suggest(messages: AiMessage[]): Promise<AiTheme | { error: string }> {
    const key = await this.secrets.get(SECRET);
    if (!key) return { error: 'Сначала введите ключ Gemini API' };
    const body = {
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: messages.map((m) => ({ role: m.role, parts: [{ text: m.text }] })),
      generationConfig: { responseMimeType: 'application/json' },
    };
    try {
      return parseAnswer(await this.generate(key, body));
    } catch (e) {
      return { error: (e as Error).message };
    }
  }

  private async generate(key: string, body: object): Promise<ApiAnswer> {
    for (const model of MODELS) {
      try {
        return await this.request(`/${model}:generateContent`, key, body);
      } catch (e) {
        if (!(e instanceof MissingModel)) throw e;
      }
    }
    throw new Error('Google больше не предлагает эту модель, нужно обновить Nova');
  }

  private async request(path: string, key: string, body?: object): Promise<ApiAnswer> {
    let res: Response;
    try {
      res = await this.service.fetch(API + path, {
        method: body ? 'POST' : 'GET',
        headers: { 'x-goog-api-key': key, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        credentials: 'omit',
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new Error('Нет связи с Gemini API');
    }
    const answer = (await res.json().catch(() => ({}))) as ApiAnswer;
    if (res.ok) return answer;
    const message = answer.error?.message ?? '';
    if (/location is not supported/i.test(message)) throw new Error('Gemini API недоступен в вашей стране');
    if (/api key/i.test(message) || res.status === 401 || res.status === 403) {
      throw new Error('Google не принял ключ. Проверьте, что он скопирован целиком');
    }
    if (res.status === 404) throw new MissingModel();
    if (res.status === 429) throw new Error('Бесплатный лимит Gemini исчерпан. Попробуйте через минуту или завтра');
    if (res.status >= 500) throw new Error('Gemini сейчас перегружен. Попробуйте ещё раз чуть позже');
    throw new Error(`Gemini ответил ошибкой ${res.status}`);
  }
}

class MissingModel extends Error {}

/** Ответ модели недоверенный: берём только нужные поля и проверяем каждый цвет. */
function parseAnswer(answer: ApiAnswer): AiTheme {
  if (answer.promptFeedback?.blockReason) throw new Error('Gemini отклонил это описание. Опишите тему иначе');
  const text = (answer.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
  try {
    const raw = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as Record<string, unknown>;
    if (isPalette(raw.palette)) {
      return {
        name: String(raw.name ?? '').trim().slice(0, 40) || 'Моя тема',
        reply: String(raw.reply ?? '').trim().slice(0, 400),
        palette: cleanPalette(raw.palette),
      };
    }
  } catch {
    /* сообщение ниже */
  }
  throw new Error(`Gemini не прислал палитру из ${PALETTE_KEYS.length} цветов. Попробуйте ещё раз`);
}
