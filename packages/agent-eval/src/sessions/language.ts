/**
 * Tiny language guesser for the "answered in another language than the user wrote" rule (S25b). Only Polish and English —
 * the languages this tool is used in — decided by diacritics and function words; anything unclear returns `undefined`, because
 * a wrong guess would accuse a correct answer.
 */

export type Lang = 'pl' | 'en';

const PL_WORDS = new Set(['się', 'nie', 'jest', 'to', 'że', 'jak', 'dla', 'na', 'do', 'który', 'która', 'które', 'oraz', 'czy', 'ale', 'tylko', 'przez', 'oraz', 'jeśli', 'żeby', 'mam', 'masz', 'możesz', 'proszę', 'wszystko', 'sesji', 'agenta', 'plik', 'pliku', 'zrobić', 'zrobione', 'gotowe', 'błąd', 'teraz', 'dziękuję', 'cześć', 'jeszcze', 'bardzo', 'też', 'już', 'po', 'od', 'ten', 'ta', 'te', 'w', 'z', 'i']);
const EN_WORDS = new Set(['the', 'and', 'is', 'of', 'to', 'in', 'for', 'with', 'that', 'this', 'you', 'are', 'was', 'have', 'has', 'it', 'on', 'not', 'be', 'can', 'will', 'from', 'your', 'as', 'at', 'by', 'an', 'or', 'if', 'all', 'done', 'file', 'error', 'now', 'here', 'there', 'what', 'which', 'would', 'should']);
// short words shared with other languages count for little: only the longer, distinctive ones carry weight
const WEAK = new Set(['to', 'w', 'z', 'i', 'na', 'do', 'po', 'od', 'in', 'on', 'it', 'is', 'as', 'at', 'by', 'an', 'or', 'if', 'be']);

/** Prose only: code fences, inline code, URLs, paths and JSON-looking lines say nothing about the language. */
function proseOf(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/(?:[A-Za-z]:)?[\\/][\w.\\/-]+/g, ' ')
    .split('\n')
    .filter((l) => !/^\s*[{["\]}]/.test(l) && !/^\s*[|#>-]\s*[|-]/.test(l))
    .join('\n');
}

/** `'pl'` / `'en'` when the text clearly is that language, else `undefined` (too short, mixed, or neither). */
export function detectLanguage(raw: string): Lang | undefined {
  const text = proseOf(raw);
  const words = text.toLowerCase().match(/[\p{L}]+/gu) ?? [];
  if (words.length < 6) return undefined;
  const diacritics = (text.match(/[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/g) ?? []).length;
  let pl = diacritics * 2;
  let en = 0;
  for (const w of words) {
    const weight = WEAK.has(w) ? 0.25 : 1;
    if (PL_WORDS.has(w)) pl += weight;
    if (EN_WORDS.has(w)) en += weight;
  }
  const total = pl + en;
  if (total < 3) return undefined;
  if (pl >= en * 2 && pl >= 3) return 'pl';
  if (en >= pl * 2 && en >= 3 && diacritics === 0) return 'en';
  return undefined;
}
