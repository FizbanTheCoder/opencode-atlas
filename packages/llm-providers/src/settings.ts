import os from "node:os";
import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

// ---------- types (docs/tasks/provider-settings.md §1) ----------

/** Which tool owns a settings set. Atlas and agent-eval never share a file — only this code. */
export type Tool = "atlas" | "agent-eval";

export type Harness = "opencode" | "claude-code" | "copilot";

export type CredentialSource =
  | { kind: "env"; name: string }
  | { kind: "file"; path: string }
  | { kind: "harness"; harness: Harness }
  | { kind: "inline"; value: string };

export type ProviderType = "anthropic" | "openai-compatible" | "openrouter" | "opencode-zen" | "harness";

/** USD per million tokens; lets `recordUsage` compute a cost for providers that do not report one (Anthropic). */
export interface ModelPricing {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export interface ProviderConfig {
  id: string;
  type: ProviderType;
  /** OpenAI-compatible base URL (`…/v1`). Fixed for openrouter / opencode-zen unless overridden. */
  baseUrl?: string;
  credential: CredentialSource;
  defaultModel?: string;
  headers?: Record<string, string>;
  /** Optional price table keyed by model id (or `*`). */
  pricing?: Record<string, ModelPricing>;
}

export type Role = "enrich" | "group-suggest" | "judge" | "generate" | "runner" | "optimize";

export interface RoleBinding {
  provider: string;
  /** Model id in the provider's own notation (`claude-sonnet-5-5`, `anthropic/claude-sonnet-4.5`, `opencode/gpt-5-nano`). Empty = provider default. */
  model?: string;
  maxTokens?: number;
  temperature?: number;
}

/** One settings file / layer, as written by the user. Everything is optional — layers are merged by `resolveSettings`. */
export interface LlmSettingsInput {
  version?: 1;
  /** Path to another YAML whose `providers` are imported first (explicit, never implicit). `~` is expanded. */
  extends?: string;
  providers?: ProviderConfig[];
  roles?: Partial<Record<Role, RoleBinding>>;
  usage?: { logFile?: string };
}

export interface LlmSettings {
  version: 1;
  extends?: string;
  providers: ProviderConfig[];
  roles: Partial<Record<Role, RoleBinding>>;
  usage?: { logFile?: string };
}

export const ROLES: readonly Role[] = ["enrich", "group-suggest", "judge", "generate", "runner", "optimize"];
export const PROVIDER_TYPES: readonly ProviderType[] = ["anthropic", "openai-compatible", "openrouter", "opencode-zen", "harness"];
export const HARNESSES: readonly Harness[] = ["opencode", "claude-code", "copilot"];

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
/** OpenCode Zen — OpenAI-compatible gateway (https://opencode.ai/docs/zen). */
export const OPENCODE_ZEN_BASE_URL = "https://opencode.ai/zen/v1";
export const ANTHROPIC_BASE_URL = "https://api.anthropic.com";

// ---------- per-tool definitions ----------

export interface ToolSpec {
  tool: Tool;
  /** Roles this tool binds; `resolveSettings` guarantees a binding for each. */
  roles: readonly Role[];
  /** `~/.config/<dir>/<file>` */
  userConfigDir: string;
  fileName: string;
  /** `<projectRoot>/<projectDir>/<file>` — gitignored by the tool. */
  projectDir: string;
  /** `<PREFIX>_PROVIDER`, `<PREFIX>_MODEL`, `<PREFIX>_<ROLE>_PROVIDER|MODEL`, `<PREFIX>_<PROVIDER>_API_KEY` */
  envPrefix: string;
  /** Built-in layer. */
  defaults: LlmSettings;
}

const anthropic: ProviderConfig = { id: "anthropic", type: "anthropic", credential: { kind: "env", name: "ANTHROPIC_API_KEY" }, defaultModel: "claude-sonnet-5-5" };
/** No defaultModel on purpose: an empty model means "whatever OpenCode is configured with" — same as `opencode run` without `--model`. */
const opencode: ProviderConfig = { id: "opencode", type: "harness", credential: { kind: "harness", harness: "opencode" } };
const claudeCode: ProviderConfig = { id: "claude-code", type: "harness", credential: { kind: "harness", harness: "claude-code" }, defaultModel: "sonnet" };
const openrouter: ProviderConfig = {
  id: "openrouter",
  type: "openrouter",
  baseUrl: OPENROUTER_BASE_URL,
  credential: { kind: "env", name: "OPENROUTER_API_KEY" },
  defaultModel: "anthropic/claude-sonnet-4.5",
  headers: { "HTTP-Referer": "https://github.com/FizbanTheCoder/opencode-atlas", "X-Title": "opencode-atlas" },
};
/** Zen key = the `opencode` entry of OpenCode's auth.json (what `opencode auth login` stores); OPENCODE_API_KEY overrides it. */
const opencodeZen: ProviderConfig = { id: "opencode-zen", type: "opencode-zen", baseUrl: OPENCODE_ZEN_BASE_URL, credential: { kind: "harness", harness: "opencode" }, defaultModel: "claude-sonnet-4-5" };

const clone = <T>(v: T): T => structuredClone(v);

export const TOOL_SPECS: Record<Tool, ToolSpec> = {
  atlas: {
    tool: "atlas",
    roles: ["enrich", "group-suggest"],
    userConfigDir: "opencode-atlas",
    fileName: "atlas.llm.yaml",
    projectDir: ".opencode-atlas",
    envPrefix: "ATLAS_LLM",
    defaults: {
      version: 1,
      providers: [clone(opencode), clone(claudeCode), clone(anthropic), clone(openrouter), clone(opencodeZen)],
      // D-13 (2026-10-02): enrich/group-suggest default to the OpenCode harness like agent-eval does — it works for everyone who
      // has OpenCode (its own tokens, no API key to set up). Anthropic stays one flag away (`--provider anthropic`, or a
      // role binding in atlas.llm.yaml) and keeps its S3 cache keys.
      roles: { enrich: { provider: "opencode" }, "group-suggest": { provider: "opencode" } },
    },
  },
  "agent-eval": {
    tool: "agent-eval",
    roles: ["runner", "judge", "generate", "optimize"],
    userConfigDir: "agent-eval",
    fileName: "agent-eval.llm.yaml",
    projectDir: ".agent-eval",
    envPrefix: "AGENT_EVAL_LLM",
    defaults: {
      version: 1,
      providers: [clone(opencode), clone(claudeCode), clone(anthropic), clone(openrouter), clone(opencodeZen)],
      // runner/judge/generate/optimize default to the OpenCode harness: no key needed, same tokens `opencode run` uses today.
      // `optimize` (the skill/agent trainer) starts out like `judge`; point it at a stronger model than the one being trained.
      roles: { runner: { provider: "opencode" }, judge: { provider: "opencode" }, generate: { provider: "opencode" }, optimize: { provider: "opencode" } },
    },
  },
};

export function toolSpec(tool: Tool): ToolSpec {
  const spec = TOOL_SPECS[tool];
  if (!spec) throw new Error(`unknown tool "${String(tool)}" (expected atlas | agent-eval)`);
  return spec;
}

export function isTool(v: unknown): v is Tool {
  return v === "atlas" || v === "agent-eval";
}

export function isRole(v: unknown): v is Role {
  return typeof v === "string" && (ROLES as readonly string[]).includes(v);
}

// ---------- paths ----------

export function expandHome(p: string, home = os.homedir()): string {
  if (p === "~") return home;
  if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(home, p.slice(2));
  return p;
}

/** `$XDG_CONFIG_HOME` or `~/.config` (also on Windows — one predictable place, documented in the README). */
export function configHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.XDG_CONFIG_HOME ? path.resolve(env.XDG_CONFIG_HOME) : path.join(os.homedir(), ".config");
}

