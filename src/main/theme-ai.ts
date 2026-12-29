import type { AiMessage, AiTheme } from '../shared/types';
import { PALETTE_KEYS, cleanPalette, isPalette } from '../shared/theme';
import type { Ai } from './ai';

const SYSTEM = `You design colour themes for a desktop web browser. The user describes a mood, object or place, or asks to change your previous palette.
Answer with one JSON object and nothing else:
{"name": string, "reply": string, "palette": {"bg": hex, "surface": hex, "text": hex, "accent": hex, "sky": hex, "star": hex}}
Every hex is "#rrggbb". Meaning of the colours:
bg: window background. surface: cards, menus and the address bar, close to bg in lightness. text: main text, contrast with bg and surface at least 7:1.
accent: buttons, links and glow, contrast with bg and surface at least 4.5:1. sky: soft light in the centre of the start page, between bg and accent, still dark on dark themes and light on light themes.
star: small stars on the start page, clearly visible on bg.
Choose a dark or a light theme by the description, dark if it is unclear. On follow-up requests change only what the user asks for and keep the rest.
name: 1-3 words. reply: one or two short sentences about the palette. Write name and reply in the language of the user.`;

/** Помощник тем. Ответ модели недоверенный: берём только нужные поля и проверяем каждый цвет. */
export async function suggestTheme(ai: Ai, messages: AiMessage[]): Promise<AiTheme | { error: string }> {
  try {
    const raw = await ai.ask(SYSTEM, messages);
    if (!isPalette(raw.palette)) return { error: `Помощник не прислал палитру из ${PALETTE_KEYS.length} цветов. Попробуйте ещё раз` };
    return {
      name: String(raw.name ?? '').trim().slice(0, 40) || 'Моя тема',
      reply: String(raw.reply ?? '').trim().slice(0, 400),
      palette: cleanPalette(raw.palette),
    };
  } catch (e) {
    return { error: (e as Error).message };
  }
}
