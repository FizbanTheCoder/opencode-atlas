import { existsSync, readdirSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { ClientJudge, type Judge } from '../../assertions/judge.js';
import { voiceAddon, voiceSpecsDir, type VoiceAddonConfig } from '../registry.js';
import { createAgent } from './agents.js';
import { createProvider, type SpeechProvider } from './providers.js';
import { loadVoiceSpec, runVoiceSpec, writeVoiceReport, type VoiceRunResult } from './run.js';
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