export function userSettingsPath(tool: Tool, env: NodeJS.ProcessEnv = process.env): string {
  const spec = toolSpec(tool);
  return path.join(configHome(env), spec.userConfigDir, spec.fileName);
}

export function projectSettingsPath(tool: Tool, projectRoot: string): string {
  const spec = toolSpec(tool);
  return path.join(path.resolve(projectRoot), spec.projectDir, spec.fileName);
}

/** Shared usage log for both tools (overridable per file via `usage.logFile` or `$LLM_USAGE_LOG`). */
export function defaultUsageLogPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.LLM_USAGE_LOG ? path.resolve(expandHome(env.LLM_USAGE_LOG)) : path.join(configHome(env), "opencode-atlas", "usage.jsonl");
}

// ---------- validation / (de)serialisation ----------

export class SettingsValidationError extends Error {
  constructor(message: string, readonly file?: string) {
    super(file ? `${file}: ${message}` : message);
    this.name = "SettingsValidationError";
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const optStr = (v: unknown, what: string): string | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw new SettingsValidationError(`${what} must be a string`);
  return v;
};
const optNum = (v: unknown, what: string): number | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)) throw new SettingsValidationError(`${what} must be a number`);
  return v;
};

export function validateCredential(raw: unknown, where: string): CredentialSource {
  if (!isRecord(raw)) throw new SettingsValidationError(`${where}.credential must be an object with "kind"`);
  switch (raw.kind) {
    case "env": {
      const name = optStr(raw.name, `${where}.credential.name`);
      if (!name) throw new SettingsValidationError(`${where}.credential: kind "env" needs "name"`);
      return { kind: "env", name };
    }
    case "file": {
      const p = optStr(raw.path, `${where}.credential.path`);
      if (!p) throw new SettingsValidationError(`${where}.credential: kind "file" needs "path"`);
      return { kind: "file", path: p };
    }
    case "harness": {
      const h = raw.harness;
      if (!HARNESSES.includes(h as Harness)) throw new SettingsValidationError(`${where}.credential: harness must be one of ${HARNESSES.join(", ")}`);
      return { kind: "harness", harness: h as Harness };
    }
    case "inline": {
      const value = optStr(raw.value, `${where}.credential.value`);
      if (value === undefined) throw new SettingsValidationError(`${where}.credential: kind "inline" needs "value"`);
      // API keys are printable ASCII; anything else is a masked value (`sk-…abcd`) or mojibake pasted back from a listing.
      if (!/^[!-~]*$/.test(value)) throw new SettingsValidationError(`${where}.credential: inline value contains non-ASCII characters — it looks masked or corrupted, paste the real key`);
      return { kind: "inline", value };
    }
    default:
      throw new SettingsValidationError(`${where}.credential.kind must be env | file | harness | inline`);
  }
}

