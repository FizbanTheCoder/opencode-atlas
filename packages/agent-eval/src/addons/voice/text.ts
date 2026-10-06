// Text helpers for judging what an agent said: normalisation (Polish aware), word error rate, language guess, and a detector for
// "the agent read machine output aloud".

/** Lower-case, strip punctuation; keeps letters of any language. Diacritics are folded when `fold` (so "żółć" matches "zolc"). */
export function normalize(text: unknown, { fold = true }: { fold?: boolean } = {}): string {
  let t = String(text ?? '').toLowerCase().replace(/ł/g, 'l');
  if (fold) t = t.normalize('NFD').replace(/[̀-ͯ]/g, '');
  return t.replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

export const words = (text: unknown, opts?: { fold?: boolean }): string[] => normalize(text, opts).split(' ').filter(Boolean);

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
  const r = words(ref);
  const h = words(hyp);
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
