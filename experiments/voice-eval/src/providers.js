// Speech providers: text -> audio (tts) and audio -> text (stt).
//   local   Piper + faster-whisper through tools/speech_worker.py — offline, free, Polish and English (default for real runs)
//   mock    deterministic stand-in: "speech" is a beep pattern with the text carried inside the WAV — for tests and dry runs
//   openai  OpenAI speech endpoints — OPT-IN only (sends audio / text to a third party and costs money)
// A provider is { name, tts({text,lang,out}), stt({audio,lang}), close() }.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseWav, writeWav } from './wav.js';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Where the heavy, machine-specific things live (venv, voices, models, generated audio) — deliberately outside the repo. */
export function labHome(env = process.env) {
  return resolve(env.VOICE_LAB_HOME || join(homedir(), 'src', 'voice-lab'));
}

export function pythonPath(env = process.env) {
  if (env.VOICE_PYTHON) return env.VOICE_PYTHON;
  const home = labHome(env);
  const win = join(home, 'venv', 'Scripts', 'python.exe');
  return existsSync(win) ? win : join(home, 'venv', 'bin', 'python');
}

// ---------- local ----------

export function createLocalProvider(opts = {}) {
  const env = opts.env ?? process.env;
  const python = opts.python ?? pythonPath(env);
  const worker = opts.worker ?? resolve(HERE, '..', 'tools', 'speech_worker.py');
  const timeoutMs = opts.timeoutMs ?? 300_000;
  let child;
  let buffer = '';
  let nextId = 1;
  const pending = new Map();

  function start() {
    if (child) return;
    if (!existsSync(python)) throw new Error(`local speech needs a Python environment: ${python} not found. See README "Local setup" (VOICE_LAB_HOME / VOICE_PYTHON).`);
    child = spawn(python, [worker], { env: { ...env, PYTHONIOENCODING: 'utf-8', VOICE_LAB_HOME: labHome(env) }, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdout.setEncoding('utf-8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          const p = pending.get(msg.id);
          if (p) { pending.delete(msg.id); clearTimeout(p.timer); msg.ok ? p.resolve(msg) : p.reject(new Error(msg.error || 'speech worker error')); }
        } catch { /* non-JSON noise on stdout is ignored */ }
      }
    });
    child.stderr.setEncoding('utf-8');
    child.stderr.on('data', () => { /* model download progress etc. */ });
    child.on('exit', (code) => {
      for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error(`speech worker exited (${code})`)); }
      pending.clear();
      child = undefined;
    });
  }

  function call(req) {
    start();
    const id = nextId++;
    return new Promise((resolveCall, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`speech worker timed out after ${timeoutMs} ms (${req.op})`)); }, timeoutMs);
      pending.set(id, { resolve: resolveCall, reject, timer });
      child.stdin.write(JSON.stringify({ id, ...req }) + '\n');
    });
  }

  return {
    name: 'local',
    ping: () => call({ op: 'ping' }),
    async tts({ text, lang, out }) {
      mkdirSync(dirname(resolve(out)), { recursive: true });
      const r = await call({ op: 'tts', text, lang, out: resolve(out) });
      return { out: r.out, durationMs: r.durationMs, elapsedMs: r.elapsedMs };
    },
    async stt({ audio, lang }) {
      const r = await call({ op: 'stt', audio: resolve(audio), lang: lang ?? null });
      return { text: r.text, language: r.language, languageProbability: r.languageProbability, segments: r.segments, durationMs: r.durationMs, elapsedMs: r.elapsedMs };
    },
    close() {
      if (child) { child.stdin.end(); child = undefined; }
    },
  };
}

// ---------- mock ----------

const MOCK_RATE = 16_000;

