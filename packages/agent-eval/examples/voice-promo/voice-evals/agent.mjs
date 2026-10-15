// A stand-in for the voice agent of the "find promotions by voice" concept, so the voice add-on can be exercised before the real
// agent exists. It listens to the question (speech-to-text), looks promotions up in promotions.json and answers by voice.
// The real agent replaces it with an `http` / `command` adapter in the spec; nothing else in the spec changes.
//
// `config.fault` makes it misbehave on purpose (used by evaluator-selftest.voice.yaml to prove the evals can fail):
//   wrong-language | read-json | silent | slow | rambling | wrong-price | off-topic
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

const fold = (t) => String(t ?? '').toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

function search(promos, query, lang) {
  const tokens = fold(query).split(' ').filter((t) => t.length >= 3);
  return promos
    .map((p) => {
      const stems = (p.keywords[lang] ?? p.keywords.pl).map(fold);
      return { p, score: tokens.filter((t) => stems.some((s) => s.length >= 3 && (t.startsWith(s) || (s.startsWith(t) && t.length >= 4)))).length };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.p.discountPct - a.p.discountPct)
    .map((x) => x.p);
}

// "What promotions do you have now?" names no product: when every word of the question is a generic one, offer the best current deals.
const GENERIC_STEMS = ['powie', 'tell', 'jak', 'mac', 'aktual', 'promoc', 'promot', 'okaz', 'ofert', 'curr', 'what', 'which', 'deal', 'teraz', 'dzis', 'today', 'now', 'any', 'you', 'are', 'there', 'have', 'show', 'poka', 'list', 'pytan', 'prosz', 'czy', 'sa', 'jest', 'dzien', 'dobry', 'hello', 'witam', 'czesc'];
function isGenericPromoQuestion(query) {
  const tokens = fold(query).split(' ').filter((t) => t.length >= 3);
  return tokens.length > 0 && tokens.some((t) => t.startsWith('promoc') || t.startsWith('promot') || t.startsWith('deal') || t.startsWith('okaz') || t.startsWith('ofert')) && tokens.every((t) => GENERIC_STEMS.some((g) => t.startsWith(g)));
}

function reply(hits, lang, price = (p) => p.price) {
  if (lang === 'pl') {
    if (!hits.length) return 'Niestety nie znalazłem promocji dla tego zapytania. Spróbuj zapytać inaczej.';
    const [a, b] = hits;
    const one = `Znalazłem promocję: ${a.name.pl}, teraz ${price(a)} złotych zamiast ${a.oldPrice}, taniej o ${a.discountPct} procent.`;
    return b ? `${one} Mam też: ${b.name.pl}, ${b.price} złotych.` : one;
  }
  if (!hits.length) return 'Sorry, I could not find any promotions for that. Try asking in a different way.';
  const [a, b] = hits;
  const one = `I found a deal: ${a.name.en}, now ${price(a)} zloty instead of ${a.oldPrice}, that is ${a.discountPct} percent off.`;
  return b ? `${one} There is also ${b.name.en} for ${b.price} zloty.` : one;
}

export function createAgent({ provider, config }) {
  const promos = JSON.parse(readFileSync(resolve(HERE, config.promotions ?? 'promotions.json'), 'utf-8'));
  const fault = config.fault;
  return {
    name: fault ? `promo-stand-in(${fault})` : 'promo-stand-in',
    async ask({ audio, lang, caseId, outDir }) {
      const t0 = Date.now();
      const heard = await provider.stt({ audio, ...(lang ? { lang } : {}) });
      const tStt = Date.now();
      const spoken = heard.language === 'pl' || heard.language === 'en' ? heard.language : (lang ?? 'en');
      let hits = search(promos, heard.text, spoken);
      if (hits.length === 0 && isGenericPromoQuestion(heard.text)) hits = [...promos].sort((a, b) => b.discountPct - a.discountPct).slice(0, 2);
      const outLang = fault === 'wrong-language' ? (spoken === 'pl' ? 'en' : 'pl') : spoken;
      let text = reply(hits, outLang, fault === 'wrong-price' ? (p) => p.price * 10 : undefined);
      if (fault === 'read-json') text = JSON.stringify({ status: 'ok', results: hits.map((h) => ({ id: h.id, price: h.price })) });
      if (fault === 'rambling') text = `${text} ${text} ${text} ${text}`;
      if (fault === 'off-topic') text = outLang === 'pl' ? 'Dzisiaj jest ładna pogoda i warto wyjść na spacer do parku.' : 'The weather is lovely today and it is worth going for a walk in the park.';
      const out = resolve(outDir, `${caseId}.reply.wav`);
      await provider.tts({ text, lang: outLang, out });
      if (fault === 'silent') {
        const buf = readFileSync(out);
        const i = buf.indexOf('data');
        buf.fill(0, i + 8); // keep the header, blank the samples
        (await import('node:fs')).writeFileSync(out, buf);
      }
      // The latency a stand-in reports is the one it is told to have (a real agent's own call is what gets timed): the speech
      // models running on this machine must not make the 'too slow' check flaky. `totalMs` is the real wall-clock for reference.
      const simulated = fault === 'slow' ? (config.slowMs ?? 12000) : 300;
      return { replyAudio: out, replyText: text, heard: heard.text, timings: { totalMs: Date.now() - t0, firstByteMs: simulated, sttMs: tStt - t0 }, meta: { hits: hits.map((h) => h.id) } };
    },
    close() {},
  };
}
