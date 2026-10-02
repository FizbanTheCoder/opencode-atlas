import os from "node:os";
import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { credentialStatus, type CredentialEnv, type CredentialStatus } from "./credentials.js";
import {
  defaultUsageLogPath,
  expandHome,
  parseSettings,
  projectSettingsPath,
  toolSpec,
  userSettingsPath,
  type LlmSettingsInput,
  type ProviderConfig,
  type Role,
  type RoleBinding,
  type Tool,
} from "./settings.js";

/** Weakest → strongest. `extends` providers count as the layer of the file that imported them. */
export type Layer = "default" | "user" | "project" | "env" | "cli";
export const LAYERS: readonly Layer[] = ["default", "user", "project", "env", "cli"];

export interface Origin {
  layer: Layer;
  /** File path (user/project layers), env var name (env layer), flag name (cli layer). */
  source?: string;
}

export interface ResolvedProvider extends ProviderConfig {
  origin: Origin;
  /** Set when an env var `<PREFIX>_<PROVIDER>_API_KEY` replaced the configured credential. */
  credentialOrigin: Origin;
  credential: ProviderConfig["credential"];
  status: CredentialStatus;
}

export interface ResolvedRole extends RoleBinding {
  role: Role;
  /** Final model: binding.model, else the provider's defaultModel, else "" (harness default). */
  model: string;
  origin: Origin;
  /** Where the model came from when it differs from the binding (e.g. provider default, env `_MODEL`). */
  modelOrigin: Origin;
}

export interface SettingsFile {
  path: string;
  exists: boolean;
  /** Parse/validation error — the layer is skipped and this is reported instead of silently ignored. */
  error?: string;
  settings?: LlmSettingsInput;
}

export interface ResolvedSettings {
  tool: Tool;
  projectRoot: string;
  providers: ResolvedProvider[];
  roles: Record<Role, ResolvedRole>;
  usage: { logFile: string; origin: Origin };
  files: { user: SettingsFile; project: SettingsFile; extended: SettingsFile[] };
  /** Things worth telling the user (unknown provider in a role, legacy fields, broken files). */
  warnings: string[];
}

/** CLI-layer overrides (flags). */
export interface CliOverrides {
  roles?: Partial<Record<Role, Partial<RoleBinding>>>;
}

/** A layer supplied by the caller, e.g. agent-eval's `llm:` section of agent-eval.config.yaml. */
export interface ExtraLayer {
  layer: Layer;
  source: string;
  settings: LlmSettingsInput;
}

export interface ResolveOptions extends CredentialEnv {
  tool: Tool;
  projectRoot?: string;
  cli?: CliOverrides;
  /** Extra layers merged after the file of the same layer (project config sections, tests). */
  extraLayers?: ExtraLayer[];
  /** Override file locations (tests). */
  userFile?: string;
  projectFile?: string;
}

interface Acc {
  providers: Map<string, { config: ProviderConfig; origin: Origin; credentialOrigin?: Origin }>;
  roles: Map<Role, { binding: RoleBinding; origin: Origin; modelSource?: string }>;
  usageLog?: { path: string; origin: Origin };
  warnings: string[];
  extended: SettingsFile[];
}

function readLayerFile(file: string): SettingsFile {
  if (!existsSync(file)) return { path: file, exists: false };
  try {
    return { path: file, exists: true, settings: parseSettings(readFileSync(file, "utf8"), file) };
  } catch (err) {
    return { path: file, exists: true, error: err instanceof Error ? err.message : String(err) };
  }
}

