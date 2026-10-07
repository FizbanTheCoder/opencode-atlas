// Voice wrapper for the orchestrator example: the customer ASKS a calculation BY VOICE, the answer is SPOKEN back.
//
//   question.wav ─► speech-to-text ─► [ orchestrator ─► calc-helper ] ─► reply text ─► text-to-speech ─► reply.wav
//
// Two modes (`config.mode`):
//   opencode  the REAL orchestrator agent of this project, run through `opencode run` exactly as the normal evals run it
//             (uses your OpenCode model: tokens, ~30-90 s per question). This is the pretest of "voice in front of the real agent".
//   stub      a deterministic calculator that understands the spoken arithmetic itself — no model, no tokens, instant: for trying the
//             voice pipeline and the Voice page before spending anything.
// The orchestrator ends its answer with the word DONE (a marker for the text evals); a person must not hear it, so the wrapper strips it
// (`stripDone: true`, default) — the spec checks that "done" is not spoken.
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT = resolve(HERE, '..');

const fold = (t) => String(t ?? '').toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}\s+*/-]/gu, ' ').replace(/\s+/g, ' ').trim();

// ---- spoken arithmetic (Polish + English), numbers 0..999 ----
const UNITS = { zero: 0, jeden: 1, jedna: 1, jedno: 1, dwa: 2, dwie: 2, trzy: 3, cztery: 4, piec: 5, szesc: 6, siedem: 7, osiem: 8, dziewiec: 9, dziesiec: 10, jedenascie: 11, dwanascie: 12, trzynascie: 13, czternascie: 14, pietnascie: 15, szesnascie: 16, siedemnascie: 17, osiemnascie: 18, dziewietnascie: 19,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { dwadziescia: 20, trzydziesci: 30, czterdziesci: 40, piecdziesiat: 50, szescdziesiat: 60, siedemdziesiat: 70, osiemdziesiat: 80, dziewiecdziesiat: 90, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const HUNDREDS = { sto: 100, dwiescie: 200, trzysta: 300, czterysta: 400, piecset: 500, szescset: 600, siedemset: 700, osiemset: 800, dziewiecset: 900 };
const OPS = [[/\b(plus|dodac|dodaj|i)\b|\+/, '+'], [/\b(minus|odjac|odejmij)\b|-/, '-'], [/\b(razy|pomnozyc przez|times|multiplied by)\b|\*/, '*'], [/\b(podzielic przez|podzielone przez|divided by)\b|\//, '/']];

function parseNumbers(words) {
  const nums = [];
  let cur = null;
  const flush = () => { if (cur !== null) { nums.push(cur); cur = null; } };
  for (const w of words) {
    if (/^\d+$/.test(w)) { flush(); nums.push(Number(w)); }
    else if (w in HUNDREDS) cur = (cur ?? 0) + HUNDREDS[w];
    else if (w === 'hundred') cur = (cur ?? 1) * 100;
    else if (w in TENS) cur = (cur ?? 0) + TENS[w];
    else if (w in UNITS) cur = (cur ?? 0) + UNITS[w];
    else flush();
  }
  flush();
  return nums;
}

export function solveSpoken(question) {
  const q = fold(question);
  const op = OPS.find(([re]) => re.test(q))?.[1];
  // split at the operator word so "twenty five" stays together
  const re = OPS.find(([r]) => r.test(q))?.[0];
  if (!op || !re) return undefined;
  const [left, right] = q.split(re).filter((x) => x && !/^(plus|dodac|dodaj|i|minus|odjac|odejmij|razy|pomnozyc przez|times|multiplied by|podzielic przez|podzielone przez|divided by|[+*/-])$/.test(x));
  const a = parseNumbers((left ?? '').split(' '));
  const b = parseNumbers((right ?? '').split(' '));
  if (!a.length || !b.length) return undefined;
  const x = a.at(-1);
  const y = b[0];
  return op === '+' ? x + y : op === '-' ? x - y : op === '*' ? x * y : y === 0 ? undefined : x / y;
}

const isPolish = (s) => /[ąćęłńóśźż]/i.test(s) || /\b(ile|policz|prosze|razy|dodac|odjac|wynik|jest|to)\b/.test(fold(s));

export function createAgent({ provider, config }) {
  const mode = config.mode ?? 'stub';
  const stripDone = config.stripDone !== false;
  let runner;
  return {
    name: `orchestrator-voice(${mode})`,
    async ask({ audio, lang, caseId, outDir }) {
      const t0 = Date.now();
      const heard = await provider.stt({ audio, ...(lang ? { lang } : {}) });
      const tStt = Date.now();
      const spoken = heard.language === 'pl' || heard.language === 'en' ? heard.language : (lang ?? 'en');
      let text;
      let meta = { mode };
      let thinkMs;
      if (mode === 'opencode') {
        if (!runner) {
          const { OpenCodeCliRunner } = await import('../../../dist/runner/opencode-cli-runner.js');
          runner = new OpenCodeCliRunner();
        }
        const t1 = Date.now();
        const run = await runner.invoke(heard.text, { agent: config.agent ?? 'orchestrator', cwd: PROJECT, timeout: config.timeoutSec ?? 240, mode: 'standalone' });
        thinkMs = Date.now() - t1;
        text = run.output.trim();
        // a delegation is a `task` tool call (the callee is the entry's agent) or an explicit `subagent` entry
        const delegated = (run.trace ?? []).flatMap((e) => (e.type === 'subagent' ? [e.name] : e.type === 'tool_call' && e.name === 'task' && e.agent ? [e.agent] : []));
        meta = { mode, delegatedTo: [...new Set(delegated)], tokens: run.tokens, rawOutput: run.output.slice(0, 400) };
      } else {
        const result = solveSpoken(heard.text);
        text = result === undefined
          ? (spoken === 'pl' ? 'Nie zrozumiałem, jakie działanie mam policzyć.' : 'I did not understand which calculation to do.')
          : (spoken === 'pl' ? `Wynik to ${result}.` : `The result is ${result}.`);
        thinkMs = 300;
      }
      if (stripDone) text = text.replace(/\s*\bDONE\b\.?\s*$/i, '').trim() || text;
      // a bare number carries no language: speak it in the language of the question
      const outLang = /[ąćęłńóśźż]/i.test(text) ? 'pl' : /[a-z]{3,}/i.test(text.replace(/\bDONE\b/i, '')) && !isPolish(text) ? 'en' : spoken;
      const out = resolve(outDir, `${caseId}.reply.wav`);
      await provider.tts({ text, lang: outLang, out });
      // time to the first sound as the customer would experience it: recognising the question + the agent thinking (speech output is not counted)
      return { replyAudio: out, replyText: text, heard: heard.text, timings: { totalMs: Date.now() - t0, firstByteMs: (tStt - t0) + (thinkMs ?? 0), sttMs: tStt - t0 }, meta };
    },
    close() {},
  };
}
