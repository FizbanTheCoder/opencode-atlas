import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  doctor,
  isRole,
  isTool,
  publicView,
  readUsage,
  resolveSettings,
  setProvider,
  setRoleBinding,
  summarizeUsage,
  toolSpec,
  validateProvider,
  type DoctorFinding,
  type ExtraLayer,
  type LlmSettingsInput,
  type ProviderConfig,
  type PublicSettingsView,
  type ResolvedSettings,
  type Role,
  type Scope,
  type Tool,
  type UsageBucket,
} from 'llm-providers';
import { getRepoRoot } from '../../../lib/agent-eval-paths';
import { existingAllowedProject, isReadOnlyProject } from '../../../lib/allowed-project';

/** Resolves `?tool=` (required, atlas | agent-eval) or throws a 400-style error. */
export function parseTool(raw: string | null): Tool {
  if (!isTool(raw)) throw new HttpError(400, 'tool must be atlas or agent-eval');
  return raw;
}

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** `?project=` must be an allow-listed project; absent → the repo root (where agent-eval.config.yaml / the DB live). */
export function parseProject(raw: string | null): string {
  if (!raw) return getRepoRoot();
  const p = existingAllowedProject(raw);
  if (!p) throw new HttpError(400, 'Invalid project directory');
  return p;
}

/**
 * agent-eval keeps optional LLM settings in `agent-eval.config.yaml` (`llm:` section, legacy `runner.model`) next to the
 * DB — same mapping as `configLlmLayers` in src/cli/providers.ts (duplicated here so the dashboard does not depend on
 * `dist/`). Missing/invalid config → no extra layers.
 */
export function agentEvalConfigLayers(repoRoot: string): ExtraLayer[] {
  for (const name of ['agent-eval.config.yaml', 'agent-eval.config.yml']) {
    const file = join(repoRoot, name);
    if (!existsSync(file)) continue;
    try {
      const cfg = parseYaml(readFileSync(file, 'utf-8')) as { runner?: { model?: string }; llm?: LlmSettingsInput } | null;
      const layers: ExtraLayer[] = [];
      if (cfg?.runner?.model) layers.push({ layer: 'project', source: `${file}#runner.model (legacy — move to llm.roles.runner.model)`, settings: { roles: { runner: { provider: 'opencode', model: cfg.runner.model } } } });
      if (cfg?.llm) layers.push({ layer: 'project', source: `${file}#llm`, settings: cfg.llm });
      return layers;
    } catch {
      return [];
    }
  }
  return [];
}

export function resolveForTool(tool: Tool, projectRoot: string, repoRoot = getRepoRoot()): ResolvedSettings {
  return resolveSettings({ tool, projectRoot, ...(tool === 'agent-eval' ? { extraLayers: agentEvalConfigLayers(repoRoot) } : {}) });
}

export interface SettingsPayload {
  tool: Tool;
  roles: readonly Role[];
  settings: PublicSettingsView;
  doctor: DoctorFinding[];
  /** The project is marked read-only: its own settings file is never written (use the user file). */
  projectReadOnly: boolean;
  /**
   * Neither the user nor the project settings file exists. Nothing is missing in that case —
   * the built-in defaults (the OpenCode harness) are used — and the UI says so instead of
   * showing two "(missing)" files as if something had to be repaired (#58).
   */
  nothingConfigured: boolean;
}

/** What `GET /api/settings/providers` returns — keys masked by `publicView`. */
export function settingsPayload(tool: Tool, projectRoot: string, repoRoot?: string): SettingsPayload {
  const resolved = resolveForTool(tool, projectRoot, repoRoot);
  return {
    tool,
    roles: toolSpec(tool).roles,
    settings: publicView(resolved),
    doctor: doctor(resolved),
    projectReadOnly: isReadOnlyProject(projectRoot),
    nothingConfigured: !resolved.files.user.exists && !resolved.files.project.exists,
  };
}

export interface SettingsUpdate {
  scope?: Scope;
  roles?: Partial<Record<string, { provider?: string; model?: string; maxTokens?: number | null; temperature?: number | null }>>;
  providers?: ProviderConfig[];
}

/**
 * Applies `PUT /api/settings/providers` to the tool's user or project file. Rejects masked inline values (`sk-…abcd`)
 * so a round-tripped form never overwrites a real key with its mask.
 */
export function applySettingsUpdate(tool: Tool, projectRoot: string, update: SettingsUpdate): { file?: string; changed: string[] } {
  // Without an explicit scope the settings go to the *user* file: credentials are machine-local,
  // and the project directory belongs to the client — a settings file written there ends up in
  // the client's `git status` (it is not gitignored by the client's repo). The project scope
  // stays available as a deliberate override (#58).
  const scope: Scope = update.scope ?? 'user';
  if (scope !== 'project' && scope !== 'user') throw new HttpError(400, 'scope must be project or user');
  if (scope === 'project' && isReadOnlyProject(projectRoot)) {
    throw new HttpError(403, `${projectRoot} is read-only (agent-eval.projects.json / AGENT_EVAL_READONLY_PATHS): nothing is written into it. Save to the user file instead.`);
  }
  const target = { tool, scope, projectRoot };
  const changed: string[] = [];
  let file: string | undefined;
  for (const raw of update.providers ?? []) {
    let def: ProviderConfig;
    try {
      def = validateProvider(raw, 0);
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
    if (def.credential.kind === 'inline' && /…/.test(def.credential.value)) throw new HttpError(400, `provider ${def.id}: inline credential looks masked — paste the real key or choose env/file`);
    const res = setProvider(target, def);
    file = res.file;
    changed.push(`provider ${def.id}`);
  }
  const spec = toolSpec(tool);
  for (const [role, patch] of Object.entries(update.roles ?? {})) {
    if (!patch) continue;
    if (!isRole(role) || !spec.roles.includes(role)) throw new HttpError(400, `role ${role} is not one of ${spec.roles.join(', ')}`);
    try {
      const res = setRoleBinding(target, role, {
        ...(patch.provider ? { provider: patch.provider } : {}),
        ...(patch.model !== undefined ? { model: patch.model } : {}),
        ...(typeof patch.maxTokens === 'number' ? { maxTokens: patch.maxTokens } : {}),
        ...(typeof patch.temperature === 'number' ? { temperature: patch.temperature } : {}),
      });
      file = res.file;
      changed.push(`role ${role}`);
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
  }
  return { ...(file ? { file } : {}), changed };
}

export interface UsagePayload {
  logFile: string;
  since: string;
  days: number;
  total: UsageBucket;
  byTool: UsageBucket[];
  buckets: UsageBucket[];
}

/** `GET /api/usage?days=7[&tool=]` — totals from the shared JSONL log (both tools unless filtered). */
export function usagePayload(opts: { days?: number; tool?: Tool; logFile?: string; now?: Date }): UsagePayload {
  const days = Number.isFinite(opts.days) && (opts.days ?? 0) > 0 ? Number(opts.days) : 7;
  const since = new Date((opts.now ?? new Date()).getTime() - days * 86_400_000);
  const logFile = opts.logFile ?? resolveSettings({ tool: 'atlas', projectRoot: getRepoRoot() }).usage.logFile;
  const records = readUsage({ logFile, since, ...(opts.tool ? { tool: opts.tool } : {}) });
  const all = summarizeUsage(records);
  const byTool = summarizeUsage(records, ['tool']).buckets;
  return { logFile, since: since.toISOString(), days, total: all.total, byTool, buckets: all.buckets };
}
