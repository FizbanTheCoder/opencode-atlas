// Text helpers for judging what an agent said: normalisation (Polish aware), word error rate, language guess, and a detector for
// "the agent read machine output aloud".

/** Lower-case, strip punctuation; keeps letters of any language. Diacritics are folded when `fold` (so "żółć" matches "zolc"). */
export function normalize(text: unknown, { fold = true }: { fold?: boolean } = {}): string {
  let t = String(text ?? '').toLowerCase().replace(/ł/g, 'l');
  if (fold) t = t.normalize('NFD').replace(/[̀-ͯ]/g, '');
  return t.replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

export const words = (text: unknown, opts?: { fold?: boolean }): string[] => normalize(text, opts).split(' ').filter(Boolean);

// Speech recognisers write numbers as digits ("17 plus 25") while a spec says them in words ("siedemnaście plus dwadzieścia pięć"):
// comparing text must not call that a mistake. Words 0..999 in Polish and English become digits, "90-37" becomes "90 minus 37".
const UNITS: Record<string, number> = { zero: 0, jeden: 1, jedna: 1, jedno: 1, dwa: 2, dwie: 2, trzy: 3, cztery: 4, piec: 5, szesc: 6, siedem: 7, osiem: 8, dziewiec: 9, dziesiec: 10, jedenascie: 11, dwanascie: 12, trzynascie: 13, czternascie: 14, pietnascie: 15, szesnascie: 16, siedemnascie: 17, osiemnascie: 18, dziewietnascie: 19, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS: Record<string, number> = { dwadziescia: 20, trzydziesci: 30, czterdziesci: 40, piecdziesiat: 50, szescdziesiat: 60, siedemdziesiat: 70, osiemdziesiat: 80, dziewiecdziesiat: 90, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const HUNDREDS: Record<string, number> = { sto: 100, dwiescie: 200, trzysta: 300, czterysta: 400, piecset: 500, szescset: 600, siedemset: 700, osiemset: 800, dziewiecset: 900 };

/** Replaces runs of number words in (already normalised, diacritic-folded) text with digits. */
export function numbersToDigits(folded: string): string {
  const out: string[] = [];
  let cur: number | null = null;
  const flush = (): void => {
    if (cur !== null) out.push(String(cur));
    cur = null;
  };
  for (const w of folded.split(' ').filter(Boolean)) {
    if (w in HUNDREDS) cur = (cur ?? 0) + (HUNDREDS[w] ?? 0);
    else if (w === 'hundred') cur = (cur ?? 1) * 100;
    else if (w in TENS) cur = (cur ?? 0) + (TENS[w] ?? 0);
    else if (w in UNITS) cur = (cur ?? 0) + (UNITS[w] ?? 0);
    else {
      flush();
      out.push(w);
    }
  }
  flush();
  return out.join(' ');
}

/** The form two texts are compared in: normalised, symbols between numbers spelled out, number words as digits. */
export function comparable(text: unknown): string {
  const t = String(text ?? '').replace(/(\d)\s*\+\s*(\d)/g, '$1 plus $2').replace(/(\d)\s*[-–−]\s*(\d)/g, '$1 minus $2');
  return numbersToDigits(normalize(t));
}

function distance(a: string[], b: string[]): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0] ?? 0;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j] ?? 0;
      prev[j] = Math.min((prev[j] ?? 0) + 1, (prev[j - 1] ?? 0) + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length] ?? 0;
}

/** Word error rate of `hyp` against `ref` (0 = identical). Empty reference: 0 when hyp is empty too, else 1. */
export function wer(ref: string, hyp: string): number {
  const r = comparable(ref).split(' ').filter(Boolean);
  const h = comparable(hyp).split(' ').filter(Boolean);
  if (r.length === 0) return h.length === 0 ? 0 : 1;
  return Math.round((distance(r, h) / r.length) * 1000) / 1000;
}

const PL_WORDS = new Set(['się', 'nie', 'jest', 'to', 'że', 'jak', 'dla', 'na', 'do', 'który', 'która', 'które', 'oraz', 'czy', 'ale', 'tylko', 'przez', 'jeśli', 'mam', 'możesz', 'proszę', 'dzień', 'dobry', 'szukam', 'promocji', 'promocja', 'cena', 'zł', 'teraz', 'dziękuję', 'cześć', 'też', 'już', 'oferta', 'mamy', 'znalazłem', 'niestety', 'brak']);
const EN_WORDS = new Set(['the', 'and', 'is', 'of', 'to', 'in', 'for', 'with', 'that', 'this', 'you', 'are', 'was', 'have', 'has', 'it', 'on', 'not', 'be', 'can', 'will', 'from', 'your', 'as', 'at', 'by', 'an', 'or', 'if', 'all', 'now', 'here', 'there', 'what', 'which', 'would', 'should', 'hello', 'looking', 'discount', 'discounts', 'price', 'found', 'sorry', 'offer']);

export type Lang = 'pl' | 'en';

/** `'pl'`, `'en'` or `undefined` when the text is too short / mixed. Diacritics + function words. */
export function detectLanguage(text: unknown): Lang | undefined {
  const ws = String(text ?? '').toLowerCase().match(/\p{L}+/gu) ?? [];
  if (ws.length < 3) return undefined;
  const diacritics = (String(text).match(/[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/g) ?? []).length;
  let pl = diacritics * 2;
  let en = 0;
  for (const w of ws) {
    if (PL_WORDS.has(w)) pl++;
    if (EN_WORDS.has(w)) en++;
  }
  if (pl >= 2 && pl >= en * 2) return 'pl';
  if (en >= 2 && en >= pl * 2 && diacritics === 0) return 'en';
  return undefined;
}

const MACHINE: Array<[RegExp, string]> = [
  [/[{[]\s*"[^"]+"\s*:/, 'a literal JSON document'],
  [/\b(curly|square)\s+(brace|bracket)s?\b|\bklamr\w+/i, 'brackets spoken aloud'],
  [/\bjson\b|\bnull\b|\bundefined\b|\bboolean\b/i, 'a data type spoken aloud'],
  [/\bhttps?\b|\bwww\b|\bdot\s+com\b|\bkropka\s+pl\b|\bslash\b|\bukośnik\b/i, 'a URL spoken aloud'],
  [/\b\w+\s+(underscore|podkreślnik)\s+\w+/i, 'an identifier spoken aloud'],
  [/\bcolon\b|\bdwukropek\b/i, 'punctuation spoken aloud'],
];

/** Did the agent read raw data / markup / URLs aloud? Works on the *transcript of the audio*. */
export function machineSpeech(transcript: string): string[] {
  return MACHINE.filter(([re]) => re.test(transcript)).map(([, why]) => why);
}