/** "Speech" = a short tone per word; the text rides in an extra `xtxt` chunk as `lang\ntext`. STT reads it back exactly. */
export function createMockProvider() {
  return {
    name: 'mock',
    async tts({ text, lang, out }) {
      const ws = String(text).split(/\s+/).filter(Boolean);
      const perWord = 0.28 * MOCK_RATE;
      const pause = 0.06 * MOCK_RATE;
      const lead = Math.round(0.15 * MOCK_RATE);
      const samples = new Float32Array(lead + ws.length * (perWord + pause));
      ws.forEach((w, i) => {
        const base = lead + i * (perWord + pause);
        const f = 180 + (w.length % 7) * 30;
        for (let n = 0; n < perWord; n++) samples[Math.round(base + n)] = 0.3 * Math.sin((2 * Math.PI * f * n) / MOCK_RATE) * Math.min(1, n / 200, (perWord - n) / 200);
      });
      mkdirSync(dirname(resolve(out)), { recursive: true });
      writeFileSync(out, writeWav(samples, MOCK_RATE, { xtxt: `${lang}\n${text}` }));
      return { out, durationMs: Math.round((samples.length * 1000) / MOCK_RATE), elapsedMs: 1 };
    },
    async stt({ audio }) {
      const wav = parseWav(readFileSync(audio));
      const carried = wav.chunks.xtxt?.toString('utf-8');
      if (carried === undefined) return { text: '', language: undefined, segments: [], durationMs: wav.durationMs, elapsedMs: 1 }; // not produced by the mock: "heard" nothing
      const [language, ...rest] = carried.split('\n');
      return { text: rest.join('\n'), language, languageProbability: 1, segments: [{ start: 0, end: wav.durationMs / 1000, text: rest.join('\n') }], durationMs: wav.durationMs, elapsedMs: 1 };
    },
    close() {},
  };
}

// ---------- openai (opt-in) ----------

/**
 * OpenAI speech endpoints. Used only when asked for explicitly (`--provider openai`): audio and text are sent to OpenAI and
 * billed to the key. `fetchImpl` is injectable so the request shapes are testable without a network.
 */
export function createOpenAiProvider(opts = {}) {
  const env = opts.env ?? process.env;
  const key = opts.apiKey ?? env.OPENAI_API_KEY;
  const base = (opts.baseUrl ?? env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/$/, '');
  const f = opts.fetchImpl ?? fetch;
  const need = () => { if (!key) throw new Error('OPENAI_API_KEY is not set'); };
  return {
    name: 'openai',
    async tts({ text, lang, out }) {
      need();
      const t0 = Date.now();
      const res = await f(`${base}/audio/speech`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: opts.ttsModel ?? 'tts-1', voice: opts.voice ?? 'alloy', input: text, response_format: 'wav' }) });
      if (!res.ok) throw new Error(`openai tts ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      mkdirSync(dirname(resolve(out)), { recursive: true });
      writeFileSync(out, bytes);
      return { out, durationMs: parseWav(bytes).durationMs, elapsedMs: Date.now() - t0, lang };
    },
    async stt({ audio, lang }) {
      need();
      const t0 = Date.now();
      const form = new FormData();
      form.append('file', new Blob([readFileSync(audio)], { type: 'audio/wav' }), basename(audio));
      form.append('model', opts.sttModel ?? 'whisper-1');
      form.append('response_format', 'verbose_json');
      if (lang) form.append('language', lang);
      const res = await f(`${base}/audio/transcriptions`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: form });
      if (!res.ok) throw new Error(`openai stt ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const j = await res.json();
      return { text: String(j.text ?? '').trim(), language: j.language, segments: (j.segments ?? []).map((s) => ({ start: s.start, end: s.end, text: String(s.text).trim() })), durationMs: Math.round((j.duration ?? 0) * 1000), elapsedMs: Date.now() - t0 };
    },
    close() {},
  };
}

export function createProvider(name, opts = {}) {
  if (name === 'local') return createLocalProvider(opts);
  if (name === 'mock') return createMockProvider();
  if (name === 'openai') return createOpenAiProvider(opts);
  throw new Error(`unknown speech provider "${name}" (local | mock | openai)`);
}