function applySettings(acc: Acc, settings: LlmSettingsInput | undefined, origin: Origin, home: string, projectRoot: string, depth = 0): void {
  if (!settings) return;
  if (settings.extends) {
    const extFile = path.resolve(path.dirname(origin.source ?? "."), expandHome(settings.extends, home));
    if (depth > 3) acc.warnings.push(`${origin.source}: extends chain deeper than 4 — stopped at ${extFile}`);
    else {
      const ext = readLayerFile(extFile);
      acc.extended.push(ext);
      if (!ext.exists) acc.warnings.push(`${origin.source}: extends ${extFile} — file not found`);
      else if (ext.error) acc.warnings.push(ext.error);
      else if (ext.settings) {
        // Only providers are importable — roles and usage stay with the tool's own file (brief §1: shared definitions, separate choices).
        const { roles: _r, usage: _u, ...providersOnly } = ext.settings;
        applySettings(acc, providersOnly, { layer: origin.layer, source: extFile }, home, projectRoot, depth + 1);
      }
    }
  }
  for (const p of settings.providers ?? []) {
    // Same id in a higher layer: shallow-merge over the lower definition when the type is unchanged (override just the
    // credential, keep defaultModel/baseUrl); a different type replaces the definition entirely.
    const prev = acc.providers.get(p.id);
    const merged = prev && prev.config.type === p.type ? { ...prev.config, ...structuredClone(p) } : structuredClone(p);
    if (merged.credential.kind === "file" && !path.isAbsolute(expandHome(merged.credential.path, home))) {
      // Relative key-file paths: project layer → project root; files → the directory of the file that declared them.
      const baseDir = origin.layer === "project" ? projectRoot : origin.layer === "user" && origin.source ? path.dirname(origin.source) : process.cwd();
      merged.credential = { kind: "file", path: path.resolve(baseDir, expandHome(merged.credential.path, home)) };
    }
    acc.providers.set(p.id, { config: merged, origin });
  }
  for (const [role, binding] of Object.entries(settings.roles ?? {}) as [Role, RoleBinding][]) acc.roles.set(role, { binding: { ...binding }, origin });
  if (settings.usage?.logFile) acc.usageLog = { path: path.resolve(expandHome(settings.usage.logFile, home)), origin };
}

const envKey = (prefix: string, ...parts: string[]) => [prefix, ...parts].join("_").toUpperCase().replace(/[^A-Z0-9_]/g, "_");

function applyEnv(acc: Acc, tool: Tool, env: NodeJS.ProcessEnv): void {
  const spec = toolSpec(tool);
  const P = spec.envPrefix;
  // <PREFIX>_<PROVIDER>_API_KEY → credential override for that provider (recorded as an env credential).
  for (const [id, entry] of acc.providers) {
    const name = envKey(P, id, "API_KEY");
    if (env[name]) {
      entry.config.credential = { kind: "env", name };
      entry.credentialOrigin = { layer: "env", source: name };
    }
  }
  const globalProvider = env[envKey(P, "PROVIDER")]?.trim();
  const globalModel = env[envKey(P, "MODEL")]?.trim();
  for (const role of spec.roles) {
    const provider = env[envKey(P, role, "PROVIDER")]?.trim() || globalProvider;
    const model = env[envKey(P, role, "MODEL")]?.trim() || globalModel;
    const providerSource = env[envKey(P, role, "PROVIDER")] ? envKey(P, role, "PROVIDER") : envKey(P, "PROVIDER");
    const modelSource = env[envKey(P, role, "MODEL")] ? envKey(P, role, "MODEL") : envKey(P, "MODEL");
    if (!provider && !model) continue;
    const current = acc.roles.get(role);
    const binding: RoleBinding = { ...(current?.binding ?? { provider: "" }), ...(provider ? { provider } : {}) };
    if (model) binding.model = model;
    else if (provider && current && current.binding.provider !== provider) delete binding.model; // new provider → its default model
    acc.roles.set(role, { binding, origin: { layer: "env", source: provider ? providerSource : modelSource }, ...(model && provider ? { modelSource } : {}) });
  }
  // Legacy atlas env: ATLAS_MODEL (S3) selects the enrich model. It predates providers and always meant an Anthropic model id,
  // so when nobody chose a provider explicitly (file / env) — i.e. the built-in default, OpenCode since D-13 — it keeps that
  // meaning and binds Anthropic; with an explicitly chosen provider it only sets that provider's model, as before.
  if (tool === "atlas" && env.ATLAS_MODEL?.trim() && !env[envKey(P, "MODEL")] && !env[envKey(P, "ENRICH", "MODEL")]) {
    const current = acc.roles.get("enrich");
    const chosen = current !== undefined && current.origin.layer !== "default";
    const base: RoleBinding = chosen ? { ...current.binding } : { provider: "anthropic" };
    acc.roles.set("enrich", { binding: { ...base, model: env.ATLAS_MODEL.trim() }, origin: { layer: "env", source: "ATLAS_MODEL" } });
  }
}

function applyCli(acc: Acc, cli: CliOverrides | undefined): void {
  if (!cli?.roles) return;
  for (const [role, override] of Object.entries(cli.roles) as [Role, Partial<RoleBinding> | undefined][]) {
    if (!override) continue;
    const current = acc.roles.get(role);
    const binding: RoleBinding = { ...(current?.binding ?? { provider: "" }) };
    const flags: string[] = [];
    if (override.provider) {
      if (binding.provider !== override.provider) delete binding.model;
      binding.provider = override.provider;
      flags.push("--provider");
    }
    if (override.model) {
      binding.model = override.model;
      flags.push("--model");
    }
    if (override.maxTokens !== undefined) binding.maxTokens = override.maxTokens;
    if (override.temperature !== undefined) binding.temperature = override.temperature;
    if (!flags.length) continue;
    acc.roles.set(role, { binding, origin: { layer: "cli", source: flags.join(" ") } });
  }
}

