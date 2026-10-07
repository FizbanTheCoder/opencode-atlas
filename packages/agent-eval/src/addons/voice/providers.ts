// Speech providers: text -> audio (tts) and audio -> text (stt).
//   local   Piper + faster-whisper through tools/speech_worker.py — offline, free, Polish and English (default for real runs)
//   mock    deterministic stand-in: "speech" is a beep pattern with the text carried inside the WAV — tests and dry runs
//   openai  OpenAI speech endpoints — OPT-IN only (sends audio / text to a third party and costs money)

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseWav, writeWav } from './wav.js';

export interface Transcript {
  text: string;
  language?: string | undefined;
  languageProbability?: number | undefined;
  segments?: Array<{ start: number; end: number; text: string }>;
  durationMs: number;
  elapsedMs: number;
}

export interface SpeechProvider {
  name: string;
  tts(req: { text: string; lang: string; out: string }): Promise<{ out: string; durationMs: number; elapsedMs: number }>;
  stt(req: { audio: string; lang?: string | undefined }): Promise<Transcript>;
  close(): void;
}

/** Where the heavy, machine-specific things live (Python environment, voices, models, run reports): outside the repository. */
export function labHome(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env['VOICE_LAB_HOME'] || join(homedir(), 'src', 'voice-lab'));
}

export function pythonPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env['VOICE_PYTHON']) return env['VOICE_PYTHON'];
  const home = labHome(env);
  const win = join(home, 'venv', 'Scripts', 'python.exe');
  return existsSync(win) ? win : join(home, 'venv', 'bin', 'python');
}

/** `<package>/tools/speech_worker.py`, from both `src/addons/voice` and `dist/addons/voice`. */
export function workerPath(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'tools', 'speech_worker.py');
}

// ---------- local ----------

export interface LocalProvider extends SpeechProvider {
  ping(): Promise<{ voices: string[]; whisper: string; device: string }>;
}

export function createLocalProvider(opts: { env?: NodeJS.ProcessEnv; python?: string; worker?: string; timeoutMs?: number } = {}): LocalProvider {
  const env = opts.env ?? process.env;
  const python = opts.python ?? pythonPath(env);
  const worker = opts.worker ?? workerPath();
  const timeoutMs = opts.timeoutMs ?? 300_000;
  let child: ChildProcessWithoutNullStreams | undefined;
  let buffer = '';
  let nextId = 1;
  const pending = new Map<number, { resolve: (m: Record<string, unknown>) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

  function start(): ChildProcessWithoutNullStreams {
    if (child) return child;
    if (!existsSync(python)) throw new Error(`local speech needs a Python environment: ${python} not found. See docs/voice-addon.md ("Local setup"; VOICE_LAB_HOME / VOICE_PYTHON).`);
    const c = spawn(python, [worker], { env: { ...env, PYTHONIOENCODING: 'utf-8', VOICE_LAB_HOME: labHome(env) }, stdio: ['pipe', 'pipe', 'pipe'] });
    child = c;
    c.stdout.setEncoding('utf-8');
    c.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line) as Record<string, unknown>;
          const p = pending.get(msg['id'] as number);
          if (p) {
            pending.delete(msg['id'] as number);
            clearTimeout(p.timer);
            if (msg['ok']) p.resolve(msg);
            else p.reject(new Error(String(msg['error'] ?? 'speech worker error')));
          }
        } catch {
          // non-JSON noise on stdout is ignored
        }
      }
    });
    c.stderr.setEncoding('utf-8');
    c.stderr.on('data', () => {
      // model download progress etc.
    });
    c.on('exit', (code) => {
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error(`speech worker exited (${code})`));
      }
      pending.clear();
      child = undefined;
    });
    return c;
  }

  function call(req: Record<string, unknown>): Promise<Record<string, unknown>> {
    const c = start();
    const id = nextId++;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rej(new Error(`speech worker timed out after ${timeoutMs} ms (${String(req['op'])})`));
      }, timeoutMs);
      pending.set(id, { resolve: res, reject: rej, timer });
      c.stdin.write(JSON.stringify({ id, ...req }) + '\n');
    });
  }

  return {
    name: 'local',
    async ping() {
      const r = await call({ op: 'ping' });
      return { voices: r['voices'] as string[], whisper: String(r['whisper']), device: String(r['device']) };
    },
    async tts({ text, lang, out }) {
      mkdirSync(dirname(resolve(out)), { recursive: true });
      const r = await call({ op: 'tts', text, lang, out: resolve(out) });
      return { out: String(r['out']), durationMs: Number(r['durationMs']), elapsedMs: Number(r['elapsedMs']) };
    },
    async stt({ audio, lang }) {
      const r = await call({ op: 'stt', audio: resolve(audio), lang: lang ?? null });
      return { text: String(r['text'] ?? ''), language: r['language'] as string | undefined, languageProbability: r['languageProbability'] as number | undefined, segments: r['segments'] as Transcript['segments'], durationMs: Number(r['durationMs']), elapsedMs: Number(r['elapsedMs']) };
    },
    close() {
      if (child) {
        child.stdin.end();
        child = undefined;
      }
    },
  };
}

// ---------- mock ----------

const MOCK_RATE = 16_000;

