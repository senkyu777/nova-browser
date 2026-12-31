/** Языки, с которых и на которые переводит Nova. Названия стоят в «с … языка». */
export const LANGUAGES: Record<string, string> = {
  en: 'Английский', ru: 'Русский', uk: 'Украинский', be: 'Белорусский', de: 'Немецкий', fr: 'Французский', es: 'Испанский', it: 'Итальянский',
  pt: 'Португальский', pl: 'Польский', nl: 'Нидерландский', cs: 'Чешский', sk: 'Словацкий', sv: 'Шведский', da: 'Датский', fi: 'Финский', no: 'Норвежский',
  tr: 'Турецкий', bg: 'Болгарский', sr: 'Сербский', ro: 'Румынский', hu: 'Венгерский', el: 'Греческий', et: 'Эстонский', lv: 'Латышский', lt: 'Литовский',
  ja: 'Японский', zh: 'Китайский', ko: 'Корейский', ar: 'Арабский', he: 'Иврит', fa: 'Персидский', hi: 'Хинди', id: 'Индонезийский', vi: 'Вьетнамский', th: 'Тайский',
};

/** Самые частые короткие слова. Короче, чем настоящий определитель, а страницу узнаёт. */
const WORDS: Record<string, string> = {
  en: 'the and of to in is that for with you are this from have',
  de: 'der die und das ist nicht mit ein eine für von den auf auch',
  fr: 'le les des et est une dans pour que qui vous sur pas avec',
  es: 'el los las que una por para con del es más como está pero',
  it: 'il che di per una con sono della non più gli come anche nel',
  pt: 'que não uma para com os mais como dos você em são também pelo',
  pl: 'nie jest się na do że to jak dla przez oraz ale lub tylko',
  nl: 'het een van en dat niet zijn voor met op aan ook maar bij',
  cs: 'je se na že to jako pro ale jsou nebo tak který bylo také',
  sv: 'och att det som en på är av för med den till inte har',
  tr: 've bir bu için ile da çok daha olarak gibi olan ne kadar sonra',
};

/** Письменность языка. Пусто: латиница. */
export const scriptOf = (lang: string): string =>
  ({ ru: 'Cyrillic', uk: 'Cyrillic', be: 'Cyrillic', bg: 'Cyrillic', sr: 'Cyrillic', el: 'Greek', he: 'Hebrew', ar: 'Arabic', fa: 'Arabic', hi: 'Devanagari', th: 'Thai', ko: 'Hangul', zh: 'Han', ja: 'Han' })[lang] ?? '';

const share = (text: string, set: RegExp): number => (text.match(set)?.length ?? 0) / Math.max(1, text.match(/\p{L}/gu)?.length ?? 0);

/** Язык страницы по её подписи и по самому тексту. Тексту верим больше: подпись часто забывают поменять. */
export function languageOf(told: string, text: string): string {
  const code = told.toLowerCase().split(/[-_]/)[0]!.replace(/^(nb|nn)$/, 'no').replace(/^iw$/, 'he');
  if (share(text, /\p{Script=Cyrillic}/gu) > 0.4) {
    if (/[їєґ]/i.test(text)) return 'uk';
    if (/ў/i.test(text)) return 'be';
    if (/[ђћџљњј]/i.test(text)) return 'sr';
    return ['bg', 'uk', 'be', 'sr'].includes(code) ? code : 'ru';
  }
  if (share(text, /[\u3040-\u30ff]/gu) > 0.08) return 'ja';
  for (const [lang, set] of [['zh', /\p{Script=Han}/gu], ['ko', /\p{Script=Hangul}/gu], ['el', /\p{Script=Greek}/gu], ['he', /\p{Script=Hebrew}/gu], ['th', /\p{Script=Thai}/gu], ['hi', /\p{Script=Devanagari}/gu]] as const) if (share(text, set) > 0.3) return lang;
  if (share(text, /\p{Script=Arabic}/gu) > 0.3) return code === 'fa' ? 'fa' : 'ar';
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  const known = Object.entries(WORDS)
    .map(([lang, list]) => {
      const set = new Set(list.split(' '));
      return { lang, hits: words.filter((w) => set.has(w)).length };
    })
    .sort((a, b) => b.hits - a.hits);
  const [first, second] = known;
  const sure = words.length > 30 && first!.hits / words.length > 0.08 && first!.hits > second!.hits * 1.4;
  if (sure) return first!.lang;
  // Подпись говорит о другой письменности, чем текст: значит, она неверна.
  if (['ru', 'uk', 'be', 'bg', 'sr', 'ja', 'zh', 'ko', 'el', 'he', 'th', 'hi', 'ar', 'fa'].includes(code)) return first!.hits > 3 ? first!.lang : '';
  return Object.hasOwn(LANGUAGES, code) ? code : first!.hits > 3 ? first!.lang : '';
}
