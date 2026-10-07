import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
import { ClientJudge, type Judge } from '../../assertions/judge.js';
import { voiceAddon, voiceSpecsDir, type VoiceAddonConfig } from '../registry.js';
import { createAgent } from './agents.js';
import { createProvider, type SpeechProvider } from './providers.js';
import { parseWav } from './wav.js';
import { lintVoiceSpec, loadVoiceSpec, parseVoiceSpec, runVoiceSpec, writeVoiceReport, type VoiceRunResult } from './run.js';
import { newRunId, runDir } from './store.js';

export interface VoiceEnv {
  /** agent-eval.projects.json */
  projectsFile: string;
  /** agent-eval.voice/ */
  voiceDir: string;
}

export class AddonDisabledError extends Error {
  constructor(project: string) {
    super(`the voice add-on is not enabled for ${project}. Enable it: agent-eval voice enable --project "${project}" (or Settings → Add-ons in the dashboard)`);
    this.name = 'AddonDisabledError';
  }
}

/** The add-on config of a project, or throws `AddonDisabledError` — every entry point (CLI, API) calls this first. */
export function requireVoice(env: VoiceEnv, project: string): { cfg: VoiceAddonConfig; specsDir: string } {
  const cfg = voiceAddon(env.projectsFile, project);
  if (!cfg) throw new AddonDisabledError(project);
  return { cfg, specsDir: voiceSpecsDir(project, cfg) };
}

export function listVoiceSpecs(specsDir: string): string[] {
  if (!existsSync(specsDir)) return [];
  return readdirSync(specsDir).filter((f) => /\.voice\.(ya?ml|json)$/i.test(f)).sort();
}

/**
 * The LLM source of the judge for this project: the add-on's own `judge` setting (provider / model) laid over the `judge` role of
 * agent-eval, as the overrides `resolveSettings` takes. `undefined` = use the role as configured. Flags win over the project setting.
 */
export function judgeOverrides(cfg: VoiceAddonConfig | undefined, flags: { provider?: string | undefined; model?: string | undefined } = {}): { roles: { judge: { provider?: string; model?: string } } } | undefined {
  const provider = flags.provider ?? cfg?.judge?.provider;
  const model = flags.model ?? cfg?.judge?.model;
  if (!provider && !model) return undefined;
  return { roles: { judge: { ...(provider ? { provider } : {}), ...(model ? { model } : {}) } } };
}

/** A judge for `llm_judge` assertions from the `judge` role; `undefined` (assertions are skipped) when no provider can be set up. */
export function buildJudge(settings: ConstructorParameters<typeof ClientJudge>[0] | undefined, project: string): Judge | undefined {
  if (!settings) return undefined;
  try {
    return new ClientJudge(settings, { caller: 'agent-eval voice', project });
  } catch {
    return undefined;
  }
}

export interface RunVoiceOptions {
  env: VoiceEnv;
  project: string;
  /** File name inside the specs dir (or an absolute path). */
  spec: string;
  provider?: string;
  judge?: Judge | undefined;
  only?: string[];
  log?: (s: string) => void;
  /** Ready-made speech provider (tests); default: built from the project config / `provider`. */
  speech?: SpeechProvider;
}

/** Runs one spec of an enabled project; the report and audio go to the voice store. */
export async function runVoiceForProject(o: RunVoiceOptions): Promise<{ runId: string; result: VoiceRunResult; files: { json: string; md: string; html: string } }> {
  const { cfg, specsDir } = requireVoice(o.env, o.project);
  const specFile = resolve(specsDir, o.spec);
  if (!specFile.startsWith(specsDir) && !resolve(o.spec).startsWith(specsDir)) throw new Error('the spec must be inside the specs directory');
  if (!existsSync(specFile)) throw new Error(`spec not found: ${specFile} (specs: ${listVoiceSpecs(specsDir).join(', ') || 'none'})`);
  const spec = loadVoiceSpec(specFile);
  const provider = o.speech ?? createProvider(o.provider ?? cfg.provider ?? 'local');
  const baseDir = dirname(specFile);
  try {
    const agent = await createAgent(spec.agent, { provider, baseDir });
    const runId = newRunId(spec.name);
    const outDir = runDir(o.env.voiceDir, o.project, runId);
    const result = await runVoiceSpec(spec, {
      provider,
      agent,
      makeAgent: (c) => createAgent(c, { provider, baseDir }),
      judge: o.judge,
      outDir,
      specDir: baseDir,
      ...(o.only ? { only: o.only } : {}),
      ...(o.log ? { log: o.log } : {}),
    });
    agent.close();
    return { runId, result, files: writeVoiceReport(result) };
  } finally {
    provider.close();
  }
}