export function validateProvider(raw: unknown, index: number): ProviderConfig {
  const where = `providers[${index}]`;
  if (!isRecord(raw)) throw new SettingsValidationError(`${where} must be an object`);
  const id = optStr(raw.id, `${where}.id`);
  if (!id || !/^[a-z0-9][a-z0-9_.-]*$/i.test(id)) throw new SettingsValidationError(`${where}.id must be a short identifier (letters, digits, - _ .)`);
  const type = raw.type;
  if (!PROVIDER_TYPES.includes(type as ProviderType)) throw new SettingsValidationError(`${where}.type must be one of ${PROVIDER_TYPES.join(", ")}`);
  const credential = validateCredential(raw.credential, where);
  const out: ProviderConfig = { id, type: type as ProviderType, credential };
  const baseUrl = optStr(raw.baseUrl, `${where}.baseUrl`);
  if (baseUrl) out.baseUrl = baseUrl.replace(/\/+$/, "");
  const defaultModel = optStr(raw.defaultModel, `${where}.defaultModel`);
  if (defaultModel) out.defaultModel = defaultModel;
  if (raw.headers !== undefined) {
    if (!isRecord(raw.headers) || Object.values(raw.headers).some((v) => typeof v !== "string")) throw new SettingsValidationError(`${where}.headers must map strings to strings`);
    out.headers = { ...(raw.headers as Record<string, string>) };
  }
  if (raw.pricing !== undefined) {
    if (!isRecord(raw.pricing)) throw new SettingsValidationError(`${where}.pricing must be an object keyed by model id`);
    const pricing: Record<string, ModelPricing> = {};
    for (const [model, p] of Object.entries(raw.pricing)) {
      if (!isRecord(p)) throw new SettingsValidationError(`${where}.pricing.${model} must be an object`);
      const input = optNum(p.input, `${where}.pricing.${model}.input`);
      const output = optNum(p.output, `${where}.pricing.${model}.output`);
      if (input === undefined || output === undefined) throw new SettingsValidationError(`${where}.pricing.${model} needs input and output (USD per 1M tokens)`);
      const entry: ModelPricing = { input, output };
      const cr = optNum(p.cacheRead, `${where}.pricing.${model}.cacheRead`);
      const cw = optNum(p.cacheWrite, `${where}.pricing.${model}.cacheWrite`);
      if (cr !== undefined) entry.cacheRead = cr;
      if (cw !== undefined) entry.cacheWrite = cw;
      pricing[model] = entry;
    }
    out.pricing = pricing;
  }
  if (out.type === "openai-compatible" && !out.baseUrl) throw new SettingsValidationError(`${where}: type "openai-compatible" needs baseUrl`);
  if (out.type === "harness" && out.credential.kind !== "harness") throw new SettingsValidationError(`${where}: type "harness" needs credential.kind "harness"`);
  return out;
}