/** "Speech" = a short tone per word; the text rides in an extra `xtxt` chunk as `lang\ntext`. STT reads it back exactly. */
export function createMockProvider(): SpeechProvider {
  return {
    name: 'mock',
    async tts({ text, lang, out }) {
      const ws = String(text).split(/\s+/).filter(Boolean);
      const perWord = Math.round(0.28 * MOCK_RATE);
      const pause = Math.round(0.06 * MOCK_RATE);
      const lead = Math.round(0.15 * MOCK_RATE);
      const samples = new Float32Array(lead + ws.length * (perWord + pause));
      ws.forEach((w, i) => {
        const base = lead + i * (perWord + pause);
        const f = 180 + (w.length % 7) * 30;
        for (let n = 0; n < perWord; n++) samples[base + n] = 0.3 * Math.sin((2 * Math.PI * f * n) / MOCK_RATE) * Math.min(1, n / 200, (perWord - n) / 200);
      });
      mkdirSync(dirname(resolve(out)), { recursive: true });
      writeFileSync(out, writeWav(samples, MOCK_RATE, { xtxt: `${lang}\n${text}` }));
      return { out, durationMs: Math.round((samples.length * 1000) / MOCK_RATE), elapsedMs: 1 };
    },
    async stt({ audio }) {
      const wav = parseWav(readFileSync(audio));
      const carried = wav.chunks['xtxt']?.toString('utf-8');
      if (carried === undefined) return { text: '', segments: [], durationMs: wav.durationMs, elapsedMs: 1 }; // not produced by the mock: "heard" nothing
      const [language, ...rest] = carried.split('\n');
      const text = rest.join('\n');
      return { text, language, languageProbability: 1, segments: [{ start: 0, end: wav.durationMs / 1000, text }], durationMs: wav.durationMs, elapsedMs: 1 };
    },
    close() {},
  };
}

// ---------- openai (opt-in) ----------

export interface OpenAiOptions {
  env?: NodeJS.ProcessEnv;
  apiKey?: string;
  baseUrl?: string;
  ttsModel?: string;
  sttModel?: string;
  voice?: string;
  fetchImpl?: typeof fetch;
}

/** Used only when asked for explicitly: audio and text are sent to OpenAI and billed to the key. `fetchImpl` makes request shapes testable offline. */
export function createOpenAiProvider(opts: OpenAiOptions = {}): SpeechProvider {
  const env = opts.env ?? process.env;
  const key = opts.apiKey ?? env['OPENAI_API_KEY'];
  const base = (opts.baseUrl ?? env['OPENAI_BASE_URL'] ?? 'https://api.openai.com/v1').replace(/\/$/, '');
  const f = opts.fetchImpl ?? fetch;
  const need = (): string => {
    if (!key) throw new Error('OPENAI_API_KEY is not set');
    // an OpenRouter key does not open OpenAI's audio endpoints — say so instead of passing a 401 on
    if (key.startsWith('sk-or-') && !opts.baseUrl && !env['OPENAI_BASE_URL']) throw new Error('OPENAI_API_KEY holds an OpenRouter key (sk-or-…), which the OpenAI speech endpoints reject. Use the local speech provider (no key), or a real OpenAI key. Text models (the judge) are configured separately: Add-ons → LLM source.');
    return key;
  };
  return {
    name: 'openai',
    async tts({ text, out }) {
      const k = need();
      const t0 = Date.now();
      const res = await f(`${base}/audio/speech`, { method: 'POST', headers: { authorization: `Bearer ${k}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: opts.ttsModel ?? 'tts-1', voice: opts.voice ?? 'alloy', input: text, response_format: 'wav' }) });
      if (!res.ok) throw new Error(`openai tts ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      mkdirSync(dirname(resolve(out)), { recursive: true });
      writeFileSync(out, bytes);
      return { out, durationMs: parseWav(bytes).durationMs, elapsedMs: Date.now() - t0 };
    },
    async stt({ audio, lang }) {
      const k = need();
      const t0 = Date.now();
      const form = new FormData();
      form.append('file', new Blob([readFileSync(audio)], { type: 'audio/wav' }), basename(audio));
      form.append('model', opts.sttModel ?? 'whisper-1');
      form.append('response_format', 'verbose_json');
      if (lang) form.append('language', lang);
      const res = await f(`${base}/audio/transcriptions`, { method: 'POST', headers: { authorization: `Bearer ${k}` }, body: form });
      if (!res.ok) throw new Error(`openai stt ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const j = (await res.json()) as { text?: string; language?: string; duration?: number; segments?: Array<{ start: number; end: number; text: string }> };
      return { text: String(j.text ?? '').trim(), language: j.language, segments: (j.segments ?? []).map((s) => ({ start: s.start, end: s.end, text: String(s.text).trim() })), durationMs: Math.round((j.duration ?? 0) * 1000), elapsedMs: Date.now() - t0 };
    },
    close() {},
  };
}

export type ProviderName = 'local' | 'mock' | 'openai';

export function createProvider(name: string, opts: { openai?: OpenAiOptions; local?: Parameters<typeof createLocalProvider>[0] } = {}): SpeechProvider {
  if (name === 'local') return createLocalProvider(opts.local);
  if (name === 'mock') return createMockProvider();
  if (name === 'openai') return createOpenAiProvider(opts.openai);
  throw new Error(`unknown speech provider "${name}" (local | mock | openai)`);
}