export const specLabel = (file: string): string => basename(file).replace(/\.voice\.(ya?ml|json)$/i, '');

// ---------- spec editing (the editor of the Voice page) ----------

export const SPEC_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.voice\.(ya?ml|json)$/;

export const VOICE_SPEC_TEMPLATE = `# A voice eval: a spoken question goes in, the spoken reply is listened to and judged. Polish and English.
name: my-voice-agent
agent:
  type: http                      # http | command | module  (see docs/voice-addon.md)
  url: http://localhost:8080/voice
  requestAs: wav                  # the recording is POSTed as audio/wav
  replyAs: json                   # the answer: JSON with base64 audio ...
  replyAudioPath: audio           # ... at this path,
  replyTextPath: text             # optionally the reply text (lets the judge check numbers exactly)
  heardPath: heard                # optionally what the agent understood

facts: |
  Ground truth the judge may rely on, e.g. the promotions the agent is allowed to mention.

defaults:
  assert:                         # added to every case
    - { type: audible }
    - { type: same_language_as_input }
    - { type: no_machine_speech }
    - { type: llm_judge, preset: relevance }

cases:
  - id: pl-example
    lang: pl
    say: "Dzień dobry, szukam promocji na buty sportowe."
    repeats: 2                    # an agent never words an answer the same way twice
    passRate: 1                   # share of the attempts that must pass
    assert:
      - { type: latency_ms, max: 4000 }
      - { type: llm_judge, rubric: "The reply offers running shoes and says it is a discount." }

  - id: en-example
    lang: en
    say: "Hello, I am looking for discounts on running shoes."
    assert:
      - { type: transcript_contains, any: ["shoes"] }
`;

export interface SpecCheck {
  ok: boolean;
  error?: string;
  warnings: string[];
  name?: string;
  cases?: number;
}

/** Validates spec text the way a run would load it, plus lint warnings. Never writes anything. */
export function validateVoiceSpecText(fileName: string, text: string, specsDir?: string): SpecCheck {
  if (!SPEC_NAME_RE.test(fileName)) return { ok: false, error: 'the file name must end with .voice.yaml / .voice.yml / .voice.json and use letters, digits, ". _ -"', warnings: [] };
  try {
    const spec = parseVoiceSpec(text, /\.json$/i.test(fileName) ? 'json' : 'yaml', fileName);
    const warnings = lintVoiceSpec(spec);
    if (specsDir) {
      for (const c of spec.cases) {
        if (c.audio && !isAbsolute(c.audio) && !existsSync(resolve(specsDir, c.audio))) warnings.push(`case ${c.id}: the recording ${c.audio} does not exist (upload it in the Recordings box)`);
      }
    }
    return { ok: true, warnings, name: spec.name, cases: spec.cases.length };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e), warnings: [] };
  }
}

export function readVoiceSpecText(specsDir: string, fileName: string): string {
  if (!SPEC_NAME_RE.test(fileName)) throw new Error('invalid spec file name');
  const file = resolve(specsDir, fileName);
  if (!file.startsWith(resolve(specsDir)) || !existsSync(file)) throw new Error(`spec not found: ${fileName}`);
  return readFileSync(file, 'utf-8');
}