export function validateRoleBinding(raw: unknown, role: string): RoleBinding {
  const where = `roles.${role}`;
  if (!isRole(role)) throw new SettingsValidationError(`${where}: unknown role (expected ${ROLES.join(" | ")})`);
  if (!isRecord(raw)) throw new SettingsValidationError(`${where} must be an object`);
  const provider = optStr(raw.provider, `${where}.provider`);
  if (!provider) throw new SettingsValidationError(`${where}.provider is required`);
  const out: RoleBinding = { provider };
  const model = optStr(raw.model, `${where}.model`);
  if (model) out.model = model;
  const maxTokens = optNum(raw.maxTokens, `${where}.maxTokens`);
  if (maxTokens !== undefined) out.maxTokens = maxTokens;
  const temperature = optNum(raw.temperature, `${where}.temperature`);
  if (temperature !== undefined) out.temperature = temperature;
  return out;
}

/** Validates a parsed YAML/JSON object (one layer). Throws `SettingsValidationError` with a precise path. */
export function validateSettings(raw: unknown, file?: string): LlmSettingsInput {
  try {
    if (raw === null || raw === undefined) return {};
    if (!isRecord(raw)) throw new SettingsValidationError("top level must be a mapping");
    const out: LlmSettingsInput = {};
    if (raw.version !== undefined && raw.version !== 1) throw new SettingsValidationError(`unsupported version ${String(raw.version)} (expected 1)`);
    if (raw.version === 1) out.version = 1;
    const ext = optStr(raw.extends, "extends");
    if (ext) out.extends = ext;
    if (raw.providers !== undefined) {
      if (!Array.isArray(raw.providers)) throw new SettingsValidationError("providers must be a list");
      out.providers = raw.providers.map(validateProvider);
      const seen = new Set<string>();
      for (const p of out.providers) {
        if (seen.has(p.id)) throw new SettingsValidationError(`providers: duplicate id "${p.id}"`);
        seen.add(p.id);
      }
    }
    if (raw.roles !== undefined) {
      if (!isRecord(raw.roles)) throw new SettingsValidationError("roles must be a mapping");
      const roles: Partial<Record<Role, RoleBinding>> = {};
      for (const [role, binding] of Object.entries(raw.roles)) {
        if (binding === null || binding === undefined) continue;
        roles[role as Role] = validateRoleBinding(binding, role);
      }
      out.roles = roles;
    }
    if (raw.usage !== undefined) {
      if (!isRecord(raw.usage)) throw new SettingsValidationError("usage must be a mapping");
      const logFile = optStr(raw.usage.logFile, "usage.logFile");
      out.usage = logFile ? { logFile } : {};
    }
    return out;
  } catch (err) {
    if (err instanceof SettingsValidationError && !err.file && file) throw new SettingsValidationError(err.message, file);
    throw err;
  }
}

export function parseSettings(text: string, file?: string): LlmSettingsInput {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (err) {
    throw new SettingsValidationError(`invalid YAML — ${err instanceof Error ? err.message : String(err)}`, file);
  }
  return validateSettings(raw, file);
}

export function serializeSettings(settings: LlmSettingsInput): string {
  const out: Record<string, unknown> = { version: 1 };
  if (settings.extends) out.extends = settings.extends;
  if (settings.providers?.length) out.providers = settings.providers;
  if (settings.roles && Object.keys(settings.roles).length) out.roles = settings.roles;
  if (settings.usage && Object.keys(settings.usage).length) out.usage = settings.usage;
  return stringifyYaml(out, { lineWidth: 0 });
}
