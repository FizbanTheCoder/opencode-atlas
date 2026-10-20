import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/**
 * Add-ons (optional features switched on per project). Nothing here changes how core evals, the map or the session analyser
 * behave: an add-on is off until a project says `addons.voice.enabled: true` in `agent-eval.projects.json`, and the CLI, the
 * dashboard pages and the API of an add-on all check that flag first.
 */

export const ADDON_NAMES = ['voice', 'train'] as const;
export type AddonName = (typeof ADDON_NAMES)[number];

export interface VoiceAddonConfig {
  enabled: boolean;
  /** Speech provider for the spoken questions and for listening to the replies (default `local`). */
  provider?: 'local' | 'mock' | 'openai';
  /** Where the project's `*.voice.yaml` specs live (absolute, or relative to the project). Default `<project>/voice-evals`. */
  specsDir?: string;
  /**
   * LLM source of the model judge (`llm_judge`): a provider id from `agent-eval providers list` (e.g. `claude-code`, `opencode`,
   * `openrouter`) and optionally a model. Absent = the `judge` role of agent-eval. Text models only: speech comes from `provider`.
   */
  judge?: { provider?: string; model?: string };
}

export interface TrainAddonConfig {
  enabled: boolean;
  /** Where the project's training datasets (`*.eval.yaml` files or folders of them) live; absolute, or relative to the project. Default `<project>/evals/train`. */
  datasetsDir?: string;
}

export interface AddonsMap {
  voice?: VoiceAddonConfig;
  train?: TrainAddonConfig;
}

export type ProjectEntry = Record<string, unknown> & { path?: string; addons?: AddonsMap };

/** Same location the dashboard uses: `AGENT_EVAL_PROJECTS`, else beside the DB (or `AGENT_EVAL_ROOT`). */
export function projectsFilePath(dbPath: string, env: NodeJS.ProcessEnv = process.env): string {
  if (env['AGENT_EVAL_PROJECTS']) return resolve(env['AGENT_EVAL_PROJECTS']);
  return join(env['AGENT_EVAL_ROOT'] ? resolve(env['AGENT_EVAL_ROOT']) : dirname(resolve(dbPath)), 'agent-eval.projects.json');
}

export function readProjectEntries(file: string): ProjectEntry[] {
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8')) as unknown;
    return Array.isArray(parsed) ? (parsed as ProjectEntry[]) : [];
  } catch {
    return [];
  }
}

const same = (a: string, b: string): boolean => (process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));

export function findProject(file: string, projectPath: string): ProjectEntry | undefined {
  return readProjectEntries(file).find((p) => typeof p.path === 'string' && same(p.path, projectPath));
}

/** The voice add-on config of a project when it is switched on, else `undefined`. */
export function voiceAddon(file: string, projectPath: string): VoiceAddonConfig | undefined {
  const v = findProject(file, projectPath)?.addons?.voice;
  return v && v.enabled === true ? v : undefined;
}

/** The train add-on config of a project when it is switched on, else `undefined`. */
export function trainAddon(file: string, projectPath: string): TrainAddonConfig | undefined {
  const t = findProject(file, projectPath)?.addons?.train;
  return t && t.enabled === true ? t : undefined;
}

export function sanitizeTrainConfig(c: Partial<TrainAddonConfig>): TrainAddonConfig {
  const datasetsDir = typeof c.datasetsDir === 'string' && c.datasetsDir.trim() ? c.datasetsDir.trim().slice(0, 300) : undefined;
  return { enabled: c.enabled === true, ...(datasetsDir ? { datasetsDir } : {}) };
}

export function trainDatasetsDir(projectPath: string, cfg: TrainAddonConfig): string {
  return resolve(projectPath, cfg.datasetsDir ?? join('evals', 'train'));
}

/** Switches an add-on on (with config) or off (`null`). The project must already be in the projects file. */
export function setAddon(file: string, projectPath: string, name: AddonName, config: VoiceAddonConfig | TrainAddonConfig | null): void {
  if (!ADDON_NAMES.includes(name)) throw new Error(`unknown add-on "${name}" (${ADDON_NAMES.join(' | ')})`);
  const entries = readProjectEntries(file);
  const entry = entries.find((p) => typeof p.path === 'string' && same(p.path, projectPath));
  if (!entry) throw new Error(`project ${projectPath} is not in ${file} — add it first (dashboard: project picker)`);
  const addons: AddonsMap = { ...(entry.addons ?? {}) };
  if (config === null) delete addons[name];
  else if (name === 'train') addons.train = sanitizeTrainConfig(config);
  else addons.voice = sanitizeVoiceConfig(config);
  if (Object.keys(addons).length === 0) delete entry.addons;
  else entry.addons = addons;
  writeFileSync(file, JSON.stringify(entries, null, 2), 'utf-8');
}

export function sanitizeVoiceConfig(c: Partial<VoiceAddonConfig>): VoiceAddonConfig {
  const provider = c.provider && ['local', 'mock', 'openai'].includes(c.provider) ? c.provider : undefined;
  const specsDir = typeof c.specsDir === 'string' && c.specsDir.trim() ? c.specsDir.trim().slice(0, 300) : undefined;
  const jp = typeof c.judge?.provider === 'string' && /^[A-Za-z0-9._-]{1,60}$/.test(c.judge.provider) ? c.judge.provider : undefined;
  const jm = typeof c.judge?.model === 'string' && c.judge.model.trim() ? c.judge.model.trim().slice(0, 120) : undefined;
  return { enabled: c.enabled === true, ...(provider ? { provider } : {}), ...(specsDir ? { specsDir } : {}), ...(jp || jm ? { judge: { ...(jp ? { provider: jp } : {}), ...(jm ? { model: jm } : {}) } } : {}) };
}

export function voiceSpecsDir(projectPath: string, cfg: VoiceAddonConfig): string {
  return resolve(projectPath, cfg.specsDir ?? 'voice-evals');
}