/** Saves a spec that parses (an unparseable one is refused; lint warnings do not block). Creates the directory; refuses to overwrite unless asked. */
export function saveVoiceSpecText(specsDir: string, fileName: string, text: string, opts: { overwrite?: boolean } = {}): SpecCheck {
  const check = validateVoiceSpecText(fileName, text, specsDir);
  if (!check.ok) return check;
  if (text.length > 200_000) return { ok: false, error: 'the spec is too large (limit 200 kB)', warnings: [] };
  const file = resolve(specsDir, fileName);
  if (!file.startsWith(resolve(specsDir))) return { ok: false, error: 'invalid spec file name', warnings: [] };
  if (existsSync(file) && !opts.overwrite) return { ok: false, error: `${fileName} already exists`, warnings: [] };
  mkdirSync(specsDir, { recursive: true });
  writeFileSync(file, text, 'utf-8');
  return check;
}

export function deleteVoiceSpecFile(specsDir: string, fileName: string): boolean {
  if (!SPEC_NAME_RE.test(fileName)) throw new Error('invalid spec file name');
  const file = resolve(specsDir, fileName);
  if (!file.startsWith(resolve(specsDir)) || !existsSync(file)) return false;
  rmSync(file);
  return true;
}

// ---------- recordings (questions recorded by a person, used by `audio:` cases) ----------

export const RECORDING_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.wav$/;
export const MAX_RECORDING_BYTES = 20 * 1024 * 1024;
export const MAX_RECORDING_MS = 120_000;

export const recordingsDir = (specsDir: string): string => resolve(specsDir, 'recordings');

export interface RecordingInfo {
  name: string;
  durationMs: number;
  bytes: number;
}

export function listRecordings(specsDir: string): RecordingInfo[] {
  const dir = recordingsDir(specsDir);
  if (!existsSync(dir)) return [];
  const out: RecordingInfo[] = [];
  for (const name of readdirSync(dir).filter((n) => RECORDING_NAME_RE.test(n)).sort()) {
    try {
      const buf = readFileSync(resolve(dir, name));
      out.push({ name, durationMs: parseWav(buf).durationMs, bytes: buf.length });
    } catch {
      // an unreadable file is not listed
    }
  }
  return out;
}

/** Path of a stored recording, or `undefined` (bad name, missing). */
export function recordingPath(specsDir: string, name: string): string | undefined {
  if (!RECORDING_NAME_RE.test(name)) return undefined;
  const file = resolve(recordingsDir(specsDir), name);
  return file.startsWith(recordingsDir(specsDir)) && existsSync(file) ? file : undefined;
}

/** Stores a PCM16 WAV (what the dashboard produces from any audio file or the microphone). Refuses anything else, and silent overwrites. */
export function saveRecording(specsDir: string, name: string, wav: Buffer, opts: { overwrite?: boolean } = {}): RecordingInfo {
  if (!RECORDING_NAME_RE.test(name)) throw new Error('the recording name must be letters, digits, ". _ -" and end with .wav');
  if (wav.length > MAX_RECORDING_BYTES) throw new Error(`the recording is too large (limit ${MAX_RECORDING_BYTES / 1024 / 1024} MB)`);
  const parsed = parseWav(wav); // throws for anything that is not a 16-bit PCM WAV
  if (parsed.durationMs > MAX_RECORDING_MS) throw new Error(`the recording is too long (${Math.round(parsed.durationMs / 1000)} s, limit ${MAX_RECORDING_MS / 1000} s)`);
  if (parsed.durationMs < 200) throw new Error('the recording is shorter than 0.2 s');
  const dir = recordingsDir(specsDir);
  const file = resolve(dir, name);
  if (existsSync(file) && !opts.overwrite) throw new Error(`${name} already exists`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, wav);
  return { name, durationMs: parsed.durationMs, bytes: wav.length };
}

export function deleteRecording(specsDir: string, name: string): boolean {
  const file = recordingPath(specsDir, name);
  if (!file) return false;
  rmSync(file);
  return true;
}