/**
 * Layers, weakest first: built-in tool defaults → tool user file → tool project file (+ extra layers) → tool env vars → CLI flags.
 * Every provider and role remembers its origin so `providers list` and the dashboard can show where a choice came from.
 * Never throws for a missing/invalid file — that is reported in `files.*.error` and `warnings`.
 */
export function resolveSettings(options: ResolveOptions): ResolvedSettings {
  const spec = toolSpec(options.tool);
  const env = options.env ?? process.env;
  const home = options.home ?? os.homedir();
  const projectRoot = path.resolve(options.projectRoot ?? process.cwd());
  const acc: Acc = { providers: new Map(), roles: new Map(), warnings: [], extended: [] };

  applySettings(acc, spec.defaults, { layer: "default", source: "built-in" }, home, projectRoot);

  const user = readLayerFile(options.userFile ?? userSettingsPath(options.tool, env));
  if (user.error) acc.warnings.push(user.error);
  applySettings(acc, user.settings, { layer: "user", source: user.path }, home, projectRoot);

  const project = readLayerFile(options.projectFile ?? projectSettingsPath(options.tool, projectRoot));
  if (project.error) acc.warnings.push(project.error);
  applySettings(acc, project.settings, { layer: "project", source: project.path }, home, projectRoot);

  for (const extra of options.extraLayers ?? []) applySettings(acc, extra.settings, { layer: extra.layer, source: extra.source }, home, projectRoot);

  applyEnv(acc, options.tool, env);
  applyCli(acc, options.cli);

  const ctx: CredentialEnv = { env, home, ...(options.which ? { which: options.which } : {}) };
  const providers: ResolvedProvider[] = [...acc.providers.values()].map(({ config, origin, credentialOrigin }) => ({
    ...config,
    origin,
    credentialOrigin: credentialOrigin ?? origin,
    status: credentialStatus(config.credential, config, ctx),
  }));
  const byId = new Map(providers.map((p) => [p.id, p]));

  const roles = {} as Record<Role, ResolvedRole>;
  for (const role of spec.roles) {
    const entry = acc.roles.get(role);
    if (!entry) {
      acc.warnings.push(`role ${role}: no binding — using provider ${providers[0]?.id ?? "?"}`);
      const p = providers[0];
      roles[role] = { role, provider: p?.id ?? "", model: p?.defaultModel ?? "", origin: { layer: "default", source: "built-in" }, modelOrigin: { layer: "default", source: "provider default" } };
      continue;
    }
    const provider = byId.get(entry.binding.provider);
    if (!provider) acc.warnings.push(`role ${role}: provider "${entry.binding.provider}" is not defined (${entry.origin.layer}${entry.origin.source ? ` ${entry.origin.source}` : ""})`);
    const explicitModel = entry.binding.model?.trim();
    const modelSource = entry.modelSource;
    const model = explicitModel || provider?.defaultModel || "";
    roles[role] = {
      ...entry.binding,
      role,
      model,
      origin: entry.origin,
      modelOrigin: explicitModel ? (modelSource ? { layer: "env", source: modelSource } : entry.origin) : { layer: provider ? provider.origin.layer : "default", source: provider ? `provider ${provider.id} default` : "none" },
    };
  }
  // Roles outside the tool's set (e.g. `judge` in an atlas file) are ignored with a warning — the file is probably for the other tool.
  for (const role of acc.roles.keys()) if (!spec.roles.includes(role)) acc.warnings.push(`role ${role} is not used by ${options.tool} (roles: ${spec.roles.join(", ")})`);

  const usage = acc.usageLog ? { logFile: acc.usageLog.path, origin: acc.usageLog.origin } : { logFile: defaultUsageLogPath(env), origin: { layer: "default" as Layer, source: env.LLM_USAGE_LOG ? "LLM_USAGE_LOG" : "built-in" } };

  return { tool: options.tool, projectRoot, providers, roles, usage, files: { user, project, extended: acc.extended }, warnings: acc.warnings };
}

export function findProvider(resolved: ResolvedSettings, id: string): ResolvedProvider {
  const p = resolved.providers.find((x) => x.id === id);
  if (!p) throw new Error(`unknown provider "${id}" (configured: ${resolved.providers.map((x) => x.id).join(", ")})`);
  return p;
}

export function formatOrigin(o: Origin): string {
  return o.source && o.source !== "built-in" ? `${o.layer} (${o.source})` : o.layer;
}
