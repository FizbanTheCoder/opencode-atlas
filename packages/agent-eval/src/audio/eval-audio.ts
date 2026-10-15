import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { analyzeAudio, type AudioMetrics } from '../addons/voice/metrics.js';
import { createProvider, type SpeechProvider, type Transcript } from '../addons/voice/providers.js';
import { parseWav } from '../addons/voice/wav.js';
import type { AudioInputDef, AudioReplyDef, EvalSpec } from '../types.js';

/**
 * Audio in classic evals (optional). A test case may carry a spoken input (`audio`: a recording or a sentence to speak) and /
 * or name an audio file the agent must produce (`audio_reply`); the `audio` assertions then check them with the same engine as
 * the voice add-on (transcript, language, duration, silence, intelligibility, model judge). Nothing here runs unless a spec uses
 * these fields. It needs a speech engine (local Piper + Whisper, `mock` for dry runs, or opt-in OpenAI) — see docs/voice-addon.md.
 */

export interface AudioEvalContext {
  input?: { metrics: AudioMetrics; transcript?: Transcript | undefined; say?: string | undefined; lang?: string | undefined; file: string };
  /** Present when the agent produced the file; `missing` explains why checks on the reply cannot run. */
  reply?: { metrics: AudioMetrics; transcript: Transcript } | { missing: string };
  lang?: string | undefined;
  /** From an audio agent: what it says it understood, what it reported about its work, and its own timings. */
  heard?: string | undefined;
  meta?: Record<string, unknown> | undefined;
  timings?: { totalMs: number; firstByteMs?: number } | undefined;
}

const providers = new Map<string, SpeechProvider>();
let defaultProvider: string | undefined;

/** The speech engine configured by the Voice add-on of the project (`addons.voice.provider`); `AGENT_EVAL_SPEECH` still wins. */
export function setDefaultSpeechProvider(name: string | undefined): void {
  defaultProvider = name;
}

/**
 * Audio in evals (a spoken input, an audio reply, an `audio_agent`, `type: audio` assertions) is a part of the Voice add-on: it
 * works only in projects that enabled it. Everything else about an eval is unchanged when it is off.
 */
export function specUsesAudio(spec: EvalSpec): boolean {
  return spec.audio_agent != null || spec.test_cases.some((tc) => tc.audio != null || tc.audio_reply != null || tc.assert.some((a) => a.type === 'audio'));
}

export function audioAddonOffMessage(project?: string): string {
  return `audio in evals (audio / audio_reply / audio_agent / type: audio) belongs to the Voice add-on, which is off${project ? ` for ${project}` : ''}. Enable it: agent-eval voice enable --project <project> (or Settings → Add-ons in the dashboard).`;
}

/** One speech engine per process and kind (the local one starts a Python worker); `closeSpeechProviders()` at the end of a run. */
export function speechProvider(name?: string): SpeechProvider {
  const kind = (name ?? process.env['AGENT_EVAL_SPEECH'] ?? defaultProvider ?? 'local').trim() || 'local';
  let p = providers.get(kind);
  if (!p) {
    p = createProvider(kind);
    providers.set(kind, p);
    process.once('exit', closeSpeechProviders); // never leave a speech worker behind
  }
  return p;
}

export function closeSpeechProviders(): void {
  for (const p of providers.values()) {
    try {
      p.close();
    } catch {
      // a worker that is already gone is fine
    }
  }
  providers.clear();
}

/** Look a relative recording up in each base directory (evals dir, then the project); absolute paths are used as they are. */
export function resolveAudioFile(file: string, bases: Array<string | undefined>): string {
  if (isAbsolute(file)) {
    if (!existsSync(file)) throw new Error(`audio file not found: ${file}`);
    return file;
  }
  const tried: string[] = [];
  for (const b of bases) {
    if (!b) continue;
    const p = resolve(b, file);
    tried.push(p);
    if (existsSync(p)) return p;
  }
  throw new Error(`audio file "${file}" not found (looked in: ${tried.join(', ') || 'no directory'})`);
}

export interface PreparedAudioInput {
  /** What the agent is sent as text. */
  prompt: string;
  /** Audio files to attach (`deliver: attach | both`). */
  attachments: string[];
  context: NonNullable<AudioEvalContext['input']>;
  /** Temporary files to remove after the case. */
  cleanup: () => void;
}

const fill = (template: string, vars: Record<string, string>): string => template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k: string) => vars[k] ?? '');

export async function prepareAudioInput(def: AudioInputDef, tcPrompt: string, opts: { caseId: string; bases: Array<string | undefined>; needTranscript: boolean }): Promise<PreparedAudioInput> {
  const speech = speechProvider(def.provider);
  const lang = def.lang ?? 'en';
  const work = mkdtempSync(join(tmpdir(), 'agent-eval-audio-'));
  const cleanup = (): void => rmSync(work, { recursive: true, force: true });
  try {
    let file: string;
    if (def.say !== undefined) {
      file = join(work, `${opts.caseId.replace(/[^A-Za-z0-9._-]+/g, '-')}.wav`);
      await speech.tts({ text: def.say, lang, out: file });
    } else {
      file = resolveAudioFile(def.file!, opts.bases);
    }
    const wav = parseWav(readFileSync(file));
    const deliver = def.deliver ?? 'transcript';
    const wantTranscript = deliver !== 'attach' || opts.needTranscript;
    const transcript = wantTranscript ? await speech.stt({ audio: file, lang: def.lang }) : undefined;
    const text = transcript?.text.trim() ?? '';
    let prompt: string;
    if (deliver === 'attach') {
      prompt = def.prompt ? fill(def.prompt, { file, transcript: text }) : tcPrompt.trim() || `The user sent a voice message (audio file: ${file}). Answer it.`;
    } else if (def.prompt) {
      prompt = fill(def.prompt, { file, transcript: text });
    } else {
      prompt = tcPrompt.trim() ? `${tcPrompt.trim()}\n\n${text}` : text;
    }
    if (prompt.trim() === '') throw new Error('the speech engine heard nothing in the audio input, so there is nothing to send the agent');
    return {
      prompt,
      attachments: deliver === 'transcript' ? [] : [file],
      context: { metrics: analyzeAudio(wav.samples, wav.sampleRate), transcript, say: def.say, lang: def.lang, file },
      cleanup,
    };
  } catch (err) {
    cleanup();
    throw err;
  }
}

/** The audio file the agent produced (relative to the run's working directory), transcribed and measured. */
export async function loadAudioReply(def: AudioReplyDef, cwd: string | undefined): Promise<NonNullable<AudioEvalContext['reply']>> {
  const file = resolve(cwd ?? process.cwd(), def.file);
  if (!existsSync(file)) return { missing: `the agent did not produce ${def.file} (looked in ${file})` };
  try {
    const wav = parseWav(readFileSync(file));
    const transcript = await speechProvider(def.provider).stt({ audio: file, lang: def.lang });
    return { metrics: analyzeAudio(wav.samples, wav.sampleRate), transcript };
  } catch (err) {
    return { missing: `${def.file} could not be read as audio: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export const ensureDir = (dir: string): void => {
  mkdirSync(dir, { recursive: true });
};
