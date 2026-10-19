// Voice-agent adapters. An adapter turns "a recording of a person asking something" into "what the agent answered".
//   ask({ audio, lang, caseId, outDir }) -> { replyAudio, replyText?, heard?, timings: { totalMs, firstByteMs? } }
//   http     POST the recording to a real service and map its answer (the likely shape of a real agent)
//   command  run a program: it gets the input / output paths
//   module   an in-process JavaScript module (a test double, or glue for an SDK): export function createAgent({ provider, config }) { return { ask } }
// Writing the adapter for the real agent is the only thing that changes when it becomes available.

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { SpeechProvider } from './providers.js';

export interface AskRequest {
  audio: string;
  lang: string | undefined;
  caseId: string;
  outDir: string;
}

export interface AskAnswer {
  replyAudio: string;
  replyText?: string;
  /** What the agent says it understood (its own speech recognition) — makes `heard_wer` possible. */
  heard?: string;
  timings: { totalMs: number; firstByteMs?: number; [k: string]: number | undefined };
  meta?: Record<string, unknown>;
}

export interface VoiceAgent {
  name: string;
  ask(req: AskRequest): Promise<AskAnswer>;
  close(): void;
}

export type AgentConfig =
  | { type: 'http'; url: string; headers?: Record<string, string>; requestAs?: 'wav' | 'json'; audioField?: string; extra?: Record<string, unknown>; replyAs?: 'wav' | 'json'; replyTextPath?: string; replyAudioPath?: string; heardPath?: string; metaPath?: string; timeoutMs?: number }
  | { type: 'command'; command: string; args?: string[]; replyTextFrom?: 'stdout'; timeoutMs?: number }
  | { type: 'module'; path: string; config?: Record<string, unknown> };

const dig = (obj: unknown, path: string | undefined): unknown => String(path ?? '').split('.').filter(Boolean).reduce<unknown>((o, k) => (o == null ? undefined : (o as Record<string, unknown>)[k]), obj);

export function createHttpAgent(config: Extract<AgentConfig, { type: 'http' }>, { fetchImpl = fetch }: { fetchImpl?: typeof fetch } = {}): VoiceAgent {
  return {
    name: 'http',
    async ask({ audio, lang, caseId, outDir }) {
      const t0 = Date.now();
      const wav = readFileSync(audio);
      const asJson = (config.requestAs ?? 'wav') === 'json';
      const res = await fetchImpl(config.url, {
        method: 'POST',
        headers: { ...(asJson ? { 'content-type': 'application/json' } : { 'content-type': 'audio/wav' }), ...(config.headers ?? {}) },
        body: asJson ? JSON.stringify({ [config.audioField ?? 'audio']: wav.toString('base64'), language: lang, ...(config.extra ?? {}) }) : wav,
        signal: AbortSignal.timeout(config.timeoutMs ?? 120_000),
      });
      if (!res.ok) throw new Error(`agent answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const tFirst = Date.now();
      const out = join(outDir, `${caseId}.reply.wav`);
      mkdirSync(dirname(out), { recursive: true });
      let replyText: unknown;
      let heard: unknown;
      let meta: Record<string, unknown> | undefined;
      if ((config.replyAs ?? 'wav') === 'wav') {
        writeFileSync(out, Buffer.from(await res.arrayBuffer()));
      } else {
        const j: unknown = await res.json();
        const b64 = dig(j, config.replyAudioPath ?? 'audio');
        if (typeof b64 !== 'string') throw new Error(`no audio at "${config.replyAudioPath ?? 'audio'}" in the agent's JSON answer`);
        writeFileSync(out, Buffer.from(b64, 'base64'));
        replyText = dig(j, config.replyTextPath);
        heard = dig(j, config.heardPath);
        const m = dig(j, config.metaPath);
        if (m && typeof m === 'object' && !Array.isArray(m)) meta = m as Record<string, unknown>;
      }
      return { replyAudio: out, ...(replyText ? { replyText: String(replyText) } : {}), ...(heard ? { heard: String(heard) } : {}), ...(meta ? { meta } : {}), timings: { totalMs: Date.now() - t0, firstByteMs: tFirst - t0 } };
    },
    close() {},
  };
}

/** `{in}` `{out}` `{lang}` are substituted in the arguments. No shell is involved. */
export function createCommandAgent(config: Extract<AgentConfig, { type: 'command' }>): VoiceAgent {
  return {
    name: 'command',
    ask({ audio, lang, caseId, outDir }) {
      const out = join(outDir, `${caseId}.reply.wav`);
      mkdirSync(dirname(out), { recursive: true });
      const args = (config.args ?? ['{in}', '{out}']).map((a) => a.replaceAll('{in}', resolve(audio)).replaceAll('{out}', resolve(out)).replaceAll('{lang}', lang ?? ''));
      const t0 = Date.now();
      const limit = config.timeoutMs ?? 120_000;
      return new Promise<AskAnswer>((res, rej) => {
        const child = spawn(config.command, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false });
        let stdout = '';
        let stderr = '';
        const timer = setTimeout(() => {
          child.kill();
          rej(new Error(`agent command timed out after ${limit} ms`));
        }, limit);
        child.stdout.on('data', (d: Buffer) => { stdout += d.toString(); });
        child.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
        child.on('error', (e) => { clearTimeout(timer); rej(e); });
        child.on('close', (code) => {
          clearTimeout(timer);
          if (code !== 0) return rej(new Error(`agent command exited ${code}: ${stderr.slice(0, 200)}`));
          res({ replyAudio: out, ...(config.replyTextFrom === 'stdout' && stdout.trim() ? { replyText: stdout.trim() } : {}), timings: { totalMs: Date.now() - t0 } });
        });
      });
    },
    close() {},
  };
}

export async function createModuleAgent(config: Extract<AgentConfig, { type: 'module' }>, deps: { provider: SpeechProvider; baseDir: string }): Promise<VoiceAgent> {
  const file = isAbsolute(config.path) ? config.path : resolve(deps.baseDir, config.path);
  const mod = (await import(pathToFileURL(file).href)) as { createAgent?: (a: { provider: SpeechProvider; config: Record<string, unknown> }) => VoiceAgent };
  if (typeof mod.createAgent !== 'function') throw new Error(`${file} must export createAgent({ provider, config }) returning { ask(), close?() }`);
  const agent = mod.createAgent({ provider: deps.provider, config: config.config ?? {} });
  return { name: agent.name ?? 'module', ask: (r) => agent.ask(r), close: () => agent.close?.() };
}

export async function createAgent(config: AgentConfig | undefined, deps: { provider: SpeechProvider; baseDir: string; fetchImpl?: typeof fetch }): Promise<VoiceAgent> {
  switch (config?.type) {
    case 'http': return createHttpAgent(config, deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {});
    case 'command': return createCommandAgent(config);
    case 'module': return createModuleAgent(config, deps);
    default: throw new Error(`unknown agent type "${(config as { type?: string } | undefined)?.type}" (http | command | module)`);
  }
}
