// A small spoken "shop assistant" over HTTP — the example system under test for evals with `audio_agent:`.
//
//   POST /chat   { "audio": "<base64 wav>", "language": "pl" }  (or the raw wav as audio/wav)
//   200          { "audio": "<base64 wav>", "reply_text": "...", "heard": "...", "meta": { "intent": "..." } }
//
// The user's question is recognised (speech-to-text), answered by a few fixed rules (greeting, opening hours, spoken arithmetic for a
// price total) and spoken back (text-to-speech). It stands in for your real chat agent: replace the rules with a call to it, keep the
// request / answer shape, or describe your service's own shape in `audio_agent:` (url, requestAs, replyAs, *Path).
//
// Run:   node server.mjs                       (port 8787, local Piper + Whisper — see docs/voice-addon.md)
//        AGENT_EVAL_SPEECH=mock node server.mjs   (no speech engine: a stand-in that only understands its own "speech")
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProvider } from '../../../dist/addons/voice/providers.js';
import { solveSpoken } from '../../orchestrator-project/voice-evals/agent.mjs';

const fold = (t) => String(t ?? '').toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[̀-ͯ]/g, '');

/** The "agent": text in, { text, intent } out. Replace with your own. */
export function answer(question, lang) {
  const q = fold(question);
  const pl = lang === 'pl';
  if (/\b(dzien dobry|czesc|witam|hello|hi there|good morning)\b/.test(q)) {
    return { intent: 'greeting', text: pl ? 'Dzień dobry! W czym mogę pomóc?' : 'Hello! How can I help you?' };
  }
  if (/(godzin|otwart|open|hours|close)/.test(q)) {
    return { intent: 'opening-hours', text: pl ? 'Jesteśmy otwarci od ósmej do osiemnastej, od poniedziałku do piątku.' : 'We are open from eight to six, Monday to Friday.' };
  }
  const sum = solveSpoken(question);
  if (sum !== undefined) {
    return { intent: 'calculation', text: pl ? `Razem to ${sum} złotych.` : `That comes to ${sum} zloty.` };
  }
  return { intent: 'unknown', text: pl ? 'Przepraszam, nie zrozumiałem pytania.' : 'Sorry, I did not understand the question.' };
}

export function createChatService({ provider }) {
  return createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/chat') {
      res.writeHead(404).end('POST /chat');
      return;
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const work = mkdtempSync(join(tmpdir(), 'chat-service-'));
    try {
      let wav = raw;
      let lang;
      if ((req.headers['content-type'] ?? '').includes('json')) {
        const body = JSON.parse(raw.toString('utf8'));
        wav = Buffer.from(String(body.audio ?? ''), 'base64');
        lang = body.language || undefined;
      }
      const inFile = join(work, 'in.wav');
      writeFileSync(inFile, wav);
      const heard = await provider.stt({ audio: inFile, ...(lang ? { lang } : {}) });
      const spoken = heard.language === 'pl' || heard.language === 'en' ? heard.language : (lang ?? 'en');
      const { text, intent } = answer(heard.text, spoken);
      const outFile = join(work, 'out.wav');
      await provider.tts({ text, lang: spoken, out: outFile });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ audio: readFileSync(outFile).toString('base64'), reply_text: text, heard: heard.text, meta: { intent, language: spoken } }));
    } catch (err) {
      res.writeHead(500, { 'content-type': 'text/plain' }).end(String(err?.message ?? err));
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.PORT ?? 8787);
  const provider = createProvider(process.env.AGENT_EVAL_SPEECH ?? 'local');
  createChatService({ provider }).listen(port, '127.0.0.1', () => console.log(`chat service on http://127.0.0.1:${port}/chat (speech: ${provider.name})`));
  process.on('SIGINT', () => { provider.close(); process.exit(0); });
}
